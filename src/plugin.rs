//! Plugin host and capability composition.
//!
//! The core stays a single offline binary. Built-in features are registered as
//! plugins at startup; optional external formatters come from system PATH or
//! `plugins/` directories and disappear cleanly when missing. Registrations
//! are reversible effects and plugins declare capability dependencies
//! (coeffects), adapted from Cordis / DeepSeek Harness to Rust.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::Semaphore;

use crate::fsutil::{self, LockMode, WriteMode};
use crate::limits::FormatLimits;

pub const PLUGIN_API_VERSION: u32 = 1;

/// Runtime gate for system formatter processes: the concurrency semaphore and
/// stdout cap come from the effective `FormatLimits` (#207) and are shared by
/// every `/_format` request handled by this `PluginHost`.
struct FormatGate {
    slots: Arc<Semaphore>,
    output_limit: usize,
}

impl FormatGate {
    fn new(limits: FormatLimits) -> Self {
        Self {
            // Validation rejects 0; clamp defensively so a library caller
            // cannot deadlock the process-wide gate.
            slots: Arc::new(Semaphore::new(limits.max_concurrency.max(1))),
            output_limit: usize::try_from(limits.max_output_bytes).unwrap_or(usize::MAX),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PluginKind {
    Core,
    Builtin,
    External,
}

impl PluginKind {
    pub fn label(self) -> &'static str {
        match self {
            PluginKind::Core => "核心",
            PluginKind::Builtin => "内置扩展",
            PluginKind::External => "外部能力",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PluginStatus {
    Active,
    Disabled,
    Blocked,
    Unavailable,
    Failed,
}

impl PluginStatus {
    pub fn label(self) -> &'static str {
        match self {
            PluginStatus::Active => "已启用",
            PluginStatus::Disabled => "已禁用",
            PluginStatus::Blocked => "缺少依赖",
            PluginStatus::Unavailable => "不可用",
            PluginStatus::Failed => "初始化失败",
        }
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PluginDescriptor {
    pub id: String,
    pub name: String,
    pub kind: PluginKind,
    pub requires: Vec<String>,
    pub provides: Vec<String>,
    pub description: String,
}

#[derive(Debug, Clone)]
pub enum FormatEngine {
    Prettier {
        parser: String,
        worker: &'static str,
    },
    System {
        program: PathBuf,
        args: Vec<String>,
        timeout_ms: u64,
    },
}

impl FormatEngine {
    pub fn kind(&self) -> &'static str {
        match self {
            FormatEngine::Prettier { .. } => "prettier",
            FormatEngine::System { .. } => "system",
        }
    }

    pub fn prettier_parser(&self) -> Option<&str> {
        match self {
            FormatEngine::Prettier { parser, .. } => Some(parser),
            FormatEngine::System { .. } => None,
        }
    }

    pub fn prettier_worker(&self) -> Option<&'static str> {
        match self {
            FormatEngine::Prettier { worker, .. } => Some(worker),
            FormatEngine::System { .. } => None,
        }
    }
}

#[derive(Debug, Clone)]
pub struct FormatProvider {
    pub id: String,
    pub plugin_id: String,
    pub label: String,
    pub extensions: Vec<String>,
    pub file_names: Vec<String>,
    pub engine: FormatEngine,
    /// Higher wins when multiple providers match the same file. PATH-probed
    /// native tools (300) take precedence over built-in Prettier (200), which
    /// in turn takes precedence over optional manifest plugins (100).
    pub priority: u16,
}

impl FormatProvider {
    pub fn matches(&self, path: &Path) -> bool {
        let name = path
            .file_name()
            .and_then(|value| value.to_str())
            .unwrap_or("");
        let ext = path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("");
        self.file_names
            .iter()
            .any(|candidate| candidate.eq_ignore_ascii_case(name))
            || self
                .extensions
                .iter()
                .any(|candidate| candidate.eq_ignore_ascii_case(ext))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum PreviewKind {
    Archive,
    Html,
    Markdown,
    Media,
    Source,
}

impl PreviewKind {
    pub fn id(self) -> &'static str {
        match self {
            PreviewKind::Archive => "archive",
            PreviewKind::Html => "html",
            PreviewKind::Markdown => "markdown",
            PreviewKind::Media => "media",
            PreviewKind::Source => "source",
        }
    }
}

#[derive(Debug, Clone)]
pub struct PreviewProcessor {
    pub id: String,
    pub plugin_id: String,
    pub priority: u16,
    pub kind: PreviewKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ActionKind {
    HtmlSource,
    Export,
}

#[derive(Debug, Clone)]
pub struct ActionContribution {
    pub plugin_id: String,
    pub action: ActionKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IslandKind {
    Media,
    Toc,
    Code,
    LineTarget,
    Source,
    Minimap,
    Export,
}

impl IslandKind {
    pub fn id(self) -> &'static str {
        match self {
            IslandKind::Media => "media",
            IslandKind::Toc => "toc",
            IslandKind::Code => "code",
            IslandKind::LineTarget => "linetarget",
            IslandKind::Source => "source",
            IslandKind::Minimap => "minimap",
            IslandKind::Export => "export",
        }
    }
}

#[derive(Debug, Clone)]
pub struct IslandContribution {
    pub plugin_id: String,
    pub island: IslandKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum AssetKind {
    HighlightCss,
    HighlightJs,
}

#[derive(Debug, Clone)]
pub struct AssetContribution {
    pub plugin_id: String,
    pub asset: AssetKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ServiceKind {
    ContentSearch,
    Highlight,
}

#[derive(Debug, Clone)]
pub struct ServiceContribution {
    pub plugin_id: String,
    pub service: ServiceKind,
}

/// Shared context that plugins contribute to. Every registration returns an
/// [`Effect`] whose `revert` removes exactly what it added.
#[derive(Debug, Clone, Default)]
pub struct Context {
    capabilities: BTreeSet<String>,
    pub format_providers: Vec<FormatProvider>,
    pub previews: Vec<PreviewProcessor>,
    pub actions: Vec<ActionContribution>,
    pub islands: Vec<IslandContribution>,
    pub assets: Vec<AssetContribution>,
    pub services: Vec<ServiceContribution>,
    pub diagnostics: Vec<String>,
}

impl Context {
    pub fn with_core() -> Self {
        let mut context = Self::default();
        for capability in [
            "core.runtime",
            "routes",
            "assets",
            "page.shell",
            "page.actions",
            "page.islands",
        ] {
            context.capabilities.insert(capability.to_string());
        }
        context
    }

    pub fn has_capability(&self, capability: &str) -> bool {
        self.capabilities.contains(capability)
    }

    pub fn register_capability(&mut self, capability: &str) {
        self.capabilities.insert(capability.to_string());
    }

    pub fn register_format_provider(&mut self, provider: FormatProvider) -> Effect {
        let id = provider.id.clone();
        let plugin_id = provider.plugin_id.clone();
        self.format_providers.push(provider);
        self.capabilities.insert("format".to_string());
        self.capabilities.insert(format!("format:{plugin_id}"));
        Effect {
            provider_ids: vec![id],
            ..Effect::default()
        }
    }

    pub fn register_preview(
        &mut self,
        plugin_id: &str,
        kind: PreviewKind,
        priority: u16,
    ) -> Effect {
        let id = format!("{plugin_id}:{}", kind.id());
        self.previews.push(PreviewProcessor {
            id: id.clone(),
            plugin_id: plugin_id.to_string(),
            priority,
            kind,
        });
        Effect {
            preview_ids: vec![id],
            ..Effect::default()
        }
    }

    pub fn register_action(&mut self, plugin_id: &str, action: ActionKind) -> Effect {
        self.actions.push(ActionContribution {
            plugin_id: plugin_id.to_string(),
            action,
        });
        Effect {
            actions: vec![(plugin_id.to_string(), action)],
            ..Effect::default()
        }
    }

    pub fn register_island(&mut self, plugin_id: &str, island: IslandKind) -> Effect {
        self.islands.push(IslandContribution {
            plugin_id: plugin_id.to_string(),
            island,
        });
        Effect {
            islands: vec![(plugin_id.to_string(), island)],
            ..Effect::default()
        }
    }

    pub fn register_asset(&mut self, plugin_id: &str, asset: AssetKind) -> Effect {
        self.assets.push(AssetContribution {
            plugin_id: plugin_id.to_string(),
            asset,
        });
        Effect {
            assets: vec![(plugin_id.to_string(), asset)],
            ..Effect::default()
        }
    }

    pub fn register_service(&mut self, plugin_id: &str, service: ServiceKind) -> Effect {
        self.services.push(ServiceContribution {
            plugin_id: plugin_id.to_string(),
            service,
        });
        Effect {
            services: vec![(plugin_id.to_string(), service)],
            ..Effect::default()
        }
    }

    pub fn revert(&mut self, effect: Effect) {
        self.format_providers
            .retain(|provider| !effect.provider_ids.contains(&provider.id));
        self.previews
            .retain(|processor| !effect.preview_ids.contains(&processor.id));
        self.actions.retain(|contribution| {
            !effect.actions.iter().any(|(plugin, action)| {
                plugin == &contribution.plugin_id && *action == contribution.action
            })
        });
        self.islands.retain(|contribution| {
            !effect.islands.iter().any(|(plugin, island)| {
                plugin == &contribution.plugin_id && *island == contribution.island
            })
        });
        self.assets.retain(|contribution| {
            !effect.assets.iter().any(|(plugin, asset)| {
                plugin == &contribution.plugin_id && *asset == contribution.asset
            })
        });
        self.services.retain(|contribution| {
            !effect.services.iter().any(|(plugin, service)| {
                plugin == &contribution.plugin_id && *service == contribution.service
            })
        });
        if self.format_providers.is_empty() {
            self.capabilities.remove("format");
        }
        let live_plugins: BTreeSet<String> = self
            .format_providers
            .iter()
            .map(|provider| provider.plugin_id.clone())
            .collect();
        self.capabilities
            .retain(|capability| match capability.strip_prefix("format:") {
                Some(plugin_id) => live_plugins.contains(plugin_id),
                None => true,
            });
    }

    pub fn diagnose(&mut self, message: impl Into<String>) {
        self.diagnostics.push(message.into());
    }
}

#[derive(Debug, Default)]
pub struct Effect {
    provider_ids: Vec<String>,
    preview_ids: Vec<String>,
    actions: Vec<(String, ActionKind)>,
    islands: Vec<(String, IslandKind)>,
    assets: Vec<(String, AssetKind)>,
    services: Vec<(String, ServiceKind)>,
}

impl Effect {
    pub fn empty() -> Self {
        Self::default()
    }

    pub fn is_empty(&self) -> bool {
        self.provider_ids.is_empty()
            && self.preview_ids.is_empty()
            && self.actions.is_empty()
            && self.islands.is_empty()
            && self.assets.is_empty()
            && self.services.is_empty()
    }

    pub fn extend(&mut self, other: Effect) {
        self.provider_ids.extend(other.provider_ids);
        self.preview_ids.extend(other.preview_ids);
        self.actions.extend(other.actions);
        self.islands.extend(other.islands);
        self.assets.extend(other.assets);
        self.services.extend(other.services);
    }
}

pub trait Plugin: Send + Sync {
    fn descriptor(&self) -> PluginDescriptor;

    /// Pre-activation capability check (executable present, files readable,
    /// etc.). A failure keeps the plugin unavailable without running
    /// activation.
    fn check(&self, _ctx: &Context) -> Result<(), String> {
        Ok(())
    }

    fn activate(&self, ctx: &mut Context) -> Result<Effect, String>;

    /// Resolved executable path for command-backed plugins once active.
    fn effective_path(&self) -> Option<PathBuf> {
        None
    }
}

#[derive(Debug, Clone, Serialize)]
pub struct PluginRecord {
    pub descriptor: PluginDescriptor,
    pub status: PluginStatus,
    pub active: bool,
    pub reason: Option<String>,
    pub provider_ids: Vec<String>,
    pub effective_path: Option<PathBuf>,
}

pub struct PluginHost {
    pub records: Vec<PluginRecord>,
    pub providers: Vec<FormatProvider>,
    pub previews: Vec<PreviewProcessor>,
    pub actions: Vec<ActionContribution>,
    pub islands: Vec<IslandContribution>,
    pub assets: Vec<AssetContribution>,
    pub services: Vec<ServiceContribution>,
    pub capabilities: BTreeSet<String>,
    pub diagnostics: Vec<String>,
    pub plugin_dirs: Vec<PathBuf>,
    pub missing_system_tools: Vec<String>,
    format_gate: Arc<FormatGate>,
}

impl PluginHost {
    pub fn format_provider_for(&self, path: &Path) -> Option<&FormatProvider> {
        self.format_provider_for_mode(path, true)
    }

    /// Select the highest-priority matching provider. `allow_system` is false
    /// in `--safe` mode so PATH/manifest command providers are skipped and a
    /// matching built-in provider can still be used.
    pub fn format_provider_for_mode(
        &self,
        path: &Path,
        allow_system: bool,
    ) -> Option<&FormatProvider> {
        self.format_providers_for_mode(path, allow_system)
            .into_iter()
            .next()
    }

    /// All matching providers in fallback order: highest priority first, with
    /// registration order preserved for equal priorities.
    pub fn format_providers_for_mode(
        &self,
        path: &Path,
        allow_system: bool,
    ) -> Vec<&FormatProvider> {
        let mut matches: Vec<(usize, &FormatProvider)> = self
            .providers
            .iter()
            .enumerate()
            .filter(|(_, provider)| {
                provider.matches(path)
                    && (allow_system || !matches!(provider.engine, FormatEngine::System { .. }))
            })
            .collect();
        matches.sort_by(|(left_index, left), (right_index, right)| {
            right
                .priority
                .cmp(&left.priority)
                .then_with(|| left_index.cmp(right_index))
        });
        matches.into_iter().map(|(_, provider)| provider).collect()
    }

    pub fn preview(&self, kind: PreviewKind) -> bool {
        self.previews.iter().any(|processor| processor.kind == kind)
    }

    pub fn action(&self, action: ActionKind) -> bool {
        self.actions
            .iter()
            .any(|contribution| contribution.action == action)
    }

    pub fn island(&self, island: IslandKind) -> bool {
        self.islands
            .iter()
            .any(|contribution| contribution.island == island)
    }

    pub fn asset(&self, asset: AssetKind) -> bool {
        self.assets
            .iter()
            .any(|contribution| contribution.asset == asset)
    }

    pub fn service(&self, service: ServiceKind) -> bool {
        self.services
            .iter()
            .any(|contribution| contribution.service == service)
    }

    pub fn highlight_enabled(&self) -> bool {
        self.service(ServiceKind::Highlight)
            && self.asset(AssetKind::HighlightCss)
            && self.asset(AssetKind::HighlightJs)
    }

    pub fn provider_by_id(&self, id: &str) -> Option<&FormatProvider> {
        self.providers.iter().find(|provider| provider.id == id)
    }
}

pub(crate) fn descriptor(
    id: &str,
    name: &str,
    kind: PluginKind,
    requires: &[&str],
    provides: &[&str],
    description: &str,
) -> PluginDescriptor {
    PluginDescriptor {
        id: id.to_string(),
        name: name.to_string(),
        kind,
        requires: requires.iter().map(|value| value.to_string()).collect(),
        provides: provides.iter().map(|value| value.to_string()).collect(),
        description: description.to_string(),
    }
}

struct SystemToolSpec {
    tool: &'static str,
    command: &'static str,
    label: &'static str,
    description: &'static str,
    extensions: &'static [&'static str],
    args: &'static [&'static str],
}

/// Allowlist of optional system formatters. They are only enabled when the
/// executable is present in PATH; nothing is bundled or downloaded. Order is
/// the fallback order within this layer, fastest/most preferred first.
const SYSTEM_TOOLS: &[SystemToolSpec] = &[
    SystemToolSpec {
        tool: "biome",
        command: "biome",
        label: "Web/JSON/文档/配置 · Biome",
        description: "处理 JavaScript/TypeScript/JSX/TSX、CSS/SCSS、Markdown、YAML、GraphQL（.js/.mjs/.cjs/.jsx/.ts/.tsx/.css/.scss/.md/.markdown/.yaml/.yml/.graphql/.gql）",
        extensions: &[
            "js", "mjs", "cjs", "jsx", "ts", "tsx", "css", "scss", "md", "markdown", "yaml", "yml",
            "graphql", "gql",
        ],
        args: &[
            "format",
            "--indent-style=space",
            "--indent-width=2",
            "--line-width=100",
            "--line-ending=lf",
            "--stdin-file-path",
            "{filename}",
        ],
    },
    SystemToolSpec {
        tool: "biome-json",
        command: "biome",
        label: "JSON · Biome",
        description: "JSON/JSONC 强制展开（.json/.jsonc）",
        extensions: &["json", "jsonc"],
        args: &[
            "format",
            "--indent-style=space",
            "--indent-width=2",
            "--line-width=100",
            "--line-ending=lf",
            "--expand=always",
            "--stdin-file-path",
            "{filename}",
        ],
    },
    SystemToolSpec {
        tool: "rustfmt",
        command: "rustfmt",
        label: "Rust · rustfmt",
        description: "处理 Rust 源码（.rs）",
        extensions: &["rs"],
        args: &["--emit", "stdout", "--edition", "2021"],
    },
    SystemToolSpec {
        tool: "gofmt",
        command: "gofmt",
        label: "Go · gofmt",
        description: "处理 Go 源码（.go）",
        extensions: &["go"],
        args: &[],
    },
    SystemToolSpec {
        tool: "ruff",
        command: "ruff",
        label: "Python · Ruff",
        description: "处理 Python 源码（.py）",
        extensions: &["py"],
        args: &["format", "--stdin-filename", "{filename}", "-"],
    },
    SystemToolSpec {
        tool: "clang-format",
        command: "clang-format",
        label: "C/C++/Java/C#/Proto · clang-format",
        description: "处理 C/C++/Java/C#/Proto 源码（.c/.h/.cc/.cpp/.cxx/.hpp/.hh/.java/.cs/.proto）",
        extensions: &[
            "c", "h", "cc", "cpp", "cxx", "hpp", "hh", "java", "cs", "proto",
        ],
        args: &["--style=LLVM", "--assume-filename={filename}"],
    },
    SystemToolSpec {
        tool: "shfmt",
        command: "shfmt",
        label: "Shell · shfmt",
        description: "处理 Shell 脚本（.sh/.bash）；Shell 无内置格式化器，需本机安装 shfmt（PATH 或设置页路径配置）",
        extensions: &["sh", "bash"],
        args: &[],
    },
    SystemToolSpec {
        tool: "fish_indent",
        command: "fish_indent",
        label: "Fish · fish_indent",
        description: "处理 Fish 脚本（.fish）；Shell 无内置格式化器，需本机安装 fish_indent（PATH 或设置页路径配置）",
        extensions: &["fish"],
        args: &[],
    },
    SystemToolSpec {
        tool: "stylua",
        command: "stylua",
        label: "Lua · StyLua",
        description: "处理 Lua 源码（.lua）",
        extensions: &["lua"],
        args: &["-"],
    },
    SystemToolSpec {
        tool: "tombi",
        command: "tombi",
        label: "TOML · Tombi",
        description: "处理 TOML 配置（.toml）",
        extensions: &["toml"],
        args: &["format", "-"],
    },
];

pub fn is_supported_system_tool(command: &str) -> bool {
    SYSTEM_TOOLS.iter().any(|spec| spec.command == command)
}

struct SystemToolProvider {
    id: &'static str,
    label: &'static str,
    extensions: Vec<String>,
    args: Vec<String>,
}

/// One configurable plugin per external binary. The same executable can back
/// multiple providers (Biome covers web/docs/config and a JSON expansion mode).
struct SystemToolPlugin {
    command: &'static str,
    description: String,
    providers: Vec<SystemToolProvider>,
    program: Option<PathBuf>,
}

impl Plugin for SystemToolPlugin {
    fn descriptor(&self) -> PluginDescriptor {
        descriptor(
            &format!("format-system-{}", self.command),
            &format!("系统工具 · {}", self.command),
            PluginKind::External,
            &["core.fs"],
            &["format"],
            &self.description,
        )
    }

    fn check(&self, _ctx: &Context) -> Result<(), String> {
        match &self.program {
            Some(program) if program.is_file() => Ok(()),
            Some(program) => Err(format!("找不到可执行文件: {}", program.display())),
            None => Err(format!(
                "找不到可执行文件: {}（可在路径配置中指定）",
                self.command
            )),
        }
    }

    fn effective_path(&self) -> Option<PathBuf> {
        self.program.clone()
    }

    fn activate(&self, ctx: &mut Context) -> Result<Effect, String> {
        let program = self
            .program
            .clone()
            .ok_or_else(|| format!("找不到可执行文件: {}", self.command))?;
        let mut combined = Effect::empty();
        for provider in &self.providers {
            let format_provider = FormatProvider {
                id: format!("system-{}", provider.id),
                plugin_id: format!("format-system-{}", self.command),
                label: provider.label.to_string(),
                extensions: provider.extensions.clone(),
                file_names: Vec::new(),
                engine: FormatEngine::System {
                    program: program.clone(),
                    args: provider.args.clone(),
                    timeout_ms: 5000,
                },
                priority: 300,
            };
            combined.extend(ctx.register_format_provider(format_provider));
        }
        Ok(combined)
    }
}

#[derive(Debug, Deserialize)]
struct ManifestFile {
    #[serde(default)]
    api_version: Option<u32>,
    id: String,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    extensions: Vec<String>,
    #[serde(default)]
    file_names: Vec<String>,
    command: String,
    #[serde(default)]
    args: Vec<String>,
    #[serde(default)]
    timeout_ms: Option<u64>,
}

struct ManifestPlugin {
    descriptor: PluginDescriptor,
    id: String,
    extensions: Vec<String>,
    file_names: Vec<String>,
    manifest_dir: PathBuf,
    command: String,
    args: Vec<String>,
    timeout_ms: u64,
}

impl Plugin for ManifestPlugin {
    fn descriptor(&self) -> PluginDescriptor {
        self.descriptor.clone()
    }

    fn check(&self, _ctx: &Context) -> Result<(), String> {
        if resolve_manifest_program(&self.manifest_dir, &self.command).is_some() {
            Ok(())
        } else {
            Err(format!("找不到插件命令: {}", self.command))
        }
    }

    fn activate(&self, ctx: &mut Context) -> Result<Effect, String> {
        let program = resolve_manifest_program(&self.manifest_dir, &self.command)
            .ok_or_else(|| format!("找不到插件命令: {}", self.command))?;
        let provider = FormatProvider {
            id: format!("plugin-{}", self.id),
            plugin_id: self.descriptor.id.clone(),
            label: self.descriptor.name.clone(),
            extensions: self.extensions.clone(),
            file_names: self.file_names.clone(),
            engine: FormatEngine::System {
                program,
                args: self.args.clone(),
                timeout_ms: self.timeout_ms,
            },
            priority: 100,
        };
        Ok(ctx.register_format_provider(provider))
    }
}

fn split_path_env() -> Vec<PathBuf> {
    std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default()
}

fn executable_path(path: &Path) -> Option<PathBuf> {
    let check = |candidate: &Path| -> bool {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            candidate.is_file()
                && std::fs::metadata(candidate)
                    .map(|meta| meta.permissions().mode() & 0o111 != 0)
                    .unwrap_or(false)
        }
        #[cfg(not(unix))]
        {
            candidate.is_file()
        }
    };
    if check(path) {
        return Some(path.to_path_buf());
    }
    #[cfg(windows)]
    if path.extension().is_none() {
        let exe = path.with_extension("exe");
        if check(&exe) {
            return Some(exe);
        }
    }
    None
}

fn resolve_program(program: &str) -> Option<PathBuf> {
    let candidate = Path::new(program);
    if candidate.is_absolute() || candidate.components().count() > 1 {
        return executable_path(candidate);
    }
    for dir in split_path_env() {
        if let Some(path) = executable_path(&dir.join(program)) {
            return Some(path);
        }
    }
    None
}

/// Manifest commands may name a path relative to the manifest's own directory;
/// otherwise a bare name falls back to PATH.
fn resolve_manifest_program(manifest_dir: &Path, command: &str) -> Option<PathBuf> {
    let trimmed = command.trim();
    if trimmed.is_empty() {
        return None;
    }
    let candidate = Path::new(trimmed);
    if candidate.is_absolute() {
        return executable_path(candidate);
    }
    if let Some(path) = executable_path(&manifest_dir.join(candidate)) {
        return Some(path);
    }
    if candidate.components().count() > 1 {
        return None;
    }
    resolve_program(trimmed)
}

fn plugin_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Ok(exe) = std::env::current_exe()
        && let Some(parent) = exe.parent()
    {
        dirs.push(parent.join("plugins"));
    }
    if let Some(config) = crate::settings::config_dir() {
        dirs.push(config.join("plugins"));
    }
    let mut seen = BTreeSet::new();
    dirs.retain(|dir| seen.insert(dir.clone()));
    dirs
}

fn load_manifest_plugins(dirs: &[PathBuf]) -> (Vec<Box<dyn Plugin>>, Vec<String>) {
    let mut plugins = Vec::new();
    let mut diagnostics = Vec::new();
    let mut seen_ids = BTreeSet::new();
    for dir in dirs {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        let mut files: Vec<PathBuf> = entries
            .flatten()
            .map(|entry| entry.path())
            .filter(|path| {
                path.extension()
                    .and_then(|ext| ext.to_str())
                    .is_some_and(|ext| ext.eq_ignore_ascii_case("toml"))
            })
            .collect();
        files.sort();
        for path in files {
            let source = match std::fs::read_to_string(&path) {
                Ok(text) => text,
                Err(error) => {
                    diagnostics.push(format!("插件清单 {} 无法读取: {error}", path.display()));
                    continue;
                }
            };
            let manifest: ManifestFile = match toml::from_str(&source) {
                Ok(manifest) => manifest,
                Err(error) => {
                    diagnostics.push(format!("插件清单 {} 解析失败: {error}", path.display()));
                    continue;
                }
            };
            let version = manifest.api_version.unwrap_or(PLUGIN_API_VERSION);
            if version != PLUGIN_API_VERSION {
                diagnostics.push(format!(
                    "插件 {} 的 api_version={} 不受支持（当前 {}）",
                    manifest.id, version, PLUGIN_API_VERSION
                ));
                continue;
            }
            let id = manifest.id.trim();
            if id.is_empty()
                || !id
                    .chars()
                    .all(|ch| ch.is_ascii_alphanumeric() || ch == '-' || ch == '_')
            {
                diagnostics.push(format!(
                    "插件清单 {} 的 id 非法: {:?}",
                    path.display(),
                    manifest.id
                ));
                continue;
            }
            if !seen_ids.insert(id.to_string()) {
                diagnostics.push(format!("插件 id 重复，已忽略 {}", id));
                continue;
            }
            let extensions: Vec<String> = manifest
                .extensions
                .iter()
                .map(|ext| ext.trim().trim_start_matches('.').to_ascii_lowercase())
                .filter(|ext| !ext.is_empty())
                .collect();
            let file_names: Vec<String> = manifest
                .file_names
                .iter()
                .map(|name| name.trim().to_string())
                .filter(|name| !name.is_empty())
                .collect();
            if extensions.is_empty() && file_names.is_empty() {
                diagnostics.push(format!("插件 {} 未声明 extensions 或 file_names", id));
                continue;
            }
            let timeout_ms = manifest.timeout_ms.unwrap_or(5000).clamp(100, 60_000);
            let name = manifest.name.unwrap_or_else(|| id.to_string());
            let description = manifest
                .description
                .unwrap_or_else(|| "外部格式化插件".to_string());
            let plugin_id = format!("plugin.{id}");
            let descriptor = descriptor(
                &plugin_id,
                &name,
                PluginKind::External,
                &["core.fs"],
                &["format"],
                &description,
            );
            let manifest_dir = path
                .parent()
                .map(Path::to_path_buf)
                .unwrap_or_else(|| PathBuf::from("."));
            plugins.push(Box::new(ManifestPlugin {
                descriptor,
                id: id.to_string(),
                extensions,
                file_names,
                manifest_dir,
                command: manifest.command,
                args: manifest.args,
                timeout_ms,
            }) as Box<dyn Plugin>);
        }
    }
    (plugins, diagnostics)
}

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
struct PluginConfigFile {
    #[serde(default)]
    plugins: BTreeMap<String, bool>,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    formatter_paths: BTreeMap<String, String>,
}

#[derive(Debug, Default, Clone)]
pub struct PluginConfig {
    pub overrides: BTreeMap<String, bool>,
    pub formatter_paths: BTreeMap<String, String>,
}

/// Per-plugin settings from `<config>/plugins.toml`:
/// ```toml
/// [plugins]
/// format-prettier = false
///
/// [formatter_paths]
/// biome = "/opt/homebrew/bin/biome"
/// ```
pub fn load_plugin_config() -> (PluginConfig, Vec<String>) {
    let Some(dir) = crate::settings::config_dir() else {
        return (PluginConfig::default(), Vec::new());
    };
    let path = dir.join("plugins.toml");
    if !path.exists() {
        return (PluginConfig::default(), Vec::new());
    }
    match std::fs::read_to_string(&path) {
        Ok(text) => match toml::from_str::<PluginConfigFile>(&text) {
            Ok(file) => {
                let mut diagnostics = Vec::new();
                let mut formatter_paths = BTreeMap::new();
                for (command, raw_path) in file.formatter_paths {
                    if !is_supported_system_tool(&command) {
                        diagnostics.push(format!("未知的格式化器路径配置: {command}"));
                        continue;
                    }
                    let trimmed = raw_path.trim();
                    if trimmed.is_empty() {
                        continue;
                    }
                    formatter_paths.insert(command, trimmed.to_string());
                }
                (
                    PluginConfig {
                        overrides: file.plugins,
                        formatter_paths,
                    },
                    diagnostics,
                )
            }
            Err(error) => (
                PluginConfig::default(),
                vec![format!("插件配置 {} 解析失败: {error}", path.display())],
            ),
        },
        Err(error) => (
            PluginConfig::default(),
            vec![format!("插件配置 {} 无法读取: {error}", path.display())],
        ),
    }
}

fn plugin_config_revision_in(dir: &Path) -> String {
    use sha2::{Digest, Sha256};
    let bytes = std::fs::read(dir.join("plugins.toml")).unwrap_or_default();
    let digest = Sha256::digest(&bytes);
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

pub fn plugin_config_revision() -> String {
    let Some(dir) = crate::settings::config_dir() else {
        return String::new();
    };
    plugin_config_revision_in(&dir)
}

fn lock_plugin_config_dir(dir: &Path) -> Result<std::fs::File, String> {
    std::fs::create_dir_all(dir)
        .map_err(|error| format!("无法创建配置目录 {}：{error}", dir.display()))?;
    let path = dir.join("plugins.lock");
    let file = fsutil::open_lock(&path)
        .map_err(|error| format!("无法打开插件配置锁 {}：{error}", path.display()))?;
    fsutil::acquire_lock(&file, LockMode::Blocking)
        .map_err(|error| format!("无法锁定插件配置 {}：{error}", path.display()))?;
    Ok(file)
}

/// A validated `plugins.toml` update whose new contents are already written to
/// the lock-protected temp file but are not visible yet.
///
/// The config file lock stays held until [`commit`](Self::commit) (or drop),
/// so a concurrent instance cannot save between the revision check and the
/// settings save that calls commit.
pub struct PreparedPluginConfigUpdate {
    lock: Option<std::fs::File>,
    temp: PathBuf,
    path: PathBuf,
    committed: bool,
}

impl PreparedPluginConfigUpdate {
    pub fn commit(mut self) -> Result<(), String> {
        fsutil::publish_temp_file(&self.temp, &self.path).map_err(|error| error.to_message())?;
        self.committed = true;
        drop(self.lock.take());
        Ok(())
    }
}

impl Drop for PreparedPluginConfigUpdate {
    fn drop(&mut self) {
        if !self.committed {
            let _ = std::fs::remove_file(&self.temp);
        }
    }
}

/// Validate the revision and stage the shared `plugins.toml` update under a
/// file lock without making it visible. `expected_revision` is the revision
/// rendered into the settings form; if another instance saved in the meantime
/// the prepare is rejected so changes are not clobbered.
pub fn prepare_plugin_config_update(
    expected_revision: Option<&str>,
    update: impl FnOnce(&mut PluginConfig) -> Result<(), String>,
) -> Result<PreparedPluginConfigUpdate, String> {
    let Some(dir) = crate::settings::config_dir() else {
        return Err("配置目录不可用".to_string());
    };
    let lock = lock_plugin_config_dir(&dir)?;
    if let Some(expected) = expected_revision
        && expected != plugin_config_revision_in(&dir)
    {
        return Err("插件配置已被其他实例修改，请刷新设置页后重试".to_string());
    }
    let (mut config, _) = load_plugin_config();
    update(&mut config)?;
    let file = PluginConfigFile {
        plugins: config.overrides,
        formatter_paths: config.formatter_paths,
    };
    let text =
        toml::to_string_pretty(&file).map_err(|error| format!("无法序列化插件配置：{error}"))?;
    let path = dir.join("plugins.toml");
    let temp = fsutil::atomic_temp_path(&path);
    fsutil::write_file(&temp, text.as_bytes(), WriteMode::Default)
        .map_err(|error| format!("无法写入 {}：{error}", temp.display()))?;
    Ok(PreparedPluginConfigUpdate {
        lock: Some(lock),
        temp,
        path,
        committed: false,
    })
}

/// Update the shared `plugins.toml` under a file lock. Kept as the
/// prepare-and-commit shortcut for callers that do not need to stage other
/// files in the same transaction.
pub fn update_plugin_config(
    expected_revision: Option<&str>,
    update: impl FnOnce(&mut PluginConfig) -> Result<(), String>,
) -> Result<(), String> {
    prepare_plugin_config_update(expected_revision, update)?.commit()
}

fn compose(
    plugins: Vec<Box<dyn Plugin>>,
    plugin_dirs: Vec<PathBuf>,
    missing_system_tools: Vec<String>,
    initial_diagnostics: Vec<String>,
    overrides: &BTreeMap<String, bool>,
) -> PluginHost {
    let mut ctx = Context::with_core();
    ctx.diagnostics.extend(initial_diagnostics);
    let mut records = Vec::new();
    for plugin in plugins {
        let descriptor = plugin.descriptor();
        let override_value = overrides.get(&descriptor.id).copied();
        if descriptor.kind == PluginKind::Core {
            if override_value == Some(false) {
                ctx.diagnose(format!("核心插件 {} 不可关闭，已忽略配置", descriptor.id));
            }
        } else if override_value == Some(false) {
            records.push(PluginRecord {
                descriptor,
                status: PluginStatus::Disabled,
                active: false,
                reason: Some("插件配置中已关闭".to_string()),
                provider_ids: Vec::new(),
                effective_path: None,
            });
            continue;
        }
        let missing: Vec<String> = descriptor
            .requires
            .iter()
            .filter(|capability| !ctx.has_capability(capability))
            .cloned()
            .collect();
        if !missing.is_empty() {
            records.push(PluginRecord {
                descriptor,
                status: PluginStatus::Blocked,
                active: false,
                reason: Some(format!("缺少依赖: {}", missing.join(", "))),
                provider_ids: Vec::new(),
                effective_path: None,
            });
            continue;
        }
        if let Err(error) = plugin.check(&ctx) {
            records.push(PluginRecord {
                descriptor,
                status: PluginStatus::Unavailable,
                active: false,
                reason: Some(error),
                provider_ids: Vec::new(),
                effective_path: None,
            });
            continue;
        }
        let snapshot = ctx.clone();
        let before: Vec<String> = ctx
            .format_providers
            .iter()
            .map(|provider| provider.id.clone())
            .collect();
        match plugin.activate(&mut ctx) {
            Ok(_) => {
                let provider_ids: Vec<String> = ctx
                    .format_providers
                    .iter()
                    .filter(|provider| !before.contains(&provider.id))
                    .map(|provider| provider.id.clone())
                    .collect();
                records.push(PluginRecord {
                    descriptor,
                    status: PluginStatus::Active,
                    active: true,
                    reason: None,
                    provider_ids,
                    effective_path: plugin.effective_path(),
                });
            }
            Err(error) => {
                // Failed activation must leave no partial registrations behind.
                ctx = snapshot;
                records.push(PluginRecord {
                    descriptor,
                    status: PluginStatus::Failed,
                    active: false,
                    reason: Some(error),
                    provider_ids: Vec::new(),
                    effective_path: None,
                });
            }
        }
    }
    PluginHost {
        records,
        providers: ctx.format_providers,
        previews: ctx.previews,
        actions: ctx.actions,
        islands: ctx.islands,
        assets: ctx.assets,
        services: ctx.services,
        capabilities: ctx.capabilities,
        diagnostics: ctx.diagnostics,
        plugin_dirs,
        missing_system_tools,
        format_gate: Arc::new(FormatGate::new(FormatLimits::default())),
    }
}

impl PluginHost {
    /// Apply the effective formatter limits. The host is built once per
    /// process, so the gate (semaphore + output cap) is fixed for that run.
    pub fn with_format_limits(mut self, limits: FormatLimits) -> Self {
        self.format_gate = Arc::new(FormatGate::new(limits));
        self
    }

    /// Built-in composition used by unit tests and library callers; includes
    /// Prettier, never probes the host machine or reads plugin directories.
    pub fn builtins() -> Self {
        let plugins = crate::plugins::builtin_plugins();
        compose(
            plugins,
            Vec::new(),
            Vec::new(),
            Vec::new(),
            &BTreeMap::new(),
        )
    }

    /// Full startup composition for the binary: built-ins + optional system
    /// tools in PATH + external manifests from `plugins/` directories.
    pub fn load() -> Self {
        let mut plugins = crate::plugins::builtin_plugins();
        let mut missing_system_tools = Vec::new();
        let (plugin_config, config_diagnostics) = load_plugin_config();
        let mut grouped: Vec<(&'static str, Vec<&'static SystemToolSpec>)> = Vec::new();
        for spec in SYSTEM_TOOLS {
            if let Some(group) = grouped
                .iter_mut()
                .find(|(command, _)| *command == spec.command)
            {
                group.1.push(spec);
            } else {
                grouped.push((spec.command, vec![spec]));
            }
        }
        for (command, specs) in grouped {
            let description = specs
                .iter()
                .map(|spec| spec.description)
                .filter(|text| !text.is_empty())
                .collect::<Vec<_>>()
                .join("；");
            // 1) explicit path from settings, 2) PATH lookup, 3) built-in fallback
            let configured_program = plugin_config.formatter_paths.get(command).and_then(|raw| {
                let path = Path::new(raw.trim());
                if path.is_absolute() {
                    executable_path(path)
                } else {
                    None
                }
            });
            let program = configured_program.or_else(|| resolve_program(command));
            if program.is_none() && !missing_system_tools.iter().any(|tool| tool == command) {
                missing_system_tools.push(command.to_string());
            }
            let providers = specs
                .into_iter()
                .map(|spec| SystemToolProvider {
                    id: spec.tool,
                    label: spec.label,
                    extensions: spec.extensions.iter().map(|ext| ext.to_string()).collect(),
                    args: spec.args.iter().map(|arg| arg.to_string()).collect(),
                })
                .collect();
            plugins.push(Box::new(SystemToolPlugin {
                command,
                description,
                providers,
                program,
            }) as Box<dyn Plugin>);
        }
        let dirs = plugin_dirs();
        let (manifest_plugins, mut diagnostics) = load_manifest_plugins(&dirs);
        diagnostics.extend(config_diagnostics);
        plugins.extend(manifest_plugins);
        compose(
            plugins,
            dirs,
            missing_system_tools,
            diagnostics,
            &plugin_config.overrides,
        )
    }
}

pub async fn execute_format_provider(
    host: &PluginHost,
    provider: &FormatProvider,
    content: &str,
    filename: &str,
) -> Result<String, String> {
    let FormatEngine::System {
        program,
        args,
        timeout_ms,
    } = &provider.engine
    else {
        return Err("该格式化器在浏览器端 Worker 运行".to_string());
    };
    let gate = &host.format_gate;
    let _permit = gate
        .slots
        .try_acquire()
        .map_err(|_| "格式化任务繁忙，请稍后重试".to_string())?;
    let safe_name = Path::new(filename)
        .file_name()
        .and_then(|value| value.to_str())
        .filter(|value| !value.is_empty())
        .unwrap_or("source.txt");
    let resolved_args: Vec<String> = args
        .iter()
        .map(|arg| arg.replace("{filename}", safe_name))
        .collect();
    let temp = tempfile::tempdir().map_err(|error| format!("无法创建临时目录：{error}"))?;
    let mut command = Command::new(program);
    command
        .args(&resolved_args)
        .current_dir(temp.path())
        .env_clear()
        .stdin(std::process::Stdio::piped())
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped())
        .kill_on_drop(true);
    if let Some(path) = std::env::var_os("PATH") {
        command.env("PATH", path);
    }
    if let Some(home) = std::env::var_os("HOME") {
        command.env("HOME", home);
    }
    #[cfg(windows)]
    if let Some(root) = std::env::var_os("SystemRoot") {
        command.env("SystemRoot", root);
    }
    let mut child = command
        .spawn()
        .map_err(|error| format!("无法启动 {}：{error}", program.display()))?;
    let stdin = child.stdin.take();
    let input = content.as_bytes().to_vec();
    let result = tokio::time::timeout(Duration::from_millis(*timeout_ms), async move {
        if let Some(mut stdin) = stdin {
            stdin
                .write_all(&input)
                .await
                .map_err(|error| format!("无法写入格式化器输入：{error}"))?;
            drop(stdin);
        }
        child
            .wait_with_output()
            .await
            .map_err(|error| format!("等待格式化器失败：{error}"))
    })
    .await
    .map_err(|_| format!("格式化超时（{timeout_ms} ms）"))??;
    if !result.status.success() {
        let stderr = String::from_utf8_lossy(&result.stderr);
        let detail: String = stderr.trim().chars().take(300).collect();
        return Err(if detail.is_empty() {
            format!("格式化器退出码 {}", result.status.code().unwrap_or(-1))
        } else {
            format!("格式化失败：{detail}")
        });
    }
    if result.stdout.len() > gate.output_limit {
        return Err(format!(
            "格式化输出超过上限（{}）",
            crate::limits::size_label(gate.output_limit as u64)
        ));
    }
    String::from_utf8(result.stdout).map_err(|_| "格式化输出不是 UTF-8".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builtin_prettier_covers_supported_extensions() {
        let host = PluginHost::builtins();
        for (ext, parser) in [
            ("json", "json"),
            ("json5", "json5"),
            ("jsonc", "jsonc"),
            ("js", "babel"),
            ("jsx", "babel"),
            ("mjs", "babel"),
            ("ts", "typescript"),
            ("tsx", "typescript"),
            ("css", "css"),
            ("scss", "scss"),
            ("less", "less"),
            ("html", "html"),
            ("htm", "html"),
            ("xhtml", "html"),
            ("vue", "vue"),
            ("svelte", "svelte"),
            ("md", "markdown"),
            ("mdx", "mdx"),
            ("yaml", "yaml"),
            ("graphql", "graphql"),
            ("xml", "xml"),
            ("ini", "ini"),
            ("properties", "dot-properties"),
        ] {
            let path = Path::new("fixture").with_extension(ext);
            let provider = host.format_provider_for(&path).expect(ext);
            assert_eq!(provider.engine.prettier_parser(), Some(parser), "{ext}");
        }
        assert_eq!(
            host.format_provider_for(Path::new(".env"))
                .and_then(|provider| provider.engine.prettier_parser()),
            Some("dot-properties")
        );
        let core = host.format_provider_for(Path::new("fixture.json")).unwrap();
        assert_eq!(core.plugin_id, "format-prettier");
        assert_eq!(core.engine.prettier_worker(), Some("core"));
        let java = host.format_provider_for(Path::new("Sample.java")).unwrap();
        assert_eq!(java.plugin_id, "format-prettier-java");
        assert_eq!(java.engine.prettier_parser(), Some("java"));
        assert_eq!(java.engine.prettier_worker(), Some("java"));
        assert!(host.format_provider_for(Path::new("fixture.rs")).is_none());
    }

    #[test]
    fn path_probe_providers_outrank_builtin_prettier_with_safe_fallback() {
        let mut host = PluginHost::builtins();
        assert_eq!(
            host.format_provider_for(Path::new("data.json"))
                .map(|provider| provider.plugin_id.as_str()),
            Some("format-prettier")
        );
        host.providers.push(FormatProvider {
            id: "system-biome-json".to_string(),
            plugin_id: "format-system-biome-json".to_string(),
            label: "JSON · Biome".to_string(),
            extensions: vec!["json".to_string()],
            file_names: Vec::new(),
            engine: FormatEngine::System {
                program: PathBuf::from("/bin/true"),
                args: Vec::new(),
                timeout_ms: 5000,
            },
            priority: 300,
        });
        assert_eq!(
            host.format_provider_for(Path::new("data.json"))
                .map(|provider| provider.id.as_str()),
            Some("system-biome-json")
        );
        assert_eq!(
            host.format_provider_for_mode(Path::new("data.json"), false)
                .map(|provider| provider.plugin_id.as_str()),
            Some("format-prettier")
        );
        let chain: Vec<&str> = host
            .format_providers_for_mode(Path::new("data.json"), true)
            .into_iter()
            .map(|provider| provider.id.as_str())
            .collect();
        assert_eq!(chain, vec!["system-biome-json", "prettier-json"]);
        let safe_chain: Vec<&str> = host
            .format_providers_for_mode(Path::new("data.json"), false)
            .into_iter()
            .map(|provider| provider.id.as_str())
            .collect();
        assert_eq!(safe_chain, vec!["prettier-json"]);
    }

    #[test]
    fn system_tool_probe_order_prefers_fast_implementations() {
        let names: Vec<&str> = SYSTEM_TOOLS.iter().map(|spec| spec.tool).collect();
        let position = |name: &str| {
            names
                .iter()
                .position(|candidate| *candidate == name)
                .unwrap_or_else(|| panic!("missing system tool {name}"))
        };
        assert!(position("biome") < position("biome-json"));
        for removed in ["black", "google-java-format", "taplo", "ktfmt"] {
            assert!(!names.contains(&removed), "{removed} should not be probed");
        }
        let biome = SYSTEM_TOOLS
            .iter()
            .find(|spec| spec.tool == "biome")
            .unwrap();
        assert!(biome.extensions.contains(&"js"));
        assert!(biome.extensions.contains(&"md"));
        assert!(biome.extensions.contains(&"yaml"));
        assert_eq!(biome.command, "biome");
        let biome_json = SYSTEM_TOOLS
            .iter()
            .find(|spec| spec.tool == "biome-json")
            .unwrap();
        assert_eq!(biome_json.command, "biome");
        assert!(biome_json.args.contains(&"--expand=always"));
        let clang = SYSTEM_TOOLS
            .iter()
            .find(|spec| spec.tool == "clang-format")
            .unwrap();
        assert!(clang.extensions.contains(&"java"));
    }

    #[test]
    fn prettier_java_provider_is_an_independent_plugin() {
        let mut overrides = BTreeMap::new();
        overrides.insert("format-prettier-java".to_string(), false);
        let disabled_java = compose(
            crate::plugins::builtin_plugins(),
            Vec::new(),
            Vec::new(),
            Vec::new(),
            &overrides,
        );
        assert!(
            disabled_java
                .format_provider_for(Path::new("Sample.java"))
                .is_none()
        );
        assert_eq!(
            disabled_java
                .format_provider_for(Path::new("data.json"))
                .map(|provider| provider.plugin_id.as_str()),
            Some("format-prettier")
        );

        overrides.clear();
        overrides.insert("format-prettier".to_string(), false);
        let disabled_core = compose(
            crate::plugins::builtin_plugins(),
            Vec::new(),
            Vec::new(),
            Vec::new(),
            &overrides,
        );
        assert!(
            disabled_core
                .format_provider_for(Path::new("data.json"))
                .is_none()
        );
        assert_eq!(
            disabled_core
                .format_provider_for(Path::new("Sample.java"))
                .map(|provider| provider.plugin_id.as_str()),
            Some("format-prettier-java")
        );
    }

    #[test]
    fn builtin_plugins_publish_typed_ports() {
        let host = PluginHost::builtins();
        for kind in [
            PreviewKind::Archive,
            PreviewKind::Html,
            PreviewKind::Markdown,
            PreviewKind::Media,
            PreviewKind::Source,
        ] {
            assert!(host.preview(kind), "{kind:?}");
        }
        for action in [ActionKind::HtmlSource, ActionKind::Export] {
            assert!(host.action(action), "{action:?}");
        }
        for island in [
            IslandKind::Media,
            IslandKind::Toc,
            IslandKind::Code,
            IslandKind::LineTarget,
            IslandKind::Source,
            IslandKind::Minimap,
            IslandKind::Export,
        ] {
            assert!(host.island(island), "{island:?}");
        }
        assert!(host.service(ServiceKind::ContentSearch));
        assert!(host.highlight_enabled());
        assert!(
            !host
                .records
                .iter()
                .any(|record| record.descriptor.id == "ext-directory")
        );

        let mut overrides = BTreeMap::new();
        overrides.insert("ext-export".to_string(), false);
        overrides.insert("ext-html".to_string(), false);
        let disabled = compose(
            crate::plugins::builtin_plugins(),
            Vec::new(),
            Vec::new(),
            Vec::new(),
            &overrides,
        );
        assert!(!disabled.action(ActionKind::Export));
        assert!(!disabled.island(IslandKind::Export));
        assert!(!disabled.preview(PreviewKind::Html));
        assert!(disabled.preview(PreviewKind::Markdown));
    }

    #[test]
    fn manifest_relative_command_resolves_against_manifest_dir() {
        let dir = tempfile::tempdir().unwrap();
        let bin_dir = dir.path().join("bin");
        std::fs::create_dir_all(&bin_dir).unwrap();
        let bin = bin_dir.join("local-fmt");
        std::fs::write(&bin, "#!/bin/sh\ncat\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(
            resolve_manifest_program(dir.path(), "bin/local-fmt"),
            Some(bin.clone())
        );
        #[cfg(windows)]
        {
            let exe = bin_dir.join("win-fmt.exe");
            std::fs::write(&exe, "").unwrap();
            assert_eq!(
                resolve_manifest_program(dir.path(), "bin/win-fmt"),
                Some(exe)
            );
        }
        assert_eq!(resolve_manifest_program(dir.path(), "bin/missing"), None);
    }

    #[test]
    fn failed_activation_rolls_back_and_effect_reverts() {
        struct Failing;
        impl Plugin for Failing {
            fn descriptor(&self) -> PluginDescriptor {
                descriptor(
                    "failing",
                    "Failing",
                    PluginKind::External,
                    &[],
                    &["format"],
                    "test",
                )
            }
            fn activate(&self, ctx: &mut Context) -> Result<Effect, String> {
                let _ = ctx.register_format_provider(FormatProvider {
                    id: "partial".to_string(),
                    plugin_id: "failing".to_string(),
                    label: "partial".to_string(),
                    extensions: vec!["x".to_string()],
                    file_names: Vec::new(),
                    engine: FormatEngine::Prettier {
                        parser: "x".to_string(),
                        worker: "core",
                    },
                    priority: 200,
                });
                Err("boom".to_string())
            }
        }
        let host = compose(
            vec![Box::new(Failing)],
            Vec::new(),
            Vec::new(),
            Vec::new(),
            &BTreeMap::new(),
        );
        assert!(host.providers.is_empty());
        assert!(!host.records[0].active);
        assert_eq!(host.records[0].reason.as_deref(), Some("boom"));
        assert_eq!(host.records[0].status, PluginStatus::Failed);

        let mut ctx = Context::default();
        let effect = ctx.register_format_provider(FormatProvider {
            id: "demo".to_string(),
            plugin_id: "demo-plugin".to_string(),
            label: "demo".to_string(),
            extensions: vec!["demo".to_string()],
            file_names: Vec::new(),
            engine: FormatEngine::Prettier {
                parser: "json".to_string(),
                worker: "core",
            },
            priority: 200,
        });
        assert!(ctx.has_capability("format"));
        ctx.revert(effect);
        assert!(ctx.format_providers.is_empty());
        assert!(!ctx.has_capability("format"));
    }

    #[test]
    fn disabled_plugins_and_unavailable_checks_are_reported() {
        struct NeedsCheck {
            ok: bool,
        }
        impl Plugin for NeedsCheck {
            fn descriptor(&self) -> PluginDescriptor {
                descriptor("checked", "Checked", PluginKind::External, &[], &[], "test")
            }
            fn check(&self, _ctx: &Context) -> Result<(), String> {
                if self.ok {
                    Ok(())
                } else {
                    Err("probe failed".to_string())
                }
            }
            fn activate(&self, _ctx: &mut Context) -> Result<Effect, String> {
                if self.ok {
                    Ok(Effect::empty())
                } else {
                    panic!("must not activate when check fails");
                }
            }
        }
        let mut overrides = BTreeMap::new();
        overrides.insert("disabled".to_string(), false);
        let host = compose(
            vec![
                Box::new(crate::plugins::BuiltinPlugin::new(
                    descriptor(
                        "disabled",
                        "Disabled",
                        PluginKind::Builtin,
                        &[],
                        &[],
                        "test",
                    ),
                    Vec::new(),
                )),
                Box::new(NeedsCheck { ok: false }),
                Box::new(NeedsCheck { ok: true }),
            ],
            Vec::new(),
            Vec::new(),
            Vec::new(),
            &overrides,
        );
        assert_eq!(host.records[0].status, PluginStatus::Disabled);
        assert!(!host.records[0].active);
        assert_eq!(host.records[1].status, PluginStatus::Unavailable);
        assert_eq!(host.records[1].reason.as_deref(), Some("probe failed"));
        // `checked` id duplicates: second one is still active only if check passes.
        assert_eq!(host.records[2].status, PluginStatus::Active);
    }
    #[test]
    fn unmet_dependency_is_inactive_not_fatal() {
        struct NeedsMissing;
        impl Plugin for NeedsMissing {
            fn descriptor(&self) -> PluginDescriptor {
                descriptor(
                    "needs-missing",
                    "NeedsMissing",
                    PluginKind::Builtin,
                    &["no.such.service"],
                    &[],
                    "test",
                )
            }
            fn activate(&self, _ctx: &mut Context) -> Result<Effect, String> {
                panic!("should not activate");
            }
        }
        let host = compose(
            vec![Box::new(NeedsMissing)],
            Vec::new(),
            Vec::new(),
            Vec::new(),
            &BTreeMap::new(),
        );
        assert!(!host.records[0].active);
        assert!(
            host.records[0]
                .reason
                .as_deref()
                .unwrap_or_default()
                .contains("no.such.service")
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn configured_format_limits_govern_output_and_concurrency() {
        let provider = FormatProvider {
            id: "test-cat".to_string(),
            plugin_id: "test".to_string(),
            label: "cat".to_string(),
            extensions: vec!["txt".to_string()],
            file_names: Vec::new(),
            engine: FormatEngine::System {
                program: PathBuf::from("/bin/cat"),
                args: Vec::new(),
                timeout_ms: 5000,
            },
            priority: 1,
        };
        let host = PluginHost::builtins().with_format_limits(FormatLimits {
            max_output_bytes: 4,
            max_concurrency: 1,
            ..Default::default()
        });
        let error = execute_format_provider(&host, &provider, "hello", "a.txt")
            .await
            .unwrap_err();
        assert!(error.contains("格式化输出超过上限"), "{error}");
        assert_eq!(
            execute_format_provider(&host, &provider, "hi", "a.txt")
                .await
                .unwrap(),
            "hi"
        );
        let _held = host.format_gate.slots.try_acquire().unwrap();
        let busy = execute_format_provider(&host, &provider, "hi", "a.txt")
            .await
            .unwrap_err();
        assert!(
            busy.contains("格式化繁忙") || busy.contains("繁忙"),
            "{busy}"
        );
    }
}

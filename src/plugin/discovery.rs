use super::*;

pub(super) struct SystemToolSpec {
    pub(super) tool: &'static str,
    pub(super) command: &'static str,
    pub(super) label: &'static str,
    pub(super) description: &'static str,
    pub(super) extensions: &'static [&'static str],
    pub(super) args: &'static [&'static str],
}

/// Allowlist of optional system formatters. They are only enabled when the
/// executable is present in PATH; nothing is bundled or downloaded. Order is
/// the fallback order within this layer, fastest/most preferred first.
pub(super) const SYSTEM_TOOLS: &[SystemToolSpec] = &[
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
        args: &["--emit", "stdout", "--edition", "2024"],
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

/// Tool-specific environment overrides for the sandboxed formatter process.
/// `env_clear()` removes inherited proxies/credentials; these only add what is
/// needed to keep the tool offline.
pub(super) fn tool_env(tool: &str) -> &'static [(&'static str, &'static str)] {
    match tool {
        "tombi" => &[("TOMBI_OFFLINE", "true")],
        _ => &[],
    }
}

/// Fallback argument sets tried in order after the primary args. rustfmt's
/// `--edition` must match the source's language version: 2024 covers current
/// Cargo projects and older projects fall back to 2021 when parsing fails.
pub(super) fn tool_fallback_args(tool: &str) -> &'static [&'static [&'static str]] {
    match tool {
        "rustfmt" => &[&["--emit", "stdout", "--edition", "2021"]],
        _ => &[],
    }
}

pub fn is_supported_system_tool(command: &str) -> bool {
    SYSTEM_TOOLS.iter().any(|spec| spec.command == command)
}

pub(super) struct SystemToolProvider {
    pub(super) id: &'static str,
    pub(super) label: &'static str,
    pub(super) extensions: Vec<String>,
    pub(super) args: Vec<String>,
    pub(super) fallback_args: Vec<Vec<String>>,
    pub(super) env: Vec<(String, String)>,
}

/// One configurable plugin per external binary. The same executable can back
/// multiple providers (Biome covers web/docs/config and a JSON expansion mode).
pub(super) struct SystemToolPlugin {
    pub(super) command: &'static str,
    pub(super) description: String,
    pub(super) providers: Vec<SystemToolProvider>,
    pub(super) program: Option<PathBuf>,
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
                    fallback_args: provider.fallback_args.clone(),
                    env: provider.env.clone(),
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
pub(super) struct ManifestFile {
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

pub(super) struct ManifestPlugin {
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
                fallback_args: Vec::new(),
                env: Vec::new(),
                timeout_ms: self.timeout_ms,
            },
            priority: 100,
        };
        Ok(ctx.register_format_provider(provider))
    }
}

pub(super) fn split_path_env() -> Vec<PathBuf> {
    std::env::var_os("PATH")
        .map(|value| std::env::split_paths(&value).collect())
        .unwrap_or_default()
}

pub(super) fn executable_path(path: &Path) -> Option<PathBuf> {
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

pub(super) fn resolve_program(program: &str) -> Option<PathBuf> {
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
pub(super) fn resolve_manifest_program(manifest_dir: &Path, command: &str) -> Option<PathBuf> {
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

pub(super) fn plugin_dirs() -> Vec<PathBuf> {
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

pub(super) fn load_manifest_plugins(dirs: &[PathBuf]) -> (Vec<Box<dyn Plugin>>, Vec<String>) {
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

use super::*;

#[derive(Debug, Default, Clone, Serialize, Deserialize)]
pub(super) struct PluginConfigFile {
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

pub(super) fn plugin_config_revision_in(dir: &Path) -> String {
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

pub(super) fn lock_plugin_config_dir(dir: &Path) -> Result<std::fs::File, String> {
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

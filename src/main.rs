use std::sync::Arc;
use std::time::{Duration, Instant};

use clap::Parser;
use mirador::fsutil::{self, LockMode};
use mirador::{cli, instance, instances_cli, server, settings, trust};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut cli = cli::Cli::parse();
    let mut run_from: Option<String> = None;
    let mut is_run = false;
    if let Some(command) = cli.command.clone() {
        match &command {
            cli::Commands::Run { name, from } => {
                cli.profile = Some(name.clone());
                run_from = from.clone();
                is_run = true;
                cli.command = None;
            }
            cli::Commands::SettingsLink { name, global } => {
                settings_link_cli(name, *global)?;
                return Ok(());
            }
            cli::Commands::SettingsServeGlobal { ready_file } => {
                settings_serve_global_cli(ready_file.clone()).await?;
                return Ok(());
            }
            cli::Commands::SettingsServe { code, ready_file } => {
                let base = settings::prepare_config_dir()
                    .ok_or_else(|| anyhow::anyhow!("配置目录不可用"))?;
                let result = match instance::read_runtime_record(&base, code) {
                    Some(record) => {
                        server::run_settings_process(base, record, ready_file.clone()).await
                    }
                    None => Err(anyhow::anyhow!("找不到运行中的实例 {code}")),
                };
                if let Err(error) = result {
                    let _ = std::fs::write(ready_file, format!("ERROR:{error}"));
                    return Err(error);
                }
                return Ok(());
            }
            cli::Commands::Instances { json } => {
                print_instances_cli(*json)?;
                return Ok(());
            }
        }
    }
    let raw_args: Vec<String> = std::env::args().collect();
    let explicit = settings::explicit_flags(&raw_args);
    let base_dir =
        settings::prepare_config_dir().ok_or_else(|| anyhow::anyhow!("配置目录不可用"))?;
    let location = match cli.profile.as_deref() {
        Some(profile) => {
            let location = instance::location_for_profile(&base_dir, profile)?;
            if let Some(from) = run_from.as_deref() {
                if location.config_dir.exists() {
                    anyhow::bail!(
                        "运行单元已存在：{}，不能从其他运行单元创建新的同名运行单元",
                        location.display_name()
                    );
                }
                let source = instance::location_for_profile(&base_dir, from)?;
                let source_settings = source.settings_path();
                if !source_settings.is_file() {
                    anyhow::bail!("找不到运行单元：{from}");
                }
                let text = std::fs::read_to_string(&source_settings)?;
                let text = copy_tls_for_run_unit(&source, &location, text)?;
                if let Some(parent) = location.settings_path().parent() {
                    std::fs::create_dir_all(parent)?;
                }
                fsutil::write_atomic(
                    &location.settings_path(),
                    text.as_bytes(),
                    fsutil::WriteMode::Private,
                    fsutil::AtomicFallback::Memory,
                )?;
            }
            let stored = settings::load_stored_from(&location.settings_path());
            // Explicit CLI flags override profile values for this run; the
            // runtime record keeps their names so the settings page can mark
            // and confirm them before persisting.
            settings::apply_stored(&mut cli, &stored, &explicit);
            Some(location)
        }
        None => {
            // Ephemeral instances read no instance config files: only command
            // line flags, the current root and built-in defaults apply.
            None
        }
    };
    if is_run {
        let name = cli.profile.clone().unwrap_or_default();
        if report_running_run_unit(&base_dir, location.as_ref(), &name) {
            return Ok(());
        }
    }
    let root = cli.resolve_root()?;
    let max_preview = cli.max_preview_bytes()?;
    let export_max_bytes = cli.export_max_bytes_value()?;
    let limits = cli.limits()?;
    let tls = match cli.tls_files()? {
        None => None,
        Some((cert, key)) => Some(server::load_tls(cert, key)?),
    };
    let trust = trust::resolve(&cli, &root)?;
    let mut effective = settings::EffectiveSettings::from_cli(&cli, &root);
    if let Some(location) = location.as_ref() {
        effective.plugins = settings::load_stored_from(&location.settings_path()).plugins;
    }
    if is_run {
        let location = location
            .as_ref()
            .expect("run subcommand always selects a run-unit location");
        settings::save_stored_to(&location.settings_path(), &effective.to_stored())?;
    }

    instance::cleanup_stale_runtime(&base_dir);
    let code = instance::generate_code(&base_dir);
    let instance_lock = instance::InstanceLock::acquire_code(&base_dir, &code)?;
    let runtime_context = Arc::new(instance::RuntimeContext::new(
        base_dir.clone(),
        root.clone(),
        code,
        instance_lock.path().to_path_buf(),
        location,
    ));
    if cli.profile.is_some() && !is_run {
        let mut fields: Vec<String> = explicit.iter().map(|value| (*value).to_string()).collect();
        fields.sort();
        fields.dedup();
        runtime_context.set_cli_overrides(fields);
    }

    let outcome = server::run(
        cli.clone(),
        root.clone(),
        max_preview,
        export_max_bytes,
        limits,
        trust,
        tls,
        effective,
        runtime_context.clone(),
    )
    .await?;
    drop(instance_lock);
    if let server::RunOutcome::Restart { profile } = outcome {
        let target_profile = profile.or_else(|| runtime_context.profile_name());
        let target_profile =
            target_profile.ok_or_else(|| anyhow::anyhow!("重启缺少目标 profile"))?;
        restart_process(&target_profile)?;
    }
    Ok(())
}

fn report_running_run_unit(
    base_dir: &std::path::Path,
    location: Option<&instance::InstanceLocation>,
    name: &str,
) -> bool {
    let config_dir = location.map(|item| item.config_dir.to_string_lossy().to_string());
    if let Some(existing) = instance::list_live_instances(base_dir)
        .into_iter()
        .find(|record| record.config_dir.is_some() && record.config_dir == config_dir)
    {
        println!(
            "运行单元 {name} 已在运行：运行码 {}，主地址 {}",
            existing.code, existing.main_origin
        );
        return true;
    }
    false
}

/// Copy managed TLS files referenced by a `--from` source into the new run
/// unit's `tls/` directory and rewrite their absolute paths in the settings.
fn copy_tls_for_run_unit(
    source: &instance::InstanceLocation,
    target: &instance::InstanceLocation,
    text: String,
) -> anyhow::Result<String> {
    let Ok(mut table) = toml::from_str::<toml::Table>(&text) else {
        return Ok(text);
    };
    let source_tls = source.tls_dir();
    let target_tls = target.tls_dir();
    let mut changed = false;
    for key in ["tls_cert", "tls_key"] {
        let Some(path) = table.get(key).and_then(toml::Value::as_str) else {
            continue;
        };
        let path = std::path::Path::new(path);
        if !path.starts_with(&source_tls) {
            continue;
        }
        let Some(name) = path.file_name() else {
            continue;
        };
        std::fs::create_dir_all(&target_tls)?;
        let target_file = target_tls.join(name);
        std::fs::copy(path, &target_file)?;
        table.insert(
            key.to_string(),
            toml::Value::String(target_file.to_string_lossy().to_string()),
        );
        changed = true;
    }
    if changed {
        Ok(toml::to_string(&table)?)
    } else {
        Ok(text)
    }
}

fn settings_link_command(target: &str) -> anyhow::Result<()> {
    let base = settings::prepare_config_dir().ok_or_else(|| anyhow::anyhow!("配置目录不可用"))?;
    let record = instance::find_live_run_unit(&base, target)
        .or_else(|| instance::read_runtime_record(&base, target))
        .ok_or_else(|| {
            anyhow::anyhow!("找不到运行单元 {target} 的运行中实例；可用 mirador instances 查看")
        })?;
    let code = record.code.clone();
    drop(record);
    stop_existing_settings_process(&base, &code)?;
    let ready_file = instance::settings_ready_path(&base, &code);
    let _ = std::fs::remove_file(&ready_file);
    let exe = std::env::current_exe()
        .map_err(|error| anyhow::anyhow!("无法找到当前可执行文件: {error}"))?;
    let mut command = std::process::Command::new(exe);
    command
        .arg("__settings-serve")
        .arg(code)
        .arg("--ready-file")
        .arg(&ready_file)
        .env("MIRADOR_CONFIG_DIR", &base)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let mut child = command
        .spawn()
        .map_err(|error| anyhow::anyhow!("无法启动设置页进程: {error}"))?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Ok(text) = std::fs::read_to_string(&ready_file) {
            let _ = std::fs::remove_file(&ready_file);
            if let Some(message) = text.strip_prefix("ERROR:") {
                anyhow::bail!("无法启动设置页：{message}");
            }
            print!("{text}");
            return Ok(());
        }
        if let Ok(Some(status)) = child.try_wait() {
            anyhow::bail!("设置页进程已退出（{status}）");
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = std::fs::remove_file(&ready_file);
            anyhow::bail!("等待设置页进程启动超时");
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn print_instances_cli(json: bool) -> anyhow::Result<()> {
    let base = settings::config_dir().ok_or_else(|| anyhow::anyhow!("配置目录不可用"))?;
    let records = instance::list_live_instances(&base);
    instances_cli::print_instances(&records, json)
}

fn settings_link_cli(name: &Option<String>, global: bool) -> anyhow::Result<()> {
    if global {
        if name.is_some() {
            anyhow::bail!("settings-link --global 不接受运行单元名");
        }
        settings_link_global_command()
    } else {
        let Some(name) = name.as_deref() else {
            anyhow::bail!("请提供运行单元名，或使用 --global");
        };
        settings_link_command(name)
    }
}

async fn settings_serve_global_cli(ready_file: std::path::PathBuf) -> anyhow::Result<()> {
    let base = settings::prepare_config_dir().ok_or_else(|| anyhow::anyhow!("配置目录不可用"))?;
    if let Err(error) = server::run_global_settings_process(base, ready_file.clone()).await {
        let _ = std::fs::write(&ready_file, format!("ERROR:{error}"));
        return Err(error);
    }
    Ok(())
}

fn settings_link_global_command() -> anyhow::Result<()> {
    let base = settings::prepare_config_dir().ok_or_else(|| anyhow::anyhow!("配置目录不可用"))?;
    stop_existing_settings_process(&base, server::GLOBAL_SETTINGS_CODE)?;
    let ready_file = instance::settings_ready_path(&base, server::GLOBAL_SETTINGS_CODE);
    let _ = std::fs::remove_file(&ready_file);
    let exe = std::env::current_exe()
        .map_err(|error| anyhow::anyhow!("无法找到当前可执行文件: {error}"))?;
    let mut child = std::process::Command::new(exe)
        .arg("__settings-serve-global")
        .arg("--ready-file")
        .arg(&ready_file)
        .env("MIRADOR_CONFIG_DIR", &base)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .spawn()
        .map_err(|error| anyhow::anyhow!("无法启动全局设置页进程: {error}"))?;
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Ok(text) = std::fs::read_to_string(&ready_file) {
            let _ = std::fs::remove_file(&ready_file);
            if let Some(message) = text.strip_prefix("ERROR:") {
                anyhow::bail!("无法启动全局设置页：{message}");
            }
            print!("{text}");
            return Ok(());
        }
        if let Ok(Some(status)) = child.try_wait() {
            anyhow::bail!("全局设置页进程已退出（{status}）");
        }
        if Instant::now() >= deadline {
            let _ = child.kill();
            let _ = std::fs::remove_file(&ready_file);
            anyhow::bail!("等待全局设置页进程启动超时");
        }
        std::thread::sleep(Duration::from_millis(25));
    }
}

fn stop_existing_settings_process(base: &std::path::Path, code: &str) -> anyhow::Result<()> {
    let lock_path = instance::settings_process_lock_path(base, code);
    if let Some(parent) = lock_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let stop_path = instance::settings_stop_path(base, code);
    let _ = std::fs::remove_file(&stop_path);
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let free = match fsutil::open_lock(&lock_path) {
            Ok(file) => match fsutil::acquire_lock(&file, LockMode::Immediate) {
                Ok(()) => {
                    let _ = file.unlock();
                    true
                }
                Err(_) => false,
            },
            Err(_) => false,
        };
        if free {
            let _ = std::fs::remove_file(&stop_path);
            return Ok(());
        }
        let _ = std::fs::write(&stop_path, "");
        if Instant::now() >= deadline {
            anyhow::bail!("旧设置页进程未能及时退出");
        }
        std::thread::sleep(Duration::from_millis(40));
    }
}

fn restart_process(profile: &str) -> anyhow::Result<()> {
    let exe = std::env::current_exe()
        .map_err(|error| anyhow::anyhow!("无法找到当前可执行文件: {error}"))?;
    eprintln!("mirador: 设置已保存，正在重启服务…");
    let mut command = std::process::Command::new(exe);
    command.arg("--profile").arg(profile);
    #[cfg(unix)]
    {
        use std::os::unix::process::CommandExt;
        let error = command.exec();
        anyhow::bail!("重启失败: {error}");
    }
    #[cfg(not(unix))]
    {
        command
            .stdin(std::process::Stdio::inherit())
            .stdout(std::process::Stdio::inherit())
            .stderr(std::process::Stdio::inherit())
            .spawn()
            .map_err(|error| anyhow::anyhow!("无法启动新进程: {error}"))?;
        std::process::exit(0);
    }
}

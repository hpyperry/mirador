use std::sync::Arc;
use std::time::{Duration, Instant};

use clap::Parser;
use mirador::{cli, instance, server, settings, trust};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut cli = cli::Cli::parse();
    if let Some(command) = &cli.command {
        match command {
            cli::Commands::SettingsLink { code } => {
                let base = settings::prepare_config_dir()
                    .ok_or_else(|| anyhow::anyhow!("配置目录不可用"))?;
                let record = instance::read_runtime_record(&base, code).ok_or_else(|| {
                    anyhow::anyhow!(
                        "找不到运行码为 {code} 的运行中实例；可用 mirador instances 查看当前实例"
                    )
                })?;
                drop(record);
                stop_existing_settings_process(&base, code)?;
                let ready_file = instance::settings_ready_path(&base, code);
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
            cli::Commands::Instances => {
                let base =
                    settings::config_dir().ok_or_else(|| anyhow::anyhow!("配置目录不可用"))?;
                let records = instance::list_live_instances(&base);
                if records.is_empty() {
                    println!("没有正在运行的 mirador 实例");
                    return Ok(());
                }
                println!("运行码\t类型\t配置标识\t根目录\t主地址\t设置页地址\t配置目录");
                for record in records {
                    let kind = record.kind.label();
                    let (config_id, config_dir) = match record.kind {
                        instance::InstanceKind::Ephemeral => {
                            ("无（内存配置）".to_string(), "—".to_string())
                        }
                        instance::InstanceKind::Profile => (
                            record
                                .config_id
                                .clone()
                                .or_else(|| record.profile.clone())
                                .unwrap_or_else(|| "—".to_string()),
                            record.config_dir.clone().unwrap_or_else(|| "—".to_string()),
                        ),
                    };
                    println!(
                        "{}\t{}\t{}\t{}\t{}\t{}\t{}",
                        record.code,
                        kind,
                        config_id,
                        record.root,
                        record.main_origin,
                        record.settings_origin,
                        config_dir
                    );
                }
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
    let root = cli.resolve_root()?;
    let max_preview = cli.max_preview_bytes()?;
    let export_max_bytes = cli.export_max_bytes_value()?;
    let tls = match cli.tls_files()? {
        None => None,
        Some((cert, key)) => Some(server::load_tls(cert, key)?),
    };
    let trust = trust::resolve(&cli, &root)?;
    let effective = settings::EffectiveSettings::from_cli(&cli, &root);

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
    if cli.profile.is_some() {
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

fn stop_existing_settings_process(base: &std::path::Path, code: &str) -> anyhow::Result<()> {
    let lock_path = instance::settings_process_lock_path(base, code);
    if let Some(parent) = lock_path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let stop_path = instance::settings_stop_path(base, code);
    let _ = std::fs::remove_file(&stop_path);
    let deadline = Instant::now() + Duration::from_secs(3);
    loop {
        let free = match std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .create(true)
            .truncate(false)
            .open(&lock_path)
        {
            Ok(file) => match file.try_lock() {
                Ok(()) => {
                    let _ = file.unlock();
                    true
                }
                Err(std::fs::TryLockError::WouldBlock) => false,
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

use std::sync::Arc;

use clap::Parser;
use mirador::{cli, instance, server, settings, settings_link, trust};

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    let mut cli = cli::Cli::parse();
    if let Some(command) = &cli.command {
        match command {
            cli::Commands::SettingsLink { code } => {
                let base =
                    settings::config_dir().ok_or_else(|| anyhow::anyhow!("配置目录不可用"))?;
                let record = instance::read_runtime_record(&base, code).ok_or_else(|| {
                    anyhow::anyhow!(
                        "找不到运行码为 {code} 的运行中实例；可用 mirador instances 查看当前实例"
                    )
                })?;
                if record.settings_origin.trim().is_empty() {
                    anyhow::bail!("实例 {code} 没有可用的设置页端口");
                }
                if !settings_link::origin_reachable(&record.settings_origin) {
                    anyhow::bail!("实例 {code} 的设置页不可达（{}）", record.settings_origin);
                }
                let generated =
                    settings_link::generate_in_dir(std::path::Path::new(&record.config_dir))?;
                println!(
                    "一次性设置链接：{}",
                    settings_link::link_url(&record.settings_origin, &generated.token)
                );
                println!(
                    "有效期至：{}（{} 分钟内有效，打开一次后失效）",
                    generated.expires_label,
                    settings_link::LINK_TTL.as_secs() / 60
                );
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
                println!("运行码\t配置标识\t根目录\t主地址\t设置页地址\t配置目录");
                for record in records {
                    println!(
                        "{}\t{}\t{}\t{}\t{}\t{}",
                        record.code,
                        record.config_id,
                        record.root,
                        record.main_origin,
                        record.settings_origin,
                        record.config_dir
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
            settings::apply_stored(&mut cli, &stored, &explicit);
            location
        }
        None => {
            let root = cli.resolve_root()?;
            let location = instance::location_for_root(&base_dir, &root);
            let stored = settings::load_stored_from(&location.settings_path());
            let mut root_explicit = explicit.clone();
            root_explicit.insert("root");
            settings::apply_stored(&mut cli, &stored, &root_explicit);
            location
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
    let instance_lock = instance::InstanceLock::acquire(&base_dir, &location.config_dir)?;
    let code = instance::generate_code(&base_dir);
    let runtime_context = Arc::new(instance::RuntimeContext {
        base_dir: base_dir.clone(),
        location,
        root: root.clone(),
        code,
        lock_path: instance_lock.path().to_path_buf(),
    });

    let outcome = server::run(
        cli.clone(),
        root.clone(),
        max_preview,
        export_max_bytes,
        trust,
        tls,
        effective,
        runtime_context,
    )
    .await?;
    drop(instance_lock);
    if outcome == server::RunOutcome::Restart {
        restart_process(&root, cli.profile.as_deref())?;
    }
    Ok(())
}

fn restart_process(root: &std::path::Path, profile: Option<&str>) -> anyhow::Result<()> {
    let exe = std::env::current_exe()
        .map_err(|error| anyhow::anyhow!("无法找到当前可执行文件: {error}"))?;
    eprintln!("mirador: 设置已保存，正在重启服务…");
    let mut command = std::process::Command::new(exe);
    if let Some(profile) = profile {
        command.arg("--profile").arg(profile);
    }
    command.arg("--root").arg(root);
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

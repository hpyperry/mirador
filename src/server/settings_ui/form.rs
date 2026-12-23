use super::*;

pub(super) fn form_checkbox(form: &HashMap<String, String>, name: &str) -> bool {
    form.get(name)
        .is_some_and(|value| matches!(value.as_str(), "on" | "1" | "true"))
}

pub(crate) fn split_size_display(raw: &str) -> (String, String) {
    let text = raw.trim();
    if text == "0" {
        return ("0".to_string(), "B".to_string());
    }
    let upper = text.to_ascii_uppercase();
    for unit in ["K", "M", "G"] {
        if let Some(number) = upper.strip_suffix(unit) {
            let original_number = &text[..number.len()];
            if !original_number.is_empty() && original_number.chars().all(|ch| ch.is_ascii_digit())
            {
                return (original_number.to_string(), unit.to_string());
            }
        }
    }
    (text.to_string(), "B".to_string())
}

pub(super) fn form_size_value(
    form: &HashMap<String, String>,
    field: &str,
    flag: &str,
    missing_default: Option<&str>,
) -> Result<String, String> {
    if let Some(raw_value) = form.get(&format!("{field}_value")) {
        let number = raw_value.trim();
        if number.is_empty() {
            return Err(format!("{flag} 不能为空"));
        }
        if !number.chars().all(|ch| ch.is_ascii_digit()) {
            return Err(format!("{flag} 必须是 0 或正整数"));
        }
        let unit = form
            .get(&format!("{field}_unit"))
            .map(|value| value.trim().to_ascii_uppercase())
            .unwrap_or_else(|| "B".to_string());
        if !matches!(unit.as_str(), "B" | "K" | "M" | "G") {
            return Err(format!("{flag} 单位必须是 B/K/M/G"));
        }
        let combined = if number == "0" {
            "0".to_string()
        } else if unit == "B" {
            number.to_string()
        } else {
            format!("{number}{unit}")
        };
        crate::cli::parse_size_for(&combined, flag).map_err(|err| err.to_string())?;
        Ok(combined)
    } else if form.contains_key(field) {
        let raw = form.get(field).map(|value| value.trim()).unwrap_or("");
        crate::cli::parse_size_for(raw, flag).map_err(|err| err.to_string())?;
        Ok(raw.to_string())
    } else if let Some(default) = missing_default {
        // Older/partial forms predate the resource-limit fields. Keep them
        // loadable by falling back to the built-in default; an explicitly
        // empty or malformed value is still rejected.
        Ok(default.to_string())
    } else {
        Err(format!("{flag} 不能为空"))
    }
}

pub(super) struct LimitFields {
    archive_max_bytes: String,
    archive_max_extracted_bytes: String,
    archive_max_entries: usize,
    archive_max_entry_bytes: String,
    archive_cache_bytes: String,
    search_scan_files: usize,
    search_scan_time_ms: u64,
    search_max_groups: usize,
    search_max_hits: usize,
    search_hits_per_file: usize,
    folder_zip_max_bytes: String,
    format_max_upload_bytes: String,
    format_max_output_bytes: String,
    format_max_concurrency: usize,
}

/// Parse the `资源限制` form group. Missing fields fall back to defaults so a
/// partial form remains compatible; explicit zero/out-of-range values fail.
pub(super) fn resource_limits_from_form(
    form: &HashMap<String, String>,
) -> Result<LimitFields, String> {
    let default_limits = crate::limits::Limits::default();
    let size = |field: &str, flag: &str, default: &str| -> Result<String, String> {
        form_size_value(form, field, flag, Some(default))
    };
    let count = |name: &str, label: &str, default: usize| -> Result<usize, String> {
        match form.get(name).map(|value| value.trim()) {
            None => Ok(default),
            Some("") => Err(format!("{label}不能为空")),
            Some(raw) => raw
                .parse::<usize>()
                .map_err(|_| format!("{label}必须是正整数")),
        }
    };
    let search_scan_time_ms: u64 = match form.get("search_scan_time_ms").map(|value| value.trim()) {
        None => default_limits.search.scan_time_ms,
        Some("") => return Err("搜索单批扫描时间上限不能为空".to_string()),
        Some(raw) => raw
            .parse::<u64>()
            .map_err(|_| "搜索单批扫描时间上限必须是正整数".to_string())?,
    };
    Ok(LimitFields {
        archive_max_bytes: size(
            "archive_max_bytes",
            "--archive-max-bytes",
            TEXT_ARCHIVE_MAX_BYTES,
        )?,
        archive_max_extracted_bytes: size(
            "archive_max_extracted_bytes",
            "--archive-max-extracted-bytes",
            TEXT_ARCHIVE_MAX_EXTRACTED_BYTES,
        )?,
        archive_max_entries: count(
            "archive_max_entries",
            "压缩包最多条目数",
            default_limits.archive.max_entries,
        )?,
        archive_max_entry_bytes: size(
            "archive_max_entry_bytes",
            "--archive-max-entry-bytes",
            TEXT_ARCHIVE_MAX_ENTRY_BYTES,
        )?,
        archive_cache_bytes: size(
            "archive_cache_bytes",
            "--archive-cache-bytes",
            TEXT_ARCHIVE_CACHE_BYTES,
        )?,
        search_scan_files: count(
            "search_scan_files",
            "搜索单批最多扫描文件数",
            default_limits.search.scan_files,
        )?,
        search_scan_time_ms,
        search_max_groups: count(
            "search_max_groups",
            "搜索结果最多组数",
            default_limits.search.max_groups,
        )?,
        search_max_hits: count(
            "search_max_hits",
            "搜索结果最多条数",
            default_limits.search.max_hits,
        )?,
        search_hits_per_file: count(
            "search_hits_per_file",
            "搜索单文件最多条数",
            default_limits.search.hits_per_file,
        )?,
        folder_zip_max_bytes: size(
            "folder_zip_max_bytes",
            "--folder-zip-max-bytes",
            TEXT_FOLDER_ZIP_MAX_BYTES,
        )?,
        format_max_upload_bytes: size(
            "format_max_upload_bytes",
            "--format-max-upload-bytes",
            TEXT_FORMAT_MAX_UPLOAD_BYTES,
        )?,
        format_max_output_bytes: size(
            "format_max_output_bytes",
            "--format-max-output-bytes",
            TEXT_FORMAT_MAX_OUTPUT_BYTES,
        )?,
        format_max_concurrency: count(
            "format_max_concurrency",
            "格式化并发数",
            default_limits.format.max_concurrency,
        )?,
    })
}

pub(crate) fn settings_from_form(form: &HashMap<String, String>) -> Result<StoredSettings, String> {
    let text = |name: &str| {
        form.get(name)
            .map(|value| value.trim().to_string())
            .unwrap_or_default()
    };
    let host = text("host");
    if host.is_empty() || host.chars().any(char::is_whitespace) {
        return Err("监听地址不能为空，也不能包含空白字符".to_string());
    }
    let port: u16 = text("port")
        .parse()
        .map_err(|_| "端口必须是 0–65535 的整数".to_string())?;
    let port_tries: u16 = text("port_tries")
        .parse()
        .map_err(|_| "端口回退次数必须是 0–65535 的整数".to_string())?;
    let html_port_raw = text("html_port");
    let html_port = if html_port_raw.is_empty() {
        None
    } else {
        Some(
            html_port_raw
                .parse::<u16>()
                .map_err(|_| "HTML 第二 origin 端口必须是 0–65535 的整数，或留空".to_string())?,
        )
    };
    let settings_port_raw = text("settings_port");
    let settings_port = if settings_port_raw.is_empty() {
        None
    } else {
        Some(
            settings_port_raw
                .parse::<u16>()
                .map_err(|_| "设置页端口必须是 0–65535 的整数，或留空".to_string())?,
        )
    };
    let root_raw = text("root");
    if root_raw.is_empty() {
        return Err("根目录不能为空".to_string());
    }
    let root = std::fs::canonicalize(&root_raw)
        .map_err(|_| format!("根目录不存在或无法访问：{root_raw}"))?;
    if !root.is_dir() {
        return Err(format!("根目录不是目录：{root_raw}"));
    }
    std::fs::read_dir(&root).map_err(|_| format!("根目录无法读取（权限不足）：{root_raw}"))?;
    let max_preview = form_size_value(form, "max_preview", "--max-preview", None)?;
    let export_max_bytes = form_size_value(form, "export_max_bytes", "--export-max-bytes", None)?;
    let export_max_pages: u32 = text("export_max_pages")
        .parse()
        .map_err(|_| "导出最大页数必须是整数".to_string())?;
    let export_max_depth: u32 = text("export_max_depth")
        .parse()
        .map_err(|_| "导出最大深度必须是整数".to_string())?;
    let limits = resource_limits_from_form(form)?;
    let archive_max_depth = match form.get("archive_max_depth") {
        Some(raw) => {
            let value: u32 = raw
                .trim()
                .parse()
                .map_err(|_| "压缩包最大嵌套深度必须是 1–5 的整数".to_string())?;
            if !(1..=5).contains(&value) {
                return Err("压缩包最大嵌套深度必须是 1–5 的整数".to_string());
            }
            value
        }
        // Older form payloads that predate the field keep the built-in default.
        None => crate::cli::DEFAULT_ARCHIVE_MAX_DEPTH,
    };
    let stored = StoredSettings {
        host: Some(host),
        port: Some(port),
        port_tries: Some(port_tries),
        html_port,
        settings_port,
        root: Some(root.to_string_lossy().to_string()),
        safe: Some(form_checkbox(form, "safe")),
        max_preview: Some(max_preview),
        export_max_bytes: Some(export_max_bytes),
        export_max_pages: Some(export_max_pages),
        export_max_depth: Some(export_max_depth),
        archive_max_bytes: Some(limits.archive_max_bytes),
        archive_max_extracted_bytes: Some(limits.archive_max_extracted_bytes),
        archive_max_entries: Some(limits.archive_max_entries),
        archive_max_entry_bytes: Some(limits.archive_max_entry_bytes),
        archive_cache_bytes: Some(limits.archive_cache_bytes),
        search_scan_files: Some(limits.search_scan_files),
        search_scan_time_ms: Some(limits.search_scan_time_ms),
        search_max_groups: Some(limits.search_max_groups),
        search_max_hits: Some(limits.search_max_hits),
        search_hits_per_file: Some(limits.search_hits_per_file),
        folder_zip_max_bytes: Some(limits.folder_zip_max_bytes),
        format_max_upload_bytes: Some(limits.format_max_upload_bytes),
        format_max_output_bytes: Some(limits.format_max_output_bytes),
        format_max_concurrency: Some(limits.format_max_concurrency),
        archive_max_depth: Some(archive_max_depth),
        no_search: Some(form_checkbox(form, "no_search")),
        tls_cert: None,
        tls_key: None,
        verbose: Some(form_checkbox(form, "verbose")),
    };
    stored.limits()?;
    Ok(stored)
}

pub(super) async fn validate_listen_preflight(
    state: &AppState,
    stored: &StoredSettings,
) -> Result<(), String> {
    let host = stored.host.as_deref().unwrap_or("127.0.0.1");
    let port = stored.port.unwrap_or(state.main_port.unwrap_or(8000));
    if let Some(settings_port) = stored.settings_port {
        if settings_port == port {
            return Err("设置页端口不能与监听端口相同".to_string());
        }
        if stored.html_port == Some(settings_port) {
            return Err("设置页端口不能与 HTML 第二 origin 端口相同".to_string());
        }
    }
    if let Some(html_port) = stored.html_port
        && html_port != 0
        && html_port == port
    {
        return Err("HTML 第二 origin 端口不能与监听端口相同".to_string());
    }
    if tokio::net::lookup_host((host, port)).await.is_err() {
        return Err(format!("监听地址无法解析：{host}"));
    }
    let held_by_process = |candidate: u16| {
        state.main_port == Some(candidate)
            || state.settings_port == Some(candidate)
            || state.html_port == Some(candidate)
    };
    if port != 0 && state.main_port != Some(port) && !held_by_process(port) {
        match tokio::net::TcpListener::bind(format_addr(host, port)).await {
            Ok(listener) => drop(listener),
            Err(_) => return Err(format!("无法监听 {host}:{port}，端口可能被占用")),
        }
    }
    if let Some(settings_port) = stored.settings_port
        && settings_port != 0
        && !held_by_process(settings_port)
    {
        match tokio::net::TcpListener::bind(format_addr(host, settings_port)).await {
            Ok(listener) => drop(listener),
            Err(_) => {
                return Err(format!(
                    "无法监听设置页端口 {host}:{settings_port}，端口可能被占用"
                ));
            }
        }
    }
    if let Some(html_port) = stored.html_port
        && html_port != 0
        && !held_by_process(html_port)
    {
        match tokio::net::TcpListener::bind(format_addr(host, html_port)).await {
            Ok(listener) => drop(listener),
            Err(_) => {
                return Err(format!(
                    "无法监听 HTML 第二 origin 端口 {host}:{html_port}，端口可能被占用"
                ));
            }
        }
    }
    Ok(())
}

pub(super) fn save_uploaded_tool(
    base_dir: &Path,
    command: &str,
    bytes: &[u8],
) -> Result<PathBuf, String> {
    use std::io::Write;
    let tools_dir = base_dir.join("tools");
    std::fs::create_dir_all(&tools_dir)
        .map_err(|error| format!("无法创建工具目录 {}：{error}", tools_dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tools_dir, std::fs::Permissions::from_mode(0o755));
    }
    let digest = {
        use sha2::{Digest, Sha256};
        let hash = Sha256::digest(bytes);
        let mut out = String::with_capacity(24);
        for byte in hash.iter().take(6) {
            out.push_str(&format!("{byte:02x}"));
        }
        out
    };
    let file_name = if cfg!(windows) {
        format!("{command}-{digest}.exe")
    } else {
        format!("{command}-{digest}")
    };
    let target = tools_dir.join(file_name);
    let temp = tools_dir.join(format!(".{command}.tmp"));
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o755);
    }
    let mut file = options
        .open(&temp)
        .map_err(|error| format!("无法写入上传工具 {}：{error}", temp.display()))?;
    file.write_all(bytes)
        .map_err(|error| format!("无法写入上传工具 {}：{error}", temp.display()))?;
    drop(file);
    if std::fs::rename(&temp, &target).is_err() {
        let _ = std::fs::remove_file(&target);
        if std::fs::rename(&temp, &target).is_err() {
            std::fs::write(&target, bytes)
                .map_err(|error| format!("无法保存上传工具 {}：{error}", target.display()))?;
            let _ = std::fs::remove_file(&temp);
        }
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&target, std::fs::Permissions::from_mode(0o755));
    }
    Ok(target)
}

pub(super) fn parse_tls_path_field(
    form: &HashMap<String, String>,
    name: &str,
    label: &str,
) -> Result<Option<Option<PathBuf>>, String> {
    let Some(raw) = form.get(name) else {
        return Ok(None);
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Some(None));
    }
    if !Path::new(trimmed).is_absolute() {
        return Err(format!("{label}必须是服务器上的绝对路径"));
    }
    Ok(Some(Some(PathBuf::from(trimmed))))
}

pub(crate) fn remove_managed_tls_files(dir: &Path) {
    for name in ["cert.pem", "key.pem", "cert.pem.tmp", "key.pem.tmp"] {
        let _ = std::fs::remove_file(dir.join(name));
    }
    let _ = std::fs::remove_dir(dir);
}

pub(super) fn resolve_tls_settings(
    form: &HashMap<String, String>,
    cert_upload: Option<&[u8]>,
    key_upload: Option<&[u8]>,
    current: &(Option<PathBuf>, Option<PathBuf>),
    tls_dir: &Path,
) -> Result<(Option<String>, Option<String>), String> {
    let clear = form_checkbox(form, "tls_clear");
    if clear {
        if cert_upload.is_some() || key_upload.is_some() {
            return Err("不要同时选择 TLS 文件和移除配置".to_string());
        }
        return Ok((None, None));
    }
    let manual_cert = parse_tls_path_field(form, "tls_cert_path", "TLS 证书路径")?;
    let manual_key = parse_tls_path_field(form, "tls_key_path", "TLS 私钥路径")?;
    let manual_cert = match manual_cert {
        None => current.0.clone(),
        Some(value) => value,
    };
    let manual_key = match manual_key {
        None => current.1.clone(),
        Some(value) => value,
    };
    if cert_upload.is_none() && key_upload.is_none() {
        if manual_cert.is_none() && manual_key.is_none() {
            return Ok((None, None));
        }
        let (Some(cert), Some(key)) = (&manual_cert, &manual_key) else {
            return Err("启用 TLS 需要同时提供证书和私钥".to_string());
        };
        if let Err(error) = load_tls(cert, key) {
            return Err(format!("TLS 配置无效：{error}"));
        }
        return Ok((
            Some(cert.to_string_lossy().to_string()),
            Some(key.to_string_lossy().to_string()),
        ));
    }
    std::fs::create_dir_all(tls_dir)
        .map_err(|error| format!("无法创建 TLS 配置目录 {}：{error}", tls_dir.display()))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(tls_dir, std::fs::Permissions::from_mode(0o700));
    }
    let cert_tmp = tls_dir.join("cert.pem.tmp");
    let key_tmp = tls_dir.join("key.pem.tmp");
    let cert_final = tls_dir.join("cert.pem");
    let key_final = tls_dir.join("key.pem");
    let cleanup = || {
        let _ = std::fs::remove_file(&cert_tmp);
        let _ = std::fs::remove_file(&key_tmp);
    };
    if let Some(bytes) = cert_upload
        && let Err(error) = fsutil::write_private(&cert_tmp, bytes)
            .map_err(|error| format!("无法写入 {}：{error}", cert_tmp.display()))
    {
        cleanup();
        return Err(error);
    }
    if let Some(bytes) = key_upload
        && let Err(error) = fsutil::write_private(&key_tmp, bytes)
            .map_err(|error| format!("无法写入 {}：{error}", key_tmp.display()))
    {
        cleanup();
        return Err(error);
    }
    let cert_check = if cert_upload.is_some() {
        cert_tmp.clone()
    } else if let Some(existing) = &manual_cert {
        existing.clone()
    } else {
        cleanup();
        return Err("启用 TLS 需要同时提供证书和私钥".to_string());
    };
    let key_check = if key_upload.is_some() {
        key_tmp.clone()
    } else if let Some(existing) = &manual_key {
        existing.clone()
    } else {
        cleanup();
        return Err("启用 TLS 需要同时提供证书和私钥".to_string());
    };
    if let Err(error) = load_tls(&cert_check, &key_check) {
        cleanup();
        return Err(format!("TLS 配置无效：{error}"));
    }
    let final_cert = if cert_upload.is_some() {
        let _ = std::fs::remove_file(&cert_final);
        std::fs::rename(&cert_tmp, &cert_final)
            .map_err(|error| format!("无法保存 TLS 证书：{error}"))?;
        cert_final.clone()
    } else {
        manual_cert.unwrap_or_else(|| cert_final.clone())
    };
    let final_key = if key_upload.is_some() {
        let _ = std::fs::remove_file(&key_final);
        std::fs::rename(&key_tmp, &key_final)
            .map_err(|error| format!("无法保存 TLS 私钥：{error}"))?;
        key_final.clone()
    } else {
        manual_key.unwrap_or_else(|| key_final.clone())
    };
    cleanup();
    Ok((
        Some(final_cert.to_string_lossy().to_string()),
        Some(final_key.to_string_lossy().to_string()),
    ))
}

pub(super) fn settings_field_value(
    form: Option<&HashMap<String, String>>,
    name: &str,
    fallback: String,
) -> String {
    match form {
        Some(form) => form.get(name).cloned().unwrap_or_default(),
        None => fallback,
    }
}

pub(super) fn settings_checked(
    form: Option<&HashMap<String, String>>,
    name: &str,
    fallback: bool,
) -> bool {
    match form {
        Some(form) => form_checkbox(form, name),
        None => fallback,
    }
}

use super::*;

pub(super) async fn classify(path: &Path) -> FileInfo {
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let name = path.file_name().and_then(OsStr::to_str).unwrap_or("");

    let text_candidate = ext == "md"
        || ext == "markdown"
        || ext == "html"
        || ext == "htm"
        || is_text_ext(&ext)
        || is_text_name(name);
    if text_candidate
        && let Some(prefix) = read_prefix(path, 512).await
        && encoding::is_unsupported_utf32(&prefix)
    {
        return FileInfo {
            kind: Kind::Binary,
            mime: "application/octet-stream".to_string(),
        };
    }

    if ext == "md" || ext == "markdown" {
        return FileInfo {
            kind: Kind::Markdown,
            mime: "text/markdown; charset=utf-8".to_string(),
        };
    }
    if html_plugin::is_html_path(path) {
        return FileInfo {
            kind: Kind::Html,
            mime: html_plugin::html_mime(path).to_string(),
        };
    }
    if IMAGE_EXT.contains(&ext.as_str()) {
        return FileInfo {
            kind: Kind::Binary,
            mime: image_mime(&ext).to_string(),
        };
    }
    if ext == "pdf" {
        return FileInfo {
            kind: Kind::Binary,
            mime: "application/pdf".to_string(),
        };
    }
    if archive::ArchiveKind::detect(path).is_some() {
        return FileInfo {
            kind: Kind::Binary,
            mime: guess_binary_mime(&ext),
        };
    }
    if is_text_ext(&ext) || is_text_name(name) {
        let mime = match ext.as_str() {
            "json" => "application/json",
            "xml" => "application/xml",
            _ => "text/plain",
        };
        return FileInfo {
            kind: Kind::Text,
            mime: format!("{mime}; charset=utf-8"),
        };
    }

    if sniff_text(path, ext.is_empty()).await == Some(true) {
        return FileInfo {
            kind: Kind::Text,
            mime: "text/plain; charset=utf-8".to_string(),
        };
    }
    FileInfo {
        kind: Kind::Binary,
        mime: guess_binary_mime(&ext),
    }
}

pub(super) async fn read_prefix(path: &Path, limit: usize) -> Option<Vec<u8>> {
    let file = tokio::fs::File::open(path).await.ok()?;
    let mut buffer = Vec::new();
    file.take(limit as u64)
        .read_to_end(&mut buffer)
        .await
        .ok()?;
    Some(buffer)
}

pub(super) async fn sniff_text(path: &Path, allow_bom: bool) -> Option<bool> {
    let mut file = tokio::fs::File::open(path).await.ok()?;
    let mut buffer = [0u8; 512];
    let read = file.read(&mut buffer).await.ok()?;
    let prefix = &buffer[..read];
    if allow_bom && encoding::is_unsupported_utf32(prefix) {
        return Some(false);
    }
    if allow_bom && encoding::has_utf16_bom(prefix) {
        return Some(true);
    }
    Some(!prefix.contains(&0))
}

pub(super) fn allowed_in_safe_mode(path: &Path) -> bool {
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    ext == "md"
        || ext == "markdown"
        || html_plugin::is_html_path(path)
        || IMAGE_EXT.contains(&ext.as_str())
}

pub(super) fn is_text_ext(ext: &str) -> bool {
    TEXT_EXT.contains(&ext)
}

pub(super) fn is_text_name(name: &str) -> bool {
    TEXT_NAMES.contains(&name)
}

pub(super) fn image_mime(ext: &str) -> &'static str {
    match ext {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "svg" => "image/svg+xml",
        "webp" => "image/webp",
        "bmp" => "image/bmp",
        "ico" => "image/x-icon",
        "avif" => "image/avif",
        _ => "application/octet-stream",
    }
}

pub(super) fn guess_binary_mime(ext: &str) -> String {
    if ext.is_empty() {
        return "application/octet-stream".to_string();
    }
    if ext.eq_ignore_ascii_case("wasm") {
        return "application/wasm".to_string();
    }
    mime_guess::from_ext(ext)
        .first_raw()
        .unwrap_or("application/octet-stream")
        .to_string()
}

pub(super) fn content_type_with_charset(info: &FileInfo, charset: Option<&str>) -> String {
    // HTML/XHTML files keep their own BOM/meta/XML declaration encoding
    // (ADR 0015); never force a charset on trusted raw documents or their
    // downloads/subresources.
    if is_html_mime(&info.mime) {
        return info.mime.clone();
    }
    match charset {
        Some(charset) => apply_charset(&info.mime, Some(charset)),
        None => content_type(info),
    }
}

pub(super) fn is_html_mime(mime: &str) -> bool {
    let base = mime.split(';').next().unwrap_or(mime).trim();
    base.eq_ignore_ascii_case("text/html") || base.eq_ignore_ascii_case("application/xhtml+xml")
}

pub(super) fn apply_charset(mime: &str, charset: Option<&str>) -> String {
    let Some(charset) = charset else {
        return mime.to_string();
    };
    if is_html_mime(mime) {
        return mime.split(';').next().unwrap_or(mime).trim().to_string();
    }
    let base = mime.split(';').next().unwrap_or(mime).trim();
    let textual = base.starts_with("text/") || base.contains("json") || base.ends_with("xml");
    if textual {
        format!("{base}; charset={}", charset.to_ascii_lowercase())
    } else {
        mime.to_string()
    }
}

pub(super) fn content_type(info: &FileInfo) -> String {
    if info.mime.starts_with("text/") {
        if info.mime.contains("charset=") {
            info.mime.clone()
        } else {
            format!("{}; charset=utf-8", info.mime)
        }
    } else {
        info.mime.clone()
    }
}

/// Subresource requests (a stylesheet or a script inside an HTML preview) need
/// the real asset MIME. Navigation requests still get the source page.
pub(super) fn raw_mime(path: &Path, info: &FileInfo) -> String {
    let ext = path
        .extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_ascii_lowercase();
    let mime = match ext.as_str() {
        "css" => "text/css; charset=utf-8",
        "js" | "mjs" | "cjs" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "webmanifest" => "application/manifest+json; charset=utf-8",
        "xml" => "application/xml; charset=utf-8",
        "html" | "htm" | "xhtml" | "xht" => html_plugin::html_mime(path),
        "md" => "text/markdown; charset=utf-8",
        "txt" => "text/plain; charset=utf-8",
        "wasm" => "application/wasm",
        _ => {
            // The static HTML origin is a real file server: prefer the
            // extension MIME (e.g. .xhtml) over `classify`'s generic text MIME.
            // An extensionless file keeps `classify`'s text/binary decision.
            if ext.is_empty() {
                return content_type(info);
            }
            return mime_guess::from_ext(&ext)
                .first_raw()
                .map(str::to_string)
                .unwrap_or_else(|| content_type(info));
        }
    };
    mime.to_string()
}

pub(super) fn content_disposition(name: &str) -> String {
    let fallback: String = name
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '-' | '_' | '.' | ' ') {
                ch
            } else {
                '_'
            }
        })
        .collect();
    let fallback = fallback.trim();
    let fallback = if fallback.is_empty() {
        "download"
    } else {
        fallback
    };
    let encoded = utf8_percent_encode(name, NON_ALPHANUMERIC);
    format!("attachment; filename=\"{fallback}\"; filename*=UTF-8''{encoded}")
}

pub(super) fn join_href(rel_dir: &str, name: &str, is_dir: bool) -> String {
    let encoded_name = encode_segment(name);
    let mut href = if rel_dir.is_empty() {
        format!("/{encoded_name}")
    } else {
        format!("/{}/{}", encode_path(rel_dir), encoded_name)
    };
    if is_dir {
        href.push('/');
    }
    href
}

pub(super) fn encode_segment(value: &str) -> String {
    utf8_percent_encode(value, PATH_SEGMENT_SET).to_string()
}

pub(super) fn encode_path(value: &str) -> String {
    value
        .split('/')
        .map(encode_segment)
        .collect::<Vec<_>>()
        .join("/")
}

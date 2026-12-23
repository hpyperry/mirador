use super::*;
use std::pin::Pin;
use std::task::{Context, Poll};
use tokio::io::{AsyncRead, ReadBuf};

pub(super) fn normalize_dir_rel(rel: &str) -> String {
    let mut parts: Vec<&str> = Vec::new();
    for part in rel.split('/') {
        match part {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            other => parts.push(other),
        }
    }
    parts.join("/")
}

pub(super) async fn directory_zip(
    state: &AppState,
    path: &Path,
    rel: &str,
    query: &HashMap<String, String>,
    is_head: bool,
) -> Response {
    if state.safe || !state.trust.trusted {
        return error_page(
            state,
            StatusCode::FORBIDDEN,
            "当前模式下不能打包下载文件夹",
            is_head,
        )
        .await;
    }
    let zip_rel = normalize_dir_rel(rel.trim_end_matches('/'));
    let folder = folder_zip_name(state, &zip_rel);
    if query.contains_key("prepare") {
        return prepare_dir_zip(state, path, &zip_rel, &folder, is_head).await;
    }
    if let Some(token) = query.get("token") {
        return serve_dir_zip_token(state, &zip_rel, token, is_head).await;
    }
    let root = path.to_path_buf();
    let prefix = folder.clone();
    match tokio::task::spawn_blocking(move || build_dir_zip(&root, &prefix)).await {
        Ok(Ok(temp)) => {
            let temp_path: &Path = temp.as_ref();
            let size = std::fs::metadata(temp_path)
                .map(|meta| meta.len())
                .unwrap_or(0);
            if size > state.limits.folder_zip.max_bytes {
                return error_page(
                    state,
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "文件夹过大，无法打包下载",
                    is_head,
                )
                .await;
            }
            stream_temp_zip(temp, &format!("{folder}.zip"), is_head).await
        }
        Ok(Err(error)) => {
            eprintln!("directory_zip: 打包失败: {error}");
            error_page(
                state,
                StatusCode::INTERNAL_SERVER_ERROR,
                "无法压缩这个文件夹，请稍后重试",
                is_head,
            )
            .await
        }
        Err(_) => {
            error_page(
                state,
                StatusCode::INTERNAL_SERVER_ERROR,
                "无法压缩这个文件夹，请稍后重试",
                is_head,
            )
            .await
        }
    }
}

pub(super) fn folder_zip_name(state: &AppState, rel: &str) -> String {
    if rel.is_empty() {
        return root_name(state);
    }
    let name = rel.rsplit('/').next().unwrap_or("");
    if name.is_empty() || name == "." || name == ".." {
        root_name(state)
    } else {
        name.to_string()
    }
}

pub(super) async fn prepare_dir_zip(
    state: &AppState,
    path: &Path,
    rel: &str,
    folder: &str,
    is_head: bool,
) -> Response {
    if is_head {
        return plain_error(StatusCode::METHOD_NOT_ALLOWED, "Method Not Allowed", true);
    }
    let root = path.to_path_buf();
    let prefix = folder.to_string();
    let temp = match tokio::task::spawn_blocking(move || build_dir_zip(&root, &prefix)).await {
        Ok(Ok(temp)) => temp,
        Ok(Err(error)) => {
            eprintln!("prepare_dir_zip: 打包失败: {error}");
            return json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                serde_json::json!({ "error": "无法压缩这个文件夹，请稍后重试" }),
            );
        }
        Err(_) => {
            return json_response(
                StatusCode::INTERNAL_SERVER_ERROR,
                serde_json::json!({ "error": "无法压缩这个文件夹，请稍后重试" }),
            );
        }
    };
    let name = format!("{folder}.zip");
    let temp_path: &Path = temp.as_ref();
    let size = std::fs::metadata(temp_path)
        .map(|meta| meta.len())
        .unwrap_or(0);
    let Some(token) = state.store_zip_token(rel, name.clone(), temp, size) else {
        return json_response(
            StatusCode::PAYLOAD_TOO_LARGE,
            serde_json::json!({ "error": "文件夹过大，无法打包下载" }),
        );
    };
    json_response(
        StatusCode::OK,
        serde_json::json!({ "token": token, "name": name }),
    )
}

pub(super) async fn serve_dir_zip_token(
    state: &AppState,
    rel: &str,
    token: &str,
    is_head: bool,
) -> Response {
    let now = Instant::now();
    let entry = {
        let mut tokens = state.zip_tokens.lock().unwrap();
        tokens.retain(|_, entry| entry.expires > now);
        // Do not burn the one-time token on a URL that does not match its
        // folder; only the matching spelling consumes it.
        if tokens.get(token).is_some_and(|entry| entry.rel == rel) {
            tokens.remove(token)
        } else {
            None
        }
    };
    let Some(entry) = entry else {
        return plain_error(StatusCode::GONE, "下载链接已失效，请重新点击下载", is_head);
    };
    stream_temp_zip(entry.path, &entry.name, is_head).await
}

/// Open the prepared zip and stream it. `CleanupFile` deletes the temp file
/// once the response body is dropped, including when the client aborts.
pub(super) async fn stream_temp_zip(
    temp: tempfile::TempPath,
    name: &str,
    is_head: bool,
) -> Response {
    let temp_path: &Path = temp.as_ref();
    let size = std::fs::metadata(temp_path)
        .map(|meta| meta.len())
        .unwrap_or(0);
    let disposition = Some(content_disposition(name));
    if is_head {
        drop(temp);
        return file_response("application/zip", size, disposition, &[], Body::empty());
    }
    let file = match tokio::fs::File::open(temp_path).await {
        Ok(file) => file,
        Err(_) => {
            drop(temp);
            return plain_error(StatusCode::INTERNAL_SERVER_ERROR, "无法读取压缩包", false);
        }
    };
    let cleanup = CleanupFile {
        file: Some(Box::pin(file)),
        temp: Some(temp),
    };
    file_response(
        "application/zip",
        size,
        disposition,
        &[],
        Body::from_stream(ReaderStream::new(cleanup)),
    )
}

/// Wraps the temp zip so the file is removed after the response finishes.
pub(super) struct CleanupFile {
    file: Option<Pin<Box<tokio::fs::File>>>,
    temp: Option<tempfile::TempPath>,
}

impl AsyncRead for CleanupFile {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        match self.file.as_mut() {
            Some(file) => file.as_mut().poll_read(cx, buf),
            None => Poll::Ready(Ok(())),
        }
    }
}

impl Drop for CleanupFile {
    fn drop(&mut self) {
        self.file.take();
        self.temp.take();
    }
}

/// Build `<folder>/…` into a temp zip. Symlinks and special files are skipped
/// so a folder download cannot escape the served root.
pub(super) fn build_dir_zip(root: &Path, prefix: &str) -> std::io::Result<tempfile::TempPath> {
    let zip_error = |error: zip::result::ZipError| std::io::Error::other(error.to_string());
    let mut temp = tempfile::Builder::new()
        .prefix("mirador-zip-")
        .suffix(".zip")
        .tempfile()?;
    {
        let mut writer = zip::ZipWriter::new(temp.as_file_mut());
        let file_options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .unix_permissions(0o644);
        let dir_options = file_options.unix_permissions(0o755);
        writer
            .add_directory(format!("{prefix}/"), dir_options)
            .map_err(zip_error)?;
        for entry in WalkDir::new(root).follow_links(false) {
            let entry = entry.map_err(std::io::Error::other)?;
            let path = entry.path();
            if path == root {
                continue;
            }
            let file_type = entry.file_type();
            if file_type.is_symlink() {
                continue;
            }
            let Ok(relative) = path.strip_prefix(root) else {
                continue;
            };
            let name = format!("{prefix}/{}", relative.to_string_lossy().replace('\\', "/"));
            if file_type.is_dir() {
                writer
                    .add_directory(format!("{name}/"), dir_options)
                    .map_err(zip_error)?;
                continue;
            }
            if !file_type.is_file() {
                continue;
            }
            let mut file = std::fs::File::open(path)?;
            writer.start_file(name, file_options).map_err(zip_error)?;
            std::io::copy(&mut file, &mut writer)?;
        }
        writer.finish().map_err(zip_error)?;
    }
    std::io::Write::flush(temp.as_file_mut())?;
    Ok(temp.into_temp_path())
}

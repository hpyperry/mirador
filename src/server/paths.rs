use super::*;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(super) enum ServeMode {
    Preview,
    Static,
}

/// Whether the raw request path ends in `/` after percent-decoding. This also
/// catches `%2f`, which the router keeps distinct from a literal slash.
pub(super) fn decoded_path_ends_with_slash(raw_path: &str) -> bool {
    percent_decode_str(raw_path)
        .decode_utf8()
        .map(|value| value.ends_with('/'))
        .unwrap_or(false)
}

pub(super) async fn resolve_path(root: &Path, rel: &str) -> Result<PathBuf, StatusCode> {
    if rel.is_empty() {
        return Ok(root.to_path_buf());
    }
    let mut path = root.to_path_buf();
    let mut depth = 0usize;
    for segment in rel.split('/') {
        match segment {
            "" | "." => {}
            ".." => {
                if depth == 0 {
                    return Err(StatusCode::FORBIDDEN);
                }
                path.pop();
                depth -= 1;
            }
            _ => {
                path.push(segment);
                depth += 1;
            }
        }
    }
    let canonical = tokio::fs::canonicalize(&path)
        .await
        .map_err(|_| StatusCode::NOT_FOUND)?;
    if !canonical.starts_with(root) {
        return Err(StatusCode::FORBIDDEN);
    }
    Ok(canonical)
}

pub(super) fn directory_redirect_location(rel: &str, query: Option<&str>) -> String {
    let path = if rel.is_empty() {
        "/".to_string()
    } else {
        format!("/{}/", encode_path(rel))
    };
    match query {
        Some(query) => format!("{path}?{query}"),
        None => path,
    }
}

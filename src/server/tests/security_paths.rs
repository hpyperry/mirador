use super::*;

#[tokio::test]
async fn binary_type_and_head() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, headers, _) = call(app.clone(), Method::GET, "/bin.dat").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap(),
        "application/octet-stream"
    );

    let (status, headers, body) = call(app, Method::HEAD, "/b.txt").await;
    assert_eq!(status, StatusCode::OK);
    assert!(headers.contains_key(header::CONTENT_LENGTH));
    assert!(body.is_empty());
}

#[tokio::test]
async fn traversal_is_forbidden() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, _) = call(app, Method::GET, "/..%2F..%2Fetc%2Fpasswd").await;
    assert!(status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn resolve_path_normalizes_and_stays_inside_root() {
    let dir = fixture();
    let root = std::fs::canonicalize(dir.path()).unwrap();
    assert_eq!(
        resolve_path(&root, "sub/../a.md").await.unwrap(),
        root.join("a.md")
    );
    assert_eq!(
        resolve_path(&root, "sub/./c.md").await.unwrap(),
        root.join("sub/c.md")
    );
    assert!(resolve_path(&root, "../etc/passwd").await.is_err());
}

#[tokio::test]
async fn windows_style_paths_and_encoded_nul_are_rejected() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));

    let (status, _, _) = call(app.clone(), Method::GET, "/sub%5Cc.md").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let (status, _, _) = call(app.clone(), Method::GET, "/C:/Windows/win.ini").await;
    assert!(
        status == StatusCode::FORBIDDEN || status == StatusCode::NOT_FOUND,
        "{status}"
    );

    let (status, _, _) = call(app.clone(), Method::GET, "/a.md%00.png").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Traversal encoded twice is not decoded twice by the router; it is just
    // a missing literal filename.
    let (status, _, _) = call(app, Method::GET, "/%252e%252e/%252e%252e/etc/passwd").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn unicode_filenames_are_addressable() {
    let dir = fixture();
    std::fs::write(dir.path().join("中文 文件.txt"), "中文内容\n").unwrap();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, headers, body) = call(
        app,
        Method::GET,
        "/%E4%B8%AD%E6%96%87%20%E6%96%87%E4%BB%B6.txt",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("text/html")
    );
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("中文内容"), "{html}");
}

#[tokio::test]
async fn safe_mode_filters_files() {
    let dir = fixture();
    let app = app(state(dir.path(), true, 0, 0));
    let (status, _, _) = call(app.clone(), Method::GET, "/b.txt").await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, _, _) = call(app.clone(), Method::GET, "/a.md").await;
    assert_eq!(status, StatusCode::OK);

    let (status, _, _) = call(app, Method::GET, "/img.png").await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn max_preview_uses_lightweight_source() {
    let dir = fixture();
    std::fs::write(dir.path().join("clip.mp4"), [0u8; 8]).unwrap();
    std::fs::write(dir.path().join("tone.wav"), [0u8; 8]).unwrap();
    let app = app(state(dir.path(), false, 5, 0));

    // 超过 --max-preview 的源码/文本不再强制下载，而是轻量源码页。
    let (status, headers, body) = call(app.clone(), Method::GET, "/b.txt").await;
    assert_eq!(status, StatusCode::OK);
    assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("data-source-lite=\"1\""), "{html}");
    assert!(html.contains("hello"), "{html}");
    assert!(!html.contains("id=\"find-open\""), "{html}");
    assert!(!html.contains("id=\"find-panel\""), "{html}");
    assert!(!html.contains("/_assets/highlight.js"), "{html}");
    assert!(!html.contains("minimap"), "{html}");

    let (status, headers, body) = call(app.clone(), Method::GET, "/b.txt?download=1").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("attachment")
    );
    assert_eq!(body, b"hello\nworld\n");

    // 超过上限的 Markdown 点击后直接显示源码（不再渲染 Markdown，不下载）。
    let (status, headers, body) = call(app.clone(), Method::GET, "/a.md").await;
    assert_eq!(status, StatusCode::OK);
    assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("data-source-lite=\"1\""), "{html}");
    assert!(html.contains("# hi"), "{html}");
    assert!(!html.contains("class=\"markdown-body\""), "{html}");
    assert!(!html.contains("data-tip=\"预览\""), "{html}");
    assert!(!html.contains("/_assets/highlight.js"), "{html}");

    // HTML 正常渲染，但源码页同样遵循轻量源码规则。
    let (status, headers, body) = call(app.clone(), Method::GET, "/page.html").await;
    assert_eq!(status, StatusCode::OK);
    assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
    let raw_html = String::from_utf8(body).unwrap();
    assert!(raw_html.contains("<h1>Page</h1>"), "{raw_html}");
    assert!(!raw_html.contains("data-source-lite"), "{raw_html}");
    let (status, _, body) = call(app.clone(), Method::GET, "/page.html?raw=1").await;
    assert_eq!(status, StatusCode::OK);
    let source_html = String::from_utf8(body).unwrap();
    assert!(
        source_html.contains("data-source-lite=\"1\""),
        "{source_html}"
    );
    assert!(source_html.contains("Page"), "{source_html}");
    assert!(
        !source_html.contains("/_assets/highlight.js"),
        "{source_html}"
    );

    // 超过 --max-preview 的图片/音视频仍按原字节内联，目录行保留预览标记；
    // 只有显式 ?download=1 才强制附件。
    for (path, mime) in [
        ("/img.png", "image/png"),
        ("/clip.mp4", "video/mp4"),
        ("/tone.wav", "audio/"),
    ] {
        let (status, headers, body) = call(app.clone(), Method::GET, path).await;
        assert_eq!(status, StatusCode::OK, "{path}");
        assert!(!headers.contains_key(header::CONTENT_DISPOSITION), "{path}");
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with(mime),
            "{path}"
        );
        assert_eq!(body.len(), 8, "{path}");

        let (status, headers, _) =
            call(app.clone(), Method::GET, &format!("{path}?download=1")).await;
        assert_eq!(status, StatusCode::OK, "{path}");
        assert!(
            headers
                .get(header::CONTENT_DISPOSITION)
                .unwrap()
                .to_str()
                .unwrap()
                .contains("attachment"),
            "{path}"
        );
    }
    // 超大且多于 500 行的源码仍分块输出全文，但同样处于轻量模式。
    let mut big = String::new();
    for i in 0..600 {
        big.push_str(&format!("lite line {i} {}\n", "x".repeat(500)));
    }
    std::fs::write(dir.path().join("big-lite.txt"), big).unwrap();
    let (status, headers, body) = call(app.clone(), Method::GET, "/big-lite.txt").await;
    assert_eq!(status, StatusCode::OK);
    assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("source-chunked"), "{html}");
    assert!(html.contains("data-source-lite=\"1\""), "{html}");
    assert!(html.contains("lite line 599"), "{html}");
    assert!(html.contains("已分块加载完整内容"), "{html}");
    assert!(!html.contains("id=\"L1\""), "{html}");
    assert!(!html.contains("/_assets/highlight.js"), "{html}");

    let (_, _, body) = call(app, Method::GET, "/").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("data-media=\"image\" data-media-src=\"/img.png\""));
    assert!(html.contains("data-media=\"video\" data-media-src=\"/clip.mp4\""));
    assert!(html.contains("data-media=\"audio\" data-media-src=\"/tone.wav\""));
}

#[test]
fn content_disposition_is_ascii_fallback_plus_rfc5987() {
    let value = content_disposition("report.pdf");
    assert!(
        value.starts_with("attachment; filename=\"report.pdf\""),
        "{value}"
    );
    assert!(value.contains("filename*=UTF-8''report%2Epdf"), "{value}");

    let value = content_disposition("报告 2024.txt");
    assert!(value.contains("filename=\"__ 2024.txt\""), "{value}");
    assert!(
        value.contains("filename*=UTF-8''%E6%8A%A5%E5%91%8A%202024%2Etxt"),
        "{value}"
    );
}

#[test]
fn content_disposition_sanitizes_header_metacharacters() {
    // A filename is attacker-controlled on disk; CR/LF and quotes must not
    // escape into the header syntax.
    let value = content_disposition("a\"b\r\nc\\d;e.txt");
    assert!(!value.contains('\r'), "{value}");
    assert!(!value.contains('\n'), "{value}");
    assert_eq!(value.matches('"').count(), 2, "{value}");
    assert!(value.contains("filename=\"a_b__c_d_e.txt\""), "{value}");
    assert!(value.contains("%0D%0A"), "{value}");
}

#[test]
fn content_disposition_never_has_an_empty_fallback() {
    for name in ["", "   "] {
        let value = content_disposition(name);
        assert!(value.contains("filename=\"download\""), "{name:?}: {value}");
    }
    for name in ["😀", "\"\""] {
        let value = content_disposition(name);
        let fallback = value
            .split("filename=\"")
            .nth(1)
            .and_then(|rest| rest.split('"').next())
            .unwrap();
        assert!(!fallback.trim().is_empty(), "{name:?}: {value}");
    }
}

#[tokio::test]
async fn download_headers_are_hardened() {
    let dir = fixture();
    std::fs::write(dir.path().join("报告 2024.txt"), "hi\n").unwrap();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, headers, _) = call(
        app,
        Method::GET,
        "/%E6%8A%A5%E5%91%8A%202024.txt?download=1",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let disposition = headers
        .get(header::CONTENT_DISPOSITION)
        .unwrap()
        .to_str()
        .unwrap();
    assert!(disposition.contains("attachment"), "{disposition}");
    assert!(disposition.contains("filename*=UTF-8''"), "{disposition}");
    assert_eq!(headers.get("X-Content-Type-Options").unwrap(), "nosniff");
    assert_eq!(headers.get(header::CACHE_CONTROL).unwrap(), "no-store");
}

#[cfg(unix)]
#[tokio::test]
async fn symlink_escape_is_forbidden() {
    use std::os::unix::fs::symlink;
    let dir = fixture();
    let outside = tempfile::tempdir().unwrap();
    std::fs::write(outside.path().join("secret.txt"), "secret").unwrap();
    symlink(
        outside.path().join("secret.txt"),
        dir.path().join("escape.txt"),
    )
    .unwrap();
    symlink(outside.path(), dir.path().join("escape-dir")).unwrap();

    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(app.clone(), Method::GET, "/escape.txt").await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert!(!String::from_utf8_lossy(&body).contains("secret"));

    let (status, _, _) = call(app, Method::GET, "/escape-dir/secret.txt").await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[cfg(unix)]
#[tokio::test]
async fn symlink_inside_root_is_allowed() {
    use std::os::unix::fs::symlink;
    let dir = fixture();
    symlink(dir.path().join("a.md"), dir.path().join("alias.md")).unwrap();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(app, Method::GET, "/alias.md").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<h1 id=\"hi\""), "{html}");
}

#[tokio::test]
async fn csp_levels() {
    let dir = fixture();
    let strict = app(state(dir.path(), false, 0, 0));
    let (_, headers, _) = call(strict.clone(), Method::GET, "/").await;
    let csp = headers
        .get("Content-Security-Policy")
        .unwrap()
        .to_str()
        .unwrap();
    assert!(csp.contains("script-src 'nonce-"));
    assert!(csp.contains("form-action 'self'"));
    assert!(csp.contains("connect-src 'self'"));
    assert!(csp.contains("frame-src 'none'"));
    assert!(csp.contains("worker-src 'self'"));
    assert!(!csp.contains("'self' 'nonce"));

    let (_, headers, _) = call(strict, Method::GET, "/").await;
    let csp2 = headers
        .get("Content-Security-Policy")
        .unwrap()
        .to_str()
        .unwrap();
    assert_ne!(nonce_of(csp), nonce_of(csp2));

    let allow_http = app(state(dir.path(), false, 0, 1));
    let (_, headers, _) = call(allow_http, Method::GET, "/").await;
    let csp = headers
        .get("Content-Security-Policy")
        .unwrap()
        .to_str()
        .unwrap();
    assert!(csp.contains("http:"));

    let allow_local = app(state(dir.path(), false, 0, 3));
    let (_, headers, _) = call(allow_local, Method::GET, "/").await;
    let csp = headers
        .get("Content-Security-Policy")
        .unwrap()
        .to_str()
        .unwrap();
    assert!(csp.contains("http://localhost:*"));

    let disabled = app(state(dir.path(), false, 0, 2));
    let (_, headers, _) = call(disabled, Method::GET, "/").await;
    assert!(!headers.contains_key("Content-Security-Policy"));
}

fn nonce_of(csp: &str) -> &str {
    csp.split("script-src 'nonce-")
        .nth(1)
        .and_then(|rest| rest.split('\'').next())
        .unwrap()
}

#[tokio::test]
async fn internal_routes_require_marker_and_real_files_win() {
    let dir = fixture();
    std::fs::write(dir.path().join("search"), "a real search file\n").unwrap();
    std::fs::write(dir.path().join("_nav"), "a real nav file\n").unwrap();
    std::fs::create_dir(dir.path().join("_assets")).unwrap();
    std::fs::write(
        dir.path().join("_assets").join("app.css"),
        "a real app css\n",
    )
    .unwrap();
    std::fs::write(dir.path().join("_assets").join("app.js"), "a real app js\n").unwrap();
    let app = app(state(dir.path(), false, 0, 0));

    let (status, _, body) = call(app.clone(), Method::GET, "/search").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("a real search file"), "{html}");
    assert!(html.contains("<h1>search</h1>"), "{html}");

    let (status, _, body) =
        call(app.clone(), Method::GET, "/search?__mirador=search&q=hello").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("class=\"search-page-form\""), "{html}");
    assert!(!html.contains("a real search file"), "{html}");

    let (status, _, body) = call(app.clone(), Method::GET, "/_nav").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("a real nav file"), "{html}");

    let (status, headers, body) = call(app.clone(), Method::GET, "/_nav?__mirador=nav").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("application/json")
    );
    assert!(String::from_utf8(body).unwrap().contains("\"tree\""));

    let (status, headers, body) = call(app.clone(), Method::GET, "/_assets/app.css").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("text/html")
    );
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("a real app css"), "{html}");

    let (status, headers, body) =
        call(app.clone(), Method::GET, "/_assets/app.css?__mirador=asset").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("text/css")
    );
    assert!(!String::from_utf8(body).unwrap().contains("a real app css"));

    let (status, headers, body) = call(app.clone(), Method::GET, "/_assets/app.js").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("text/html")
    );
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("a real app js"), "{html}");

    let (status, _, _) = call(app, Method::GET, "/_assets/highlight.js").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn directory_redirect_never_emits_protocol_relative_location() {
    assert_eq!(directory_redirect_location("sub", None), "/sub/");
    assert_eq!(directory_redirect_location("", None), "/");
    assert_eq!(directory_redirect_location("sub", Some("a=1")), "/sub/?a=1");
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, headers, _) = call(app, Method::GET, "//sub").await;
    if status == StatusCode::MOVED_PERMANENTLY {
        assert_eq!(headers.get(header::LOCATION).unwrap(), "/sub/");
    }
}

#[test]
fn loggable_uri_redacts_open_token_and_access() {
    let uri: Uri = "/x?open=abc&token=def&access=ghi&q=1".parse().unwrap();
    let logged = loggable_uri(&uri);
    assert_eq!(logged, "/x?open=***&token=***&access=***&q=1");
    let uri: Uri = "/x?TOKEN=secret&open=x&ACCESS=hidden".parse().unwrap();
    let logged = loggable_uri(&uri);
    assert!(!logged.contains("secret"));
    assert!(!logged.contains("hidden"));
    assert!(!logged.contains("open=x"));
}

#[test]
fn open_and_zip_token_quotas_are_bounded() {
    let state = state(Path::new(env!("CARGO_MANIFEST_DIR")), false, 0, 0);
    for index in 0..(MAX_OPEN_TOKENS + 40) {
        let _ = state.store_token(&format!("doc-{index}.md"));
    }
    assert!(state.tokens.lock().unwrap().len() <= MAX_OPEN_TOKENS);

    let temp = tempfile::NamedTempFile::new().unwrap();
    let path: &Path = temp.path();
    let mut old_paths = Vec::new();
    for index in 0..(MAX_ZIP_TOKENS + 2) {
        let file = tempfile::NamedTempFile::new().unwrap();
        let temp_path = file.into_temp_path();
        old_paths.push(temp_path.to_path_buf());
        assert!(
            state
                .store_zip_token("doc.md", format!("{index}.zip"), temp_path, 16)
                .is_some()
        );
    }
    assert!(state.zip_tokens.lock().unwrap().len() <= MAX_ZIP_TOKENS);
    assert!(!old_paths[0].exists());
    let _ = path;
    let file = tempfile::NamedTempFile::new().unwrap();
    let temp_path = file.into_temp_path();
    assert!(
        state
            .store_zip_token(
                "doc.md",
                "big.zip".to_string(),
                temp_path,
                state.limits.folder_zip.max_bytes + 1
            )
            .is_none()
    );
}

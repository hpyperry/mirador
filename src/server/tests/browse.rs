use super::*;

#[tokio::test]
async fn dir_rows_expose_file_names_for_return_navigation() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 1 << 20, 0));
    let (status, _, body) = call(app, Method::GET, "/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("data-file=\"a.md\""), "{html}");
    assert!(html.contains("data-file=\"a b.txt\""), "{html}");
}

#[tokio::test]
async fn directory_listing_has_sortable_header_and_folder_time() {
    let dir = fixture();
    std::fs::write(dir.path().join("Dockerfile"), "FROM scratch\n").unwrap();
    std::fs::write(dir.path().join("Makefile"), "all:\n").unwrap();
    let app = app(state(dir.path(), false, 1 << 20, 0));
    let (status, _, body) = call(app, Method::GET, "/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("class=\"dir-head\""), "{html}");
    assert!(html.contains("data-sort=\"name\""), "{html}");
    assert!(html.contains("data-sort=\"size\""), "{html}");
    assert!(html.contains("data-sort=\"time\""), "{html}");
    assert!(!html.contains("aria-sort=\"ascending\""), "{html}");
    assert_eq!(html.matches("aria-sort=\"none\"").count(), 3, "{html}");
    let folder_row = html
        .split("<div class=\"dir-row\"")
        .find(|chunk| chunk.starts_with(" data-kind=\"dir\""))
        .expect("missing directory row");
    let folder_row = folder_row.split("</div>").next().unwrap();
    assert!(folder_row.contains("data-mtime=\""), "{folder_row}");
    assert!(
        folder_row.contains("class=\"meta-size\">—</span>"),
        "{folder_row}"
    );
    assert!(folder_row.contains("class=\"meta-time\">"), "{folder_row}");
    let file_row = html
        .split("<div class=\"dir-row\"")
        .find(|chunk| chunk.starts_with(" data-file=\"a.md\""))
        .expect("missing file row");
    let file_row = file_row.split("</div>").next().unwrap();
    assert!(file_row.contains("data-kind=\"file\""), "{file_row}");
    assert!(file_row.contains("data-size=\""), "{file_row}");
    assert!(file_row.contains("data-mtime=\""), "{file_row}");
    assert!(
        file_row.contains("class=\"file-icon\"><svg")
            && file_row.contains("file-type-icon file-type-icon-markdown"),
        "{file_row}"
    );
    assert!(!file_row.contains("file-icon--"), "{file_row}");
    assert!(folder_row.contains("file-icon folder"), "{folder_row}");
    assert!(!folder_row.contains("file-type-icon"), "{folder_row}");
    for (file, icon_name) in [
        ("code.rs", "rust"),
        ("img.png", "image"),
        ("page.html", "html"),
        ("style.css", "css"),
        ("Dockerfile", "docker"),
        ("Makefile", "makefile"),
    ] {
        let row = html
            .split("<div class=\"dir-row\"")
            .find(|chunk| chunk.starts_with(&format!(" data-file=\"{file}\"")))
            .unwrap_or_else(|| panic!("missing row {file}"));
        let row = row.split("</div>").next().unwrap();
        assert!(
            row.contains(&format!("file-type-icon file-type-icon-{icon_name}")),
            "{file}: {row}"
        );
    }
    let unknown_row = html
        .split("<div class=\"dir-row\"")
        .find(|chunk| chunk.starts_with(" data-file=\"bin.dat\""))
        .expect("missing unknown row");
    let unknown_row = unknown_row.split("</div>").next().unwrap();
    assert!(!unknown_row.contains("file-type-icon"), "{unknown_row}");
    assert!(
        unknown_row.contains("class=\"icon material-symbols-rounded\" data-icon=\"draft\""),
        "{unknown_row}"
    );
    assert!(
        !unknown_row.contains("<svg class=\"icon\""),
        "{unknown_row}"
    );
}

#[tokio::test]
async fn directory_listing_and_redirect() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(app.clone(), Method::GET, "/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("a.md"));
    assert!(html.contains("sub/"));
    assert!(!html.contains("上级目录"));
    assert!(!html.contains("id=\"toc-nav\""));

    let (_, _, body) = call(app.clone(), Method::GET, "/sub/").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("aria-label=\"面包屑\""), "{html}");
    assert!(
        html.contains("<a href=\"/\" data-loading-scene=\"generic\">"),
        "{html}"
    );
    assert!(!html.contains("上级目录"), "{html}");
    assert!(!html.contains("<h2>目录</h2>"), "{html}");
    assert!(!html.contains("<h2>文件</h2>"), "{html}");
    assert!(html.contains("href=\"/sub/c.md\""), "{html}");
    assert!(!html.contains("//c.md"), "{html}");

    let (status, headers, _) = call(app, Method::GET, "/sub").await;
    assert_eq!(status, StatusCode::MOVED_PERMANENTLY);
    assert_eq!(headers.get(header::LOCATION).unwrap(), "/sub/");
}

#[tokio::test]
async fn file_trailing_slash_is_not_found() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    for uri in ["/b.txt/", "/b.txt%2f", "/b.txt%2F", "/sub/../b.txt/"] {
        let (status, _, _) = call(app.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }
    let (status, _, _) = call(app.clone(), Method::HEAD, "/b.txt/").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _, _) = call(app, Method::GET, "/sub/").await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn directory_index_is_listed_not_served() {
    let dir = fixture();
    std::fs::write(
        dir.path().join("sub").join("index.html"),
        "<h1>INDEX</h1>\n",
    )
    .unwrap();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(app, Method::GET, "/sub/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("index.html"), "{html}");
    assert!(html.contains("c.md"), "{html}");
    assert!(!html.contains("<h1>INDEX</h1>"), "{html}");
}

#[tokio::test]
async fn source_and_download() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(app.clone(), Method::GET, "/b.txt").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("id=\"L1\""));
    assert!(html.contains("hello"));
    assert!(html.contains("class=\"more-panel\""), "{html}");
    assert!(!html.contains("b.txt?download=1"), "{html}");

    let (status, _, body) = call(app.clone(), Method::GET, "/a.md?raw=1").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<h1>a.md</h1>"), "{html}");
    assert!(html.contains("预览"), "{html}");
    assert!(html.contains("href=\"/a.md\""), "{html}");
    assert!(html.contains("id=\"L1\""), "{html}");
    assert!(html.contains("&lt;1 KB"), "{html}");
    assert!(html.contains("island-meta-item"), "{html}");

    let (status, _, body) = call(app.clone(), Method::GET, "/b.txt").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<h1>b.txt</h1>"), "{html}");
    assert!(html.contains(">文本<"), "{html}");
    assert!(
        html.contains("title=\"检测编码：UTF-8\">UTF-8</span>"),
        "{html}"
    );
    assert!(html.contains("3 行"), "{html}");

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

    let (status, headers, body) = call(app.clone(), Method::GET, "/page.xhtml").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "application/xhtml+xml"
    );
    assert!(!headers.contains_key("Content-Security-Policy"));
    let raw = String::from_utf8(body).unwrap();
    assert!(raw.starts_with("<?xml"), "{raw}");
    assert!(raw.contains("xhtmlneedle"), "{raw}");

    let (status, _, body) = call(app.clone(), Method::GET, "/page.xhtml?raw=1").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<h1>page.xhtml</h1>"), "{html}");
    assert!(html.contains("id=\"L1\""), "{html}");
    assert!(html.contains("xhtmlneedle"), "{html}");
    assert!(html.contains(">XHTML<"), "{html}");
    assert!(html.contains("href=\"/page.xhtml\""), "{html}");

    let (status, headers, _) = call(app, Method::GET, "/a%20b.txt").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("text/html")
    );
}

#[tokio::test]
async fn large_source_page_renders_full_content_in_chunks() {
    let dir = fixture();
    let mut content = "line with some text 0123456789\n".repeat(11_999);
    content.push_str("last line marker");
    std::fs::write(dir.path().join("big.txt"), &content).unwrap();
    let app = app(state(dir.path(), false, 0, 0));

    let (status, _, body) = call(app, Method::GET, "/big.txt").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(
        html.contains("class=\"source-wrap source-chunked\""),
        "{html}"
    );
    assert!(html.contains("data-source-lines=\"12000\""), "{html}");
    assert!(html.contains("data-chunk-lines=\"500\""), "{html}");
    assert_eq!(html.matches("class=\"source-chunk\"").count(), 24);
    assert!(html.contains("last line marker"), "last line missing");
    assert!(html.contains("已分块加载完整内容"), "{html}");
    assert!(!html.contains("浏览器按可视区域"), "{html}");
    assert!(!html.contains("source-virtual"), "{html}");
    assert!(!html.contains("?text=1"), "{html}");
    assert!(!html.contains("前 1000 行"), "{html}");
}

#[tokio::test]
async fn large_few_line_file_is_not_chunked() {
    let dir = fixture();
    let long_line = "x".repeat(300 * 1024);
    std::fs::write(
        dir.path().join("long.txt"),
        format!("{long_line}\nsecond\nthird\n"),
    )
    .unwrap();
    let app = app(state(dir.path(), false, 0, 0));

    let (status, _, body) = call(app, Method::GET, "/long.txt").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(!html.contains("source-chunked"), "{html}");
    assert!(!html.contains("文件较大"), "{html}");
    assert!(html.contains("second"), "{html}");
}

#[tokio::test]
async fn page_head_is_shared_across_page_types() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let cases = [
        "/",
        "/a.md",
        "/a.md?raw=1",
        "/search?__mirador=search&q=second",
    ];
    for uri in cases {
        let (status, _, body) = call(app.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::OK, "{uri}");
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("class=\"gap-crumb\""), "{uri}: {html}");
        assert!(html.contains("class=\"crumbs\""), "{uri}: {html}");
    }

    // Only the search page still owns a content page head; file pages keep
    // their identity in the topbar, gap breadcrumb and island head.
    let (_, _, body) = call(
        app.clone(),
        Method::GET,
        "/search?__mirador=search&q=second",
    )
    .await;
    let html = String::from_utf8(body).unwrap();
    assert!(
        html.contains("<header class=\"page-head search-head\">"),
        "{html}"
    );

    let (_, _, body) = call(app, Method::GET, "/a.md").await;
    let html = String::from_utf8(body).unwrap();
    assert!(
        html.contains("<div class=\"topbar-title\"><h1>a.md</h1></div>"),
        "{html}"
    );
    assert!(html.contains("class=\"island-head\""), "{html}");
    assert!(html.contains("id=\"find-open\""), "{html}");
    assert!(html.contains("id=\"copy-file\""), "{html}");
    assert!(html.contains("id=\"find-panel\""), "{html}");
    assert!(
        html.contains("class=\"island-meta-item doc-kind meta-chip"),
        "{html}"
    );
    assert!(html.contains("class=\"page-actions\""), "{html}");
    assert!(!html.contains("page-head"), "{html}");
    assert!(!html.contains("class=\"sr-only\">a.md"), "{html}");
}

#[tokio::test]
async fn directory_zip_download_and_token() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));

    let (status, headers, body) = call(app.clone(), Method::GET, "/sub/?download=zip").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap(),
        "application/zip"
    );
    assert!(
        headers
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("sub.zip")
    );
    assert!(body.starts_with(b"PK"), "zip magic");
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(body)).unwrap();
    let names = (0..archive.len())
        .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
        .collect::<Vec<_>>();
    assert!(names.iter().any(|name| name == "sub/c.md"), "{names:?}");

    let (status, headers, body) =
        call(app.clone(), Method::GET, "/sub/?download=zip&prepare=1").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("application/json")
    );
    let value: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let token = value["token"].as_str().expect("token").to_string();
    // A mismatched URL spelling must not burn the token.
    let wrong = format!("/?download=zip&token={token}");
    let (status, _, _) = call(app.clone(), Method::GET, &wrong).await;
    assert_eq!(status, StatusCode::GONE);
    let uri = format!("/sub/?download=zip&token={token}");
    let (status, _, body) = call(app.clone(), Method::GET, &uri).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.starts_with(b"PK"));
    // The token is single use.
    let (status, _, _) = call(app, Method::GET, &uri).await;
    assert_eq!(status, StatusCode::GONE);
}

#[tokio::test]
async fn offline_package_builds_zip_and_requires_trust() {
    let dir = fixture();
    std::fs::create_dir_all(dir.path().join("目录")).unwrap();
    std::fs::write(dir.path().join("目录").join("标.md"), "# 标\n").unwrap();
    std::fs::write(
        dir.path().join("doc.md"),
        "# Offline\n\n[other](other.md)\n\n![img](pic.png)\n\n\
             [标](目录/标.md)\n\n`[说明](目录/标.md)`\n",
    )
    .unwrap();
    std::fs::write(
        dir.path().join("other.md"),
        "# Other\n\nBack [doc](doc.md)\n",
    )
    .unwrap();
    std::fs::write(dir.path().join("pic.png"), b"fake-png-bytes").unwrap();
    let trusted = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(
        trusted.clone(),
        Method::GET,
        "/doc.md?__mirador=offline&prepare=1",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let token = json["token"].as_str().unwrap().to_string();
    assert!(json["size"].as_u64().unwrap() > 0);
    let (status, _, body) = call(
        trusted,
        Method::GET,
        &format!("/doc.md?__mirador=offline&token={token}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.starts_with(b"PK"), "zip magic");
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(body)).unwrap();
    let names: Vec<String> = (0..archive.len())
        .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
        .collect();
    assert!(names.iter().any(|name| name == "index.html"), "{names:?}");
    assert!(
        names.iter().any(|name| name == "other.md.html"),
        "{names:?}"
    );
    assert!(names.iter().any(|name| name == "pic.png"), "{names:?}");
    assert!(
        names.iter().any(|name| name == "目录/标.md.html"),
        "{names:?}"
    );
    assert!(
        names.iter().any(|name| name == "_mirador/offline.css"),
        "{names:?}"
    );
    let mut index_html = String::new();
    std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut index_html)
        .unwrap();
    assert!(
        index_html.contains("href=\"other.md.html\""),
        "{index_html}"
    );
    assert!(
        index_html.contains("href=\"目录/标.md.html\""),
        "{index_html}"
    );
    assert!(index_html.contains("src=\"pic.png\""), "{index_html}");

    let untrusted = app(state_untrusted(dir.path(), false, 0, 0));
    let (status, _, _) = call(
        untrusted.clone(),
        Method::GET,
        "/doc.md?__mirador=offline&prepare=1",
    )
    .await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let safe = app(state(dir.path(), true, 0, 0));
    let (status, _, _) = call(safe, Method::GET, "/doc.md?__mirador=offline&prepare=1").await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn directory_zip_requires_trust_and_skips_archives() {
    let dir = fixture();
    let (_, _, body) = call(app(state(dir.path(), false, 0, 0)), Method::GET, "/").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("download=zip"), "{html}");
    assert!(html.contains("data-zip=\"1\""), "{html}");

    let untrusted = app(state_untrusted(dir.path(), false, 0, 0));
    let (status, _, _) = call(untrusted.clone(), Method::GET, "/sub/?download=zip").await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (_, _, body) = call(untrusted, Method::GET, "/").await;
    let html = String::from_utf8(body).unwrap();
    assert!(!html.contains("download=zip"), "{html}");
    assert!(!html.contains("data-zip"), "{html}");

    let safe = app(state(dir.path(), true, 0, 0));
    let (status, _, _) = call(safe.clone(), Method::GET, "/sub/?download=zip").await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let (_, _, body) = call(
        app(state(dir.path(), false, 0, 0)),
        Method::GET,
        "/sub/?download=zip",
    )
    .await;
    assert!(body.starts_with(b"PK"));
}

#[test]
fn wasm_uses_the_webassembly_mime() {
    assert_eq!(guess_binary_mime("wasm"), "application/wasm");
    assert_eq!(guess_binary_mime("WASM"), "application/wasm");
}

#[test]
fn raw_mime_prefers_the_real_extension() {
    let text = FileInfo {
        kind: Kind::Text,
        mime: "text/plain; charset=utf-8".to_string(),
    };
    assert_eq!(
        raw_mime(Path::new("chapter.xhtml"), &text),
        "application/xhtml+xml"
    );
    assert_eq!(raw_mime(Path::new("app.wasm"), &text), "application/wasm");
    assert_eq!(
        raw_mime(Path::new("README"), &text),
        "text/plain; charset=utf-8"
    );
}

#[test]
fn file_size_display_starts_at_kb() {
    assert_eq!(format_size(0), "0 KB");
    assert_eq!(format_size(1), "<1 KB");
    assert_eq!(format_size(1023), "<1 KB");
    assert_eq!(format_size(1024), "1 KB");
    assert_eq!(format_size(1536), "1.5 KB");
    assert_eq!(format_size(3985), "3.9 KB");
    assert_eq!(format_size(19442), "19 KB");
    assert_eq!(format_size(1024 * 1024 - 1), "1 MB");
    assert_eq!(format_size(1024 * 1024), "1 MB");
    assert_eq!(format_size(20 * 1024 * 1024), "20 MB");
    assert_eq!(format_size(1024 * 1024 * 1024), "1 GB");
}

#[test]
fn source_language_labels_are_friendly() {
    let md = FileInfo {
        kind: Kind::Markdown,
        mime: String::new(),
    };
    let text = FileInfo {
        kind: Kind::Text,
        mime: String::new(),
    };
    assert_eq!(source_language_label(Path::new("a.md"), &md), "Markdown");
    assert_eq!(
        source_language_label(Path::new("a.markdown"), &text),
        "Markdown"
    );
    assert_eq!(source_language_label(Path::new("a.mdx"), &text), "MDX");
    assert_eq!(source_language_label(Path::new("a.rs"), &text), "Rust");
    assert_eq!(source_language_label(Path::new("a.xhtml"), &text), "XHTML");
    assert_eq!(
        source_language_label(Path::new("MANIFEST.MF"), &text),
        "Manifest"
    );
    assert_eq!(
        source_language_label(Path::new("a.ts"), &text),
        "TypeScript"
    );
    assert_eq!(source_language_label(Path::new("a.txt"), &text), "文本");
    assert_eq!(
        source_language_label(Path::new("Makefile"), &text),
        "Makefile"
    );
}

#[tokio::test]
async fn font_assets_and_versioned_app_css() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    for (name, min_len) in [
        ("roboto-latin-wght-normal.woff2", 30_000usize),
        ("roboto-latin-wght-italic.woff2", 30_000),
        ("roboto-mono-latin-wght-normal.woff2", 20_000),
        ("material-symbols-rounded.woff2", 4_000_000),
        ("material-symbols-rounded-ui.woff2", 20_000),
    ] {
        let path = format!("/_assets/{name}?__mirador=asset");
        let (status, headers, body) = call(app.clone(), Method::GET, &path).await;
        assert_eq!(status, StatusCode::OK, "{name}");
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "font/woff2",
            "{name}"
        );
        assert_eq!(
            headers
                .get(header::CACHE_CONTROL)
                .unwrap()
                .to_str()
                .unwrap(),
            "public, max-age=31536000, immutable",
            "{name}"
        );
        assert!(body.len() > min_len, "{name}: {}", body.len());
        assert!(body.starts_with(b"wOF2"), "{name}");
        let unmarked = format!("/_assets/{name}");
        let (status, _, _) = call(app.clone(), Method::GET, &unmarked).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{name} without marker");
    }
    let (status, headers, body) =
        call(app.clone(), Method::GET, "/_assets/app.css?__mirador=asset").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "text/css; charset=utf-8"
    );
    let css = String::from_utf8(body).unwrap();
    assert!(!css.contains("__MIRADOR_ASSET_VERSION__"));
    assert!(!css.contains("mirador.invalid"));
    let version = crate::assets::asset_version();
    for name in [
        "roboto-latin-wght-normal.woff2",
        "roboto-latin-wght-italic.woff2",
        "roboto-mono-latin-wght-normal.woff2",
        "material-symbols-rounded.woff2",
        "material-symbols-rounded-ui.woff2",
    ] {
        assert!(
            css.contains(&format!("/_assets/{name}?__mirador=asset&v={version}")),
            "missing versioned font url {name}"
        );
    }
    assert!(css.contains("@font-face"));
}

#[tokio::test]
async fn assets_and_source_highlight_class() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, headers, body) = call(
        app.clone(),
        Method::GET,
        "/_assets/highlight.js?__mirador=asset",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("text/javascript")
    );
    assert!(body.len() > 1000);

    let (status, _, _) = call(
        app.clone(),
        Method::GET,
        "/_assets/highlight.css?__mirador=asset",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, _) = call(
        app.clone(),
        Method::GET,
        "/_assets/markdown.css?__mirador=asset",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, _) = call(app.clone(), Method::GET, "/_assets/app.css?__mirador=asset").await;
    assert_eq!(status, StatusCode::OK);
    let (status, headers, body) =
        call(app.clone(), Method::GET, "/_assets/app.js?__mirador=asset").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("text/javascript")
    );
    assert!(body.len() > 10_000);

    let (_, _, body) = call(app.clone(), Method::GET, "/a.md").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("/_assets/markdown.css?__mirador=asset"));
    assert!(!html.contains("/_assets/highlight.js?__mirador=asset"));
    assert!(html.contains("/_assets/app.css?__mirador=asset"));
    assert!(html.contains("name=\"description\""));
    assert!(html.contains("/_assets/app.js?__mirador=asset"));
    assert!(html.contains("rel=\"icon\" href=\"data:,\""));
    assert!(!html.contains("favicon."));
    assert!(html.contains("class=\"icon-btn brand\""));
    assert!(html.contains("data-icon=\"home\""));
    for name in [
        "roboto-latin-wght-normal.woff2",
        "roboto-latin-wght-italic.woff2",
        "roboto-mono-latin-wght-normal.woff2",
        "material-symbols-rounded-ui.woff2",
    ] {
        assert!(
                html.contains(&format!(
                    "rel=\"preload\" href=\"/_assets/{name}?__mirador=asset&v={}\" as=\"font\" type=\"font/woff2\" crossorigin",
                    crate::assets::asset_version()
                )),
                "missing preload for {name}"
            );
    }
    assert!(html.contains(&format!(
        "__mirador=asset&v={}",
        crate::assets::asset_version()
    )));
    assert!(html.contains("nonce="));

    let (_, _, body) = call(app, Method::GET, "/code.rs").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("/_assets/highlight.js?__mirador=asset"));
    assert!(html.contains("class=\"language-rust\""));
}

#[tokio::test]
async fn directory_zip_normalizes_traversal_prefix() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(app.clone(), Method::GET, "/sub/../?download=zip").await;
    assert_eq!(status, StatusCode::OK);
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(body)).unwrap();
    let names = (0..archive.len())
        .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
        .collect::<Vec<_>>();
    assert!(
        names
            .iter()
            .all(|name| !name.contains("..") && !name.starts_with('/')),
        "{names:?}"
    );
    assert!(
        names.iter().any(|name| name.ends_with("/a.md")),
        "{names:?}"
    );

    let (status, _, body) = call(app.clone(), Method::GET, "/sub/../?download=zip&prepare=1").await;
    assert_eq!(status, StatusCode::OK);
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let token = json["token"].as_str().unwrap();
    let (status, _, body) = call(
        app,
        Method::GET,
        &format!("/sub/../?download=zip&token={token}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.starts_with(b"PK"));
}

#[tokio::test]
async fn source_page_copy_charset_and_lite_download_policy() {
    let dir = fixture();
    let gbk = encoding_rs::GBK.encode("中文\n").0.into_owned();
    std::fs::write(dir.path().join("gbk-copy.txt"), &gbk).unwrap();
    let trusted = app(state(dir.path(), false, 0, 0));
    let (_, _, body) = call(trusted, Method::GET, "/gbk-copy.txt").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("data-charset=\"GBK\""), "{html}");
    assert!(!html.contains("?download=1"), "{html}");

    let lite = app(state(dir.path(), false, 1, 0));
    let (_, _, body) = call(lite, Method::GET, "/b.txt").await;
    let html = String::from_utf8(body).unwrap();
    if html.contains("data-source-lite=\"1\"") {
        assert!(html.contains("b.txt?download=1"), "{html}");
    }
}

#[tokio::test]
async fn directory_href_escapes_ampersand_filenames() {
    let dir = fixture();
    std::fs::write(dir.path().join("a&amp;b.txt"), "amp\n").unwrap();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(app.clone(), Method::GET, "/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("href=\"/a&amp;amp;b.txt\""), "{html}");
    let (status, _, body) = call(app, Method::GET, "/a&amp;b.txt").await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8(body).unwrap().contains("amp"));
}

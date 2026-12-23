use super::*;

#[tokio::test]
async fn markdown_renders_when_trusted() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(app.clone(), Method::GET, "/a.md").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<h1 id=\"hi\""), "{html}");
    assert!(html.contains("class=\"markdown-body\""));
    assert!(html.contains("UTF-8"), "{html}");
    assert!(html.contains("data-sourcepos="), "{html}");
    assert!(html.contains("class=\"shell has-toc\""));
    assert!(html.contains("class=\"toc-rail\" id=\"toc-rail\""));
    assert!(html.contains("id=\"toc-slot\""));
    assert!(html.contains(
            "data-islands=\"appearance nav search islandhead more totop scrollbar filetools toc code linetarget media export\""
        ));
    assert!(html.contains("<html lang=\"zh-CN\" class=\"no-js\" data-palette=\"tide\">"));
    assert!(html.contains("id=\"appearance-toggle\""));
    assert!(html.contains("id=\"appearance-pop\""));
    assert!(html.contains("aria-label=\"外观：Material 3，跟随系统\""));
    assert!(!html.contains("data-style"));
    assert!(!html.contains("mirador-style"));
    assert!(html.contains("data-theme-opt=\"system\""));
    assert!(html.contains("data-icon=\"palette\""));
    assert!(!html.contains("id=\"theme-toggle\""));
    assert!(html.contains("id=\"export-png\""));
    assert!(html.contains("data-export-name=\"a\""));
    assert!(html.contains("id=\"export-pdf\""));
    assert!(html.contains("id=\"export-html\""));
    assert!(html.contains("data-export-max-bytes=\"52428800\""));
    assert!(html.contains("data-export-max-pages=\"200\""));
    assert!(html.contains("data-export-max-depth=\"16\""));
    assert!(html.contains("data-export-follow-links=\"1\""));
    assert!(html.contains("data-export-offline-url=\"/a.md?__mirador=offline\""));
    assert!(!html.contains("id=\"export-offline\""), "{html}");
    assert!(html.contains("class=\"markdown-body\""));
    assert!(html.contains("id=\"nav-toggle\""));
    assert!(html.contains("id=\"nav-panel\""));
    assert!(!html.contains("sidebar-toggle"));
    assert!(html.contains("class=\"search-wrap\""));
    assert!(!html.contains("id=\"toc-toggle\""));
    assert!(!html.contains("<h1>源码</h1>"));

    let (status, _, body) = call(app, Method::GET, "/a.md?raw=1").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<h1>a.md</h1>"));
    assert!(!html.contains("<h1>源码</h1>"));
    assert!(html.contains("id=\"L1\""));
    assert!(!html.contains("id=\"export-png\""));
    assert!(
        !html.contains(
            "data-islands=\"appearance nav search totop toc linetarget code media export\""
        )
    );
}

#[tokio::test]
async fn export_markdown_render_requires_trusted_root() {
    let dir = fixture();
    let trusted = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(trusted, Method::GET, "/a.md?__mirador=export").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("class=\"markdown-body\""), "{html}");

    let untrusted = app(state_untrusted(dir.path(), false, 0, 0));
    let (status, _, body) = call(untrusted, Method::GET, "/a.md?__mirador=export").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let html = String::from_utf8(body).unwrap();
    assert!(!html.contains("class=\"markdown-body\""), "{html}");
    assert!(
        html.contains("data-export-follow-links=\"0\"")
            || !html.contains("data-export-follow-links")
    );

    let safe = app(state(dir.path(), true, 0, 0));
    let (status, _, _) = call(safe.clone(), Method::GET, "/a.md?__mirador=export").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _, body) = call(safe, Method::GET, "/a.md").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(
        html.contains("data-export-offline-disabled=\"1\""),
        "{html}"
    );
}

#[tokio::test]
async fn markdown_extension_scope_matches_adr_0018() {
    let dir = fixture();
    std::fs::write(
        dir.path().join("a.markdown"),
        "# Markdown Ext\n\nunique_markdown_body\n",
    )
    .unwrap();
    std::fs::write(dir.path().join("a.mdx"), "# MDX\n\n<Component />\n").unwrap();
    let app = app(state(dir.path(), false, 0, 0));

    let (status, _, body) = call(app.clone(), Method::GET, "/a.markdown").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("class=\"markdown-body\""), "{html}");
    assert!(html.contains("<h1 id=\"markdown-ext\""), "{html}");

    let (status, _, body) = call(app.clone(), Method::GET, "/a.markdown?raw=1").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<h1>a.markdown</h1>"), "{html}");
    assert!(html.contains("id=\"L1\""), "{html}");

    let (status, _, body) = call(app.clone(), Method::GET, "/a.mdx").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("class=\"source-wrap\""), "{html}");
    assert!(html.contains("<h1>a.mdx</h1>"), "{html}");
    assert!(html.contains(">MDX<"), "{html}");
    assert!(!html.contains("class=\"markdown-body\""), "{html}");

    let (_, _, body) = call(
        app.clone(),
        Method::GET,
        "/search?__mirador=search&q=unique_markdown_body",
    )
    .await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("href=\"/a.markdown#L3\""), "{html}");

    let (_, _, body) = call(
        app.clone(),
        Method::GET,
        "/search?__mirador=search&q=Component",
    )
    .await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("href=\"/a.mdx#L3\""), "{html}");

    let (_, _, body) = call(app, Method::GET, "/_nav?__mirador=nav").await;
    let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let tree = payload["tree"].as_array().unwrap();
    let markdown = tree
        .iter()
        .find(|node| node["name"] == "a.markdown")
        .unwrap();
    assert_eq!(markdown["file_kind"], "doc");
    let mdx = tree.iter().find(|node| node["name"] == "a.mdx").unwrap();
    assert_eq!(mdx["file_kind"], "text");

    let safe_app = super::app(state(dir.path(), true, 0, 0));
    let (status, _, _) = call(safe_app.clone(), Method::GET, "/a.markdown").await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, _) = call(safe_app, Method::GET, "/a.mdx").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn legacy_encodings_preview_label_search_and_charset() {
    let dir = fixture();
    let gbk_md = encoding_rs::GBK
        .encode("# 中文标题\n\n唯一正文标记\n")
        .0
        .into_owned();
    std::fs::write(dir.path().join("gbk.md"), &gbk_md).unwrap();
    let gbk_txt = encoding_rs::GBK
        .encode("编码测试 GBK 文本\n")
        .0
        .into_owned();
    std::fs::write(dir.path().join("gbk.txt"), &gbk_txt).unwrap();
    let gbk_css = encoding_rs::GBK
        .encode("body::after { content: \"这是一个用于测试编码检测的中文句子\"; }\n")
        .0
        .into_owned();
    std::fs::write(dir.path().join("gbk.css"), &gbk_css).unwrap();

    let utf16_text = "UTF-16LE 文本\n";
    let mut utf16 = vec![0xFF, 0xFE];
    for unit in utf16_text.encode_utf16() {
        utf16.extend_from_slice(&unit.to_le_bytes());
    }
    std::fs::write(dir.path().join("utf16.txt"), &utf16).unwrap();
    let mut utf16_md = vec![0xFF, 0xFE];
    for unit in "# UTF-16 标题\n".encode_utf16() {
        utf16_md.extend_from_slice(&unit.to_le_bytes());
    }
    std::fs::write(dir.path().join("utf16.md"), &utf16_md).unwrap();

    let utf32_text = "UTF-32 文本\n";
    let mut utf32 = vec![0xFF, 0xFE, 0x00, 0x00];
    for ch in utf32_text.chars() {
        utf32.extend_from_slice(&(ch as u32).to_le_bytes());
    }
    std::fs::write(dir.path().join("utf32.txt"), &utf32).unwrap();

    let app = app(state(dir.path(), false, 0, 0));

    let (status, _, body) = call(app.clone(), Method::GET, "/gbk.md").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("中文标题"), "{html}");
    assert!(
        html.contains("class=\"island-meta-item doc-kind meta-chip") && html.contains("Markdown"),
        "{html}"
    );
    assert!(html.contains("GBK"), "{html}");

    let (_, _, body) = call(app.clone(), Method::GET, "/gbk.md?raw=1").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("source-encoding"), "{html}");
    assert!(
        html.contains("title=\"检测编码：GBK\">GBK</span>"),
        "{html}"
    );
    assert!(html.contains("中文标题"), "{html}");

    let (_, _, body) = call(
        app.clone(),
        Method::GET,
        "/search?__mirador=search&q=%E4%B8%AD%E6%96%87",
    )
    .await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("href=\"/gbk.md#L1\""), "{html}");
    assert!(html.contains("中文标题"), "{html}");

    let (_, _, body) = call(app.clone(), Method::GET, "/gbk.txt").await;
    let html = String::from_utf8(body).unwrap();
    assert!(
        html.contains("title=\"检测编码：GBK\">GBK</span>"),
        "{html}"
    );
    assert!(html.contains("编码测试 GBK 文本"), "{html}");

    let (_, headers, body) = call(app.clone(), Method::GET, "/gbk.md?download=1").await;
    assert_eq!(body, gbk_md);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("charset=gbk")
    );

    let (_, headers, body) = call_with_headers(
        app.clone(),
        Method::GET,
        "/gbk.css",
        &[("Sec-Fetch-Dest", "style")],
    )
    .await;
    assert_eq!(body, gbk_css);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("charset=gbk")
    );

    let (_, _, body) = call(app.clone(), Method::GET, "/utf16.txt").await;
    let html = String::from_utf8(body).unwrap();
    assert!(
        html.contains("title=\"检测编码：UTF-16LE BOM\">UTF-16LE BOM</span>"),
        "{html}"
    );
    assert!(html.contains("UTF-16LE 文本"), "{html}");

    let (_, _, body) = call(app.clone(), Method::GET, "/utf16.md").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("UTF-16 标题"), "{html}");
    assert!(html.contains("UTF-16LE BOM"), "{html}");

    let (_, headers, body) = call(app.clone(), Method::GET, "/utf32.txt").await;
    assert_eq!(body, utf32);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "application/octet-stream"
    );

    let (_, headers, _) = call(app, Method::GET, "/page.html?download=1").await;
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "text/html"
    );
}

#[tokio::test]
async fn untrusted_markdown_needs_one_time_token() {
    let dir = fixture();
    let app = app(AppState::new(
        std::fs::canonicalize(dir.path()).unwrap(),
        false,
        false,
        0,
        TrustState::new(false, 0),
    ));
    let (status, _, body) = call(app.clone(), Method::GET, "/a.md").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("仍要打开"));
    let start = html.find("?open=").unwrap() + "?open=".len();
    let end = html[start..].find('"').unwrap() + start;
    let token = &html[start..end];

    let uri = format!("/a.md?open={token}");
    let (status, _, body) = call(app.clone(), Method::GET, &uri).await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<h1 id=\"hi\""), "{html}");

    let (_, _, body) = call(app.clone(), Method::GET, &uri).await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("仍要打开"));

    let (status, _, body) = call(app, Method::GET, "/a.md?raw=1").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<h1>a.md</h1>"));
    assert!(!html.contains("<h1>源码</h1>"));
}

#[cfg(unix)]
#[tokio::test]
async fn render_cache_keeps_rel_for_symlink_aliases() {
    use std::os::unix::fs::symlink;
    let dir = fixture();
    std::fs::write(
        dir.path().join("sub").join("pic.md"),
        "# pic\n\n![p](pic.png)\n",
    )
    .unwrap();
    std::fs::write(dir.path().join("sub").join("pic.png"), b"png").unwrap();
    symlink(
        dir.path().join("sub").join("pic.md"),
        dir.path().join("alias.md"),
    )
    .unwrap();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(app.clone(), Method::GET, "/sub/pic.md").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("src=\"/sub/pic.png\""), "{html}");
    let (status, _, body) = call(app, Method::GET, "/alias.md").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("src=\"/pic.png\""), "{html}");
    assert!(!html.contains("src=\"/sub/pic.png\""), "{html}");
}

#[tokio::test]
async fn render_cache_invalidates_on_mtime_and_size() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let (_, _, body) = call(app.clone(), Method::GET, "/a.md").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<h1 id=\"hi\""), "{html}");

    std::thread::sleep(Duration::from_millis(20));
    std::fs::write(dir.path().join("a.md"), "# changed\n").unwrap();

    let (_, _, body) = call(app, Method::GET, "/a.md").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<h1 id=\"changed\""), "{html}");
    assert!(!html.contains("<h1 id=\"hi\""), "{html}");
}

use super::*;

#[tokio::test]
async fn archive_virtual_paths_and_formats() {
    let dir = archive_fixture();
    let app = app(state(dir.path(), false, 0, 0));

    let (status, headers, _) = call(app.clone(), Method::GET, "/sample.zip").await;
    assert_eq!(status, StatusCode::MOVED_PERMANENTLY);
    assert_eq!(headers.get(header::LOCATION).unwrap(), "/sample.zip/");

    let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("class=\"current\">sample.zip"), "{html}");
    assert!(html.contains("下载压缩包"), "{html}");
    assert!(html.contains("href=\"/sample.zip/docs/\""), "{html}");

    let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/docs/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("a.md"), "{html}");
    assert!(html.contains("page.html"), "{html}");
    assert!(
        html.contains("<a href=\"/\" data-loading-scene=\"generic\">"),
        "{html}"
    );

    let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/docs/a.md").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("src=\"/sample.zip/docs/pic.png\""), "{html}");
    assert!(
        html.contains("href=\"/sample.zip/docs/a.md?raw=1\""),
        "{html}"
    );

    let (status, headers, _) = call(app.clone(), Method::GET, "/sample.zip/docs/pic.png").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("image/png")
    );

    let (status, headers, body) =
        call(app.clone(), Method::GET, "/sample.zip/docs/page.html").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "text/html"
    );
    assert!(!headers.contains_key("Content-Security-Policy"));
    assert!(
        String::from_utf8(body)
            .unwrap()
            .contains("<h1>Archive HTML</h1>")
    );

    let (status, headers, body) = call_with_headers(
        app.clone(),
        Method::GET,
        "/sample.zip/docs/style.css",
        &[("Sec-Fetch-Dest", "style")],
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("text/css")
    );
    assert_eq!(String::from_utf8(body).unwrap(), "body { color: red; }\n");

    let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/docs/style.css").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        String::from_utf8(body)
            .unwrap()
            .contains("<h1>style.css</h1>")
    );

    let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/docs/a.md?raw=1").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<h1>a.md</h1>"), "{html}");
    assert!(html.contains("id=\"L1\""), "{html}");

    for uri in ["/sample.zip/docs/a.md/", "/sample.zip/docs/a.md%2f"] {
        let (status, _, _) = call(app.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }

    let (status, headers, body) =
        call(app.clone(), Method::GET, "/sample.zip/docs/a.md?download=1").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("attachment")
    );
    assert!(String::from_utf8(body).unwrap().contains("# Archive A"));

    let (status, headers, _) = call(app.clone(), Method::GET, "/sample.zip?download=1").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("attachment")
    );

    // A nested archive behaves like the outer container: the bare URL
    // redirects into its virtual root and `?download=1` downloads the
    // inner archive bytes without extracting it.
    let (status, headers, _) = call(app.clone(), Method::GET, "/sample.zip/inner.zip").await;
    assert_eq!(status, StatusCode::MOVED_PERMANENTLY);
    assert_eq!(
        headers.get(header::LOCATION).unwrap(),
        "/sample.zip/inner.zip/"
    );
    let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/inner.zip/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("inner.txt"), "{html}");
    assert!(html.contains("class=\"current\">inner.zip"), "{html}");
    assert!(
        html.contains("href=\"/sample.zip/inner.zip?download=1\""),
        "{html}"
    );
    let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/inner.zip/inner.txt").await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8(body).unwrap().contains("nested inner"));
    let (status, headers, body) =
        call(app.clone(), Method::GET, "/sample.zip/inner.zip?download=1").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("attachment")
    );
    assert!(body.starts_with(b"PK"), "inner archive bytes");

    // A corrupt inner archive reports a readable error instead of a
    // generic 404.
    let (status, _, body) = call(app.clone(), Method::GET, "/broken-nested.zip/broken.zip/").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    let html = String::from_utf8(body).unwrap();
    assert!(
        html.contains("压缩包已损坏或不完整"),
        "broken nested archive keeps a classified preview error page: {html}"
    );
    assert!(
        !html.contains("invalid Zip archive"),
        "raw zip errors are not echoed to the page: {html}"
    );

    let (status, _, body) = call(app.clone(), Method::GET, "/sample.tar.gz/docs/a.md").await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8(body).unwrap().contains("Tar A"));

    for (name, label) in [
        ("sample.tar", "tar ·"),
        ("sample.tar.bz2", "tar.bz2 ·"),
        ("sample.tar.xz", "tar.xz ·"),
    ] {
        let (status, _, body) = call(app.clone(), Method::GET, &format!("/{name}/")).await;
        assert_eq!(status, StatusCode::OK, "{name}");
        assert!(
            String::from_utf8(body).unwrap().contains(label),
            "{name} label"
        );
        let (status, _, body) = call(app.clone(), Method::GET, &format!("/{name}/docs/a.md")).await;
        assert_eq!(status, StatusCode::OK, "{name}");
        assert!(
            String::from_utf8(body).unwrap().contains("Archive A"),
            "{name} entry"
        );
    }

    let (status, _, body) = call(app.clone(), Method::GET, "/sample.jar/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("class=\"current\">sample.jar"), "{html}");
    assert!(html.contains("META-INF"), "{html}");
    let (status, _, body) =
        call(app.clone(), Method::GET, "/sample.jar/META-INF/MANIFEST.MF").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        String::from_utf8(body)
            .unwrap()
            .contains("Manifest-Version")
    );

    let (status, _, body) = call(app.clone(), Method::GET, "/sample.epub/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        String::from_utf8(body)
            .unwrap()
            .contains("class=\"current\">sample.epub")
    );
    let (status, headers, body) = call(
        app.clone(),
        Method::GET,
        "/sample.epub/OEBPS/chapter1.xhtml",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "application/xhtml+xml"
    );
    assert!(!headers.contains_key("Content-Security-Policy"));
    let raw = String::from_utf8(body).unwrap();
    assert!(raw.contains("xhtmlneedle"), "{raw}");
    let (status, headers, body) = call(
        app.clone(),
        Method::GET,
        "/sample.epub/OEBPS/chapter1.xhtml?raw=1",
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
    let source = String::from_utf8(body).unwrap();
    assert!(source.contains("class=\"source-wrap\""), "{source}");
    assert!(source.contains(">XHTML<"), "{source}");
    assert!(
        source.contains("href=\"/sample.epub/OEBPS/chapter1.xhtml\""),
        "{source}"
    );
    let (_, _, body) = call(app.clone(), Method::GET, "/sample.epub/OEBPS/").await;
    let html = String::from_utf8(body).unwrap();
    assert!(
        html.contains("href=\"/sample.epub/OEBPS/chapter1.xhtml?raw=1\""),
        "{html}"
    );

    // Archive `.xhtml` / `.xht` entries follow the same trusted raw
    // preview, and archive `.mf` stays source-only.
    for (name, needle) in [
        ("page.xhtml", "xhtmlzipneedle"),
        ("page.xht", "xhtzipneedle"),
    ] {
        let uri = format!("/xhtml.zip/{name}");
        let (status, headers, body) = call(app.clone(), Method::GET, &uri).await;
        assert_eq!(status, StatusCode::OK, "{name}");
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "application/xhtml+xml",
            "{name}"
        );
        assert!(!headers.contains_key("Content-Security-Policy"), "{name}");
        let raw = String::from_utf8(body).unwrap();
        assert!(raw.contains(needle), "{name}: {raw}");
        let (status, _, body) = call(app.clone(), Method::GET, &format!("{uri}?raw=1")).await;
        assert_eq!(status, StatusCode::OK, "{name}");
        let source = String::from_utf8(body).unwrap();
        assert!(source.contains("class=\"source-wrap\""), "{name}: {source}");
        assert!(source.contains(">XHTML<"), "{name}: {source}");
        assert!(
            source.contains(&format!("href=\"{uri}\"")),
            "{name}: {source}"
        );
    }
    let (_, _, body) = call(app.clone(), Method::GET, "/xhtml.zip/manifest.mf").await;
    let source = String::from_utf8(body).unwrap();
    assert!(source.contains("class=\"source-wrap\""), "{source}");
    assert!(!source.contains(">预览<"), "{source}");
    assert!(source.contains("Manifest-Version"), "{source}");

    let (status, _, body) = call(app.clone(), Method::GET, "/sample.cbz/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        String::from_utf8(body)
            .unwrap()
            .contains("class=\"current\">sample.cbz")
    );
    let (status, headers, _) = call(app.clone(), Method::GET, "/sample.cbz/page-01.png").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("image/png")
    );

    let (status, _, body) = call(app.clone(), Method::GET, "/high-dict.tar.xz/").await;
    assert!(
        matches!(
            status,
            StatusCode::BAD_REQUEST | StatusCode::PAYLOAD_TOO_LARGE
        ),
        "{status}"
    );
    let html = String::from_utf8_lossy(&body);
    assert!(html.contains("压缩包超出资源限制"), "{html}");
    assert!(!html.contains("mem_limit"), "{html}");

    let (status, headers, body) =
        call(app.clone(), Method::GET, "/sample.tar/inner.zip?download=1").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("application/zip")
    );
    assert!(body.starts_with(b"PK"), "tar-nested zip bytes");
    let (status, _, body) = call(app.clone(), Method::GET, "/sample.tar/inner.zip/inner.txt").await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8(body).unwrap().contains("inner"));

    let (status, _, body) = call(app.clone(), Method::GET, "/sample.7z/docs/a.md").await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8(body).unwrap().contains("Seven A"));

    // A real directory named `not.zip` is a directory, not an archive.
    let (status, _, body) = call(app, Method::GET, "/not.zip/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("real.txt"), "{html}");
    assert!(!html.contains("下载压缩包"), "{html}");
}

#[tokio::test]
async fn archive_container_bypasses_max_preview() {
    let dir = archive_fixture();
    let app = app(state(dir.path(), false, 5, 0));
    let (status, _, _) = call(app.clone(), Method::GET, "/sample.zip/").await;
    assert_eq!(status, StatusCode::OK);
    let (status, headers, body) = call(app.clone(), Method::GET, "/sample.zip/docs/a.md").await;
    assert_eq!(status, StatusCode::OK);
    assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("data-source-lite=\"1\""), "{html}");
    assert!(html.contains("Archive A"), "{html}");
}

#[tokio::test]
async fn archive_rejects_bad_paths() {
    let dir = archive_fixture();
    write_zip(
        &dir.path().join("evil.zip"),
        &[("../escape.txt", b"escaped\n")],
    );
    let app = app(state(dir.path(), false, 0, 0));

    let (status, _, body) = call(app.clone(), Method::GET, "/evil.zip/").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(String::from_utf8(body).unwrap().contains("越界路径"));

    let (status, _, _) = call(app.clone(), Method::GET, "/sample.zip/../a.md").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    let too_big = dir.path().join("too-big.zip");
    let file = std::fs::File::create(&too_big).unwrap();
    file.set_len(200 * 1024 * 1024 + 1).unwrap();
    let (status, _, body) = call(app.clone(), Method::GET, "/too-big.zip/").await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("压缩包超出资源限制"), "{html}");
    assert!(html.contains("压缩包超过 200 MB 上限"), "{html}");
    assert!(!html.contains("页面不存在"), "{html}");

    let (status, _, _) = call(app, Method::GET, "/sample.zip/docs/../docs/a.md").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn archive_is_hidden_in_safe_mode() {
    let dir = archive_fixture();
    let app = app(state(dir.path(), true, 0, 0));
    for uri in [
        "/sample.zip",
        "/sample.zip/",
        "/sample.zip/docs/a.md",
        "/sample.epub",
        "/sample.epub/",
        "/sample.tar.xz/",
    ] {
        let (status, _, _) = call(app.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }
}

#[tokio::test]
async fn archive_markdown_uses_trust_interstitial() {
    let dir = archive_fixture();
    let app = app(state_untrusted(dir.path(), false, 0, 0));
    let (status, _, body) = call(app.clone(), Method::GET, "/sample.zip/docs/a.md").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("仍要打开"), "{html}");
    let start = html.find("?open=").unwrap() + "?open=".len();
    let end = html[start..].find('"').unwrap() + start;
    let token = &html[start..end];
    let (status, _, body) = call(
        app,
        Method::GET,
        &format!("/sample.zip/docs/a.md?open={token}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8(body).unwrap().contains("Archive A"));
}

#[tokio::test]
async fn archive_html_entry_uses_second_origin() {
    let dir = archive_fixture();
    let state = state_untrusted(dir.path(), false, 0, 0).with_html_port(Some(8001));
    let app = app(state.clone());
    let static_app = app_static(state);

    let (status, headers, _) = call(app.clone(), Method::GET, "/sample.zip/docs/page.html").await;
    assert_eq!(status, StatusCode::FOUND);
    assert_eq!(
        headers.get(header::LOCATION).unwrap().to_str().unwrap(),
        "http://127.0.0.1:8001/sample.zip/docs/page.html"
    );

    let (status, headers, body) = call(static_app.clone(), Method::GET, "/sample.zip").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("zip")
    );
    assert!(body.starts_with(b"PK"), "archive bytes");

    let (status, _, _) = call(static_app.clone(), Method::GET, "/sample.zip/").await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    let (status, _, body) = call(
        static_app.clone(),
        Method::GET,
        "/sample.zip/docs/page.html",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.starts_with("<!doctype html>"), "{html}");
    assert!(html.contains("<h1>Archive HTML</h1>"), "{html}");
    assert!(!html.contains("more-btn"), "{html}");
    assert!(!html.contains("<iframe"), "{html}");

    // Archive `.xhtml` / `.xht` entries hand off to the second origin and
    // keep `application/xhtml+xml` on the static mirror.
    for (name, needle) in [
        ("page.xhtml", "xhtmlzipneedle"),
        ("page.xht", "xhtzipneedle"),
    ] {
        let uri = format!("/xhtml.zip/{name}");
        let (status, headers, _) = call(app.clone(), Method::GET, &uri).await;
        assert_eq!(status, StatusCode::FOUND, "{name}");
        assert_eq!(
            headers.get(header::LOCATION).unwrap().to_str().unwrap(),
            format!("http://127.0.0.1:8001{uri}")
        );
        let (status, headers, body) = call(static_app.clone(), Method::GET, &uri).await;
        assert_eq!(status, StatusCode::OK, "{name}");
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "application/xhtml+xml",
            "{name}"
        );
        assert!(!headers.contains_key("Content-Security-Policy"), "{name}");
        let raw = String::from_utf8(body).unwrap();
        assert!(raw.contains(needle), "{name}: {raw}");
        assert!(!raw.contains("more-btn"), "{name}: {raw}");
    }
}

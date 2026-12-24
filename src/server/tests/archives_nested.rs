use super::*;

#[tokio::test]
async fn archive_nested_layers_respect_depth_limit() {
    let dir = archive_fixture();
    let router = app(state(dir.path(), false, 0, 0));

    // Default depth 2: outer + one nested archive.
    let (status, headers, _) = call(router.clone(), Method::GET, "/nested.zip/inner.zip").await;
    assert_eq!(status, StatusCode::MOVED_PERMANENTLY);
    assert_eq!(
        headers.get(header::LOCATION).unwrap(),
        "/nested.zip/inner.zip/"
    );
    let (status, _, body) = call(router.clone(), Method::GET, "/nested.zip/inner.zip/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("note.md"), "{html}");
    assert!(html.contains("deep.zip"), "{html}");
    assert!(html.contains("href=\"/nested.zip/\""), "outer breadcrumb");
    assert!(html.contains("class=\"current\">inner.zip"), "{html}");
    assert!(
        html.contains("href=\"/nested.zip/inner.zip?download=1\""),
        "nested container download points at the inner archive"
    );
    assert!(html.contains("archive-depth-notice"), "{html}");
    assert!(html.contains("已达到压缩包最大嵌套层数（2 层）"), "{html}");

    let (status, _, body) =
        call(router.clone(), Method::GET, "/nested.zip/inner.zip/note.md").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("<article"), "nested markdown rendered");
    assert!(html.contains("Inner note"), "{html}");
    assert!(
        html.contains("src=\"/nested.zip/inner.zip/pic.png\""),
        "relative image rewritten inside nested archive"
    );
    assert!(
        html.contains("href=\"/nested.zip/inner.zip/deep.zip/deep.md\""),
        "relative link rewritten inside nested archive"
    );
    assert!(
        html.contains("href=\"/nested.zip/inner.zip/docs/sub/b.md\""),
        "{html}"
    );

    let (status, headers, _) =
        call(router.clone(), Method::GET, "/nested.zip/inner.zip/pic.png").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("image/png")
    );
    let (status, headers, body) = call(
        router.clone(),
        Method::GET,
        "/nested.zip/inner.zip/page.html",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "text/html"
    );
    assert!(
        String::from_utf8(body)
            .unwrap()
            .contains("<h1>Nested HTML</h1>")
    );

    // Directories, breadcrumbs and folder download inside the nested layer.
    let (status, _, body) = call(router.clone(), Method::GET, "/nested.zip/inner.zip/docs/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(
        html.contains("href=\"/nested.zip/inner.zip/docs/sub/\""),
        "{html}"
    );
    assert!(
        html.contains("href=\"/nested.zip/inner.zip/docs/sub/?download=zip\""),
        "{html}"
    );
    assert!(
        html.contains("href=\"/nested.zip/inner.zip/\""),
        "nested directory breadcrumb"
    );
    let (status, headers, body) = call(
        router.clone(),
        Method::GET,
        "/nested.zip/inner.zip/docs/?download=zip",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("application/zip")
    );
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(body)).unwrap();
    let names: Vec<String> = (0..archive.len())
        .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
        .collect();
    assert!(names.contains(&"docs/a.md".to_string()), "{names:?}");
    assert!(names.contains(&"docs/sub/b.md".to_string()), "{names:?}");

    // Level 3 is past the default limit: ordinary file, no deeper path.
    let (status, headers, _) = call(
        router.clone(),
        Method::GET,
        "/nested.zip/inner.zip/deep.zip",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("application/zip")
    );
    for uri in [
        "/nested.zip/inner.zip/deep.zip/",
        "/nested.zip/inner.zip/deep.zip/deep.md",
    ] {
        let (status, _, _) = call(router.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }

    // Depth 3 enters deep.zip; deeper.zip becomes the boundary.
    let depth3 = app(state(dir.path(), false, 0, 0).with_archive_max_depth(3));
    let (status, _, body) = call(
        depth3.clone(),
        Method::GET,
        "/nested.zip/inner.zip/deep.zip/",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("deep.md"), "{html}");
    assert!(html.contains("deeper.zip"), "{html}");
    assert!(html.contains("已达到压缩包最大嵌套层数（3 层）"), "{html}");
    assert!(
        html.contains("href=\"/nested.zip/inner.zip/deep.zip/deeper.zip?download=1\""),
        "{html}"
    );
    let (status, _, body) = call(
        depth3.clone(),
        Method::GET,
        "/nested.zip/inner.zip/deep.zip/deep.md",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("Deep markdown"), "{html}");
    assert!(
        html.contains("href=\"/nested.zip/inner.zip/note.md\""),
        "parent-relative link from the deep layer"
    );
    let (status, headers, _) = call(
        depth3.clone(),
        Method::GET,
        "/nested.zip/inner.zip/deep.zip/deeper.zip",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("application/zip")
    );
    let (status, _, _) = call(
        depth3,
        Method::GET,
        "/nested.zip/inner.zip/deep.zip/deeper.zip/deeper.md",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // A tar.gz nested inside the outer ZIP uses the same lazy layer walk;
    // a tar outer with a nested ZIP also walks into the inner ZIP.
    let (status, _, body) =
        call(router.clone(), Method::GET, "/nested-tar.zip/inner.tar.gz/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8(body).unwrap().contains("inside.md"));
    let (status, _, body) = call(
        router.clone(),
        Method::GET,
        "/nested-tar.zip/inner.tar.gz/inside.md",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("Tar inside"), "{html}");
    assert!(
        html.contains("src=\"/nested-tar.zip/inner.tar.gz/pic.png\""),
        "{html}"
    );
    let (status, _, _) = call(
        router.clone(),
        Method::GET,
        "/nested-tar.zip/inner.tar.gz/pic.png",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let (status, _, body) = call(
        router.clone(),
        Method::GET,
        "/sample.tar/inner.zip/inner.txt",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8(body).unwrap().contains("inner"));

    // Depth 5 reaches the deepest fixture layer; layer 6 is a file again.
    let depth5 = app(state(dir.path(), false, 0, 0).with_archive_max_depth(5));
    let (status, _, body) = call(
        depth5.clone(),
        Method::GET,
        "/nested.zip/inner.zip/deep.zip/deeper.zip/deepest.zip/deepest.md",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        String::from_utf8(body)
            .unwrap()
            .contains("Deepest markdown")
    );
    let (status, headers, _) = call(
        depth5.clone(),
        Method::GET,
        "/nested.zip/inner.zip/deep.zip/deeper.zip/deepest.zip/beyond.zip",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("application/zip")
    );
    let (status, _, _) = call(
        depth5,
        Method::GET,
        "/nested.zip/inner.zip/deep.zip/deeper.zip/deepest.zip/beyond.zip/beyond.md",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);

    // Depth 1 keeps the old single-container behavior.
    let depth1 = app(state(dir.path(), false, 0, 0).with_archive_max_depth(1));
    let (status, headers, _) = call(depth1.clone(), Method::GET, "/nested.zip/inner.zip").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("application/zip")
    );
    let (status, _, _) = call(depth1.clone(), Method::GET, "/nested.zip/inner.zip/").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _, body) = call(depth1, Method::GET, "/nested.zip/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        String::from_utf8(body)
            .unwrap()
            .contains("archive-depth-notice")
    );
}

#[tokio::test]
async fn archive_nested_layers_keep_security_and_budget() {
    let dir = archive_fixture();
    let app = app(state(dir.path(), false, 0, 0));

    // Every layer keeps the 100 MB single-entry budget.
    let (status, _, body) = call(app.clone(), Method::GET, "/nested-budget.zip/big.tar/").await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("压缩包超出资源限制"), "{html}");
    assert!(html.contains("100 MB"), "{html}");

    // Traversal inside a nested archive is rejected; the outer archive
    // itself still previews.
    let (status, _, body) =
        call(app.clone(), Method::GET, "/evil-nested.zip/inner-evil.zip/").await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(String::from_utf8(body).unwrap().contains("越界路径"));
    let (status, _, body) = call(app.clone(), Method::GET, "/evil-nested.zip/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8(body).unwrap().contains("inner-evil.zip"));

    // Untrusted roots skip links per layer and aggregate the skip counts.
    let untrusted = self::app(state_untrusted(dir.path(), false, 0, 0));
    let (status, _, body) = call(untrusted.clone(), Method::GET, "/nested-links.zip/").await;
    assert_eq!(status, StatusCode::OK);
    let outer = String::from_utf8(body).unwrap();
    assert!(
        outer.contains("已跳过 1 个无法处理的文件（链接文件 1）"),
        "{outer}"
    );
    let (status, _, body) = call(
        untrusted.clone(),
        Method::GET,
        "/nested-links.zip/inner-links.zip/",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let inner = String::from_utf8(body).unwrap();
    assert!(
        inner.contains("已跳过 3 个无法处理的文件（链接文件 2、特殊文件 1）"),
        "{inner}"
    );
    for uri in [
        "/nested-links.zip/outer-link",
        "/nested-links.zip/inner-links.zip/leak",
        "/nested-links.zip/inner-links.zip/pipe",
    ] {
        let (status, _, _) = call(untrusted.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }

    // Trusted roots materialize the symlinks; the followed counts and the
    // still-skipped FIFO count both aggregate across nested layers.
    #[cfg(unix)]
    {
        let (status, _, body) = call(app.clone(), Method::GET, "/nested-links.zip/").await;
        assert_eq!(status, StatusCode::OK);
        let outer = String::from_utf8(body).unwrap();
        assert!(
            outer.contains("已在信任模式下处理 1 个链接文件：1 个链接可能指向压缩包以外的文件"),
            "{outer}"
        );
        assert_eq!(
            call(app.clone(), Method::GET, "/nested-links.zip/outer-link")
                .await
                .0,
            StatusCode::OK
        );
        let (status, _, body) = call(
            app.clone(),
            Method::GET,
            "/nested-links.zip/inner-links.zip/",
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        let inner = String::from_utf8(body).unwrap();
        assert!(
            inner.contains("已在信任模式下处理 2 个链接文件：2 个链接可能指向压缩包以外的文件"),
            "{inner}"
        );
        assert!(
            inner.contains("已跳过 1 个无法处理的文件（特殊文件 1）"),
            "{inner}"
        );
        let (status, _, body) = call(
            app.clone(),
            Method::GET,
            "/nested-links.zip/inner-links.zip/leak",
        )
        .await;
        assert_eq!(status, StatusCode::OK);
        assert!(String::from_utf8(body).unwrap().contains("root:"));
        let (status, _, _) = call(
            app.clone(),
            Method::GET,
            "/nested-links.zip/inner-links.zip/pipe",
        )
        .await;
        assert_eq!(status, StatusCode::NOT_FOUND);
    }
    let (status, _, body) = call(
        app.clone(),
        Method::GET,
        "/nested-links.zip/inner-links.zip/ok.md",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        String::from_utf8(body)
            .unwrap()
            .contains("Safe inner entry")
    );

    // `..` anywhere in or after a nested archive is rejected.
    for uri in [
        "/nested.zip/inner.zip/../outer.md",
        "/nested.zip/inner.zip/docs/../../note.md",
        "/nested.zip/inner.zip/%2e%2e/outer.md",
        "/nested.zip/../sample.zip/",
    ] {
        let (status, _, _) = call(app.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}");
    }
}

#[tokio::test]
async fn archive_nested_layers_keep_trust_and_safe_modes() {
    let dir = archive_fixture();
    let untrusted_app = app(state_untrusted(dir.path(), false, 0, 0));
    let (status, _, body) = call(
        untrusted_app.clone(),
        Method::GET,
        "/nested.zip/inner.zip/note.md",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("仍要打开"), "{html}");
    let start = html.find("?open=").unwrap() + "?open=".len();
    let end = html[start..].find('"').unwrap() + start;
    let token = &html[start..end];
    let (status, _, body) = call(
        untrusted_app,
        Method::GET,
        &format!("/nested.zip/inner.zip/note.md?open={token}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8(body).unwrap().contains("Inner note"));

    let html_state = state_untrusted(dir.path(), false, 0, 0).with_html_port(Some(8001));
    let html_app = app(html_state.clone());
    let static_app = app_static(html_state);
    let (status, headers, _) = call(html_app, Method::GET, "/nested.zip/inner.zip/page.html").await;
    assert_eq!(status, StatusCode::FOUND);
    assert_eq!(
        headers.get(header::LOCATION).unwrap().to_str().unwrap(),
        "http://127.0.0.1:8001/nested.zip/inner.zip/page.html"
    );
    let (status, headers, body) = call(
        static_app.clone(),
        Method::GET,
        "/nested.zip/inner.zip/page.html",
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
    assert!(
        String::from_utf8(body)
            .unwrap()
            .contains("<h1>Nested HTML</h1>")
    );
    let (status, headers, body) = call(
        static_app.clone(),
        Method::GET,
        "/nested.zip/inner.zip/style.css",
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
    assert_eq!(String::from_utf8(body).unwrap(), "body { color: blue; }\n");
    let (status, _, _) = call(static_app.clone(), Method::GET, "/nested.zip/inner.zip/").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (status, _, body) = call(static_app, Method::GET, "/nested.zip/inner.zip").await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.starts_with(b"PK"), "static mirror of nested container");

    let safe = app(state(dir.path(), true, 0, 0));
    for uri in [
        "/nested.zip/",
        "/nested.zip/inner.zip",
        "/nested.zip/inner.zip/note.md",
        "/nested.zip/inner.zip/pic.png",
    ] {
        let (status, _, _) = call(safe.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }
}

use super::*;

#[test]
fn fetch_kind_handles_legacy_wildcard_accept() {
    let mut headers = HeaderMap::new();
    headers.insert(header::ACCEPT, "*/*".parse().unwrap());
    for file in ["docs.js", "data.json", "style.css", "app.webmanifest"] {
        assert_eq!(
            fetch_kind(&headers, Path::new(file)),
            FetchKind::Subresource,
            "{file}"
        );
    }
    for file in ["note.md", "note.txt", "page.html"] {
        assert_eq!(
            fetch_kind(&headers, Path::new(file)),
            FetchKind::Navigation,
            "{file}"
        );
    }

    headers.insert(
        header::ACCEPT,
        "text/html,application/xhtml+xml".parse().unwrap(),
    );
    assert_eq!(
        fetch_kind(&headers, Path::new("docs.js")),
        FetchKind::Navigation
    );

    // A client that sends no Accept at all keeps the old navigation
    // behavior; only the explicit `*/*` shape is treated as a legacy
    // subresource request.
    let headers = HeaderMap::new();
    assert_eq!(
        fetch_kind(&headers, Path::new("docs.js")),
        FetchKind::Navigation
    );
}

#[test]
fn fetch_kind_prefers_fetch_metadata() {
    let mut headers = HeaderMap::new();
    headers.insert(header::ACCEPT, "*/*".parse().unwrap());
    headers.insert("sec-fetch-dest", "script".parse().unwrap());
    assert_eq!(
        fetch_kind(&headers, Path::new("docs.js")),
        FetchKind::Subresource
    );
    headers.insert("sec-fetch-dest", "document".parse().unwrap());
    assert_eq!(
        fetch_kind(&headers, Path::new("docs.js")),
        FetchKind::Navigation
    );

    let mut headers = HeaderMap::new();
    headers.insert(header::ACCEPT, "text/html".parse().unwrap());
    headers.insert("sec-fetch-mode", "no-cors".parse().unwrap());
    assert_eq!(
        fetch_kind(&headers, Path::new("docs.js")),
        FetchKind::Subresource
    );
    headers.insert("sec-fetch-mode", "navigate".parse().unwrap());
    assert_eq!(
        fetch_kind(&headers, Path::new("docs.js")),
        FetchKind::Navigation
    );
}

#[tokio::test]
async fn html_untrusted_redirects_to_second_origin() {
    let dir = fixture();
    let state = state_untrusted(dir.path(), false, 0, 0).with_html_port(Some(8001));
    let app = app(state.clone());
    let static_app = app_static(state);

    let (status, headers, _) = call_with_headers(
        app.clone(),
        Method::GET,
        "/page.html",
        &[("Host", "localhost:8000")],
    )
    .await;
    assert_eq!(status, StatusCode::FOUND);
    assert_eq!(
        headers.get(header::LOCATION).unwrap().to_str().unwrap(),
        "http://localhost:8001/page.html"
    );

    // <object>/<embed> frame navigations must not bypass the handoff.
    let (status, headers, _) = call_with_headers(
        app.clone(),
        Method::GET,
        "/page.html",
        &[("Host", "localhost:8000"), ("Sec-Fetch-Dest", "iframe")],
    )
    .await;
    assert_eq!(status, StatusCode::FOUND);
    assert_eq!(
        headers.get(header::LOCATION).unwrap().to_str().unwrap(),
        "http://localhost:8001/page.html"
    );

    // The obsolete ?view=1 parameter follows the same handoff and is dropped.
    let (status, headers, _) = call_with_headers(
        app.clone(),
        Method::GET,
        "/page.html?view=1",
        &[("Host", "localhost:8000")],
    )
    .await;
    assert_eq!(status, StatusCode::FOUND);
    assert_eq!(
        headers.get(header::LOCATION).unwrap().to_str().unwrap(),
        "http://localhost:8001/page.html"
    );

    // ?raw=1 stays on the main origin and links its preview tab to the
    // second origin.
    let (status, _, body) = call_with_headers(
        app.clone(),
        Method::GET,
        "/page.html?raw=1",
        &[("Host", "localhost:8000")],
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("more-panel"), "{html}");
    assert!(
        html.contains("href=\"http://localhost:8001/page.html\""),
        "{html}"
    );
    assert!(html.contains("id=\"L1\""), "{html}");
    assert!(!html.contains("<iframe"), "{html}");

    // The static origin serves the original document, not the source page
    // and not an mirador shell.
    let (status, headers, body) = call(static_app.clone(), Method::GET, "/page.html").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "text/html"
    );
    assert!(!headers.contains_key("Content-Security-Policy"));
    let html = String::from_utf8(body).unwrap();
    assert!(html.starts_with("<!doctype html>"), "{html}");
    assert!(html.contains("<h1>Page</h1>"), "{html}");
    assert!(!html.contains("more-btn"), "{html}");
    assert!(!html.contains("<iframe"), "{html}");

    // Real asset MIME on the static origin.
    let (status, headers, body) = call(static_app.clone(), Method::GET, "/style.css").await;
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

    // Directories and mirador's internal routes do not exist there.
    for uri in [
        "/",
        "/sub/",
        "/_nav?__mirador=nav",
        "/search?__mirador=search",
    ] {
        let (status, _, body) = call(static_app.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        let text = String::from_utf8(body).unwrap();
        assert!(!text.contains("mirador"), "{uri}: {text}");
    }

    // Static errors still honour HEAD.
    let (status, headers, body) = call(static_app.clone(), Method::HEAD, "/missing").await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert!(body.is_empty());
    assert!(headers.contains_key(header::CONTENT_LENGTH));

    // SVG keeps the existing direct-navigation sandbox CSP.
    let (status, headers, _) = call(static_app.clone(), Method::GET, "/evil.svg").await;
    assert_eq!(status, StatusCode::OK);
    let csp = headers
        .get("Content-Security-Policy")
        .unwrap()
        .to_str()
        .unwrap();
    assert!(csp.starts_with("sandbox"), "{csp}");

    // The main origin still treats CSS as a subresource when an HTML page
    // asks for it, and still shows the source page for a document
    // navigation.
    let (status, headers, body) = call_with_headers(
        app.clone(),
        Method::GET,
        "/style.css",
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

    let (status, headers, body) = call(app.clone(), Method::GET, "/style.css").await;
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
            .contains("<h1>style.css</h1>")
    );

    // Directory listing keeps the source entry.
    let (_, _, body) = call(app, Method::GET, "/").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("href=\"/page.html?raw=1\""), "{html}");
    assert!(html.contains("查看 page.html 源码"), "{html}");
}

#[tokio::test]
async fn html_second_origin_unavailable_falls_back_to_source() {
    let dir = fixture();
    let app = app(state_untrusted(dir.path(), false, 0, 0));

    let (status, headers, body) = call(app.clone(), Method::GET, "/page.html").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
        "text/html; charset=utf-8"
    );
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("HTML 第二 origin 未启动"), "{html}");
    assert!(html.contains("<h1>page.html</h1>"), "{html}");
    assert!(!html.contains("<iframe"), "{html}");
}

#[test]
fn html_origin_helpers_strip_ports_and_keep_ipv6() {
    assert_eq!(host_without_port("localhost:8000"), "localhost");
    assert_eq!(host_without_port("[::1]:8000"), "[::1]");
    assert_eq!(host_without_port("example.com"), "example.com");
    assert_eq!(
        html_redirect_location(
            "http://localhost:8001",
            &"/a%20b.html?x=1&view=1".parse().unwrap()
        ),
        "http://localhost:8001/a%20b.html?x=1"
    );
    let tls_state = AppState::new(
        PathBuf::from("."),
        false,
        false,
        0,
        TrustState::new(true, 0),
    )
    .with_html_port(Some(8443))
    .with_tls(true);
    let mut headers = HeaderMap::new();
    headers.insert(header::HOST, "localhost:8443".parse().unwrap());
    assert_eq!(
        html_origin(&tls_state, &headers).as_deref(),
        Some("https://localhost:8443")
    );
}

#[test]
fn https_redirect_keeps_host_port_path_query_and_method() {
    let local: std::net::SocketAddr = "127.0.0.1:8443".parse().unwrap();
    let get = "GET /doc.md?x=1 HTTP/1.1\r\nHost: 127.0.0.1:8443\r\n\r\n";
    let response = https_redirect_response(get, local).unwrap();
    assert!(
        response.starts_with("HTTP/1.1 308 Permanent Redirect\r\n"),
        "{response}"
    );
    assert!(
        response.contains("Location: https://127.0.0.1:8443/doc.md?x=1\r\n"),
        "{response}"
    );
    let post = "POST /a/file.md HTTP/1.1\r\nHost: localhost:9443\r\nContent-Length: 3\r\n\r\nabc";
    let response = https_redirect_response(post, local).unwrap();
    assert!(
        response.contains("Location: https://localhost:9443/a/file.md\r\n"),
        "{response}"
    );
    let no_port = "HEAD /x HTTP/1.1\r\nHost: example.test\r\n\r\n";
    let response = https_redirect_response(no_port, local).unwrap();
    assert!(
        response.contains("Location: https://example.test:8443/x\r\n"),
        "{response}"
    );
    let no_host = "GET /x?y=2 HTTP/1.0\r\n\r\n";
    let response = https_redirect_response(no_host, local).unwrap();
    assert!(
        response.contains("Location: https://127.0.0.1:8443/x?y=2\r\n"),
        "{response}"
    );
    let absolute = "GET http://example.test/p?q=1 HTTP/1.1\r\nHost: example.test:8443\r\n\r\n";
    let response = https_redirect_response(absolute, local).unwrap();
    assert!(
        response.contains("Location: https://example.test:8443/p?q=1\r\n"),
        "{response}"
    );
    assert!(https_redirect_response("not-http\r\n\r\n", local).is_none());
    let bad_host = "GET / HTTP/1.1\r\nHost: evil.test/path\r\n\r\n";
    assert!(https_redirect_response(bad_host, local).is_none());
}

#[tokio::test]
async fn trusted_html_is_served_raw() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));

    for uri in ["/page.html", "/page.html?view=1"] {
        let (status, headers, body) = call(app.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::OK);
        assert!(
            headers
                .get(header::CONTENT_TYPE)
                .unwrap()
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
        assert!(!headers.contains_key("Content-Security-Policy"));
        let html = String::from_utf8(body).unwrap();
        assert!(html.starts_with("<!doctype html>"), "{uri}: {html}");
        assert!(html.contains("<h1>Page</h1>"), "{uri}: {html}");
        assert!(!html.contains("more-btn"), "{uri}: {html}");
        assert!(!html.contains("<iframe"), "{uri}: {html}");
    }

    let (status, headers, body) = call_with_headers(
        app.clone(),
        Method::GET,
        "/page.html",
        &[("Sec-Fetch-Dest", "iframe")],
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!headers.contains_key("Content-Security-Policy"));
    assert!(
        String::from_utf8(body)
            .unwrap()
            .starts_with("<!doctype html>")
    );

    let (status, _, body) = call(app, Method::GET, "/page.html?raw=1").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("more-panel"), "{html}");
    assert!(html.contains("href=\"/page.html\""), "{html}");
    assert!(!html.contains("<iframe"), "{html}");
}

#[tokio::test]
async fn xhtml_preview_follows_html_trust_and_second_origin() {
    let dir = fixture();
    let trusted = app(state(dir.path(), false, 0, 0));
    for (name, needle) in [("page.xhtml", "xhtmlneedle"), ("page.xht", "xhtneedle")] {
        let (status, headers, body) = call(trusted.clone(), Method::GET, &format!("/{name}")).await;
        assert_eq!(status, StatusCode::OK, "{name}");
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "application/xhtml+xml",
            "{name}"
        );
        assert!(!headers.contains_key("Content-Security-Policy"), "{name}");
        let raw = String::from_utf8(body).unwrap();
        assert!(raw.starts_with("<?xml"), "{name}: {raw}");
        assert!(raw.contains(needle), "{name}: {raw}");
        assert!(!raw.contains("more-btn"), "{name}: {raw}");

        let (status, _, body) = call(trusted.clone(), Method::GET, &format!("/{name}?raw=1")).await;
        assert_eq!(status, StatusCode::OK, "{name}");
        let source = String::from_utf8(body).unwrap();
        assert!(source.contains("class=\"source-wrap\""), "{name}: {source}");
        assert!(source.contains(">XHTML<"), "{name}: {source}");
        assert!(
            source.contains(&format!("href=\"/{name}\"")),
            "{name}: {source}"
        );
        assert!(
            source.contains(&format!("<h1>{name}</h1>")),
            "{name}: {source}"
        );
        assert!(source.contains("id=\"L1\""), "{name}: {source}");

        let (status, headers, _) =
            call(trusted.clone(), Method::GET, &format!("/{name}?download=1")).await;
        assert_eq!(status, StatusCode::OK, "{name}");
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "application/xhtml+xml",
            "{name}"
        );
        assert!(
            headers
                .get(header::CONTENT_DISPOSITION)
                .unwrap()
                .to_str()
                .unwrap()
                .contains("attachment"),
            "{name}"
        );

        let (status, headers, _) = call_with_headers(
            trusted.clone(),
            Method::GET,
            &format!("/{name}"),
            &[("Sec-Fetch-Dest", "iframe")],
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{name}");
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "application/xhtml+xml",
            "{name}"
        );
        assert!(!headers.contains_key("Content-Security-Policy"), "{name}");

        // A file URL must not carry a trailing slash (literal or %2f).
        for uri in [format!("/{name}/"), format!("/{name}%2f")] {
            let (status, _, _) = call(trusted.clone(), Method::GET, &uri).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        }
    }

    // `.mf` stays a text source page: no raw XHTML/HTML handoff.
    let (status, headers, body) = call(trusted.clone(), Method::GET, "/manifest.mf").await;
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
    assert!(!source.contains(">预览<"), "{source}");
    assert!(source.contains("Manifest-Version"), "{source}");

    // Directory rows expose the source entry for xhtml/xht, but not .mf.
    let (_, _, body) = call(trusted, Method::GET, "/").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("href=\"/page.xhtml?raw=1\""), "{html}");
    assert!(html.contains("href=\"/page.xht?raw=1\""), "{html}");
    assert!(html.contains("查看 page.xhtml 源码"), "{html}");
    assert!(!html.contains("manifest.mf?raw=1"), "{html}");

    // Untrusted: 302 to the HTML second origin; the static mirror keeps
    // the XHTML media type and no mirador CSP/shell.
    let state = state_untrusted(dir.path(), false, 0, 0).with_html_port(Some(8001));
    let untrusted = app(state.clone());
    let static_app = app_static(state);
    for name in ["page.xhtml", "page.xht"] {
        for uri in [format!("/{name}"), format!("/{name}?view=1")] {
            let (status, headers, _) = call_with_headers(
                untrusted.clone(),
                Method::GET,
                &uri,
                &[("Host", "localhost:8000")],
            )
            .await;
            assert_eq!(status, StatusCode::FOUND, "{uri}");
            assert_eq!(
                headers.get(header::LOCATION).unwrap().to_str().unwrap(),
                format!("http://localhost:8001/{name}")
            );
        }

        let (status, _, body) = call_with_headers(
            untrusted.clone(),
            Method::GET,
            &format!("/{name}?raw=1"),
            &[("Host", "localhost:8000")],
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{name}");
        let source = String::from_utf8(body).unwrap();
        assert!(source.contains("class=\"source-wrap\""), "{name}: {source}");
        assert!(
            source.contains(&format!("href=\"http://localhost:8001/{name}\"")),
            "{name}: {source}"
        );

        let (status, headers, body) =
            call(static_app.clone(), Method::GET, &format!("/{name}")).await;
        assert_eq!(status, StatusCode::OK, "{name}");
        assert_eq!(
            headers.get(header::CONTENT_TYPE).unwrap().to_str().unwrap(),
            "application/xhtml+xml",
            "{name}"
        );
        assert!(!headers.contains_key("Content-Security-Policy"), "{name}");
        let raw = String::from_utf8(body).unwrap();
        assert!(raw.starts_with("<?xml"), "{name}: {raw}");
        assert!(!raw.contains("more-btn"), "{name}: {raw}");

        for uri in [format!("/{name}/"), format!("/{name}%2f")] {
            let (status, _, _) = call_with_headers(
                untrusted.clone(),
                Method::GET,
                &uri,
                &[("Host", "localhost:8000")],
            )
            .await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        }
    }
    let (status, _, body) = call_with_headers(
        untrusted.clone(),
        Method::GET,
        "/manifest.mf",
        &[("Host", "localhost:8000")],
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        String::from_utf8(body)
            .unwrap()
            .contains("class=\"source-wrap\"")
    );

    // No second origin: untrusted XHTML falls back to the source page.
    let fallback = app(state_untrusted(dir.path(), false, 0, 0));
    let (status, _, body) = call(fallback, Method::GET, "/page.xhtml").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("HTML 第二 origin 未启动"), "{html}");
    assert!(html.contains("class=\"source-wrap\""), "{html}");
}

#[tokio::test]
async fn html_safe_mode_is_source_only() {
    let dir = fixture();
    let app = app(state(dir.path(), true, 0, 0));
    for uri in [
        "/page.html",
        "/page.html?view=1",
        "/page.xhtml",
        "/page.xht",
        "/page.xhtml?view=1",
    ] {
        let (status, _, body) = call(app.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::OK);
        let html = String::from_utf8(body).unwrap();
        assert!(html.contains("class=\"source-wrap\""), "{uri}: {html}");
        assert!(!html.contains("<iframe"), "{uri}: {html}");
        assert!(!html.contains(">预览<"), "{uri}: {html}");
    }
    let (_, _, body) = call(app, Method::GET, "/").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("page.html"), "{html}");
    assert!(html.contains("page.xhtml"), "{html}");
    assert!(!html.contains("href=\"/page.html?raw=1\""), "{html}");
    assert!(!html.contains("href=\"/page.xhtml?raw=1\""), "{html}");
    assert!(!html.contains("manifest.mf"), "{html}");
}

#[tokio::test]
async fn svg_is_sandboxed() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, headers, body) = call(app, Method::GET, "/evil.svg").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        headers
            .get("Content-Security-Policy")
            .unwrap()
            .to_str()
            .unwrap(),
        SVG_SANDBOX_CSP
    );
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("image/svg+xml")
    );
    assert!(String::from_utf8(body).unwrap().contains("<script>"));
}

#[tokio::test]
async fn html_search_hits_open_source_lines() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(app, Method::GET, "/search?__mirador=search&q=HTML").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("href=\"/page.html?raw=1#L1\""), "{html}");
    assert!(html.contains("href=\"/page.html\""), "{html}");
    assert!(html.contains("href=\"/page.xhtml?raw=1#L1\""), "{html}");
}

#[tokio::test]
async fn subresources_bypass_max_preview() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 5, 0));
    let (status, headers, body) = call_with_headers(
        app.clone(),
        Method::GET,
        "/style.css",
        &[("Sec-Fetch-Dest", "style")],
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("text/css")
    );
    assert_eq!(String::from_utf8(body).unwrap(), "body { color: red; }\n");

    let (status, headers, _) = call_with_headers(
        app.clone(),
        Method::GET,
        "/img.png",
        &[("Sec-Fetch-Dest", "image")],
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!headers.contains_key(header::CONTENT_DISPOSITION));

    let (status, headers, body) = call(app, Method::GET, "/style.css").await;
    assert_eq!(status, StatusCode::OK);
    assert!(!headers.contains_key(header::CONTENT_DISPOSITION));
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("data-source-lite=\"1\""), "{html}");
    assert!(html.contains("body { color: red; }"), "{html}");
}

#[tokio::test]
async fn html_subresource_keeps_origin_handoff_and_safe_source() {
    let dir = fixture();
    let untrusted = app(state_untrusted(dir.path(), false, 0, 0).with_html_port(Some(8001)));
    for dest in ["empty", "script"] {
        let (status, headers, _) = call_with_headers(
            untrusted.clone(),
            Method::GET,
            "/page.html",
            &[("Host", "localhost:8000"), ("Sec-Fetch-Dest", dest)],
        )
        .await;
        assert_eq!(status, StatusCode::FOUND, "{dest}");
        assert_eq!(
            headers.get(header::LOCATION).unwrap().to_str().unwrap(),
            "http://localhost:8001/page.html"
        );
    }
    let safe = app(state(dir.path(), true, 0, 0));
    let (status, _, body) = call_with_headers(
        safe,
        Method::GET,
        "/page.html",
        &[("Sec-Fetch-Dest", "script")],
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("data-page=\"source\""), "{html}");
    assert!(!html.contains("<h1>Page</h1>"), "{html}");
}

#[test]
fn tls_listener_idle_connection_does_not_block_plain_redirect() {
    #[derive(Debug)]
    struct NoCert;
    impl rustls::server::ResolvesServerCert for NoCert {
        fn resolve(
            &self,
            _hello: rustls::server::ClientHello<'_>,
        ) -> Option<Arc<rustls::sign::CertifiedKey>> {
            None
        }
    }
    let runtime = tokio::runtime::Runtime::new().unwrap();
    runtime.block_on(async {
        #[allow(deprecated)]
        let provider = Arc::new(rustls::crypto::ring::default_provider());
        let config = rustls::ServerConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_cert_resolver(Arc::new(NoCert));
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
        let tcp = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = tcp.local_addr().unwrap();
        let mut listener = TlsListener::new(tcp, acceptor);
        let accept_task = tokio::spawn(async move {
            let _ = listener.accept().await;
        });
        let idle = tokio::net::TcpStream::connect(addr).await.unwrap();
        tokio::time::sleep(Duration::from_millis(50)).await;
        let mut plain = tokio::net::TcpStream::connect(addr).await.unwrap();
        plain
            .write_all(b"GET /x HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
            .await
            .unwrap();
        let mut response = Vec::new();
        tokio::time::timeout(Duration::from_secs(2), plain.read_to_end(&mut response))
            .await
            .expect("plain HTTP connection must not be blocked by an idle peer")
            .unwrap();
        let text = String::from_utf8_lossy(&response);
        assert!(text.contains("308 Permanent Redirect"), "{text}");
        drop(idle);
        accept_task.abort();
    });
}

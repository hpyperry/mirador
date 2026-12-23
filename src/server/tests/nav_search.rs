use super::*;

#[cfg(unix)]
#[tokio::test]
async fn nav_skips_unreadable_directories() {
    use std::os::unix::fs::PermissionsExt;
    let dir = fixture();
    let locked = dir.path().join("locked");
    std::fs::create_dir(&locked).unwrap();
    std::fs::write(locked.join("secret.md"), "secret\n").unwrap();
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o000)).unwrap();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(app, Method::GET, "/_nav?__mirador=nav").await;
    std::fs::set_permissions(&locked, std::fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(status, StatusCode::OK);
    let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(payload["partial"], true);
    assert!(
        payload["tree"]
            .as_array()
            .unwrap()
            .iter()
            .any(|node| node["name"] == "a.md")
    );
    assert!(!payload["tree"].as_array().unwrap().iter().any(|node| {
        node["name"] == "locked"
            && node["children"]
                .as_array()
                .is_some_and(|children| !children.is_empty())
    }));
}

#[tokio::test]
async fn nav_endpoint_lists_preloaded_tree_without_hidden_dirs() {
    let dir = fixture();
    std::fs::create_dir(dir.path().join(".hidden")).unwrap();
    std::fs::write(dir.path().join(".hidden").join("h.md"), "# hidden\n").unwrap();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, headers, body) = call(app, Method::GET, "/_nav?__mirador=nav").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("application/json")
    );
    let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(
        payload["root"],
        dir.path().file_name().unwrap().to_str().unwrap()
    );
    let tree = payload["tree"].as_array().unwrap();
    assert_eq!(tree[0]["type"], "dir", "directories sort first");
    assert!(
        tree.iter()
            .any(|node| node["name"] == "img.png" && node["file_kind"] == "image")
    );
    assert!(
        tree.iter()
            .any(|node| node["name"] == "bin.dat" && node["file_kind"] == "binary")
    );
    let sub = tree.iter().find(|node| node["name"] == "sub").unwrap();
    assert!(
        sub["children"]
            .as_array()
            .unwrap()
            .iter()
            .any(|node| node["name"] == "c.md")
    );
    assert!(!body.windows(8).any(|window| window == b".hidden"));

    let safe_app = super::app(state(dir.path(), true, 0, 0));
    let (status, _, safe_body) = call(safe_app, Method::GET, "/_nav?__mirador=nav").await;
    assert_eq!(status, StatusCode::OK);
    assert!(!safe_body.windows(7).any(|window| window == b"bin.dat"));
    assert!(safe_body.windows(7).any(|window| window == b"img.png"));
}

#[tokio::test]
async fn nav_preloads_three_levels_and_lazy_loads_deeper() {
    let dir = fixture();
    let root = dir.path();
    let level3 = root.join("l1/l2/l3");
    std::fs::create_dir_all(level3.join("l4")).unwrap();
    std::fs::write(level3.join("sibling.md"), "# sibling\n").unwrap();
    std::fs::write(level3.join("l4").join("deep.md"), "# deep\n").unwrap();
    let app = app(state(root, false, 0, 0));

    let (status, headers, body) = call(app.clone(), Method::GET, "/_nav?__mirador=nav").await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(headers.get(header::CACHE_CONTROL).unwrap(), "no-store");
    let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let tree = payload["tree"].as_array().unwrap();
    let l3 = nav_child(nav_child(nav_find(tree, "l1"), "l2"), "l3");
    assert!(
        l3.get("children").is_none(),
        "level 3 must be a placeholder"
    );
    assert!(
        !String::from_utf8_lossy(&body).contains("deep.md"),
        "level 4 must not be preloaded"
    );

    let (status, _, body) =
        call(app.clone(), Method::GET, "/_nav?__mirador=nav&dir=l1/l2/l3").await;
    assert_eq!(status, StatusCode::OK);
    let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let nodes = payload["nodes"].as_array().unwrap();
    let l4 = nav_find(nodes, "l4");
    assert!(
        l4.get("children").is_none(),
        "lazy response is one level only"
    );
    assert!(nav_find(nodes, "sibling.md")["type"] == "file");
    assert!(
        !String::from_utf8_lossy(&body).contains("deep.md"),
        "lazy response must not include grandchildren"
    );

    let (status, _, body) = call(app, Method::GET, "/_nav?__mirador=nav&dir=l1/l2/l3/l4").await;
    assert_eq!(status, StatusCode::OK);
    let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let nodes = payload["nodes"].as_array().unwrap();
    assert!(nav_find(nodes, "deep.md")["type"] == "file");
}

#[tokio::test]
async fn nav_active_spine_reveals_deep_current_file() {
    let dir = fixture();
    let root = dir.path();
    let level4 = root.join("l1/l2/l3/l4");
    std::fs::create_dir_all(level4.join("other")).unwrap();
    std::fs::write(level4.join("deep.md"), "# deep\n").unwrap();
    let app = app(state(root, false, 0, 0));

    let (status, _, body) = call(
        app.clone(),
        Method::GET,
        "/_nav?__mirador=nav&active=l1/l2/l3/l4/deep.md",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let tree = payload["tree"].as_array().unwrap();
    let l4 = nav_child(nav_child(nav_child(nav_find(tree, "l1"), "l2"), "l3"), "l4");
    let children = l4["children"].as_array().unwrap();
    assert!(nav_find(children, "deep.md")["type"] == "file");
    let other = nav_find(children, "other");
    assert!(
        other.get("children").is_none(),
        "siblings off the active spine stay lazy"
    );

    let (status, _, body) = call(
        app,
        Method::GET,
        "/_nav?__mirador=nav&active=../../outside.md",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(!String::from_utf8_lossy(&body).contains("outside.md"));
}

#[tokio::test]
async fn nav_lazy_dir_rejects_unsafe_paths() {
    let dir = fixture();
    let root = dir.path();
    std::fs::create_dir_all(root.join("l1/l2")).unwrap();
    std::fs::write(root.join("l1/l2/x.md"), "# x\n").unwrap();
    std::fs::create_dir_all(root.join(".hidden")).unwrap();
    std::fs::create_dir_all(root.join("node_modules")).unwrap();
    let app = app(state(root, false, 0, 0));

    for uri in [
        "/_nav?__mirador=nav&dir=..",
        "/_nav?__mirador=nav&dir=../",
        "/_nav?__mirador=nav&dir=l1/../../",
        "/_nav?__mirador=nav&dir=/etc",
        "/_nav?__mirador=nav&dir=a.md",
        "/_nav?__mirador=nav&dir=.hidden",
        "/_nav?__mirador=nav&dir=node_modules",
        "/_nav?__mirador=nav&dir=l1%5C..",
        "/_nav?__mirador=nav&dir=l1%00",
    ] {
        let (status, _, body) = call(app.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        assert!(
            !String::from_utf8_lossy(&body).contains("x.md"),
            "{uri} leaked a child"
        );
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let outside = tempfile::tempdir().unwrap();
        std::fs::write(outside.path().join("secret.md"), "secret\n").unwrap();
        symlink(outside.path(), root.join("outside")).unwrap();
        symlink(root.join("l1"), root.join("link")).unwrap();
        for uri in [
            "/_nav?__mirador=nav&dir=outside",
            "/_nav?__mirador=nav&dir=link",
        ] {
            let (status, _, _) = call(app.clone(), Method::GET, uri).await;
            assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        }
    }
}

#[tokio::test]
async fn nav_lazy_dir_keeps_safe_and_hidden_rules() {
    let dir = fixture();
    let root = dir.path();
    let sub = root.join("sub");
    std::fs::create_dir_all(sub.join(".hidden-dir")).unwrap();
    std::fs::create_dir_all(sub.join("node_modules")).unwrap();
    std::fs::write(sub.join("notes.txt"), "text\n").unwrap();
    std::fs::write(sub.join(".hidden-dir/h.md"), "# h\n").unwrap();
    std::fs::write(sub.join("node_modules/n.md"), "# n\n").unwrap();
    std::fs::write(sub.join("pic.png"), b"\x89PNG\r\n\x1a\n").unwrap();

    let safe_app = app(state(root, true, 0, 0));
    let (status, _, body) = call(safe_app, Method::GET, "/_nav?__mirador=nav&dir=sub").await;
    assert_eq!(status, StatusCode::OK);
    let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let names: Vec<&str> = payload["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|node| node["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"c.md"));
    assert!(names.contains(&"pic.png"));
    assert!(!names.contains(&"notes.txt"));
    assert!(!names.contains(&".hidden-dir"));
    assert!(!names.contains(&"node_modules"));

    let full_app = app(state(root, false, 0, 0));
    let (status, _, body) = call(full_app, Method::GET, "/_nav?__mirador=nav&dir=sub").await;
    assert_eq!(status, StatusCode::OK);
    let payload: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let names: Vec<&str> = payload["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|node| node["name"].as_str().unwrap())
        .collect();
    assert!(names.contains(&"notes.txt"));
    assert!(!names.contains(&".hidden-dir"));
    assert!(!names.contains(&"node_modules"));
}

#[tokio::test]
async fn nav_lazy_dir_decodes_percent_encoded_names() {
    let dir = fixture();
    let root = dir.path();
    std::fs::create_dir_all(root.join("my dir")).unwrap();
    std::fs::write(root.join("my dir").join("中文.md"), "# 中文\n").unwrap();
    let app = app(state(root, false, 0, 0));
    let (status, _, body) = call(app, Method::GET, "/_nav?__mirador=nav&dir=my%20dir").await;
    assert_eq!(status, StatusCode::OK);
    assert!(String::from_utf8_lossy(&body).contains("中文.md"));
}

#[test]
fn search_resumes_in_batches_from_cursor() {
    let dir = tempfile::tempdir().unwrap();
    for index in 0..45 {
        std::fs::write(
            dir.path().join(format!("doc-{index:02}.md")),
            format!("# needle {index}\n"),
        )
        .unwrap();
    }
    let limits = SearchLimits::default();
    let first = search_files(dir.path(), "needle", 0, false, None, 0, true, limits);
    assert_eq!(first.groups.len(), limits.max_groups);
    assert!(first.more, "first batch should stop at the group limit");
    assert!(first.next_cursor > 0);
    let second = search_files(
        dir.path(),
        "needle",
        0,
        false,
        None,
        first.next_cursor,
        true,
        limits,
    );
    assert_eq!(second.groups.len(), 5);
    assert!(!second.more, "second batch should reach the end");
    assert_eq!(first.groups.len() + second.groups.len(), 45);
}

#[tokio::test]
async fn configured_search_limits_bound_groups_hits_and_per_file() {
    let dir = tempfile::tempdir().unwrap();
    for index in 0..10 {
        std::fs::write(
            dir.path().join(format!("doc-{index:02}.md")),
            "needle one\nneedle two\nneedle three\n",
        )
        .unwrap();
    }
    let search = SearchLimits {
        max_groups: 3,
        max_hits: 5,
        hits_per_file: 2,
        ..SearchLimits::default()
    };
    let app = app(state(dir.path(), false, 0, 0).with_limits(Limits {
        search,
        ..Default::default()
    }));
    let (status, _, body) = call(app, Method::GET, "/search?__mirador=search&q=needle").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("data-search-more=\"1\""), "{html}");
    assert!(html.contains("data-search-truncated=\"1\""), "{html}");
    assert!(html.contains("已显示 3 个文件"), "{html}");
    assert!(html.contains("已显示 5 条结果"), "{html}");
}

#[tokio::test]
async fn search_groups_docs_text_and_files() {
    let dir = fixture();
    let app = app(state(dir.path(), false, 0, 0));
    let (status, _, body) = call(
        app.clone(),
        Method::GET,
        "/search?__mirador=search&q=second",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("a.md"), "{html}");
    assert!(
        html.contains("class=\"result-head\" href=\"/a.md\""),
        "{html}"
    );
    assert!(html.contains("href=\"/a.md#L3\""), "{html}");
    assert!(html.contains("1 条结果"), "{html}");
    assert!(!html.contains("打开文档"), "{html}");
    assert!(!html.contains("源码 Ln"), "{html}");
    assert!(!html.contains("命中"), "{html}");
    assert!(!html.contains("实时扫描"), "{html}");
    assert!(!html.contains("?raw=1#L3"), "{html}");

    let (_, _, body) = call(app.clone(), Method::GET, "/search?__mirador=search&q=hello").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("b.txt"), "{html}");
    assert!(html.contains("href=\"/b.txt#L1\""), "{html}");
    assert!(!html.contains("源码 Ln"), "{html}");

    let (_, _, body) = call(
        app.clone(),
        Method::GET,
        "/search?__mirador=search&q=fn%20main",
    )
    .await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("code.rs"), "{html}");
    assert!(html.contains("href=\"/code.rs#L1\""), "{html}");
    assert!(!html.contains("源码 Ln"), "{html}");

    let (_, _, body) = call(
        app.clone(),
        Method::GET,
        "/search?__mirador=search&q=img.png",
    )
    .await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("img.png"), "{html}");
    assert!(
        html.contains("class=\"result-head\" href=\"/img.png\""),
        "{html}"
    );
    assert!(!html.contains("文件名命中"), "{html}");

    let (_, _, body) = call(app.clone(), Method::GET, "/search?__mirador=search&q=zzz").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("没有找到相关内容"), "{html}");

    let (status, _, _) = call(app, Method::GET, "/search?__mirador=search").await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test]
async fn safe_search_skips_blocked_files() {
    let dir = fixture();
    let app = app(state(dir.path(), true, 0, 0));
    let (_, _, body) = call(app.clone(), Method::GET, "/search?__mirador=search&q=hello").await;
    let html = String::from_utf8(body).unwrap();
    assert!(!html.contains("b.txt"), "{html}");
    assert!(
        html.contains("0 个文件") && html.contains("0 条结果"),
        "{html}"
    );

    let (_, _, body) = call(app, Method::GET, "/search?__mirador=search&q=second").await;
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("a.md"), "{html}");
}

#[tokio::test]
async fn no_search_disables_route_and_box() {
    let dir = fixture();
    let app = app(AppState::new(
        std::fs::canonicalize(dir.path()).unwrap(),
        false,
        true,
        0,
        TrustState::new(true, 0),
    ));
    let (status, _, _) = call(
        app.clone(),
        Method::GET,
        "/search?__mirador=search&q=second",
    )
    .await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    let (_, _, body) = call(app, Method::GET, "/").await;
    let html = String::from_utf8(body).unwrap();
    assert!(!html.contains("class=\"search\""));
}

//! Empty directory states: five presentations (deep / shallow / root /
//! filtered / safe), direction A "quiet whitespace", with a parent link that
//! is never rendered at the site root.

use std::fs;
use std::path::Path;

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{Method, Request, StatusCode};
use mirador::server::{AppState, app};
use mirador::trust::TrustState;
use tower::ServiceExt;

fn state(root: &Path, safe: bool) -> AppState {
    AppState::new(
        fs::canonicalize(root).unwrap(),
        safe,
        false,
        0,
        TrustState::new(true, 0),
    )
}

async fn get(app: Router, uri: &str) -> (StatusCode, String) {
    let request = Request::builder()
        .method(Method::GET)
        .uri(uri)
        .body(Body::empty())
        .unwrap();
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), 20_000_000)
        .await
        .unwrap()
        .to_vec();
    (status, String::from_utf8(body).unwrap())
}

fn write(path: &Path, text: &str) {
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(path, text).unwrap();
}

#[tokio::test]
async fn empty_subdirectory_shows_empty_state_and_parent_actions() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir_all(dir.path().join("empty")).unwrap();
    fs::create_dir_all(dir.path().join("parent/child-empty")).unwrap();
    fs::create_dir_all(dir.path().join("space dir/empty child")).unwrap();
    let app = app(state(dir.path(), false));

    let (status, html) = get(app.clone(), "/empty/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(html.contains("class=\"empty-state empty-a\""), "{html}");
    assert!(html.contains("data-empty-kind=\"empty\""), "{html}");
    assert!(html.contains("data-empty-filtered=\"0\""), "{html}");
    assert!(html.contains("data-empty-state=\"shallow\""), "{html}");
    assert!(
        html.contains("<h1 id=\"empty-title\">此目录为空</h1>"),
        "{html}"
    );
    assert!(html.contains("该目录中暂无文件或子目录。"), "{html}");
    assert!(
        html.contains("<div class=\"empty-icon\" aria-hidden=\"true\">"),
        "{html}"
    );
    assert!(html.contains("data-icon=\"folder\""), "{html}");
    assert!(!html.contains("trust-icon empty-icon"), "{html}");
    assert!(html.contains("data-empty-action=\"parent\""), "{html}");
    assert!(html.contains("href=\"/\""), "{html}");
    assert!(html.contains(">返回上一级</span>"), "{html}");
    assert!(!html.contains("data-empty-action=\"home\""), "{html}");
    assert!(!html.contains("data-empty-root"), "{html}");
    assert!(!html.contains("这个目录是空的"), "{html}");
    assert!(!html.contains("这里还是空的"), "{html}");
    assert!(!html.contains("dir-list"), "{html}");
    assert!(!html.contains("dir-head"), "{html}");
    assert!(!html.contains("class=\"dir-row\""), "{html}");

    let (status, html) = get(app.clone(), "/parent/child-empty/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(html.contains("data-empty-state=\"deep\""), "{html}");
    assert!(
        html.contains("<h1 id=\"empty-title\">此目录为空</h1>"),
        "{html}"
    );
    assert!(html.contains("data-empty-action=\"parent\""), "{html}");
    assert!(html.contains("href=\"/parent/\""), "{html}");
    assert!(html.contains("data-empty-action=\"home\""), "{html}");
    assert!(html.contains(">返回首页</span>"), "{html}");
    assert!(!html.contains("data-empty-root"), "{html}");

    // Percent-encoded parent directories are linked back with a trailing slash.
    let (status, html) = get(app.clone(), "/space%20dir/empty%20child/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(html.contains("data-empty-state=\"deep\""), "{html}");
    assert!(html.contains("href=\"/space%20dir/\""), "{html}");
    assert!(html.contains(">返回上一级</span>"), "{html}");
}

#[tokio::test]
async fn empty_root_has_no_parent_or_home_action() {
    let dir = tempfile::tempdir().unwrap();
    let app = app(state(dir.path(), false));
    let (status, html) = get(app, "/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(html.contains("class=\"empty-state empty-a\""), "{html}");
    assert!(html.contains("data-empty-kind=\"empty\""), "{html}");
    assert!(html.contains("data-empty-state=\"root\""), "{html}");
    assert!(html.contains("data-empty-root=\"1\""), "{html}");
    assert!(
        html.contains("<h1 id=\"empty-title\">根目录为空</h1>"),
        "{html}"
    );
    assert!(
        html.contains("根目录中暂无文件或子目录，添加文件或文件夹后刷新页面即可查看。"),
        "{html}"
    );
    assert!(!html.contains("data-empty-action"), "{html}");
    assert!(!html.contains("<div class=\"page-actions\">"), "{html}");
    assert!(!html.contains("dir-list"), "{html}");
}

#[tokio::test]
async fn filtered_empty_directory_is_distinguished_from_true_empty() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir_all(dir.path().join("empty")).unwrap();
    write(
        &dir.path().join("hidden-only/.hidden/keep.md"),
        "# hidden\n",
    );
    write(
        &dir.path().join("skipped-only/node_modules/x.js"),
        "module.exports = 1;\n",
    );
    write(&dir.path().join("safe-only/note.txt"), "not in safe mode\n");
    write(
        &dir.path().join("parent/filtered/.git/HEAD"),
        "ref: refs/heads/main\n",
    );
    let trusted = app(state(dir.path(), false));

    for uri in ["/hidden-only/", "/skipped-only/", "/parent/filtered/"] {
        let (status, html) = get(trusted.clone(), uri).await;
        assert_eq!(status, StatusCode::OK, "{uri}");
        assert!(
            html.contains("data-empty-kind=\"filtered\""),
            "{uri}: {html}"
        );
        assert!(
            html.contains("data-empty-state=\"filtered\""),
            "{uri}: {html}"
        );
        assert!(
            html.contains("<h1 id=\"empty-title\">目录内容未显示</h1>"),
            "{uri}: {html}"
        );
        assert!(html.contains("该目录中暂无可显示的内容。"), "{uri}: {html}");
        assert!(html.contains("1 项未显示"), "{uri}: {html}");
        assert!(html.contains("data-icon=\"info\""), "{uri}: {html}");
        // Never expose internal filter rules or claim the directory is empty.
        for leaked in [
            "隐藏或跳过",
            "node_modules",
            "这个目录是空的",
            "这里还是空的",
            "没有可显示的内容",
            "被过滤",
        ] {
            assert!(!html.contains(leaked), "{uri} leaks {leaked}: {html}");
        }
        assert!(
            html.contains("data-empty-action=\"parent\""),
            "{uri}: {html}"
        );
        assert!(html.contains("data-empty-filtered=\"1\""), "{uri}: {html}");
        assert!(!html.contains("dir-list"), "{uri}: {html}");
    }
    // A deep filtered directory keeps the secondary home action; a root-level
    // one only offers its parent (never a duplicate home link).
    let (_, deep_filtered) = get(trusted.clone(), "/parent/filtered/").await;
    assert!(
        deep_filtered.contains("data-empty-action=\"home\""),
        "{deep_filtered}"
    );
    let (_, shallow_filtered) = get(trusted.clone(), "/hidden-only/").await;
    assert!(
        !shallow_filtered.contains("data-empty-action=\"home\""),
        "{shallow_filtered}"
    );

    // In trusted mode safe-only/note.txt is visible, so it is not an empty state.
    let (status, html) = get(trusted.clone(), "/safe-only/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(html.contains("data-file=\"note.txt\""), "{html}");
    assert!(!html.contains("data-empty-kind"), "{html}");

    let safe = app(state(dir.path(), true));
    let (status, html) = get(safe.clone(), "/safe-only/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(html.contains("data-empty-kind=\"filtered\""), "{html}");
    assert!(html.contains("data-empty-state=\"safe\""), "{html}");
    assert!(
        html.contains("<h1 id=\"empty-title\">安全模式已隐藏部分内容</h1>"),
        "{html}"
    );
    assert!(
        html.contains("当前仅显示安全模式允许访问的内容。"),
        "{html}"
    );
    assert!(html.contains("安全模式 · 1 项未显示"), "{html}");
    assert!(html.contains("empty-chip is-safe"), "{html}");
    assert!(html.contains("data-icon=\"lock\""), "{html}");
    assert!(!html.contains("Markdown"), "{html}");
    assert!(!html.contains("node_modules"), "{html}");
    assert!(html.contains("data-empty-action=\"parent\""), "{html}");
    assert!(!html.contains("data-empty-action=\"home\""), "{html}");
    assert!(html.contains("data-empty-filtered=\"1\""), "{html}");
    let (status, html) = get(safe, "/empty/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(html.contains("data-empty-kind=\"empty\""), "{html}");
    assert!(html.contains("data-empty-state=\"shallow\""), "{html}");
    assert!(
        html.contains("<h1 id=\"empty-title\">此目录为空</h1>"),
        "{html}"
    );

    // A root whose only content is filtered in safe mode is filtered-empty,
    // not truly empty, and has no parent action.
    let safe_root = tempfile::tempdir().unwrap();
    write(&safe_root.path().join("note.txt"), "not in safe mode\n");
    let app = app(state(safe_root.path(), true));
    let (status, html) = get(app, "/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(html.contains("data-empty-kind=\"filtered\""), "{html}");
    assert!(html.contains("data-empty-state=\"safe\""), "{html}");
    assert!(html.contains("data-empty-root=\"1\""), "{html}");
    assert!(html.contains("安全模式 · 1 项未显示"), "{html}");
    assert!(
        html.contains("<h1 id=\"empty-title\">安全模式已隐藏部分内容</h1>"),
        "{html}"
    );
    assert!(!html.contains("data-empty-action"), "{html}");
    assert!(!html.contains("<div class=\"page-actions\">"), "{html}");
}

#[tokio::test]
async fn filled_directory_keeps_existing_table_and_row_actions() {
    let dir = tempfile::tempdir().unwrap();
    write(&dir.path().join("filled/b.md"), "# B\n");
    write(&dir.path().join("filled/sub/a.md"), "# A\n");
    let app = app(state(dir.path(), false));

    let (status, html) = get(app.clone(), "/filled/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(html.contains("class=\"dir-list\""), "{html}");
    assert!(html.contains("class=\"dir-head\""), "{html}");
    assert!(html.contains("data-sort=\"name\""), "{html}");
    assert!(html.contains("data-sort=\"size\""), "{html}");
    assert!(html.contains("data-sort=\"time\""), "{html}");
    assert!(html.contains("data-kind=\"dir\""), "{html}");
    assert!(html.contains("data-file=\"b.md\""), "{html}");
    assert!(html.contains("data-zip=\"1\""), "{html}");
    assert!(
        html.contains("href=\"/filled/sub/?download=zip\""),
        "{html}"
    );
    assert!(!html.contains("data-empty-kind"), "{html}");
    assert!(!html.contains("empty-state"), "{html}");

    let (status, html) = get(app, "/filled/sub/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(html.contains("data-file=\"a.md\""), "{html}");
    assert!(!html.contains("data-empty-kind"), "{html}");
}

#[tokio::test]
async fn empty_state_ignores_bookkeeping_files() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir_all(dir.path().join("only-ds-store")).unwrap();
    write(&dir.path().join("only-ds-store/.DS_Store"), "junk\n");
    let app = app(state(dir.path(), false));
    let (status, html) = get(app, "/only-ds-store/").await;
    assert_eq!(status, StatusCode::OK);
    assert!(html.contains("data-empty-kind=\"empty\""), "{html}");
    assert!(html.contains("data-empty-state=\"shallow\""), "{html}");
    assert!(html.contains("data-empty-filtered=\"0\""), "{html}");
    assert!(!html.contains("项未显示"), "{html}");
    assert!(!html.contains("data-file=\".DS_Store\""), "{html}");
}

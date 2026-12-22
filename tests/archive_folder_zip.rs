//! Folder zips for archive virtual directories: same `?download=zip` /
//! `prepare=1` / single-use token flow as real directories, built from the
//! extracted cache subtree.

use std::path::{Path, PathBuf};

use axum::Router;
use axum::body::{Body, to_bytes};
use axum::http::{HeaderMap, Method, Request, StatusCode, header};
use mirador::server::{AppState, app};
use mirador::trust::TrustState;
use tower::ServiceExt;

fn archive_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/archives/root")
}

fn state(trusted: bool, safe: bool) -> AppState {
    AppState::new(
        std::fs::canonicalize(archive_root()).unwrap(),
        safe,
        false,
        0,
        TrustState::new(trusted, 0),
    )
}

async fn call(app: Router, method: Method, uri: &str) -> (StatusCode, HeaderMap, Vec<u8>) {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .body(Body::empty())
        .unwrap();
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let body = to_bytes(response.into_body(), 20_000_000)
        .await
        .unwrap()
        .to_vec();
    (status, headers, body)
}

fn zip_names(body: &[u8]) -> Vec<String> {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(body)).unwrap();
    (0..archive.len())
        .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
        .collect()
}

fn zip_text(body: &[u8], name: &str) -> String {
    let mut archive = zip::ZipArchive::new(std::io::Cursor::new(body)).unwrap();
    let mut text = String::new();
    std::io::Read::read_to_string(&mut archive.by_name(name).unwrap(), &mut text).unwrap();
    text
}

#[tokio::test]
async fn archive_folder_rows_offer_zip_while_real_folders_stay_unchanged() {
    let app = app(state(true, false));

    let (status, _, body) = call(app.clone(), Method::GET, "/folders.zip/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(
        html.contains("href=\"/folders.zip/docs/?download=zip\""),
        "{html}"
    );
    assert!(
        html.contains("href=\"/folders.zip/empty/?download=zip\""),
        "{html}"
    );
    assert!(html.contains("data-zip=\"1\""), "{html}");
    assert!(html.contains("id=\"zip-overlay\""), "{html}");
    // The archive container itself still downloads by ?download=1.
    assert!(html.contains("href=\"/folders.zip?download=1\""), "{html}");

    let (status, _, body) = call(app.clone(), Method::GET, "/folders.zip/docs/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(
        html.contains("href=\"/folders.zip/docs/sub/?download=zip\""),
        "{html}"
    );
    assert!(html.contains("data-zip=\"1\""), "{html}");
    assert!(html.contains("id=\"zip-overlay\""), "{html}");

    let (status, _, body) = call(app.clone(), Method::GET, "/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(html.contains("href=\"/docs/?download=zip\""), "{html}");
    assert!(html.contains("data-zip=\"1\""), "{html}");
    assert!(html.contains("id=\"zip-overlay\""), "{html}");

    let (status, headers, body) = call(app, Method::GET, "/docs/?download=zip").await;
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
            .contains("docs.zip")
    );
    let names = zip_names(&body);
    assert!(names.iter().any(|name| name == "docs/a.md"), "{names:?}");
}

#[tokio::test]
async fn archive_folder_zip_downloads_nested_subtrees_with_single_use_tokens() {
    let app = app(state(true, false));

    let (status, headers, body) =
        call(app.clone(), Method::GET, "/folders.zip/docs/?download=zip").await;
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
            .contains("docs.zip")
    );
    assert!(body.starts_with(b"PK"));
    let names = zip_names(&body);
    assert!(
        names
            .iter()
            .all(|name| name == "docs/" || name.starts_with("docs/")),
        "{names:?}"
    );
    assert!(names.iter().any(|name| name == "docs/a.md"), "{names:?}");
    assert!(names.iter().any(|name| name == "docs/sub/"), "{names:?}");
    assert!(
        names.iter().any(|name| name == "docs/sub/b.md"),
        "{names:?}"
    );
    assert!(
        names
            .iter()
            .all(|name| !name.contains("..") && !name.starts_with('/')),
        "{names:?}"
    );
    assert_eq!(zip_text(&body, "docs/sub/b.md"), "# Nested B\n");

    let (status, headers, body) = call(
        app.clone(),
        Method::GET,
        "/folders.zip/docs/sub/?download=zip",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("sub.zip")
    );
    let names = zip_names(&body);
    assert!(
        names.iter().all(|name| name.starts_with("sub/")),
        "{names:?}"
    );
    assert!(names.iter().any(|name| name == "sub/b.md"), "{names:?}");
    assert_eq!(zip_text(&body, "sub/b.md"), "# Nested B\n");

    // The virtual root names its prefix after the archive path segment and
    // builds only from the extracted cache, never from the real root.
    let (status, headers, body) =
        call(app.clone(), Method::GET, "/folders.zip/?download=zip").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("folders.zip.zip")
    );
    let names = zip_names(&body);
    assert!(
        names.iter().all(|name| name.starts_with("folders.zip/")),
        "{names:?}"
    );
    assert!(
        names.iter().any(|name| name == "folders.zip/root.txt"),
        "{names:?}"
    );
    assert!(
        names.iter().any(|name| name == "folders.zip/docs/sub/b.md"),
        "{names:?}"
    );

    // prepare -> single-use token bound to this virtual directory.
    let (status, headers, body) = call(
        app.clone(),
        Method::GET,
        "/folders.zip/docs/?download=zip&prepare=1",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_TYPE)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("application/json")
    );
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(json["name"], "docs.zip");
    let token = json["token"].as_str().unwrap().to_string();

    // A different virtual directory must not burn the token.
    let wrong = format!("/folders.zip/docs/sub/?download=zip&token={token}");
    let (status, _, _) = call(app.clone(), Method::GET, &wrong).await;
    assert_eq!(status, StatusCode::GONE);

    let right = format!("/folders.zip/docs/?download=zip&token={token}");
    let (status, _, body) = call(app.clone(), Method::GET, &right).await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.starts_with(b"PK"));
    let names = zip_names(&body);
    assert!(names.iter().any(|name| name == "docs/a.md"), "{names:?}");

    // Reusing the token is rejected.
    let (status, _, _) = call(app, Method::GET, &right).await;
    assert_eq!(status, StatusCode::GONE);
}

#[tokio::test]
async fn archive_folder_zip_is_disabled_for_untrusted_and_safe_modes() {
    let untrusted = app(state(false, false));
    let (status, _, body) = call(untrusted.clone(), Method::GET, "/folders.zip/").await;
    assert_eq!(status, StatusCode::OK);
    let html = String::from_utf8(body).unwrap();
    assert!(!html.contains("download=zip"), "{html}");
    assert!(!html.contains("data-zip"), "{html}");
    assert!(!html.contains("id=\"zip-overlay\""), "{html}");
    for uri in [
        "/folders.zip/?download=zip",
        "/folders.zip/docs/?download=zip",
        "/folders.zip/docs/?download=zip&prepare=1",
    ] {
        let (status, _, _) = call(untrusted.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::FORBIDDEN, "{uri}");
    }

    let safe = app(state(true, true));
    for uri in [
        "/folders.zip/",
        "/folders.zip/docs/",
        "/folders.zip/?download=zip",
        "/folders.zip/docs/?download=zip",
    ] {
        let (status, _, _) = call(safe.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
    }
    // Real directories keep their existing 403 semantics in --safe mode.
    let (status, _, _) = call(safe, Method::GET, "/docs/?download=zip").await;
    assert_eq!(status, StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn archive_folder_zip_rejects_virtual_path_escapes_and_cross_folder_tokens() {
    let app = app(state(true, false));
    for uri in [
        "/folders.zip/docs/../?download=zip",
        "/folders.zip/docs/..%2F..%2Fsecret?download=zip",
        "/folders.zip/docs/%2e%2e/?download=zip&prepare=1",
    ] {
        let (status, _, _) = call(app.clone(), Method::GET, uri).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri}");
    }

    let (status, _, body) = call(
        app.clone(),
        Method::GET,
        "/folders.zip/docs/?download=zip&prepare=1",
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
    let token = json["token"].as_str().unwrap();
    // A token minted for the virtual folder cannot be spent on the archive
    // root, a real directory, or a nested virtual folder.
    for uri in [
        format!("/folders.zip/?download=zip&token={token}"),
        format!("/docs/?download=zip&token={token}"),
        format!("/folders.zip/docs/sub/?download=zip&token={token}"),
    ] {
        let (status, _, _) = call(app.clone(), Method::GET, &uri).await;
        assert_eq!(status, StatusCode::GONE, "{uri}");
    }
    // The mismatched attempts did not consume the token.
    let (status, _, body) = call(
        app.clone(),
        Method::GET,
        &format!("/folders.zip/docs/?download=zip&token={token}"),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert!(body.starts_with(b"PK"));

    // Single-file download inside an archive is unaffected by folder zips.
    let (status, headers, body) = call(app, Method::GET, "/folders.zip/docs/a.md?download=1").await;
    assert_eq!(status, StatusCode::OK);
    assert!(
        headers
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("attachment")
    );
    assert_eq!(String::from_utf8(body).unwrap(), "# Docs A\n");
}

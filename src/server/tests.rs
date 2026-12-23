mod archives;
mod archives_nested;
mod browse;
mod content;
mod html_origin;
mod nav_search;
mod security_paths;
mod settings;

use super::search::search_files;
use super::settings_ui::{
    build_override_displays, remove_managed_tls_files, settings_from_form, split_size_display,
};
use super::source::source_language_label;
use super::*;
use crate::limits::SearchLimits;
use axum::body::to_bytes;
use axum::http::{HeaderMap, Request};
use std::io::Write;
use tower::ServiceExt;

fn fixture() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::write(root.join("a.md"), "# hi\n\nsecond\n").unwrap();
    std::fs::write(root.join("b.txt"), "hello\nworld\n").unwrap();
    std::fs::write(root.join("a b.txt"), "space name\n").unwrap();
    std::fs::write(root.join("img.png"), b"\x89PNG\r\n\x1a\n").unwrap();
    std::fs::write(root.join("bin.dat"), b"abc\0def").unwrap();
    std::fs::write(root.join("code.rs"), "fn main() {}\n").unwrap();
    std::fs::write(
            root.join("page.html"),
            "<!doctype html><html><body><h1>Page</h1><p>HTML 预览</p><link rel=\"stylesheet\" href=\"style.css\"></body></html>\n",
        )
        .unwrap();
    std::fs::write(
            root.join("page.xhtml"),
            "<?xml version=\"1.0\"?><html xmlns=\"http://www.w3.org/1999/xhtml\"><body><p>xhtmlneedle</p></body></html>\n",
        )
        .unwrap();
    std::fs::write(
            root.join("page.xht"),
            "<?xml version=\"1.0\"?><html xmlns=\"http://www.w3.org/1999/xhtml\"><body><p>xhtneedle</p></body></html>\n",
        )
        .unwrap();
    std::fs::write(root.join("manifest.mf"), "Manifest-Version: 1.0\n").unwrap();
    std::fs::write(root.join("style.css"), "body { color: red; }\n").unwrap();
    std::fs::write(
            root.join("evil.svg"),
            "<svg xmlns=\"http://www.w3.org/2000/svg\"><script>document.documentElement.dataset.x=1</script></svg>\n",
        )
        .unwrap();
    std::fs::create_dir(root.join("sub")).unwrap();
    std::fs::write(root.join("sub").join("c.md"), "# c\n").unwrap();
    dir
}
fn nav_find<'a>(nodes: &'a [serde_json::Value], name: &str) -> &'a serde_json::Value {
    nodes
        .iter()
        .find(|node| node["name"] == name)
        .unwrap_or_else(|| panic!("missing nav node {name}"))
}
fn nav_child<'a>(node: &'a serde_json::Value, name: &str) -> &'a serde_json::Value {
    nav_find(node["children"].as_array().unwrap(), name)
}
fn write_zip(path: &Path, entries: &[(&str, &[u8])]) {
    let file = std::fs::File::create(path).unwrap();
    let mut writer = zip::ZipWriter::new(file);
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, data) in entries {
        writer.start_file(*name, options).unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap();
}
fn write_tar_gz(path: &Path, entries: &[(&str, &[u8])]) {
    let file = std::fs::File::create(path).unwrap();
    let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
    let mut builder = tar::Builder::new(encoder);
    for (name, data) in entries {
        let mut header = tar::Header::new_gnu();
        header.set_size(data.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder.append_data(&mut header, *name, *data).unwrap();
    }
    builder.finish().unwrap();
    let encoder = builder.into_inner().unwrap();
    encoder.finish().unwrap();
}
fn write_7z(path: &Path, entries: &[(&str, &[u8])]) {
    let mut writer = sevenz_rust2::ArchiveWriter::create(path).unwrap();
    for (name, data) in entries {
        writer
            .push_archive_entry(
                sevenz_rust2::ArchiveEntry::new_file(name),
                Some(std::io::Cursor::new(data.to_vec())),
            )
            .unwrap();
    }
    writer.finish().unwrap();
}
fn archive_fixture() -> tempfile::TempDir {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    // A real nested ZIP for `sample.zip`, plus a deliberately corrupt one
    // so nested extraction errors stay covered too.
    let inner_path = root.join("inner-real.zip");
    write_zip(&inner_path, &[("inner.txt", b"nested inner\n")]);
    let inner_bytes = std::fs::read(&inner_path).unwrap();
    std::fs::remove_file(&inner_path).unwrap();
    let entries: &[(&str, &[u8])] = &[
            ("docs/a.md", b"# Archive A\n\n![pic](pic.png)\n"),
            ("docs/pic.png", b"\x89PNG\r\n\x1a\n"),
            (
                "docs/page.html",
                b"<!doctype html><html><body><h1>Archive HTML</h1><link rel=\"stylesheet\" href=\"style.css\"></body></html>\n",
            ),
            ("docs/style.css", b"body { color: red; }\n"),
            ("inner.zip", &inner_bytes),
        ];
    write_zip(&root.join("sample.zip"), entries);
    write_zip(
        &root.join("broken-nested.zip"),
        &[("broken.zip", b"PK\x03\x04\x00not a real nested zip")],
    );
    write_tar_gz(&root.join("sample.tar.gz"), &[("docs/a.md", b"# Tar A\n")]);
    write_7z(&root.join("sample.7z"), &[("docs/a.md", b"# Seven A\n")]);
    for name in [
        "sample.tar",
        "sample.tar.bz2",
        "sample.tar.xz",
        "high-dict.tar.xz",
        "sample.jar",
        "sample.epub",
        "sample.cbz",
        "xhtml.zip",
        "nested.zip",
        "nested-tar.zip",
        "nested-links.zip",
        "evil-nested.zip",
        "nested-budget.zip",
    ] {
        std::fs::copy(
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/fixtures/archives/root")
                .join(name),
            root.join(name),
        )
        .unwrap();
    }
    std::fs::create_dir(root.join("not.zip")).unwrap();
    std::fs::write(root.join("not.zip").join("real.txt"), "real\n").unwrap();
    dir
}
fn state(root: &Path, safe: bool, max_preview: u64, level: u8) -> AppState {
    state_with_trust(root, safe, max_preview, level, true)
}
fn state_untrusted(root: &Path, safe: bool, max_preview: u64, level: u8) -> AppState {
    state_with_trust(root, safe, max_preview, level, false)
}
fn state_with_trust(
    root: &Path,
    safe: bool,
    max_preview: u64,
    level: u8,
    trusted: bool,
) -> AppState {
    AppState::new(
        std::fs::canonicalize(root).unwrap(),
        safe,
        false,
        max_preview,
        TrustState::new(trusted, level),
    )
}
async fn call(app: Router, method: Method, uri: &str) -> (StatusCode, HeaderMap, Vec<u8>) {
    call_with_headers(app, method, uri, &[]).await
}
async fn call_with_headers(
    app: Router,
    method: Method,
    uri: &str,
    headers: &[(&str, &str)],
) -> (StatusCode, HeaderMap, Vec<u8>) {
    let mut builder = Request::builder().method(method).uri(uri);
    for (name, value) in headers {
        builder = builder.header(*name, *value);
    }
    let request = builder.body(Body::empty()).unwrap();
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let headers = response.headers().clone();
    let body = to_bytes(response.into_body(), 10_000_000)
        .await
        .unwrap()
        .to_vec();
    (status, headers, body)
}

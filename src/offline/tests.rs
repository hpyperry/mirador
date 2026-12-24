use super::*;

#[test]
fn markdown_refs_preserve_multibyte_links() {
    let text = "<p><code>[说明](目录/标.md)</code> <a href=\"/目录/标.md\">中文</a></p>";
    let refs = extract_markdown_refs(text);
    assert!(refs.iter().any(|item| item == "目录/标.md"), "{refs:?}");
    assert!(refs.iter().any(|item| item == "/目录/标.md"), "{refs:?}");
}

#[test]
fn build_zip_handles_chinese_markdown_links() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("目录")).unwrap();
    std::fs::write(root.join("目录").join("标.md"), "# 标\n").unwrap();
    std::fs::write(
        root.join("doc.md"),
        "# 文档\n\n[标](目录/标.md)\n\n`[说明](目录/标.md)`\n",
    )
    .unwrap();
    let built = build_zip(root, "doc.md", true, "xcode", "light", "tide").unwrap();
    assert!(built.size > 0);
    let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
    let names: Vec<String> = (0..archive.len())
        .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
        .collect();
    assert!(names.iter().any(|name| name == "index.html"), "{names:?}");
    assert!(
        names.iter().any(|name| name == "目录/标.md.html"),
        "{names:?}"
    );
    let mut index_html = String::new();
    std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut index_html)
        .unwrap();
    assert!(
        index_html.contains("href=\"目录/标.md.html\""),
        "{index_html}"
    );
    assert!(!index_html.contains("data-style="), "{index_html}");
    let mut offline_css = String::new();
    std::io::Read::read_to_string(
        &mut archive.by_name("_mirador/offline.css").unwrap(),
        &mut offline_css,
    )
    .unwrap();
    assert!(offline_css.contains("@font-face"), "{offline_css:.200}");
    assert!(offline_css.contains("Roboto Mono"), "{offline_css:.200}");
    assert_eq!(
        offline_css.matches("data:font/woff2;base64,").count(),
        2,
        "offline css should embed normal + mono font faces for a doc with code"
    );
    assert_eq!(offline_css.matches("@font-face").count(), 2);
    assert!(!offline_css.contains("mirador.invalid"), "stale font host");
    assert!(
        !offline_css.contains("/_assets/roboto-latin-wght-normal.woff2"),
        "offline css should not reference server font URL"
    );
}

#[test]
fn build_zip_exports_linked_directories_as_html() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("sub")).unwrap();
    std::fs::write(root.join("sub").join("child.md"), "# Child\n").unwrap();
    std::fs::write(root.join("guide.md"), "# Guide\n\n[子目录](sub/)\n").unwrap();
    let built = build_zip(root, "guide.md", true, "xcode", "light", "tide").unwrap();
    let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
    let names: Vec<String> = (0..archive.len())
        .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
        .collect();
    assert!(
        names.iter().any(|name| name == "sub/index.html"),
        "{names:?}"
    );
    assert!(
        names.iter().any(|name| name == "sub/child.md.html"),
        "{names:?}"
    );
    let mut guide = String::new();
    std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut guide).unwrap();
    assert!(guide.contains("href=\"sub/index.html\""), "{guide}");
    let mut sub = String::new();
    std::io::Read::read_to_string(&mut archive.by_name("sub/index.html").unwrap(), &mut sub)
        .unwrap();
    assert!(sub.contains("href=\"child.md.html\""), "{sub}");
}

#[test]
fn query_colon_and_entities_are_not_external_links() {
    assert_eq!(
        normalize_relative("docs/a.md", "b.md?t=12:30").as_deref(),
        Some("docs/b.md")
    );
    assert!(normalize_relative("docs/a.md", "https://example.com/x").is_none());
    assert!(normalize_relative("docs/a.md", "javascript:alert(1)").is_none());
    assert_eq!(
        normalize_relative("docs/a.md", "a&amp;b.md").as_deref(),
        Some("docs/a&amp;b.md")
    );
}

#[test]
fn build_zip_decodes_gbk_html_and_escapes_titles() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (gbk_html, _, _) = encoding_rs::GBK.encode(
            "<!doctype html><html><head><meta charset=\"gbk\"><title>中文页面</title></head><body><a href=\"doc.md\">文档</a></body></html>",
        );
    std::fs::write(root.join("page.html"), &gbk_html).unwrap();
    std::fs::write(root.join("doc.md"), "# 文档\n\n[页面](page.html)\n").unwrap();
    std::fs::write(root.join("rock&roll.md"), "# title\n").unwrap();
    let built = build_zip(root, "doc.md", true, "xcode", "light", "tide").unwrap();
    // Linked GBK HTML should be decoded, have links rewritten and carry a UTF-8 meta.
    let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
    let names: Vec<String> = (0..archive.len())
        .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
        .collect();
    assert!(names.iter().any(|name| name == "page.html"), "{names:?}");
    assert!(names.iter().any(|name| name == "index.html"), "{names:?}");
    let mut page = String::new();
    std::io::Read::read_to_string(&mut archive.by_name("page.html").unwrap(), &mut page).unwrap();
    assert!(page.contains("charset=\"utf-8\""), "{page}");
    assert!(page.contains("index.html"), "{page}");
    assert!(page.contains("中文页面"), "{page}");
    let no_head = normalize_html_charset("<!doctype html><html><body>中文</body></html>");
    assert!(no_head.starts_with("<!doctype html>"), "{no_head}");
    assert!(no_head.contains("<meta charset=\"utf-8\">"), "{no_head}");
    let bare = normalize_html_charset("<html><body>中文</body></html>");
    assert!(bare.contains("<meta charset=\"utf-8\">"), "{bare}");
    let description = normalize_html_charset(
        "<html><head><meta name=\"description\" content=\"charset=gbk\"></head><body></body></html>",
    );
    assert!(
        description.contains("content=\"charset=gbk\""),
        "{description}"
    );
    assert!(
        description.contains("<meta charset=\"utf-8\">"),
        "{description}"
    );
    let http_equiv = normalize_html_charset(
        "<html><head><meta http-equiv=\"Content-Type\" content=\"text/html; charset=gbk\"></head></html>",
    );
    assert!(
        http_equiv.contains("content=\"text/html; charset=utf-8\""),
        "{http_equiv}"
    );

    assert_eq!(escape_html("<b>\"'&.md"), "&lt;b&gt;&quot;&#39;&amp;.md");
    let built_title = build_zip(root, "rock&roll.md", true, "xcode", "light", "tide").unwrap();
    let mut archive =
        zip::ZipArchive::new(std::fs::File::open(&built_title.temp).unwrap()).unwrap();
    let mut index = String::new();
    std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut index).unwrap();
    assert!(index.contains("<title>rock&amp;roll.md</title>"), "{index}");
    assert!(!index.contains("<title>rock&roll.md</title>"), "{index}");
}

#[test]
fn build_zip_encodes_hash_and_ampersand_names() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::write(root.join("a#b.md"), "# hash\n").unwrap();
    std::fs::write(root.join("a&b.md"), "# amp\n").unwrap();
    std::fs::write(root.join("doc.md"), "[hash](a%23b.md) [amp](a&amp;b.md)\n").unwrap();
    let built = build_zip(root, "doc.md", true, "xcode", "light", "tide").unwrap();
    let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
    let mut index = String::new();
    std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut index).unwrap();
    assert!(index.contains("href=\"a%23b.md.html\""), "{index}");
    assert!(index.contains("href=\"a%26b.md.html\""), "{index}");
}
#[test]
fn build_zip_avoids_package_path_collisions() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::write(root.join("index.md"), "# Entry\n\n[html](index.html)\n").unwrap();
    std::fs::write(
        root.join("index.html"),
        "<!doctype html><html><body><h1>HTML</h1></body></html>",
    )
    .unwrap();
    let built = build_zip(root, "index.md", true, "xcode", "light", "tide").unwrap();
    let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
    let names: Vec<String> = (0..archive.len())
        .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
        .collect();
    assert!(names.iter().any(|name| name == "index.html"), "{names:?}");
    assert!(names.iter().any(|name| name == "index.1.html"), "{names:?}");
    let mut entry = String::new();
    std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut entry).unwrap();
    assert!(entry.contains(">Entry<"), "{entry}");
    assert!(entry.contains("index.1.html"), "{entry}");
    let mut html = String::new();
    std::io::Read::read_to_string(&mut archive.by_name("index.1.html").unwrap(), &mut html)
        .unwrap();
    assert!(html.contains("<h1>HTML</h1>"), "{html}");
}

#[test]
fn build_zip_directory_listing_encodes_special_names() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::create_dir_all(root.join("sub")).unwrap();
    std::fs::write(root.join("sub").join("a#b&c.md"), "# special\n").unwrap();
    std::fs::write(root.join("doc.md"), "# Doc\n\n[dir](sub/)\n").unwrap();
    let built = build_zip(root, "doc.md", true, "xcode", "light", "tide").unwrap();
    let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
    let mut listing = String::new();
    std::io::Read::read_to_string(
        &mut archive.by_name("sub/index.html").unwrap(),
        &mut listing,
    )
    .unwrap();
    assert!(listing.contains("a%23b%26c.md.html"), "{listing}");
}

#[test]
fn build_zip_writes_selected_palette() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::write(root.join("doc.md"), "# Doc\n").unwrap();
    let built = build_zip(root, "doc.md", true, "xcode", "dark", "rose").unwrap();
    let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
    let mut html = String::new();
    std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut html).unwrap();
    assert!(html.contains("data-theme=\"dark\""), "{html}");
    assert!(html.contains("data-palette=\"rose\""), "{html}");
    let built = build_zip(root, "doc.md", true, "xcode", "light", "unknown").unwrap();
    let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
    let mut html = String::new();
    std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut html).unwrap();
    assert!(html.contains("data-palette=\"tide\""), "{html}");
}

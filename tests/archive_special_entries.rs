//! Archives that contain symlinks, hardlinks, devices or FIFOs stay previewable:
//! those entries are counted and skipped, never written to the extraction cache.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use mirador::archive::{ArchiveKind, ArchiveRequest, ArchiveStore, SkippedEntries};

fn archive_request(path: &Path, kind: ArchiveKind) -> ArchiveRequest {
    let metadata = fs::metadata(path).unwrap();
    ArchiveRequest {
        path: path.to_path_buf(),
        archive_rel: path.file_name().unwrap().to_string_lossy().into_owned(),
        entry_rel: String::new(),
        kind,
        size: metadata.len(),
        mtime: metadata.modified().unwrap(),
    }
}

fn fixture_archive(name: &str) -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/archives/root")
        .join(name)
}

fn tar_header(entry_type: tar::EntryType, mode: u32) -> tar::Header {
    let mut header = tar::Header::new_gnu();
    header.set_entry_type(entry_type);
    header.set_size(0);
    header.set_mode(mode);
    header.set_cksum();
    header
}

fn assert_regular_entries_survive(root: &Path) {
    assert_eq!(
        fs::read_to_string(root.join("docs/ok.md")).unwrap(),
        "# Safe entry\n"
    );
    assert_eq!(
        fs::read_to_string(root.join("docs/note.txt")).unwrap(),
        "still readable\n"
    );
}

fn assert_special_entries_absent(root: &Path) {
    for name in ["link-sym", "link-hard", "pipe", "dev-null", "block-dev"] {
        assert!(
            fs::symlink_metadata(root.join(name)).is_err(),
            "{name} must not be materialized in the extraction cache"
        );
    }
}

#[test]
fn tar_links_and_devices_are_skipped_and_counted() {
    let dir = tempfile::tempdir().unwrap();
    let archive_path = dir.path().join("links.tar.gz");
    {
        let file = fs::File::create(&archive_path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        for (name, data) in [
            ("docs/ok.md", &b"# Safe entry\n"[..]),
            ("docs/note.txt", &b"still readable\n"[..]),
        ] {
            let mut header = tar::Header::new_gnu();
            header.set_size(data.len() as u64);
            header.set_mode(0o644);
            header.set_cksum();
            builder.append_data(&mut header, name, data).unwrap();
        }
        let mut link = tar_header(tar::EntryType::Symlink, 0o777);
        link.set_link_name("/etc/passwd").unwrap();
        link.set_cksum();
        builder
            .append_data(&mut link, "link-sym", io::empty())
            .unwrap();
        let mut hard = tar_header(tar::EntryType::Link, 0o644);
        hard.set_link_name("docs/ok.md").unwrap();
        hard.set_cksum();
        builder
            .append_data(&mut hard, "link-hard", io::empty())
            .unwrap();
        for (name, entry_type) in [
            ("pipe", tar::EntryType::Fifo),
            ("dev-null", tar::EntryType::Char),
            ("block-dev", tar::EntryType::Block),
        ] {
            let header = tar_header(entry_type, 0o666);
            builder
                .append_data(&mut { header }, name, io::empty())
                .unwrap();
        }
        builder.finish().unwrap();
        let encoder = builder.into_inner().unwrap();
        encoder.finish().unwrap();
    }

    let store = ArchiveStore::new();
    let extracted = store
        .get(&archive_request(&archive_path, ArchiveKind::TarGz))
        .unwrap();
    assert_eq!(
        extracted.skipped,
        SkippedEntries {
            symlinks: 1,
            hardlinks: 1,
            special: 3,
        }
    );
    assert_eq!(extracted.entries, 7);
    assert_regular_entries_survive(&extracted.root);
    assert_special_entries_absent(&extracted.root);
    let notice = extracted.skipped.notice().expect("notice");
    assert!(
        notice.contains("已跳过 5 个不支持的链接或设备条目"),
        "{notice}"
    );
    assert!(notice.contains("软链接 1"), "{notice}");
    assert!(notice.contains("硬链接 1"), "{notice}");
    assert!(notice.contains("设备/FIFO 3"), "{notice}");
}

#[test]
fn zip_symlinks_and_special_entries_are_skipped_and_counted() {
    let dir = tempfile::tempdir().unwrap();
    let archive_path = dir.path().join("links.zip");
    {
        let file = fs::File::create(&archive_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, data) in [
            ("docs/ok.md", &b"# Safe entry\n"[..]),
            ("docs/note.txt", &b"still readable\n"[..]),
        ] {
            writer.start_file(name, options).unwrap();
            writer.write_all(data).unwrap();
        }
        writer
            .add_symlink(
                "link-sym",
                "/etc/passwd",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
        for (name, mode) in [
            ("pipe", 0o010644u32),
            ("dev-null", 0o020666),
            ("block-dev", 0o060660),
        ] {
            let special = zip::write::SimpleFileOptions::default()
                .system(zip::System::Unix)
                .external_attributes(mode << 16);
            writer.start_file(name, special).unwrap();
        }
        writer.finish().unwrap();
    }

    let store = ArchiveStore::new();
    let extracted = store
        .get(&archive_request(&archive_path, ArchiveKind::Zip))
        .unwrap();
    assert_eq!(
        extracted.skipped,
        SkippedEntries {
            symlinks: 1,
            hardlinks: 0,
            special: 3,
        }
    );
    assert_eq!(extracted.entries, 6);
    assert_regular_entries_survive(&extracted.root);
    assert_special_entries_absent(&extracted.root);
}

#[test]
fn seven_z_links_and_fifo_are_skipped_and_counted() {
    let path = fixture_archive("links.7z");
    let store = ArchiveStore::new();
    let extracted = store
        .get(&archive_request(&path, ArchiveKind::SevenZ))
        .unwrap();
    assert_eq!(
        extracted.skipped,
        SkippedEntries {
            symlinks: 1,
            hardlinks: 0,
            special: 1,
        }
    );
    assert_regular_entries_survive(&extracted.root);
    assert!(fs::symlink_metadata(extracted.root.join("leak")).is_err());
    assert!(fs::symlink_metadata(extracted.root.join("pipe")).is_err());
}

#[test]
fn fixture_links_archives_report_expected_skips() {
    let cases = [
        (
            "links.tar.gz",
            ArchiveKind::TarGz,
            SkippedEntries {
                symlinks: 1,
                hardlinks: 1,
                special: 3,
            },
        ),
        (
            "links.zip",
            ArchiveKind::Zip,
            SkippedEntries {
                symlinks: 1,
                hardlinks: 0,
                special: 3,
            },
        ),
        (
            "links.7z",
            ArchiveKind::SevenZ,
            SkippedEntries {
                symlinks: 1,
                hardlinks: 0,
                special: 1,
            },
        ),
    ];
    for (name, kind, expected) in cases {
        let store = ArchiveStore::new();
        let extracted = store
            .get(&archive_request(&fixture_archive(name), kind))
            .unwrap();
        assert_eq!(extracted.skipped, expected, "{name}");
        assert_regular_entries_survive(&extracted.root);
    }
}

#[test]
fn traversing_link_entries_still_reject_the_whole_archive() {
    let dir = tempfile::tempdir().unwrap();
    let archive_path = dir.path().join("escape.tar.gz");
    {
        let file = fs::File::create(&archive_path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        let mut link = tar_header(tar::EntryType::Symlink, 0o777);
        link.set_link_name("/etc/passwd").unwrap();
        // tar::Builder::append_data refuses traversal paths, so write the raw
        // header name bytes the way a hostile archive would carry them.
        link.as_mut_bytes()[..9].copy_from_slice(b"../escape");
        link.set_cksum();
        builder.append(&link, io::empty()).unwrap();
        builder.finish().unwrap();
        let encoder = builder.into_inner().unwrap();
        encoder.finish().unwrap();
    }
    let error = ArchiveStore::new()
        .get(&archive_request(&archive_path, ArchiveKind::TarGz))
        .unwrap_err();
    assert!(error.message.contains("越界"), "{error}");
    assert!(!dir.path().join("escape").exists());

    let zip_path = dir.path().join("escape.zip");
    {
        let file = fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        writer
            .add_symlink(
                "../escape",
                "/etc/passwd",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
        writer.finish().unwrap();
    }
    let error = ArchiveStore::new()
        .get(&archive_request(&zip_path, ArchiveKind::Zip))
        .unwrap_err();
    assert!(error.message.contains("越界"), "{error}");
    assert!(!dir.path().join("escape").exists());
}

#[test]
fn clean_archive_has_no_skip_notice() {
    let dir = tempfile::tempdir().unwrap();
    let archive_path = dir.path().join("clean.tar.gz");
    {
        let file = fs::File::create(&archive_path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        let mut header = tar::Header::new_gnu();
        header.set_size(4);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, "ok.md", &b"# ok"[..])
            .unwrap();
        builder.finish().unwrap();
        let encoder = builder.into_inner().unwrap();
        encoder.finish().unwrap();
    }
    let store = ArchiveStore::new();
    let extracted = store
        .get(&archive_request(&archive_path, ArchiveKind::TarGz))
        .unwrap();
    assert!(extracted.skipped.is_empty());
    assert!(extracted.skipped.notice().is_none());
    assert!(extracted.root.join("ok.md").is_file());
}

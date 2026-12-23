//! Archives that contain symlinks, hardlinks, devices or FIFOs stay previewable.
//! Untrusted roots count and skip every link/special entry; trusted roots
//! materialize symlinks and in-archive hard links (Linux tar/unzip semantics)
//! and keep skipping devices, FIFOs and unresolvable links.

use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
#[cfg(unix)]
use std::sync::Arc;

use mirador::archive::{ArchiveKind, ArchiveRequest, ArchiveStore, SkippedEntries};
#[cfg(unix)]
use mirador::archive::{FollowedLinks, LinkPolicy};

/// Mirrors `archive::MAX_SYMLINK_TARGET`: the longest link target Trust mode
/// materializes before falling back to a counted skip.
#[cfg(unix)]
const MAX_SYMLINK_TARGET: usize = 4096;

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

#[cfg(unix)]
#[test]
fn trusted_tar_follows_symlinks_and_in_archive_hardlinks() {
    let dir = tempfile::tempdir().unwrap();
    let archive_path = dir.path().join("trusted.tar.gz");
    {
        let file = fs::File::create(&archive_path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        let mut ok = tar::Header::new_gnu();
        ok.set_size(13);
        ok.set_mode(0o644);
        ok.set_cksum();
        builder
            .append_data(&mut ok, "docs/ok.md", &b"# Safe entry\n"[..])
            .unwrap();
        let mut alias = tar_header(tar::EntryType::Symlink, 0o777);
        alias.set_link_name("docs/ok.md").unwrap();
        alias.set_cksum();
        builder
            .append_data(&mut alias, "alias.md", io::empty())
            .unwrap();
        let mut host = tar_header(tar::EntryType::Symlink, 0o777);
        host.set_link_name("/etc/passwd").unwrap();
        host.set_cksum();
        builder
            .append_data(&mut host, "host-link", io::empty())
            .unwrap();
        let mut hard = tar_header(tar::EntryType::Link, 0o644);
        hard.set_link_name("docs/ok.md").unwrap();
        hard.set_cksum();
        builder
            .append_data(&mut hard, "hard-copy.md", io::empty())
            .unwrap();
        let mut missing = tar_header(tar::EntryType::Link, 0o644);
        missing.set_link_name("docs/missing.md").unwrap();
        missing.set_cksum();
        builder
            .append_data(&mut missing, "missing-hard", io::empty())
            .unwrap();
        let mut escape = tar_header(tar::EntryType::Link, 0o644);
        escape.set_link_name("/etc/passwd").unwrap();
        escape.set_cksum();
        builder
            .append_data(&mut escape, "escape-hard", io::empty())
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
        .get_with_policy(
            &archive_request(&archive_path, ArchiveKind::TarGz),
            LinkPolicy::Trusted,
        )
        .unwrap();
    assert_eq!(
        extracted.followed,
        FollowedLinks {
            symlinks: 2,
            hardlinks: 1,
        }
    );
    assert_eq!(
        extracted.skipped,
        SkippedEntries {
            symlinks: 0,
            hardlinks: 2,
            special: 3,
        }
    );
    assert_eq!(
        fs::read_to_string(extracted.root.join("alias.md")).unwrap(),
        "# Safe entry\n"
    );
    assert_eq!(
        fs::read_link(extracted.root.join("alias.md")).unwrap(),
        Path::new("docs/ok.md")
    );
    assert_eq!(
        fs::read_link(extracted.root.join("host-link")).unwrap(),
        Path::new("/etc/passwd")
    );
    let hard = fs::symlink_metadata(extracted.root.join("hard-copy.md")).unwrap();
    assert!(hard.file_type().is_file());
    assert_eq!(
        fs::read_to_string(extracted.root.join("hard-copy.md")).unwrap(),
        "# Safe entry\n"
    );
    for absent in [
        "missing-hard",
        "escape-hard",
        "pipe",
        "dev-null",
        "block-dev",
    ] {
        assert!(
            fs::symlink_metadata(extracted.root.join(absent)).is_err(),
            "{absent} must not be materialized"
        );
    }
    let followed = extracted.followed.notice().expect("trusted link notice");
    assert!(
        followed.contains("Trust 模式已解压 3 个链接条目"),
        "{followed}"
    );
    assert!(followed.contains("软链接 2"), "{followed}");
    assert!(followed.contains("硬链接 1"), "{followed}");
    assert!(followed.contains("宿主路径"), "{followed}");
    let skipped = extracted
        .skipped
        .notice_for(LinkPolicy::Trusted)
        .expect("trusted skip notice");
    assert!(
        skipped.contains("已跳过 5 个无法处理的链接或设备条目（硬链接 2、设备/FIFO 3）"),
        "{skipped}"
    );
    assert!(
        extracted
            .skipped
            .notice()
            .unwrap()
            .contains("已跳过 5 个不支持的链接或设备条目")
    );
}

#[cfg(unix)]
#[test]
fn trusted_fixture_links_materialize_and_still_skip_specials() {
    let cases = [
        (
            "links.tar.gz",
            ArchiveKind::TarGz,
            FollowedLinks {
                symlinks: 1,
                hardlinks: 1,
            },
            SkippedEntries {
                symlinks: 0,
                hardlinks: 0,
                special: 3,
            },
        ),
        (
            "links.zip",
            ArchiveKind::Zip,
            FollowedLinks {
                symlinks: 1,
                hardlinks: 0,
            },
            SkippedEntries {
                symlinks: 0,
                hardlinks: 0,
                special: 3,
            },
        ),
        (
            "links.7z",
            ArchiveKind::SevenZ,
            FollowedLinks {
                symlinks: 1,
                hardlinks: 0,
            },
            SkippedEntries {
                symlinks: 0,
                hardlinks: 0,
                special: 1,
            },
        ),
    ];
    for (name, kind, followed, skipped) in cases {
        let store = ArchiveStore::new();
        let extracted = store
            .get_with_policy(
                &archive_request(&fixture_archive(name), kind),
                LinkPolicy::Trusted,
            )
            .unwrap();
        assert_eq!(extracted.followed, followed, "{name}");
        assert_eq!(extracted.skipped, skipped, "{name}");
        let link_name = if name == "links.7z" {
            "leak"
        } else {
            "link-sym"
        };
        assert_eq!(
            fs::read_link(extracted.root.join(link_name)).unwrap(),
            Path::new("/etc/passwd"),
            "{name}"
        );
        assert_regular_entries_survive(&extracted.root);
        assert!(
            fs::symlink_metadata(extracted.root.join("pipe")).is_err(),
            "{name}"
        );
    }
    let tar_store = ArchiveStore::new();
    let tar = tar_store
        .get_with_policy(
            &archive_request(&fixture_archive("links.tar.gz"), ArchiveKind::TarGz),
            LinkPolicy::Trusted,
        )
        .unwrap();
    assert_eq!(
        fs::read_to_string(tar.root.join("link-hard")).unwrap(),
        "# Safe entry\n"
    );
}

#[cfg(unix)]
#[test]
fn trusted_sevenz_relative_and_directory_symlinks_follow() {
    let path = fixture_archive("trusted-links.7z");
    let store = ArchiveStore::new();
    let extracted = store
        .get_with_policy(
            &archive_request(&path, ArchiveKind::SevenZ),
            LinkPolicy::Trusted,
        )
        .unwrap();
    assert_eq!(
        extracted.followed,
        FollowedLinks {
            symlinks: 3,
            hardlinks: 0,
        }
    );
    assert_eq!(
        extracted.skipped,
        SkippedEntries {
            symlinks: 0,
            hardlinks: 0,
            special: 1,
        }
    );
    assert_eq!(
        fs::read_link(extracted.root.join("alias.md")).unwrap(),
        Path::new("docs/ok.md")
    );
    assert_eq!(
        fs::read_to_string(extracted.root.join("alias.md")).unwrap(),
        "# Safe entry\n"
    );
    assert_eq!(
        fs::read_link(extracted.root.join("docs/sub-link")).unwrap(),
        Path::new("sub")
    );
    assert_eq!(
        fs::read_to_string(extracted.root.join("docs/sub-link/x.md")).unwrap(),
        "# Sub entry\n"
    );
    assert!(fs::symlink_metadata(extracted.root.join("pipe")).is_err());
}

#[cfg(unix)]
#[test]
fn trusted_policy_materializes_links_and_does_not_share_skip_cache() {
    let dir = tempfile::tempdir().unwrap();
    let tar_path = dir.path().join("trusted.tar.gz");
    {
        let file = fs::File::create(&tar_path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        let mut header = tar::Header::new_gnu();
        header.set_size(13);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, "docs/ok.md", &b"# Safe entry\n"[..])
            .unwrap();
        let mut alias = tar::Header::new_gnu();
        alias.set_entry_type(tar::EntryType::Symlink);
        alias.set_size(0);
        alias.set_mode(0o777);
        alias.set_link_name("docs/ok.md").unwrap();
        alias.set_cksum();
        builder
            .append_data(&mut alias, "alias.md", io::empty())
            .unwrap();
        let mut hard = tar::Header::new_gnu();
        hard.set_entry_type(tar::EntryType::Link);
        hard.set_size(0);
        hard.set_mode(0o644);
        hard.set_link_name("docs/ok.md").unwrap();
        hard.set_cksum();
        builder
            .append_data(&mut hard, "hard.md", io::empty())
            .unwrap();
        let mut pipe = tar::Header::new_gnu();
        pipe.set_entry_type(tar::EntryType::Fifo);
        pipe.set_size(0);
        pipe.set_mode(0o644);
        pipe.set_cksum();
        builder.append_data(&mut pipe, "pipe", io::empty()).unwrap();
        builder.finish().unwrap();
        let encoder = builder.into_inner().unwrap();
        encoder.finish().unwrap();
    }
    let metadata = fs::metadata(&tar_path).unwrap();
    let request = ArchiveRequest {
        path: tar_path,
        archive_rel: "trusted.tar.gz".to_string(),
        entry_rel: String::new(),
        kind: ArchiveKind::TarGz,
        size: metadata.len(),
        mtime: metadata.modified().unwrap(),
    };
    let store = ArchiveStore::new();
    let skip = store.get(&request).unwrap();
    assert!(skip.followed.is_empty());
    assert_eq!(
        skip.skipped,
        SkippedEntries {
            symlinks: 1,
            hardlinks: 1,
            special: 1,
        }
    );
    assert!(fs::symlink_metadata(skip.root.join("alias.md")).is_err());
    assert!(!skip.root.join("hard.md").exists());

    let trusted = store
        .get_with_policy(&request, LinkPolicy::Trusted)
        .unwrap();
    assert!(
        !Arc::ptr_eq(&skip, &trusted),
        "link policy is part of the cache key"
    );
    assert_eq!(
        trusted.followed,
        FollowedLinks {
            symlinks: 1,
            hardlinks: 1,
        }
    );
    assert_eq!(
        trusted.skipped,
        SkippedEntries {
            special: 1,
            ..Default::default()
        }
    );
    let alias = fs::symlink_metadata(trusted.root.join("alias.md")).unwrap();
    assert!(alias.file_type().is_symlink());
    assert_eq!(
        fs::read_link(trusted.root.join("alias.md")).unwrap(),
        Path::new("docs/ok.md")
    );
    assert_eq!(
        fs::read_to_string(trusted.root.join("alias.md")).unwrap(),
        "# Safe entry\n"
    );
    assert_eq!(
        fs::read_to_string(trusted.root.join("hard.md")).unwrap(),
        "# Safe entry\n"
    );
    assert!(fs::symlink_metadata(trusted.root.join("pipe")).is_err());
    assert!(
        trusted
            .followed
            .notice()
            .unwrap()
            .contains("Trust 模式已解压 2 个链接条目")
    );
    assert!(
        trusted
            .skipped
            .notice_for(LinkPolicy::Trusted)
            .unwrap()
            .contains("已跳过 1 个无法处理的链接或设备条目")
    );
    let again = store
        .get_with_policy(&request, LinkPolicy::Trusted)
        .unwrap();
    assert!(Arc::ptr_eq(&trusted, &again));
}

#[cfg(unix)]
#[test]
fn trusted_hardlinks_refuse_targets_outside_the_extraction_root() {
    let dir = tempfile::tempdir().unwrap();
    let tar_path = dir.path().join("hard-escape.tar.gz");
    {
        let file = fs::File::create(&tar_path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        let mut out = tar::Header::new_gnu();
        out.set_entry_type(tar::EntryType::Symlink);
        out.set_size(0);
        out.set_mode(0o777);
        out.set_link_name("/etc").unwrap();
        out.set_cksum();
        builder.append_data(&mut out, "out", io::empty()).unwrap();
        let mut hard = tar::Header::new_gnu();
        hard.set_entry_type(tar::EntryType::Link);
        hard.set_size(0);
        hard.set_mode(0o644);
        hard.set_link_name("out/passwd").unwrap();
        hard.set_cksum();
        builder
            .append_data(&mut hard, "leak-hard", io::empty())
            .unwrap();
        builder.finish().unwrap();
        let encoder = builder.into_inner().unwrap();
        encoder.finish().unwrap();
    }
    let metadata = fs::metadata(&tar_path).unwrap();
    let request = ArchiveRequest {
        path: tar_path,
        archive_rel: "hard-escape.tar.gz".to_string(),
        entry_rel: String::new(),
        kind: ArchiveKind::TarGz,
        size: metadata.len(),
        mtime: metadata.modified().unwrap(),
    };
    let store = ArchiveStore::new();
    let extracted = store
        .get_with_policy(&request, LinkPolicy::Trusted)
        .unwrap();
    assert_eq!(
        extracted.followed,
        FollowedLinks {
            symlinks: 1,
            ..Default::default()
        }
    );
    assert_eq!(
        extracted.skipped,
        SkippedEntries {
            hardlinks: 1,
            ..Default::default()
        }
    );
    assert!(fs::symlink_metadata(extracted.root.join("leak-hard")).is_err());
}

#[cfg(unix)]
#[test]
fn trusted_zip_symlinks_follow_and_overlong_targets_are_skipped() {
    let dir = tempfile::tempdir().unwrap();
    let zip_path = dir.path().join("trusted.zip");
    {
        let file = fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        writer.start_file("docs/ok.md", options).unwrap();
        writer.write_all(b"# Safe entry\n").unwrap();
        writer
            .add_symlink(
                "alias.md",
                "docs/ok.md",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
        writer
            .add_symlink(
                "host-link",
                "/etc/passwd",
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
        writer
            .add_symlink(
                "long-link",
                "x".repeat(MAX_SYMLINK_TARGET + 1),
                zip::write::SimpleFileOptions::default(),
            )
            .unwrap();
        let socket = zip::write::SimpleFileOptions::default()
            .system(zip::System::Unix)
            .external_attributes(0o140644u32 << 16);
        writer.start_file("socket", socket).unwrap();
        writer.finish().unwrap();
    }
    let metadata = fs::metadata(&zip_path).unwrap();
    let request = ArchiveRequest {
        path: zip_path,
        archive_rel: "trusted.zip".to_string(),
        entry_rel: String::new(),
        kind: ArchiveKind::Zip,
        size: metadata.len(),
        mtime: metadata.modified().unwrap(),
    };
    let store = ArchiveStore::new();
    let extracted = store
        .get_with_policy(&request, LinkPolicy::Trusted)
        .unwrap();
    assert_eq!(
        extracted.followed,
        FollowedLinks {
            symlinks: 2,
            hardlinks: 0,
        }
    );
    assert_eq!(
        extracted.skipped,
        SkippedEntries {
            symlinks: 1,
            hardlinks: 0,
            special: 1,
        }
    );
    assert!(
        fs::symlink_metadata(extracted.root.join("alias.md"))
            .unwrap()
            .file_type()
            .is_symlink()
    );
    assert_eq!(
        fs::read_to_string(extracted.root.join("alias.md")).unwrap(),
        "# Safe entry\n"
    );
    assert_eq!(
        fs::read_link(extracted.root.join("host-link")).unwrap(),
        Path::new("/etc/passwd")
    );
    assert!(fs::symlink_metadata(extracted.root.join("long-link")).is_err());
    assert!(fs::symlink_metadata(extracted.root.join("socket")).is_err());
}

#[cfg(unix)]
#[test]
fn trusted_extraction_never_writes_through_materialized_symlinks() {
    fn write_tar(path: &Path, outside: &Path, entry: &str) {
        let file = fs::File::create(path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        let mut ok = tar::Header::new_gnu();
        ok.set_size(13);
        ok.set_mode(0o644);
        ok.set_cksum();
        builder
            .append_data(&mut ok, "docs/ok.md", &b"# Safe entry\n"[..])
            .unwrap();
        let mut out = tar_header(tar::EntryType::Symlink, 0o777);
        out.set_link_name(outside).unwrap();
        out.set_cksum();
        builder.append_data(&mut out, "out", io::empty()).unwrap();
        match entry {
            "file" => {
                let mut evil = tar::Header::new_gnu();
                evil.set_size(4);
                evil.set_mode(0o644);
                evil.set_cksum();
                builder
                    .append_data(&mut evil, "out/evil.txt", &b"PWN!"[..])
                    .unwrap();
            }
            "dir" => {
                let mut evil = tar_header(tar::EntryType::Directory, 0o755);
                builder
                    .append_data(&mut evil, "out/evil-dir/", io::empty())
                    .unwrap();
            }
            "hardlink" => {
                let mut evil = tar_header(tar::EntryType::Link, 0o644);
                evil.set_link_name("docs/ok.md").unwrap();
                evil.set_cksum();
                builder
                    .append_data(&mut evil, "out/evil-hard", io::empty())
                    .unwrap();
            }
            "symlink" => {
                let mut evil = tar_header(tar::EntryType::Symlink, 0o777);
                evil.set_link_name("elsewhere").unwrap();
                evil.set_cksum();
                builder
                    .append_data(&mut evil, "out/evil-link", io::empty())
                    .unwrap();
            }
            other => panic!("unknown entry {other}"),
        }
        builder.finish().unwrap();
        let encoder = builder.into_inner().unwrap();
        encoder.finish().unwrap();
    }

    let dir = tempfile::tempdir().unwrap();
    let outside = dir.path().join("outside");
    fs::create_dir_all(&outside).unwrap();
    let store = ArchiveStore::new();

    for (entry, forbidden) in [("file", "evil.txt"), ("dir", "evil-dir")] {
        let archive_path = dir.path().join(format!("through-{entry}.tar.gz"));
        write_tar(&archive_path, &outside, entry);
        let error = store
            .get_with_policy(
                &archive_request(&archive_path, ArchiveKind::TarGz),
                LinkPolicy::Trusted,
            )
            .unwrap_err();
        assert!(error.message.contains("经过软链接"), "{error}");
        assert!(
            !outside.join(forbidden).exists(),
            "{entry}: must not write outside the extraction root"
        );
    }

    for (entry, skipped) in [
        (
            "hardlink",
            SkippedEntries {
                hardlinks: 1,
                ..Default::default()
            },
        ),
        (
            "symlink",
            SkippedEntries {
                symlinks: 1,
                ..Default::default()
            },
        ),
    ] {
        let archive_path = dir.path().join(format!("through-{entry}.tar.gz"));
        write_tar(&archive_path, &outside, entry);
        let extracted = store
            .get_with_policy(
                &archive_request(&archive_path, ArchiveKind::TarGz),
                LinkPolicy::Trusted,
            )
            .unwrap();
        assert_eq!(extracted.skipped, skipped, "{entry}");
        assert_eq!(
            extracted.followed,
            FollowedLinks {
                symlinks: 1,
                hardlinks: 0,
            },
            "{entry}"
        );
        let forbidden = if entry == "hardlink" {
            "evil-hard"
        } else {
            "evil-link"
        };
        assert!(
            !outside.join(forbidden).exists(),
            "{entry}: must not write outside the extraction root"
        );
    }
}

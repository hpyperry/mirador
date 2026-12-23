use super::*;
use std::io::Write;

#[test]
fn cache_reuses_extraction() {
    let dir = tempfile::tempdir().unwrap();
    let zip_path = dir.path().join("a.zip");
    {
        let file = fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        writer
            .start_file(
                "a.txt",
                zip::write::SimpleFileOptions::default()
                    .compression_method(zip::CompressionMethod::Stored),
            )
            .unwrap();
        writer.write_all(b"hello").unwrap();
        writer.finish().unwrap();
    }
    let metadata = fs::metadata(&zip_path).unwrap();
    let request = ArchiveRequest {
        path: zip_path,
        archive_rel: "a.zip".to_string(),
        entry_rel: String::new(),
        kind: ArchiveKind::Zip,
        size: metadata.len(),
        mtime: metadata.modified().unwrap(),
    };
    let store = ArchiveStore::new();
    let first = store.get(&request).unwrap();
    let second = store.get(&request).unwrap();
    assert!(Arc::ptr_eq(&first, &second));
    assert_eq!(first.entries, 1);
}

#[test]
fn safe_paths_reject_escapes() {
    assert_eq!(
        safe_entry_path("docs/a.md").unwrap(),
        PathBuf::from("docs/a.md")
    );
    assert_eq!(safe_entry_path("./a.md").unwrap(), PathBuf::from("a.md"));
    for bad in ["", ".", "../x", "/etc/passwd", "a\\b", "C:/x", "a/../../b"] {
        assert!(safe_entry_path(bad).is_err(), "{bad:?}");
    }
}

#[test]
fn gbk_fallback_decodes() {
    let (raw, _, _) = encoding_rs::GBK.encode("中文");
    assert_eq!(decode_text(&raw), "中文");
}

#[test]
fn budget_rejects_duplicate_paths() {
    let mut budget = Budget::default();
    budget.add_entry(Path::new("a.txt")).unwrap();
    assert!(budget.add_entry(Path::new("a.txt")).is_err());
}

#[test]
fn budget_rejects_entry_and_total_limits() {
    let dir = tempfile::tempdir().unwrap();
    let limits = ArchiveLimits::default();
    let mut budget = Budget::default();
    let over_entry = write_file(
        dir.path(),
        Path::new("big.bin"),
        &mut io::empty(),
        limits.max_entry_bytes + 1,
        None,
        &mut budget,
    );
    assert!(over_entry.is_err());
    budget.bytes = limits.max_extracted_bytes;
    let over_total = write_file(
        dir.path(),
        Path::new("one.bin"),
        &mut io::empty(),
        1,
        None,
        &mut budget,
    );
    assert!(over_total.is_err());
}

fn zip_request(path: &Path) -> ArchiveRequest {
    let metadata = fs::metadata(path).unwrap();
    ArchiveRequest {
        path: path.to_path_buf(),
        archive_rel: path.file_name().unwrap().to_string_lossy().into_owned(),
        entry_rel: String::new(),
        kind: ArchiveKind::Zip,
        size: metadata.len(),
        mtime: metadata.modified().unwrap(),
    }
}

fn write_two_entry_zip(path: &Path) {
    let file = fs::File::create(path).unwrap();
    let mut writer = zip::ZipWriter::new(file);
    let options =
        zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
    for (name, data) in [("a.txt", &b"hello"[..]), ("b.txt", &b"world"[..])] {
        writer.start_file(name, options).unwrap();
        writer.write_all(data).unwrap();
    }
    writer.finish().unwrap();
}

#[test]
fn configured_archive_limits_are_enforced() {
    let dir = tempfile::tempdir().unwrap();
    let zip_a = dir.path().join("two-a.zip");
    let zip_b = dir.path().join("two-b.zip");
    write_two_entry_zip(&zip_a);
    write_two_entry_zip(&zip_b);
    let request_a = zip_request(&zip_a);
    let request_b = zip_request(&zip_b);

    let error = ArchiveStore::with_limits(ArchiveLimits {
        max_bytes: 1,
        ..Default::default()
    })
    .get(&request_a)
    .unwrap_err();
    assert!(
        error.is_too_large() && error.message.contains("压缩包超过 1 字节 上限"),
        "{error}"
    );

    let error = ArchiveStore::with_limits(ArchiveLimits {
        max_entries: 1,
        ..Default::default()
    })
    .get(&request_a)
    .unwrap_err();
    assert!(error.message.contains("超过 1 个"), "{error}");

    let error = ArchiveStore::with_limits(ArchiveLimits {
        max_entry_bytes: 3,
        ..Default::default()
    })
    .get(&request_a)
    .unwrap_err();
    assert!(
        error.message.contains("单个条目超过 3 字节 上限"),
        "{error}"
    );

    let error = ArchiveStore::with_limits(ArchiveLimits {
        max_extracted_bytes: 6,
        ..Default::default()
    })
    .get(&request_a)
    .unwrap_err();
    assert!(error.message.contains("解压后超过 6 字节 上限"), "{error}");

    let extracted = ArchiveStore::with_limits(ArchiveLimits {
        max_bytes: request_a.size,
        max_extracted_bytes: 10,
        max_entries: 2,
        max_entry_bytes: 5,
        ..Default::default()
    })
    .get(&request_a)
    .unwrap();
    assert_eq!(extracted.entries, 2);
    assert_eq!(extracted.bytes, 10);

    // Cache budget is honored: with a 12-byte budget, extracting a second
    // 10-byte archive evicts the first one's tree.
    let store = ArchiveStore::with_limits(ArchiveLimits {
        cache_bytes: 12,
        ..Default::default()
    });
    let first = store.get(&request_a).unwrap();
    drop(first);
    let second = store.get(&request_b).unwrap();
    assert_eq!(second.bytes, 10);
    let cache = store.inner.cache.lock().unwrap();
    assert_eq!(cache.entries.len(), 1);
    assert!(cache.total_bytes <= 12, "{}", cache.total_bytes);
}

#[test]
fn evict_removes_least_recently_used_entry() {
    let dir = tempfile::tempdir().unwrap();
    let old_root = dir.path().join("old");
    let new_root = dir.path().join("new");
    fs::create_dir_all(&old_root).unwrap();
    fs::create_dir_all(&new_root).unwrap();
    let mut cache = CacheState::default();
    let key = |name: &str| CacheKey {
        path: PathBuf::from(name),
        mtime_secs: 0,
        mtime_nanos: 0,
        size: 1,
        links: LinkPolicy::Skip,
        password: None,
    };
    let max_cache_bytes = ArchiveLimits::default().cache_bytes;
    let bytes = max_cache_bytes / 2 + 1;
    cache.entries.insert(
        key("old.zip"),
        Arc::new(Extracted {
            root: old_root.clone(),
            bytes,
            entries: 0,
            kind: ArchiveKind::Zip,
            skipped: SkippedEntries::default(),
            followed: FollowedLinks::default(),
            last_used: AtomicU64::new(1),
        }),
    );
    cache.entries.insert(
        key("new.zip"),
        Arc::new(Extracted {
            root: new_root.clone(),
            bytes,
            entries: 0,
            kind: ArchiveKind::Zip,
            skipped: SkippedEntries::default(),
            followed: FollowedLinks::default(),
            last_used: AtomicU64::new(2),
        }),
    );
    cache.total_bytes = bytes * 2;
    evict(&mut cache, max_cache_bytes);
    assert_eq!(cache.entries.len(), 1);
    assert!(cache.total_bytes <= max_cache_bytes);
    assert!(!old_root.exists());
    assert!(new_root.exists());
}

#[test]
fn poisoned_cache_lock_is_recoverable() {
    let mutex = Arc::new(Mutex::new(7));
    let clone = mutex.clone();
    let _ = std::thread::spawn(move || {
        let _guard = clone.lock().unwrap();
        panic!("poison the lock");
    })
    .join();
    assert_eq!(*lock_recover(&mutex), 7);
}

#[test]
fn evict_skips_entry_with_live_reader() {
    let dir = tempfile::tempdir().unwrap();
    let old_root = dir.path().join("old");
    let new_root = dir.path().join("new");
    fs::create_dir_all(&old_root).unwrap();
    fs::create_dir_all(&new_root).unwrap();
    let key = |name: &str| CacheKey {
        path: PathBuf::from(name),
        mtime_secs: 0,
        mtime_nanos: 0,
        size: 1,
        links: LinkPolicy::Skip,
        password: None,
    };
    let max_cache_bytes = ArchiveLimits::default().cache_bytes;
    let bytes = max_cache_bytes / 2 + 1;
    let old = Arc::new(Extracted {
        root: old_root.clone(),
        bytes,
        entries: 0,
        kind: ArchiveKind::Zip,
        skipped: SkippedEntries::default(),
        followed: FollowedLinks::default(),
        last_used: AtomicU64::new(1),
    });
    let live = old.clone();
    let mut cache = CacheState::default();
    cache.entries.insert(key("old.zip"), old);
    cache.entries.insert(
        key("new.zip"),
        Arc::new(Extracted {
            root: new_root.clone(),
            bytes,
            entries: 0,
            kind: ArchiveKind::Zip,
            skipped: SkippedEntries::default(),
            followed: FollowedLinks::default(),
            last_used: AtomicU64::new(2),
        }),
    );
    cache.total_bytes = bytes * 2;
    evict(&mut cache, max_cache_bytes);
    assert!(cache.entries.contains_key(&key("old.zip")));
    assert!(!cache.entries.contains_key(&key("new.zip")));
    assert!(old_root.exists());
    assert!(!new_root.exists());
    drop(live);
}

#[test]
fn cache_hit_drops_missing_root() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("gone");
    fs::create_dir_all(&root).unwrap();
    let key = CacheKey {
        path: PathBuf::from("a.zip"),
        mtime_secs: 0,
        mtime_nanos: 0,
        size: 1,
        links: LinkPolicy::Skip,
        password: None,
    };
    let entry = Arc::new(Extracted {
        root: root.clone(),
        bytes: 123,
        entries: 1,
        kind: ArchiveKind::Zip,
        skipped: SkippedEntries::default(),
        followed: FollowedLinks::default(),
        last_used: AtomicU64::new(1),
    });
    let mut cache = CacheState {
        total_bytes: entry.bytes,
        ..CacheState::default()
    };
    cache.entries.insert(key.clone(), entry);
    fs::remove_dir_all(&root).unwrap();
    assert!(cache.lookup(&key, 2).is_none());
    assert!(cache.entries.is_empty());
    assert_eq!(cache.total_bytes, 0);
}

#[test]
fn detects_tar_family_and_zip_containers() {
    for name in ["a.tar", "a.TAR"] {
        assert_eq!(
            ArchiveKind::detect(Path::new(name)),
            Some(ArchiveKind::Tar),
            "{name}"
        );
    }
    for name in ["a.tar.bz2", "a.tbz2", "a.tbz"] {
        assert_eq!(
            ArchiveKind::detect(Path::new(name)),
            Some(ArchiveKind::TarBz2),
            "{name}"
        );
    }
    for name in ["a.tar.xz", "a.txz"] {
        assert_eq!(
            ArchiveKind::detect(Path::new(name)),
            Some(ArchiveKind::TarXz),
            "{name}"
        );
    }
    for name in ["a.tar.gz", "a.tgz"] {
        assert_eq!(
            ArchiveKind::detect(Path::new(name)),
            Some(ArchiveKind::TarGz),
            "{name}"
        );
    }
    for ext in ZIP_CONTAINER_EXT {
        let name = format!("a.{ext}");
        assert_eq!(
            ArchiveKind::detect(Path::new(&name)),
            Some(ArchiveKind::Zip),
            "{name}"
        );
    }
    for name in [
        "a.tar.zst",
        "a.tzst",
        "a.tar.zstd",
        "a.gz",
        "a.bz2",
        "a.xz",
        "a.zst",
        "a.rar",
        "a.cbr",
        "a.docx",
        "a.zipx",
        "a.txt",
    ] {
        assert_eq!(ArchiveKind::detect(Path::new(name)), None, "{name}");
    }
}

#[test]
fn labels_normalize_tar_aliases_and_keep_zip_containers() {
    assert_eq!(ArchiveKind::TarGz.label_for(Path::new("a.tgz")), "tar.gz");
    assert_eq!(
        ArchiveKind::TarBz2.label_for(Path::new("a.tbz2")),
        "tar.bz2"
    );
    assert_eq!(ArchiveKind::TarXz.label_for(Path::new("a.txz")), "tar.xz");
    assert_eq!(ArchiveKind::Zip.label_for(Path::new("a.zip")), "ZIP");
    assert_eq!(ArchiveKind::Zip.label_for(Path::new("a.jar")), "JAR");
    assert_eq!(ArchiveKind::Zip.label_for(Path::new("a.epub")), "EPUB");
    assert_eq!(ArchiveKind::Zip.label_for(Path::new("a.cbz")), "CBZ");
}

#[test]
fn root_directory_entries_are_skipped_but_root_files_rejected() {
    assert_eq!(entry_relative_path("./", true).unwrap(), None);
    assert_eq!(entry_relative_path(".", true).unwrap(), None);
    assert_eq!(
        entry_relative_path("./a.md", false).unwrap(),
        Some(PathBuf::from("a.md"))
    );
    assert!(entry_relative_path("./", false).is_err());
    assert!(entry_relative_path("", true).is_err());
}

#[test]
fn tar_archive_with_dot_root_entry_extracts() {
    let dir = tempfile::tempdir().unwrap();
    let tar_path = dir.path().join("dot.tar.gz");
    {
        let file = fs::File::create(&tar_path).unwrap();
        let encoder = flate2::write::GzEncoder::new(file, flate2::Compression::default());
        let mut builder = tar::Builder::new(encoder);
        let mut dir_header = tar::Header::new_gnu();
        dir_header.set_entry_type(tar::EntryType::Directory);
        dir_header.set_size(0);
        dir_header.set_mode(0o755);
        dir_header.set_cksum();
        builder
            .append_data(&mut dir_header, "./", io::empty())
            .unwrap();
        let data = b"# dot\n";
        let mut header = tar::Header::new_gnu();
        header.set_size(data.len() as u64);
        header.set_mode(0o644);
        header.set_cksum();
        builder
            .append_data(&mut header, "./a.md", &data[..])
            .unwrap();
        builder.finish().unwrap();
        let encoder = builder.into_inner().unwrap();
        encoder.finish().unwrap();
    }
    let metadata = fs::metadata(&tar_path).unwrap();
    let request = ArchiveRequest {
        path: tar_path,
        archive_rel: "dot.tar.gz".to_string(),
        entry_rel: String::new(),
        kind: ArchiveKind::TarGz,
        size: metadata.len(),
        mtime: metadata.modified().unwrap(),
    };
    let store = ArchiveStore::new();
    let extracted = store.get(&request).unwrap();
    assert_eq!(extracted.entries, 1);
    assert!(extracted.root.join("a.md").is_file());
}

#[test]
fn sevenz_high_dictionary_is_rejected_before_decode() {
    fn crc32(data: &[u8]) -> u32 {
        let mut crc = 0xFFFF_FFFFu32;
        for &byte in data {
            crc ^= u32::from(byte);
            for _ in 0..8 {
                crc = if crc & 1 != 0 {
                    (crc >> 1) ^ 0xEDB8_8320
                } else {
                    crc >> 1
                };
            }
        }
        !crc
    }
    fn write_num(out: &mut Vec<u8>, value: u64) {
        let mut first = 0u8;
        let mut mask = 0x80u8;
        let mut low = Vec::new();
        for i in 0..8u32 {
            if value < (1u64 << (7 * (i + 1))) {
                first |= (value >> (8 * i)) as u8;
                break;
            }
            first |= mask;
            mask >>= 1;
            low.push((value >> (8 * i)) as u8);
        }
        out.push(first);
        out.extend_from_slice(&low);
    }
    let mut nh = vec![
        0x01, // header
        0x04, // main streams info
        0x06, 0x00, 0x01, 0x09, 0x01, 0x00, // pack info: 1 byte pack stream
        0x07, // unpack info
        0x0B, 0x01, 0x00, // folder: 1 block, external=0
        0x01, 0x21, 0x21, 0x01, 0x28, // 1 coder, flags, LZMA2 id, 1 prop, 4GiB dict
        0x0C, // coder unpack size
    ];
    write_num(&mut nh, 256 * 1024 * 1024);
    nh.extend_from_slice(&[
        0x00, // end unpack info
        0x08, 0x00, // sub streams info (default 1 stream)
        0x00, // end streams info
        0x05, // files info
        0x01, // one file
        0x11, 0x05, 0x00, 0x61, 0x00, 0x00, 0x00, // K_NAME: "a"
        0x00, // end files info properties
        0x00, // end header
    ]);
    let mut start = [0u8; 20];
    start[0..8].copy_from_slice(&1u64.to_le_bytes());
    start[8..16].copy_from_slice(&(nh.len() as u64).to_le_bytes());
    start[16..20].copy_from_slice(&crc32(&nh).to_le_bytes());
    let start_crc = crc32(&start);
    let mut bytes = Vec::new();
    bytes.extend_from_slice(&[0x37, 0x7A, 0xBC, 0xAF, 0x27, 0x1C, 0x00, 0x04]);
    bytes.extend_from_slice(&start_crc.to_le_bytes());
    bytes.extend_from_slice(&start);
    bytes.push(0);
    bytes.extend_from_slice(&nh);
    let path = tempfile::tempdir().unwrap();
    let archive_path = path.path().join("high.7z");
    fs::write(&archive_path, &bytes).unwrap();
    let dest = path.path().join("out");
    fs::create_dir_all(&dest).unwrap();
    let error = extract_7z(&archive_path, &dest, &mut Budget::default(), None).unwrap_err();
    assert!(
        error.message.contains("memory")
            || error.message.contains("内存")
            || error.message.contains("Mem"),
        "{error}"
    );
}
#[cfg(unix)]
#[test]
fn cleanup_stale_skips_active_owner_locks() {
    let dir = tempfile::tempdir().unwrap();
    let old = SystemTime::now()
        .checked_sub(Duration::from_secs(48 * 60 * 60))
        .unwrap();
    let active = dir.path().join("mirador-archive-active");
    fs::create_dir_all(&active).unwrap();
    let lock_file = File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(active.join(OWNER_LOCK_FILE))
        .unwrap();
    lock_file.try_lock().unwrap();
    File::open(&active).unwrap().set_modified(old).unwrap();

    let stale = dir.path().join("mirador-archive-stale");
    fs::create_dir_all(&stale).unwrap();
    File::open(&stale).unwrap().set_modified(old).unwrap();

    cleanup_stale_in(dir.path());
    assert!(active.exists(), "active archive temp root must stay");
    assert!(
        !stale.exists(),
        "unlocked stale archive temp root is removed"
    );
}

#[test]
fn skipped_counters_merge_across_nested_layers() {
    let outer = SkippedEntries {
        symlinks: 1,
        hardlinks: 0,
        special: 0,
    };
    let inner = SkippedEntries {
        symlinks: 1,
        hardlinks: 2,
        special: 1,
    };
    let total = outer.merged(inner);
    assert_eq!(
        total,
        SkippedEntries {
            symlinks: 2,
            hardlinks: 2,
            special: 1,
        }
    );
    assert!(total.notice().unwrap().contains("已跳过 5 个"));
}

/// Extraction caches an inner layer just like a real archive path (the
/// cache key is the extracted file's path/mtime/size), and a changed
/// archive produces a new tree instead of serving stale content.
#[test]
fn extraction_cache_invalidates_when_inner_archive_changes() {
    let dir = tempfile::tempdir().unwrap();
    let zip_path = dir.path().join("inner.zip");
    let write = |entries: &[(&str, &[u8])]| {
        let file = fs::File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, data) in entries {
            writer.start_file(*name, options).unwrap();
            writer.write_all(data).unwrap();
        }
        writer.finish().unwrap();
    };
    let request = |path: &Path| {
        let metadata = fs::metadata(path).unwrap();
        ArchiveRequest {
            path: path.to_path_buf(),
            archive_rel: "inner.zip".to_string(),
            entry_rel: String::new(),
            kind: ArchiveKind::Zip,
            size: metadata.len(),
            mtime: metadata.modified().unwrap(),
        }
    };
    write(&[("a.txt", b"one")]);
    let store = ArchiveStore::new();
    let first = store.get(&request(&zip_path)).unwrap();
    let second = store.get(&request(&zip_path)).unwrap();
    assert!(
        Arc::ptr_eq(&first, &second),
        "unchanged inner layer reuses cache"
    );
    assert_eq!(fs::read_to_string(first.root.join("a.txt")).unwrap(), "one");

    std::thread::sleep(Duration::from_millis(5));
    write(&[("a.txt", b"changed-content")]);
    let third = store.get(&request(&zip_path)).unwrap();
    assert!(!Arc::ptr_eq(&first, &third), "changed archive re-extracts");
    assert_eq!(
        fs::read_to_string(third.root.join("a.txt")).unwrap(),
        "changed-content"
    );
}

fn encrypted_fixture(name: &str) -> ArchiveRequest {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests/fixtures/archives/root")
        .join(name);
    let metadata = fs::metadata(&path).unwrap();
    ArchiveRequest {
        path,
        archive_rel: name.to_string(),
        entry_rel: String::new(),
        kind: ArchiveKind::detect(Path::new(name)).unwrap(),
        size: metadata.len(),
        mtime: metadata.modified().unwrap(),
    }
}

#[test]
fn zipcrypto_password_required_wrong_then_right() {
    let request = encrypted_fixture("encrypted.zip");
    let store = ArchiveStore::new();
    let error = store.get(&request).unwrap_err();
    assert_eq!(error.kind, ArchiveErrorKind::PasswordRequired, "{error}");
    let error = store.get_with_password(&request, "nope").unwrap_err();
    assert_eq!(error.kind, ArchiveErrorKind::BadPassword, "{error}");
    assert!(error.message.contains("密码不正确"), "{error}");
    let extracted = store.get_with_password(&request, "secret").unwrap();
    assert_eq!(
        fs::read_to_string(extracted.root.join("secret.txt")).unwrap(),
        "secret payload\n"
    );
    // The same password reuses the cache; the wrong one never populated it.
    assert!(Arc::ptr_eq(
        &extracted,
        &store.get_with_password(&request, "secret").unwrap()
    ));
    assert_eq!(
        store.get(&request).unwrap_err().kind,
        ArchiveErrorKind::PasswordRequired
    );
}

#[test]
fn aes_zip_and_partial_encryption_need_one_password() {
    let request = encrypted_fixture("encrypted-aes.zip");
    let store = ArchiveStore::new();
    assert_eq!(
        store.get(&request).unwrap_err().kind,
        ArchiveErrorKind::PasswordRequired
    );
    assert_eq!(
        store
            .get_with_password(&request, "wrong-pass")
            .unwrap_err()
            .kind,
        ArchiveErrorKind::BadPassword
    );
    let extracted = store.get_with_password(&request, "aes-pass").unwrap();
    assert!(extracted.root.join("secret.md").is_file());
    assert!(extracted.root.join("pic.png").is_file());
    assert!(extracted.root.join("docs/page.html").is_file());

    // Partially encrypted ZIP: plain entries are not exposed before the
    // password is supplied, then both plain and encrypted entries work.
    let partial = encrypted_fixture("partial-encrypted.zip");
    assert_eq!(
        store.get(&partial).unwrap_err().kind,
        ArchiveErrorKind::PasswordRequired
    );
    assert_eq!(
        store.get_with_password(&partial, "wrong").unwrap_err().kind,
        ArchiveErrorKind::BadPassword
    );
    let extracted = store.get_with_password(&partial, "partial-pass").unwrap();
    assert_eq!(
        fs::read_to_string(extracted.root.join("locked.txt")).unwrap(),
        "部分加密机密文本\n"
    );
    assert_eq!(
        fs::read_to_string(extracted.root.join("plain.txt")).unwrap(),
        "公开说明：此条目未加密\n"
    );
    assert!(extracted.root.join("docs/plain.md").is_file());
}

#[test]
fn seven_z_header_and_data_encryption_by_password() {
    for (name, password, path, expected) in [
        ("encrypted.7z", "7z-pass", "secret.md", "# 7z 加密 Markdown"),
        (
            "encrypted-data.7z",
            "7z-data-pass",
            "secret.txt",
            "7z 数据加密机密文本",
        ),
    ] {
        let request = encrypted_fixture(name);
        let store = ArchiveStore::new();
        let error = store.get(&request).unwrap_err();
        assert_eq!(
            error.kind,
            ArchiveErrorKind::PasswordRequired,
            "{name}: {error}"
        );
        let error = store.get_with_password(&request, "wrong").unwrap_err();
        assert_eq!(error.kind, ArchiveErrorKind::BadPassword, "{name}: {error}");
        let extracted = store.get_with_password(&request, password).unwrap();
        let content = fs::read_to_string(extracted.root.join(path)).unwrap();
        assert!(content.contains(expected), "{name}: {content}");
    }
}

#[test]
fn corrupt_encrypted_zip_is_not_reported_as_wrong_password() {
    let request = encrypted_fixture("encrypted-corrupt.zip");
    let store = ArchiveStore::new();
    let error = store.get(&request).unwrap_err();
    assert_ne!(error.kind, ArchiveErrorKind::PasswordRequired, "{error}");
    assert_ne!(error.kind, ArchiveErrorKind::BadPassword, "{error}");
    assert!(error.message.contains("ZIP"), "{error}");
}

#[test]
fn password_cache_key_is_fingerprinted() {
    let request = encrypted_fixture("encrypted.zip");
    let right = CacheKey::new(&request, LinkPolicy::Skip, Some("secret"));
    let wrong = CacheKey::new(&request, LinkPolicy::Skip, Some("other"));
    assert_ne!(right, wrong);
    assert_eq!(
        right,
        CacheKey::new(&request, LinkPolicy::Skip, Some("secret"))
    );
    let debug = format!("{right:?}");
    assert!(!debug.contains("secret"), "{debug}");
    assert!(debug.contains("password: Some("), "{debug}");
}

#[test]
fn unlock_sessions_hold_grants_and_one_shot_entry_pass() {
    let unlocks = ArchiveUnlocks::new();
    let archive = Path::new("/tmp/secret.zip");
    let id = unlocks.grant(None, archive, "pass");
    let session = unlocks.open(&id).unwrap();
    assert_eq!(
        session.password_for(archive).as_deref().map(String::as_str),
        Some("pass")
    );
    assert!(session.password_for(Path::new("/tmp/other.zip")).is_none());
    assert!(!session.take_entry_pass());
    session.set_entry_pass();
    assert!(session.take_entry_pass());
    assert!(!session.take_entry_pass());
    unlocks.revoke(&id);
    assert!(unlocks.open(&id).is_none());
}

#[test]
fn encrypted_archives_keep_budget_limits() {
    let request = encrypted_fixture("encrypted-aes.zip");
    let store = ArchiveStore::with_limits(ArchiveLimits {
        max_entries: 1,
        ..Default::default()
    });
    let error = store.get_with_password(&request, "aes-pass").unwrap_err();
    assert_eq!(error.kind, ArchiveErrorKind::TooLarge, "{error}");
    assert!(error.message.contains("压缩包条目超过 1 个"), "{error}");
}

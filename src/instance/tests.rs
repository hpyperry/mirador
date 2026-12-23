use super::*;

#[test]
fn profile_name_and_path_resolve_differently() {
    let base = tempfile::tempdir().unwrap();
    let named = location_for_profile(base.path(), "team-a").unwrap();
    assert_eq!(named.config_id, "team-a");
    assert_eq!(named.config_dir, base.path().join("instances/team-a"));
    let custom = tempfile::tempdir().unwrap();
    let custom_raw = custom.path().to_string_lossy().to_string();
    let path = location_for_profile(base.path(), &custom_raw).unwrap();
    assert!(path.config_id.starts_with("path-"));
    assert_eq!(
        path.config_dir,
        std::fs::canonicalize(custom.path()).unwrap()
    );
    assert!(location_for_profile(base.path(), "bad name").is_err());
}

#[test]
fn ephemeral_context_has_no_config_location() {
    let base = tempfile::tempdir().unwrap();
    let ctx = RuntimeContext::new(
        base.path().to_path_buf(),
        base.path().to_path_buf(),
        "abcd2345".to_string(),
        base.path().join("run/locks/abcd2345.lock"),
        None,
    );
    assert_eq!(ctx.kind(), InstanceKind::Ephemeral);
    assert!(ctx.config_dir().is_none());
    assert!(ctx.settings_path().is_none());
    assert!(ctx.tls_dir().is_none());
    assert_eq!(
        ctx.link_path(),
        ephemeral_link_path(base.path(), "abcd2345")
    );
    assert_eq!(ctx.public_label(), "临时实例");
}

#[test]
fn new_profile_rejects_paths_and_duplicates() {
    let base = tempfile::tempdir().unwrap();
    assert!(location_for_new_profile(base.path(), "team-a").is_ok());
    assert!(location_for_new_profile(base.path(), "../escape").is_err());
    assert!(location_for_new_profile(base.path(), "a/b").is_err());
    let location = location_for_new_profile(base.path(), "shared").unwrap();
    let staging = create_profile_staging(base.path(), "shared").unwrap();
    commit_new_profile(base.path(), &location, &staging).unwrap();
    assert!(location.config_dir.is_dir());
    let staging2 = create_profile_staging(base.path(), "shared").unwrap();
    assert!(commit_new_profile(base.path(), &location, &staging2).is_err());
    let _ = std::fs::remove_dir_all(&staging2);
}

#[test]
fn reserved_and_trailing_dot_profile_names_are_rejected() {
    let base = tempfile::tempdir().unwrap();
    for name in ["CON", "nul", "COM1", "lpt9", "team."] {
        assert!(
            location_for_new_profile(base.path(), name).is_err(),
            "{name}"
        );
    }
    assert!(location_for_new_profile(base.path(), "COM0").is_ok());
}

#[cfg(unix)]
#[test]
fn stale_staging_directories_are_reclaimed() {
    let base = tempfile::tempdir().unwrap();
    let stale = create_profile_staging(base.path(), "old").unwrap();
    let fresh = create_profile_staging(base.path(), "new").unwrap();
    let old_time = SystemTime::now() - std::time::Duration::from_secs(2 * 3600);
    std::fs::File::open(&stale)
        .unwrap()
        .set_modified(old_time)
        .unwrap();
    cleanup_stale_staging(base.path());
    assert!(!stale.exists());
    assert!(fresh.exists());
}

#[test]
fn runtime_profile_update_rewrites_identity() {
    let base = tempfile::tempdir().unwrap();
    let code = "abcd2345".to_string();
    let lock_path = lock_path_for_code(base.path(), &code);
    std::fs::create_dir_all(lock_path.parent().unwrap()).unwrap();
    std::fs::write(&lock_path, "").unwrap();
    let record = RuntimeRecord {
        code: code.clone(),
        kind: InstanceKind::Ephemeral,
        profile: None,
        pid: 1,
        started_unix: 1,
        version: "test".to_string(),
        root: "/tmp".to_string(),
        default_root: None,
        config_id: None,
        config_dir: None,
        settings_path: None,
        lock_path: lock_path.to_string_lossy().to_string(),
        main_origin: "http://127.0.0.1:1".to_string(),
        main_port: 1,
        html_port: None,
        settings_origin: String::new(),
        settings_port: None,
        effective: None,
        trusted: None,
        security_level: None,
        cli_overrides: Vec::new(),
    };
    let _guard = write_runtime(base.path(), &record).unwrap();
    let location = location_for_new_profile(base.path(), "saved").unwrap();
    update_runtime_profile(base.path(), &code, Some(&location)).unwrap();
    let text = std::fs::read_to_string(run_dir(base.path()).join("abcd2345.toml")).unwrap();
    let parsed: RuntimeRecord = toml::from_str(&text).unwrap();
    assert_eq!(parsed.kind, InstanceKind::Profile);
    assert_eq!(parsed.profile.as_deref(), Some("saved"));
    assert_eq!(
        parsed.config_dir.as_deref(),
        Some(location.config_dir.to_string_lossy().as_ref())
    );
}

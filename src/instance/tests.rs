use super::*;

#[test]
fn run_unit_name_maps_to_instances_directory() {
    let base = tempfile::tempdir().unwrap();
    let named = location_for_run_unit(base.path(), "team-a").unwrap();
    assert_eq!(named.display_name(), "team-a");
    assert_eq!(named.config_dir, base.path().join("instances/team-a"));
    assert!(location_for_run_unit(base.path(), "bad name").is_err());
    assert!(location_for_run_unit(base.path(), "../escape").is_err());
    assert!(location_for_run_unit(base.path(), "/tmp/elsewhere").is_err());
}

#[test]
fn reserved_and_trailing_dot_run_unit_names_are_rejected() {
    let base = tempfile::tempdir().unwrap();
    for name in ["CON", "nul", "COM1", "lpt9", "team."] {
        assert!(location_for_run_unit(base.path(), name).is_err(), "{name}");
    }
    assert!(location_for_run_unit(base.path(), "team.a_1").is_ok());
}

#[test]
fn runtime_context_uses_run_unit_paths() {
    let base = tempfile::tempdir().unwrap();
    let location = location_for_run_unit(base.path(), "team-a").unwrap();
    let dir = location.config_dir.clone();
    let ctx = RuntimeContext::new(
        base.path().to_path_buf(),
        base.path().to_path_buf(),
        "abcd2345".to_string(),
        base.path().join("run/locks/abcd2345.lock"),
        location,
    );
    assert_eq!(ctx.unit_name(), "team-a");
    assert_eq!(ctx.config_dir(), dir);
    assert_eq!(ctx.settings_path(), dir.join("settings.toml"));
    assert_eq!(ctx.tls_dir(), dir.join("tls"));
    assert_eq!(ctx.link_path(), dir.join("settings-link.toml"));
}

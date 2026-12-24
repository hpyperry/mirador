use super::*;

#[test]
fn builtin_prettier_covers_supported_extensions() {
    let host = PluginHost::builtins();
    for (ext, parser) in [
        ("json", "json"),
        ("json5", "json5"),
        ("jsonc", "jsonc"),
        ("js", "babel"),
        ("jsx", "babel"),
        ("mjs", "babel"),
        ("ts", "typescript"),
        ("tsx", "typescript"),
        ("css", "css"),
        ("scss", "scss"),
        ("less", "less"),
        ("html", "html"),
        ("htm", "html"),
        ("xhtml", "html"),
        ("vue", "vue"),
        ("svelte", "svelte"),
        ("md", "markdown"),
        ("mdx", "mdx"),
        ("yaml", "yaml"),
        ("graphql", "graphql"),
        ("xml", "xml"),
        ("ini", "ini"),
        ("properties", "dot-properties"),
    ] {
        let path = Path::new("fixture").with_extension(ext);
        let provider = host.format_provider_for(&path).expect(ext);
        assert_eq!(provider.engine.prettier_parser(), Some(parser), "{ext}");
    }
    assert_eq!(
        host.format_provider_for(Path::new(".env"))
            .and_then(|provider| provider.engine.prettier_parser()),
        Some("dot-properties")
    );
    let core = host.format_provider_for(Path::new("fixture.json")).unwrap();
    assert_eq!(core.plugin_id, "format-prettier");
    assert_eq!(core.engine.prettier_worker(), Some("core"));
    let java = host.format_provider_for(Path::new("Sample.java")).unwrap();
    assert_eq!(java.plugin_id, "format-prettier-java");
    assert_eq!(java.engine.prettier_parser(), Some("java"));
    assert_eq!(java.engine.prettier_worker(), Some("java"));
    assert!(host.format_provider_for(Path::new("fixture.rs")).is_none());
}

#[test]
fn path_probe_providers_outrank_builtin_prettier_with_safe_fallback() {
    let mut host = PluginHost::builtins();
    assert_eq!(
        host.format_provider_for(Path::new("data.json"))
            .map(|provider| provider.plugin_id.as_str()),
        Some("format-prettier")
    );
    host.providers.push(FormatProvider {
        id: "system-biome-json".to_string(),
        plugin_id: "format-system-biome-json".to_string(),
        label: "JSON · Biome".to_string(),
        extensions: vec!["json".to_string()],
        file_names: Vec::new(),
        engine: FormatEngine::System {
            program: PathBuf::from("/bin/true"),
            args: Vec::new(),
            fallback_args: Vec::new(),
            env: Vec::new(),
            timeout_ms: 5000,
        },
        priority: 300,
    });
    assert_eq!(
        host.format_provider_for(Path::new("data.json"))
            .map(|provider| provider.id.as_str()),
        Some("system-biome-json")
    );
    assert_eq!(
        host.format_provider_for_mode(Path::new("data.json"), false)
            .map(|provider| provider.plugin_id.as_str()),
        Some("format-prettier")
    );
    let chain: Vec<&str> = host
        .format_providers_for_mode(Path::new("data.json"), true)
        .into_iter()
        .map(|provider| provider.id.as_str())
        .collect();
    assert_eq!(chain, vec!["system-biome-json", "prettier-json"]);
    let safe_chain: Vec<&str> = host
        .format_providers_for_mode(Path::new("data.json"), false)
        .into_iter()
        .map(|provider| provider.id.as_str())
        .collect();
    assert_eq!(safe_chain, vec!["prettier-json"]);
}

#[test]
fn system_tool_probe_order_prefers_fast_implementations() {
    let names: Vec<&str> = SYSTEM_TOOLS.iter().map(|spec| spec.tool).collect();
    let position = |name: &str| {
        names
            .iter()
            .position(|candidate| *candidate == name)
            .unwrap_or_else(|| panic!("missing system tool {name}"))
    };
    assert!(position("biome") < position("biome-json"));
    for removed in ["black", "google-java-format", "taplo", "ktfmt"] {
        assert!(!names.contains(&removed), "{removed} should not be probed");
    }
    let biome = SYSTEM_TOOLS
        .iter()
        .find(|spec| spec.tool == "biome")
        .unwrap();
    assert!(biome.extensions.contains(&"js"));
    assert!(biome.extensions.contains(&"md"));
    assert!(biome.extensions.contains(&"yaml"));
    assert_eq!(biome.command, "biome");
    let biome_json = SYSTEM_TOOLS
        .iter()
        .find(|spec| spec.tool == "biome-json")
        .unwrap();
    assert_eq!(biome_json.command, "biome");
    assert!(biome_json.args.contains(&"--expand=always"));
    let clang = SYSTEM_TOOLS
        .iter()
        .find(|spec| spec.tool == "clang-format")
        .unwrap();
    assert!(clang.extensions.contains(&"java"));
}

#[test]
fn prettier_java_provider_is_an_independent_plugin() {
    let mut overrides = BTreeMap::new();
    overrides.insert("format-prettier-java".to_string(), false);
    let disabled_java = compose(
        crate::plugins::builtin_plugins(),
        Vec::new(),
        Vec::new(),
        Vec::new(),
        &overrides,
    );
    assert!(
        disabled_java
            .format_provider_for(Path::new("Sample.java"))
            .is_none()
    );
    assert_eq!(
        disabled_java
            .format_provider_for(Path::new("data.json"))
            .map(|provider| provider.plugin_id.as_str()),
        Some("format-prettier")
    );

    overrides.clear();
    overrides.insert("format-prettier".to_string(), false);
    let disabled_core = compose(
        crate::plugins::builtin_plugins(),
        Vec::new(),
        Vec::new(),
        Vec::new(),
        &overrides,
    );
    assert!(
        disabled_core
            .format_provider_for(Path::new("data.json"))
            .is_none()
    );
    assert_eq!(
        disabled_core
            .format_provider_for(Path::new("Sample.java"))
            .map(|provider| provider.plugin_id.as_str()),
        Some("format-prettier-java")
    );
}

#[test]
fn builtin_plugins_publish_typed_ports() {
    let host = PluginHost::builtins();
    for kind in [
        PreviewKind::Archive,
        PreviewKind::Html,
        PreviewKind::Markdown,
        PreviewKind::Media,
        PreviewKind::Source,
    ] {
        assert!(host.preview(kind), "{kind:?}");
    }
    for action in [ActionKind::HtmlSource, ActionKind::Export] {
        assert!(host.action(action), "{action:?}");
    }
    for island in [
        IslandKind::Media,
        IslandKind::Toc,
        IslandKind::Code,
        IslandKind::LineTarget,
        IslandKind::Source,
        IslandKind::Minimap,
        IslandKind::Export,
    ] {
        assert!(host.island(island), "{island:?}");
    }
    assert!(host.service(ServiceKind::ContentSearch));
    assert!(host.highlight_enabled());
    assert!(
        !host
            .records
            .iter()
            .any(|record| record.descriptor.id == "ext-directory")
    );

    let mut overrides = BTreeMap::new();
    overrides.insert("ext-export".to_string(), false);
    overrides.insert("ext-html".to_string(), false);
    let disabled = compose(
        crate::plugins::builtin_plugins(),
        Vec::new(),
        Vec::new(),
        Vec::new(),
        &overrides,
    );
    assert!(!disabled.action(ActionKind::Export));
    assert!(!disabled.island(IslandKind::Export));
    assert!(!disabled.preview(PreviewKind::Html));
    assert!(disabled.preview(PreviewKind::Markdown));
}

#[test]
fn manifest_relative_command_resolves_against_manifest_dir() {
    let dir = tempfile::tempdir().unwrap();
    let bin_dir = dir.path().join("bin");
    std::fs::create_dir_all(&bin_dir).unwrap();
    let bin = bin_dir.join("local-fmt");
    std::fs::write(&bin, "#!/bin/sh\ncat\n").unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(&bin, std::fs::Permissions::from_mode(0o755)).unwrap();
    }
    assert_eq!(
        resolve_manifest_program(dir.path(), "bin/local-fmt"),
        Some(bin.clone())
    );
    #[cfg(windows)]
    {
        let exe = bin_dir.join("win-fmt.exe");
        std::fs::write(&exe, "").unwrap();
        assert_eq!(
            resolve_manifest_program(dir.path(), "bin/win-fmt"),
            Some(exe)
        );
    }
    assert_eq!(resolve_manifest_program(dir.path(), "bin/missing"), None);
}

#[test]
fn failed_activation_rolls_back_and_effect_reverts() {
    struct Failing;
    impl Plugin for Failing {
        fn descriptor(&self) -> PluginDescriptor {
            descriptor(
                "failing",
                "Failing",
                PluginKind::External,
                &[],
                &["format"],
                "test",
            )
        }
        fn activate(&self, ctx: &mut Context) -> Result<Effect, String> {
            let _ = ctx.register_format_provider(FormatProvider {
                id: "partial".to_string(),
                plugin_id: "failing".to_string(),
                label: "partial".to_string(),
                extensions: vec!["x".to_string()],
                file_names: Vec::new(),
                engine: FormatEngine::Prettier {
                    parser: "x".to_string(),
                    worker: "core",
                },
                priority: 200,
            });
            Err("boom".to_string())
        }
    }
    let host = compose(
        vec![Box::new(Failing)],
        Vec::new(),
        Vec::new(),
        Vec::new(),
        &BTreeMap::new(),
    );
    assert!(host.providers.is_empty());
    assert!(!host.records[0].active);
    assert_eq!(host.records[0].reason.as_deref(), Some("boom"));
    assert_eq!(host.records[0].status, PluginStatus::Failed);

    let mut ctx = Context::default();
    let effect = ctx.register_format_provider(FormatProvider {
        id: "demo".to_string(),
        plugin_id: "demo-plugin".to_string(),
        label: "demo".to_string(),
        extensions: vec!["demo".to_string()],
        file_names: Vec::new(),
        engine: FormatEngine::Prettier {
            parser: "json".to_string(),
            worker: "core",
        },
        priority: 200,
    });
    assert!(ctx.has_capability("format"));
    ctx.revert(effect);
    assert!(ctx.format_providers.is_empty());
    assert!(!ctx.has_capability("format"));
}

#[test]
fn disabled_plugins_and_unavailable_checks_are_reported() {
    struct NeedsCheck {
        ok: bool,
    }
    impl Plugin for NeedsCheck {
        fn descriptor(&self) -> PluginDescriptor {
            descriptor("checked", "Checked", PluginKind::External, &[], &[], "test")
        }
        fn check(&self, _ctx: &Context) -> Result<(), String> {
            if self.ok {
                Ok(())
            } else {
                Err("probe failed".to_string())
            }
        }
        fn activate(&self, _ctx: &mut Context) -> Result<Effect, String> {
            if self.ok {
                Ok(Effect::empty())
            } else {
                panic!("must not activate when check fails");
            }
        }
    }
    let mut overrides = BTreeMap::new();
    overrides.insert("disabled".to_string(), false);
    let host = compose(
        vec![
            Box::new(crate::plugins::BuiltinPlugin::new(
                descriptor(
                    "disabled",
                    "Disabled",
                    PluginKind::Builtin,
                    &[],
                    &[],
                    "test",
                ),
                Vec::new(),
            )),
            Box::new(NeedsCheck { ok: false }),
            Box::new(NeedsCheck { ok: true }),
        ],
        Vec::new(),
        Vec::new(),
        Vec::new(),
        &overrides,
    );
    assert_eq!(host.records[0].status, PluginStatus::Disabled);
    assert!(!host.records[0].active);
    assert_eq!(host.records[1].status, PluginStatus::Unavailable);
    assert_eq!(host.records[1].reason.as_deref(), Some("probe failed"));
    // `checked` id duplicates: second one is still active only if check passes.
    assert_eq!(host.records[2].status, PluginStatus::Active);
}
#[test]
fn unmet_dependency_is_inactive_not_fatal() {
    struct NeedsMissing;
    impl Plugin for NeedsMissing {
        fn descriptor(&self) -> PluginDescriptor {
            descriptor(
                "needs-missing",
                "NeedsMissing",
                PluginKind::Builtin,
                &["no.such.service"],
                &[],
                "test",
            )
        }
        fn activate(&self, _ctx: &mut Context) -> Result<Effect, String> {
            panic!("should not activate");
        }
    }
    let host = compose(
        vec![Box::new(NeedsMissing)],
        Vec::new(),
        Vec::new(),
        Vec::new(),
        &BTreeMap::new(),
    );
    assert!(!host.records[0].active);
    assert!(
        host.records[0]
            .reason
            .as_deref()
            .unwrap_or_default()
            .contains("no.such.service")
    );
}

#[cfg(unix)]
#[tokio::test]
async fn configured_format_limits_govern_output_and_concurrency() {
    let provider = FormatProvider {
        id: "test-cat".to_string(),
        plugin_id: "test".to_string(),
        label: "cat".to_string(),
        extensions: vec!["txt".to_string()],
        file_names: Vec::new(),
        engine: FormatEngine::System {
            program: PathBuf::from("/bin/cat"),
            args: Vec::new(),
            fallback_args: Vec::new(),
            env: Vec::new(),
            timeout_ms: 5000,
        },
        priority: 1,
    };
    let host = PluginHost::builtins().with_format_limits(FormatLimits {
        max_output_bytes: 4,
        max_concurrency: 1,
        ..Default::default()
    });
    let error = execute_format_provider(&host, &provider, "hello", "a.txt")
        .await
        .unwrap_err();
    assert!(error.message.contains("格式化输出超过上限"), "{error:?}");
    assert_eq!(
        execute_format_provider(&host, &provider, "hi", "a.txt")
            .await
            .unwrap(),
        "hi"
    );
    let _held = host.format_gate.slots.try_acquire().unwrap();
    let busy = execute_format_provider(&host, &provider, "hi", "a.txt")
        .await
        .unwrap_err();
    assert!(
        busy.message.contains("格式化") || busy.hint.contains("格式化"),
        "{busy:?}"
    );
}

#[cfg(unix)]
#[tokio::test]
async fn rustfmt_edition_fallback_and_offline_env_are_used() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let script = dir.path().join("rustfmt");
    std::fs::write(
        &script,
        r#"#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = "2024" ]; then
    echo "error: let chains are only allowed in Rust 2024 or later" >&2
    exit 1
  fi
done
cat
"#,
    )
    .unwrap();
    std::fs::set_permissions(&script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let provider = FormatProvider {
        id: "system-rustfmt".to_string(),
        plugin_id: "format-system-rustfmt".to_string(),
        label: "Rust".to_string(),
        extensions: vec!["rs".to_string()],
        file_names: Vec::new(),
        engine: FormatEngine::System {
            program: script.clone(),
            args: vec!["--edition".to_string(), "2024".to_string()],
            fallback_args: vec![vec!["--edition".to_string(), "2021".to_string()]],
            env: Vec::new(),
            timeout_ms: 5000,
        },
        priority: 300,
    };
    let host = PluginHost::builtins();
    let formatted = execute_format_provider(&host, &provider, "fn main() {}\n", "a.rs")
        .await
        .unwrap();
    assert_eq!(formatted, "fn main() {}\n");

    let mut no_fallback = provider.clone();
    if let FormatEngine::System { fallback_args, .. } = &mut no_fallback.engine {
        fallback_args.clear();
    }
    let failure = execute_format_provider(&host, &no_fallback, "fn main() {}\n", "a.rs")
        .await
        .unwrap_err();
    assert_eq!(failure.kind, "incompatible");
    assert!(
        !failure.message.contains("let chains") && !failure.hint.contains("let chains"),
        "{failure:?}"
    );

    let env_script = dir.path().join("envtool");
    std::fs::write(&env_script, "#!/bin/sh\nprintf '%s' \"$TOMBI_OFFLINE\"\n").unwrap();
    std::fs::set_permissions(&env_script, std::fs::Permissions::from_mode(0o755)).unwrap();
    let mut env_provider = provider;
    if let FormatEngine::System {
        program,
        args,
        fallback_args,
        env,
        ..
    } = &mut env_provider.engine
    {
        *program = env_script;
        args.clear();
        fallback_args.clear();
        *env = vec![("TOMBI_OFFLINE".to_string(), "true".to_string())];
    }
    let output = execute_format_provider(&host, &env_provider, "x", "a.toml")
        .await
        .unwrap();
    assert_eq!(output, "true");
    assert_eq!(tool_env("tombi"), &[("TOMBI_OFFLINE", "true")]);
    assert_eq!(
        tool_fallback_args("rustfmt"),
        &[&["--emit", "stdout", "--edition", "2021"]]
    );
}

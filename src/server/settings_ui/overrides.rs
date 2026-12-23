use super::*;

pub(super) fn host_mode_label(host: &str) -> String {
    match host {
        "127.0.0.1" => "仅本机".to_string(),
        "0.0.0.0" => "对外开放".to_string(),
        other => other.to_string(),
    }
}

#[derive(Debug)]
pub(crate) struct OverrideDisplay {
    pub(crate) field: &'static str,
    /// Complete baseline text, e.g. `原配置值：777K` or `默认值：8000`.
    pub(crate) baseline: String,
}

pub(super) fn bool_display(value: bool, on: &str, off: &str) -> String {
    if value { on } else { off }.to_string()
}

pub(super) fn size_values_equal(left: &str, right: &str) -> bool {
    match (
        crate::cli::parse_size_for(left, "size"),
        crate::cli::parse_size_for(right, "size"),
    ) {
        (Ok(left), Ok(right)) => left == right,
        _ => left == right,
    }
}

/// The value each setting would have without this run's explicit CLI flags:
/// the profile's saved value, otherwise the built-in default. A stored
/// `html_port` / `settings_port` of `None` means "auto", which is also the
/// default.
pub(super) fn settings_baseline(
    stored: &crate::settings::StoredSettings,
    default_root: Option<&str>,
    effective_root: &str,
) -> crate::settings::StoredSettings {
    let defaults = Cli::try_parse_from(["mirador"]).expect("built-in CLI defaults must parse");
    crate::settings::StoredSettings {
        host: stored.host.clone().or(Some(defaults.host)),
        port: stored.port.or(Some(defaults.port)),
        port_tries: stored.port_tries.or(Some(defaults.port_tries)),
        html_port: stored.html_port,
        settings_port: stored.settings_port,
        // Older runtime records predate `default_root`; fall back to the
        // effective root so we never invent an override.
        root: stored
            .root
            .clone()
            .or_else(|| default_root.map(str::to_string))
            .or_else(|| Some(effective_root.to_string())),
        safe: stored.safe.or(Some(defaults.safe)),
        max_preview: stored.max_preview.clone().or(Some(defaults.max_preview)),
        export_max_bytes: stored
            .export_max_bytes
            .clone()
            .or(Some(defaults.export_max_bytes)),
        export_max_pages: stored.export_max_pages.or(Some(defaults.export_max_pages)),
        export_max_depth: stored.export_max_depth.or(Some(defaults.export_max_depth)),
        archive_max_bytes: stored
            .archive_max_bytes
            .clone()
            .or(Some(defaults.archive_max_bytes)),
        archive_max_extracted_bytes: stored
            .archive_max_extracted_bytes
            .clone()
            .or(Some(defaults.archive_max_extracted_bytes)),
        archive_max_entries: stored
            .archive_max_entries
            .or(Some(defaults.archive_max_entries)),
        archive_max_entry_bytes: stored
            .archive_max_entry_bytes
            .clone()
            .or(Some(defaults.archive_max_entry_bytes)),
        archive_cache_bytes: stored
            .archive_cache_bytes
            .clone()
            .or(Some(defaults.archive_cache_bytes)),
        search_scan_files: stored
            .search_scan_files
            .or(Some(defaults.search_scan_files)),
        search_scan_time_ms: stored
            .search_scan_time_ms
            .or(Some(defaults.search_scan_time_ms)),
        search_max_groups: stored
            .search_max_groups
            .or(Some(defaults.search_max_groups)),
        search_max_hits: stored.search_max_hits.or(Some(defaults.search_max_hits)),
        search_hits_per_file: stored
            .search_hits_per_file
            .or(Some(defaults.search_hits_per_file)),
        folder_zip_max_bytes: stored
            .folder_zip_max_bytes
            .clone()
            .or(Some(defaults.folder_zip_max_bytes)),
        format_max_upload_bytes: stored
            .format_max_upload_bytes
            .clone()
            .or(Some(defaults.format_max_upload_bytes)),
        format_max_output_bytes: stored
            .format_max_output_bytes
            .clone()
            .or(Some(defaults.format_max_output_bytes)),
        format_max_concurrency: stored
            .format_max_concurrency
            .or(Some(defaults.format_max_concurrency)),
        archive_max_depth: stored
            .archive_max_depth
            .or(Some(defaults.archive_max_depth)),
        no_search: stored.no_search.or(Some(defaults.no_search)),
        tls_cert: stored.tls_cert.clone(),
        tls_key: stored.tls_key.clone(),
        verbose: stored.verbose.or(Some(defaults.verbose)),
    }
}

/// CLI override marks for the `资源限制` group. Split out of
/// `build_override_displays` so the long existing override list stays within
/// its size baseline and the new fields share one display rule.
pub(super) fn push_limit_overrides(
    out: &mut Vec<OverrideDisplay>,
    explicit: &HashSet<String>,
    stored: &StoredSettings,
    effective: &EffectiveSettings,
    baseline: &StoredSettings,
) {
    let has = |name: &str| explicit.contains(name);
    let mut push = |field: &'static str,
                    active: bool,
                    differs: bool,
                    stored_display: Option<String>,
                    default_display: Option<String>| {
        if !active || !differs {
            return;
        }
        let text = match (stored_display, default_display) {
            (Some(value), _) => format!("原配置值：{value}"),
            (None, Some(value)) => format!("默认值：{value}"),
            (None, None) => "默认值".to_string(),
        };
        out.push(OverrideDisplay {
            field,
            baseline: text,
        });
    };
    {
        let mut size = |field: &'static str,
                        stored_value: Option<&str>,
                        baseline_value: Option<&str>,
                        effective_value: &str| {
            push(
                field,
                has(field),
                !baseline_value.is_some_and(|value| size_values_equal(value, effective_value)),
                stored_value.map(str::to_string),
                baseline_value.map(str::to_string),
            );
        };
        size(
            "archive_max_bytes",
            stored.archive_max_bytes.as_deref(),
            baseline.archive_max_bytes.as_deref(),
            &effective.archive_max_bytes,
        );
        size(
            "archive_max_extracted_bytes",
            stored.archive_max_extracted_bytes.as_deref(),
            baseline.archive_max_extracted_bytes.as_deref(),
            &effective.archive_max_extracted_bytes,
        );
        size(
            "archive_max_entry_bytes",
            stored.archive_max_entry_bytes.as_deref(),
            baseline.archive_max_entry_bytes.as_deref(),
            &effective.archive_max_entry_bytes,
        );
        size(
            "archive_cache_bytes",
            stored.archive_cache_bytes.as_deref(),
            baseline.archive_cache_bytes.as_deref(),
            &effective.archive_cache_bytes,
        );
        size(
            "folder_zip_max_bytes",
            stored.folder_zip_max_bytes.as_deref(),
            baseline.folder_zip_max_bytes.as_deref(),
            &effective.folder_zip_max_bytes,
        );
        size(
            "format_max_upload_bytes",
            stored.format_max_upload_bytes.as_deref(),
            baseline.format_max_upload_bytes.as_deref(),
            &effective.format_max_upload_bytes,
        );
        size(
            "format_max_output_bytes",
            stored.format_max_output_bytes.as_deref(),
            baseline.format_max_output_bytes.as_deref(),
            &effective.format_max_output_bytes,
        );
    }
    {
        let mut number = |field: &'static str,
                          stored_value: Option<usize>,
                          baseline_value: Option<usize>,
                          effective_value: usize| {
            push(
                field,
                has(field),
                baseline_value != Some(effective_value),
                stored_value.map(|value| value.to_string()),
                baseline_value.map(|value| value.to_string()),
            );
        };
        number(
            "archive_max_entries",
            stored.archive_max_entries,
            baseline.archive_max_entries,
            effective.archive_max_entries,
        );
        number(
            "search_scan_files",
            stored.search_scan_files,
            baseline.search_scan_files,
            effective.search_scan_files,
        );
        number(
            "search_max_groups",
            stored.search_max_groups,
            baseline.search_max_groups,
            effective.search_max_groups,
        );
        number(
            "search_max_hits",
            stored.search_max_hits,
            baseline.search_max_hits,
            effective.search_max_hits,
        );
        number(
            "search_hits_per_file",
            stored.search_hits_per_file,
            baseline.search_hits_per_file,
            effective.search_hits_per_file,
        );
        number(
            "format_max_concurrency",
            stored.format_max_concurrency,
            baseline.format_max_concurrency,
            effective.format_max_concurrency,
        );
    }
    push(
        "search_scan_time_ms",
        has("search_scan_time_ms"),
        baseline.search_scan_time_ms != Some(effective.search_scan_time_ms),
        stored.search_scan_time_ms.map(|value| value.to_string()),
        baseline.search_scan_time_ms.map(|value| value.to_string()),
    );
}

/// Collects CLI-override marks against the profile baseline.
pub(super) struct OverridePusher<'a> {
    out: &'a mut Vec<OverrideDisplay>,
    explicit: &'a std::collections::HashSet<String>,
    stored: &'a crate::settings::StoredSettings,
    effective: &'a crate::settings::EffectiveSettings,
    baseline: &'a crate::settings::StoredSettings,
}

impl OverridePusher<'_> {
    /// `active` means the flag was on the command line; `differs` means the
    /// effective value is not what the profile (or built-in default) would
    /// have produced. Only both together are a real CLI override.
    fn push(
        &mut self,
        field: &'static str,
        active: bool,
        differs: bool,
        stored_display: Option<String>,
        default_display: Option<String>,
    ) {
        if !active || !differs {
            return;
        }
        let text = match (stored_display, default_display) {
            (Some(value), _) => format!("原配置值：{value}"),
            (None, Some(value)) => format!("默认值：{value}"),
            (None, None) => "默认值".to_string(),
        };
        self.out.push(OverrideDisplay {
            field,
            baseline: text,
        });
    }

    fn has(&self, name: &str) -> bool {
        self.explicit.contains(name)
    }

    /// Listen address, ports and root.
    fn push_service(&mut self) {
        let (effective, stored, baseline) = (self.effective, self.stored, self.baseline);
        let (has, push) = (self.has("host"), &mut *self);
        push.push(
            "host",
            has,
            baseline.host.as_deref() != Some(effective.host.as_str()),
            stored.host.as_deref().map(host_mode_label),
            baseline.host.as_deref().map(host_mode_label),
        );
        push.push(
            "port",
            push.has("port"),
            baseline.port != Some(effective.port),
            stored.port.map(|value| value.to_string()),
            baseline.port.map(|value| value.to_string()),
        );
        push.push(
            "port_tries",
            push.has("port_tries"),
            baseline.port_tries != Some(effective.port_tries),
            stored.port_tries.map(|value| value.to_string()),
            baseline.port_tries.map(|value| value.to_string()),
        );
        push.push(
            "html_port",
            push.has("html_port"),
            baseline.html_port != effective.html_port,
            stored.html_port.map(|value| value.to_string()),
            Some(
                baseline
                    .html_port
                    .map(|value| value.to_string())
                    .unwrap_or_else(|| "自动".to_string()),
            ),
        );
        push.push(
            "settings_port",
            push.has("settings_port"),
            baseline.settings_port != effective.settings_port,
            stored.settings_port.map(|value| value.to_string()),
            Some(
                baseline
                    .settings_port
                    .map(|value| value.to_string())
                    .unwrap_or_else(|| "自动".to_string()),
            ),
        );
        let effective_root = effective.root.to_string_lossy();
        push.push(
            "root",
            push.has("root"),
            baseline.root.as_deref() != Some(effective_root.as_ref()),
            stored.root.clone(),
            baseline.root.clone(),
        );
    }

    /// Safe mode, preview, search and export limits.
    fn push_content(&mut self) {
        let (effective, stored, baseline) = (self.effective, self.stored, self.baseline);
        let baseline_safe = baseline.safe.unwrap_or(false);
        self.push(
            "safe",
            self.has("safe"),
            effective.safe != baseline_safe,
            stored.safe.map(|value| bool_display(value, "开启", "关闭")),
            Some(bool_display(baseline_safe, "开启", "关闭")),
        );
        let baseline_max_preview = baseline.max_preview.as_deref().unwrap_or("");
        self.push(
            "max_preview",
            self.has("max_preview"),
            !size_values_equal(baseline_max_preview, &effective.max_preview),
            stored.max_preview.clone(),
            Some(baseline_max_preview.to_string()),
        );
        let baseline_no_search = baseline.no_search.unwrap_or(false);
        self.push(
            "no_search",
            self.has("no_search"),
            effective.no_search != baseline_no_search,
            stored
                .no_search
                .map(|value| bool_display(value, "开启", "关闭")),
            Some(bool_display(baseline_no_search, "开启", "关闭")),
        );
        let baseline_export_bytes = baseline.export_max_bytes.as_deref().unwrap_or("");
        self.push(
            "export_max_bytes",
            self.has("export_max_bytes"),
            !size_values_equal(baseline_export_bytes, &effective.export_max_bytes),
            stored.export_max_bytes.clone(),
            Some(baseline_export_bytes.to_string()),
        );
        self.push(
            "export_max_pages",
            self.has("export_max_pages"),
            baseline.export_max_pages != Some(effective.export_max_pages),
            stored.export_max_pages.map(|value| value.to_string()),
            baseline.export_max_pages.map(|value| value.to_string()),
        );
        self.push(
            "export_max_depth",
            self.has("export_max_depth"),
            baseline.export_max_depth != Some(effective.export_max_depth),
            stored.export_max_depth.map(|value| value.to_string()),
            baseline.export_max_depth.map(|value| value.to_string()),
        );
        self.push(
            "archive_max_depth",
            self.has("archive_max_depth"),
            baseline.archive_max_depth != Some(effective.archive_max_depth),
            stored.archive_max_depth.map(|value| value.to_string()),
            baseline.archive_max_depth.map(|value| value.to_string()),
        );
    }

    /// TLS paths, verbosity and the trust/security pair.
    fn push_runtime(
        &mut self,
        trusted_now: bool,
        level_now: u8,
        trust_original: (Option<bool>, Option<u8>),
    ) {
        let (effective, stored, baseline) = (self.effective, self.stored, self.baseline);
        let effective_cert = effective
            .tls_cert
            .as_ref()
            .map(|path| path.to_string_lossy().to_string());
        self.push(
            "tls_cert",
            self.has("tls_cert"),
            baseline.tls_cert.as_deref() != effective_cert.as_deref(),
            stored.tls_cert.clone(),
            Some(
                baseline
                    .tls_cert
                    .clone()
                    .unwrap_or_else(|| "未配置".to_string()),
            ),
        );
        let effective_key = effective
            .tls_key
            .as_ref()
            .map(|path| path.to_string_lossy().to_string());
        self.push(
            "tls_key",
            self.has("tls_key"),
            baseline.tls_key.as_deref() != effective_key.as_deref(),
            stored.tls_key.clone(),
            Some(
                baseline
                    .tls_key
                    .clone()
                    .unwrap_or_else(|| "未配置".to_string()),
            ),
        );
        let baseline_verbose = baseline.verbose.unwrap_or(false);
        self.push(
            "verbose",
            self.has("verbose"),
            effective.verbose != baseline_verbose,
            stored
                .verbose
                .map(|value| bool_display(value, "开启", "关闭")),
            Some(bool_display(baseline_verbose, "开启", "关闭")),
        );
        let baseline_trusted = trust_original.0.unwrap_or(false);
        self.push(
            "trusted",
            self.has("trust") || self.has("untrusted"),
            trusted_now != baseline_trusted,
            trust_original
                .0
                .map(|value| bool_display(value, "信任", "不信任")),
            Some(bool_display(baseline_trusted, "信任", "不信任")),
        );
        let baseline_level = trust_original.1.unwrap_or(0);
        self.push(
            "security_level",
            self.has("security_level"),
            level_now != baseline_level,
            trust_original.1.map(|value| value.to_string()),
            Some(baseline_level.to_string()),
        );
    }
}

pub(crate) fn build_override_displays(
    explicit: &std::collections::HashSet<String>,
    stored: &crate::settings::StoredSettings,
    effective: &crate::settings::EffectiveSettings,
    trusted_now: bool,
    level_now: u8,
    trust_original: (Option<bool>, Option<u8>),
    default_root: Option<&str>,
) -> Vec<OverrideDisplay> {
    let baseline = settings_baseline(stored, default_root, &effective.root.to_string_lossy());
    let mut out = Vec::new();
    {
        let mut pusher = OverridePusher {
            out: &mut out,
            explicit,
            stored,
            effective,
            baseline: &baseline,
        };
        pusher.push_service();
        pusher.push_content();
        pusher.push_runtime(trusted_now, level_now, trust_original);
    }
    push_limit_overrides(&mut out, explicit, stored, effective, &baseline);
    out
}

/// Override mark for one resource-limit field (same markup as `mark_for`).
pub(super) fn limit_field_mark(displays: &[OverrideDisplay], field: &str) -> String {
    displays
        .iter()
        .find(|entry| entry.field == field)
        .map(|entry| {
            format!(
                "<span class=\"settings-override-mark\" data-override-field=\"{}\">命令行覆盖 · {}</span>",
                entry.field,
                escape_html(&entry.baseline)
            )
        })
        .unwrap_or_default()
}

#[allow(clippy::too_many_arguments)]
pub(super) fn limit_size_field_html(
    form: Option<&HashMap<String, String>>,
    displays: &[OverrideDisplay],
    field: &'static str,
    label: &str,
    fallback: &str,
) -> String {
    let raw = settings_field_value(form, field, fallback.to_string());
    let (default_value, default_unit) = split_size_display(&raw);
    let value = settings_field_value(form, &format!("{field}_value"), default_value);
    let unit = settings_field_value(form, &format!("{field}_unit"), default_unit);
    let mark = limit_field_mark(displays, field);
    let help_trigger = settings_help::field_trigger(field);
    let help_panel = settings_help::field_panel(field);
    format!(
        "<label class=\"settings-field\"><span>{label}{help_trigger}{mark}</span>\
         <input type=\"hidden\" name=\"{field}\" value=\"{raw}\" data-label=\"{label}\">\
         <div class=\"settings-size-field\"><input name=\"{field}_value\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{value}\" aria-label=\"{label}数值\" required>\
         <select name=\"{field}_unit\" aria-label=\"{label}单位\"><option value=\"B\"{b}>字节</option><option value=\"K\"{k}>KB</option><option value=\"M\"{m}>MB</option><option value=\"G\"{g}>GB</option></select></div></label>{help_panel}",
        raw = escape_html(&raw),
        value = escape_html(&value),
        b = selected(unit == "B"),
        k = selected(unit == "K"),
        m = selected(unit == "M"),
        g = selected(unit == "G"),
        help_trigger = help_trigger,
        help_panel = help_panel,
    )
}

pub(super) fn limit_count_field_html(
    form: Option<&HashMap<String, String>>,
    displays: &[OverrideDisplay],
    field: &'static str,
    label: &str,
    fallback: &str,
) -> String {
    let value = settings_field_value(form, field, fallback.to_string());
    let mark = limit_field_mark(displays, field);
    let help_trigger = settings_help::field_trigger(field);
    let help_panel = settings_help::field_panel(field);
    format!(
        "<label class=\"settings-field\"><span>{label}{help_trigger}{mark}</span><input name=\"{field}\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{value}\" required></label>{help_panel}",
        value = escape_html(&value),
        help_trigger = help_trigger,
        help_panel = help_panel,
    )
}

/// The `资源限制` form group (#207). All limits must be positive: zero is not
/// "unlimited" here, and the UI states that next to the fields.
pub(super) fn resource_limits_fields_html(
    form: Option<&HashMap<String, String>>,
    effective: &EffectiveSettings,
    displays: &[OverrideDisplay],
) -> String {
    let size = |field: &'static str, label: &str, fallback: &str| {
        limit_size_field_html(form, displays, field, label, fallback)
    };
    let count = |field: &'static str, label: &str, fallback: String| {
        limit_count_field_html(form, displays, field, label, &fallback)
    };
    format!(
        "<p class=\"settings-path\">以下资源上限都必须是大于 0 的整数（0 不表示不限制）；大小类字段用数值 + B/K/M/G 单位填写。保存后需重启才生效。</p>\
         <h3 class=\"settings-subgroup\">压缩包</h3>\
         {}{}{}{}{}\
         <h3 class=\"settings-subgroup\">搜索</h3>\
         {}{}{}{}{}\
         <h3 class=\"settings-subgroup\">文件夹打包与格式化</h3>\
         {}{}{}{}",
        size(
            "archive_max_bytes",
            "压缩包最大体积",
            &effective.archive_max_bytes
        ),
        size(
            "archive_max_extracted_bytes",
            "压缩包解压后总量上限",
            &effective.archive_max_extracted_bytes
        ),
        count(
            "archive_max_entries",
            "压缩包最多条目数",
            effective.archive_max_entries.to_string()
        ),
        size(
            "archive_max_entry_bytes",
            "压缩包单条目大小上限",
            &effective.archive_max_entry_bytes
        ),
        size(
            "archive_cache_bytes",
            "压缩包解压缓存上限",
            &effective.archive_cache_bytes
        ),
        count(
            "search_scan_files",
            "搜索单批最多扫描文件数",
            effective.search_scan_files.to_string()
        ),
        count(
            "search_scan_time_ms",
            "搜索单批扫描时间上限（毫秒）",
            effective.search_scan_time_ms.to_string()
        ),
        count(
            "search_max_groups",
            "搜索结果最多组数",
            effective.search_max_groups.to_string()
        ),
        count(
            "search_max_hits",
            "搜索结果最多条数",
            effective.search_max_hits.to_string()
        ),
        count(
            "search_hits_per_file",
            "搜索单文件最多条数",
            effective.search_hits_per_file.to_string()
        ),
        size(
            "folder_zip_max_bytes",
            "文件夹打包临时 zip 上限",
            &effective.folder_zip_max_bytes
        ),
        size(
            "format_max_upload_bytes",
            "格式化器上传上限",
            &effective.format_max_upload_bytes
        ),
        size(
            "format_max_output_bytes",
            "格式化输出上限",
            &effective.format_max_output_bytes
        ),
        count(
            "format_max_concurrency",
            "格式化并发数（1–16）",
            effective.format_max_concurrency.to_string()
        ),
    )
}

/// Baseline entries for the resource-limit fields used by the confirmation
/// dialog's change collection. Mirrors `build_override_displays`: stored
/// values win, otherwise defaults, with equal sizes compared numerically.
pub(super) fn insert_limit_baselines(
    map: &mut std::collections::BTreeMap<String, String>,
    baseline: &StoredSettings,
    effective: &EffectiveSettings,
) {
    let aligned = |field: (&str, Option<&str>), effective_value: &str| -> String {
        let raw = field.1.unwrap_or("");
        if size_values_equal(raw, effective_value) {
            effective_value.to_string()
        } else {
            raw.to_string()
        }
    };
    map.insert(
        "archive_max_bytes".to_string(),
        aligned(
            ("archive_max_bytes", baseline.archive_max_bytes.as_deref()),
            &effective.archive_max_bytes,
        ),
    );
    map.insert(
        "archive_max_extracted_bytes".to_string(),
        aligned(
            (
                "archive_max_extracted_bytes",
                baseline.archive_max_extracted_bytes.as_deref(),
            ),
            &effective.archive_max_extracted_bytes,
        ),
    );
    map.insert(
        "archive_max_entry_bytes".to_string(),
        aligned(
            (
                "archive_max_entry_bytes",
                baseline.archive_max_entry_bytes.as_deref(),
            ),
            &effective.archive_max_entry_bytes,
        ),
    );
    map.insert(
        "archive_cache_bytes".to_string(),
        aligned(
            (
                "archive_cache_bytes",
                baseline.archive_cache_bytes.as_deref(),
            ),
            &effective.archive_cache_bytes,
        ),
    );
    map.insert(
        "folder_zip_max_bytes".to_string(),
        aligned(
            (
                "folder_zip_max_bytes",
                baseline.folder_zip_max_bytes.as_deref(),
            ),
            &effective.folder_zip_max_bytes,
        ),
    );
    map.insert(
        "format_max_upload_bytes".to_string(),
        aligned(
            (
                "format_max_upload_bytes",
                baseline.format_max_upload_bytes.as_deref(),
            ),
            &effective.format_max_upload_bytes,
        ),
    );
    map.insert(
        "format_max_output_bytes".to_string(),
        aligned(
            (
                "format_max_output_bytes",
                baseline.format_max_output_bytes.as_deref(),
            ),
            &effective.format_max_output_bytes,
        ),
    );
    for (name, value) in [
        ("archive_max_entries", baseline.archive_max_entries),
        ("search_scan_files", baseline.search_scan_files),
        ("search_max_groups", baseline.search_max_groups),
        ("search_max_hits", baseline.search_max_hits),
        ("search_hits_per_file", baseline.search_hits_per_file),
        ("format_max_concurrency", baseline.format_max_concurrency),
    ] {
        map.insert(
            name.to_string(),
            value.map(|v| v.to_string()).unwrap_or_default(),
        );
    }
    map.insert(
        "search_scan_time_ms".to_string(),
        baseline
            .search_scan_time_ms
            .map(|value| value.to_string())
            .unwrap_or_default(),
    );
}

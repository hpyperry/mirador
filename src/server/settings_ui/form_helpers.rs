use super::*;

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
/// `html_port` of `None` means "auto", which is also the default.
pub(super) fn settings_baseline(
    stored: &crate::settings::StoredSettings,
    default_root: Option<&str>,
    effective_root: &str,
) -> crate::settings::StoredSettings {
    let defaults = Cli::try_parse_from(["mirador"]).expect("built-in CLI defaults must parse");
    crate::settings::StoredSettings {
        host: stored.host.clone().or(Some(defaults.host)),
        port: stored.port.or(Some(defaults.port)),
        html_port: stored.html_port,
        plugins: stored.plugins.clone(),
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

#[allow(clippy::too_many_arguments)]
pub(super) fn limit_size_field_html(
    form: Option<&HashMap<String, String>>,
    field: &'static str,
    label: &str,
    fallback: &str,
) -> String {
    let raw = settings_field_value(form, field, fallback.to_string());
    let (default_value, default_unit) = split_size_display(&raw);
    let value = settings_field_value(form, &format!("{field}_value"), default_value);
    let unit = settings_field_value(form, &format!("{field}_unit"), default_unit);
    let help_trigger = settings_help::field_trigger(field);
    let help_panel = settings_help::field_panel(field);
    format!(
        "<label class=\"settings-field\"><span>{label}{help_trigger}</span>\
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
    field: &'static str,
    label: &str,
    fallback: &str,
) -> String {
    let value = settings_field_value(form, field, fallback.to_string());
    let help_trigger = settings_help::field_trigger(field);
    let help_panel = settings_help::field_panel(field);
    format!(
        "<label class=\"settings-field\"><span>{label}{help_trigger}</span><input name=\"{field}\" type=\"text\" inputmode=\"numeric\" pattern=\"[0-9]*\" autocomplete=\"off\" value=\"{value}\" required></label>{help_panel}",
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
) -> String {
    let size = |field: &'static str, label: &str, fallback: &str| {
        limit_size_field_html(form, field, label, fallback)
    };
    let count = |field: &'static str, label: &str, fallback: String| {
        limit_count_field_html(form, field, label, &fallback)
    };
    format!(
        "
         <h3 class=\"settings-subgroup\">压缩包</h3>\
         {}{}{}{}{}\
         <h3 class=\"settings-subgroup\">搜索</h3>\
         {}{}{}{}{}\
         <h3 class=\"settings-subgroup\">文件夹打包与格式化</h3>\
         {}{}{}",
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
/// dialog's change collection. Stored values win, otherwise defaults, with
/// equal sizes compared numerically.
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

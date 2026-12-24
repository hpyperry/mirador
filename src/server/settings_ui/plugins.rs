use super::*;

/// Status chip for a plugin card; system tools get their own active/disabled
/// wording.
pub(super) fn plugin_status_chip(
    record: &crate::plugin::PluginRecord,
    system_command: Option<&str>,
    status_class: &str,
) -> String {
    if system_command.is_some() {
        match record.status {
            crate::plugin::PluginStatus::Active => {
                "<span class=\"plugin-chip plugin-status is-active\">已生效</span>".to_string()
            }
            crate::plugin::PluginStatus::Disabled => format!(
                "<span class=\"plugin-chip plugin-status is-muted\">{}</span>",
                record.status.label()
            ),
            crate::plugin::PluginStatus::Unavailable => {
                "<span class=\"plugin-chip plugin-status is-warn\">未生效</span>".to_string()
            }
            _ => format!(
                "<span class=\"plugin-chip plugin-status {}\">{}</span>",
                status_class,
                escape_html(record.status.label())
            ),
        }
    } else if record.status == crate::plugin::PluginStatus::Active {
        String::new()
    } else {
        format!(
            "<span class=\"plugin-chip plugin-status {}\">{}</span>",
            status_class,
            escape_html(record.status.label())
        )
    }
}

/// Dependency chips plus the explanatory tooltip for one plugin card.
pub(super) fn plugin_deps_html(
    descriptor: &crate::plugin::PluginDescriptor,
    providers: &std::collections::BTreeMap<String, Vec<&crate::plugin::PluginRecord>>,
) -> String {
    let mut dep_targets: Vec<(Option<&crate::plugin::PluginRecord>, String)> = Vec::new();
    let mut seen_dep_ids = std::collections::BTreeSet::new();
    for capability in &descriptor.requires {
        let matched = providers.get(capability);
        let non_core: Vec<&crate::plugin::PluginRecord> = matched
            .map(|list| {
                list.iter()
                    .copied()
                    .filter(|provider| provider.descriptor.kind != crate::plugin::PluginKind::Core)
                    .collect()
            })
            .unwrap_or_default();
        if non_core.is_empty() {
            if matched.is_none_or(|list| list.is_empty()) {
                dep_targets.push((None, capability.clone()));
            }
            continue;
        }
        for provider in non_core {
            if seen_dep_ids.insert(provider.descriptor.id.clone()) {
                dep_targets.push((Some(provider), capability.clone()));
            }
        }
    }
    if dep_targets.is_empty() {
        return String::new();
    }
    let mut chips = String::new();
    let mut names = Vec::new();
    for (provider, capability) in &dep_targets {
        match provider {
            Some(provider) => {
                names.push(format!(
                    "{} ({})",
                    provider.descriptor.name, provider.descriptor.id
                ));
                chips.push_str(&format!(
                    "<span class=\"plugin-dep{off}\">{name} <code>{id}</code>{state}</span>",
                    off = if provider.active { "" } else { " is-off" },
                    name = escape_html(&provider.descriptor.name),
                    id = escape_html(&provider.descriptor.id),
                    state = if provider.active {
                        String::new()
                    } else {
                        format!(" <em>{}</em>", escape_html(provider.status.label()))
                    }
                ));
            }
            None => {
                names.push(format!("未声明的能力 {capability}"));
                chips.push_str(&format!(
                    "<span class=\"plugin-dep is-missing\">未声明的能力 <code>{}</code></span>",
                    escape_html(capability)
                ));
            }
        }
    }
    let tip = format!(
        "{} 依赖：{}。依赖插件被关闭或不可用时，本插件会标记“缺少依赖”且不会激活。",
        descriptor.name,
        names.join("、")
    );
    format!(
        "<div class=\"plugin-deps\"><span class=\"plugin-deps-label\">依赖</span>{chips}\
         <span class=\"settings-help\" tabindex=\"0\" role=\"note\" aria-label=\"{tip}\" data-tip=\"{tip}\">?</span></div>",
        tip = escape_html(&tip)
    )
}

/// Enable toggle (or the always-on lock for core plugins).
pub(super) fn plugin_control_html(
    descriptor: &crate::plugin::PluginDescriptor,
    core: bool,
    checked: bool,
    formatter_style: bool,
) -> String {
    if core {
        return format!(
            "<span class=\"plugin-locked\">{}始终启用</span>",
            icon("lock")
        );
    }
    let control_label = if formatter_style {
        if checked { "已启用" } else { "已停用" }
    } else {
        "启用"
    };
    format!(
        "<label class=\"plugin-toggle\"><input type=\"checkbox\" name=\"plugin:{id}\"{checked} \
         aria-label=\"启用插件 {name}\"><span class=\"plugin-switch\" aria-hidden=\"true\"></span>\
         <span class=\"plugin-toggle-label\">{control_label}</span></label>",
        id = escape_html(&descriptor.id),
        checked = if checked { " checked" } else { "" },
        name = escape_html(&descriptor.name),
        control_label = control_label
    )
}

/// Formatter-style card (compact head, alert body, path config).
pub(super) struct FormatterCard<'a> {
    record: &'a crate::plugin::PluginRecord,
    system_command: Option<&'a str>,
    core: bool,
    control: String,
    path_config: String,
    help_trigger: String,
    help_panel: String,
}

impl FormatterCard<'_> {
    fn alert_html(&self) -> String {
        let record = self.record;
        if record.active || record.status == crate::plugin::PluginStatus::Disabled {
            return String::new();
        }
        let raw_reason = record
            .reason
            .clone()
            .unwrap_or_else(|| record.status.label().to_string());
        let (alert_title, alert_detail) = if let Some(command) = self.system_command {
            if raw_reason.contains("找不到可执行文件") {
                (
                    "找不到可执行文件".to_string(),
                    format!("系统无法找到 {command}，请检查可执行文件路径配置。"),
                )
            } else if raw_reason.contains("可执行文件") {
                ("可执行文件不可用".to_string(), raw_reason.clone())
            } else {
                (record.status.label().to_string(), raw_reason.clone())
            }
        } else {
            (record.status.label().to_string(), raw_reason.clone())
        };
        format!(
            "<div class=\"fmt-card-alert\"><span class=\"fmt-card-alert-icon\">{icon}</span>\
             <div class=\"fmt-card-alert-copy\"><div class=\"fmt-card-alert-title\">{alert_title}</div>\
             <p class=\"fmt-card-alert-detail plugin-reason\">{alert_detail}</p></div></div>",
            icon = icon("error"),
            alert_title = escape_html(&alert_title),
            alert_detail = escape_html(&alert_detail)
        )
    }

    fn render(&self) -> String {
        let record = self.record;
        let descriptor = &record.descriptor;
        let title = self.system_command.unwrap_or(descriptor.name.as_str());
        let subtitle = if self.system_command.is_some() {
            format!("系统工具 · {}", descriptor.kind.label())
        } else if descriptor.kind == crate::plugin::PluginKind::Builtin {
            "内置 · 格式化器".to_string()
        } else {
            format!("外部插件 · {}", descriptor.kind.label())
        };
        let icon_name = if self.system_command.is_some() {
            "terminal"
        } else {
            "code"
        };
        let alert = self.alert_html();
        let (state_class, state_label) = if record.status == crate::plugin::PluginStatus::Disabled {
            ("is-muted", "已禁用")
        } else if record.active {
            ("is-active", "已生效")
        } else {
            ("is-inactive", "未生效")
        };
        let alert_body = if alert.is_empty() {
            String::new()
        } else {
            format!("<div class=\"fmt-card-body\">{alert}</div>")
        };
        format!(
            "<div class=\"plugin-card fmt-card{core_class}{expandable_class}\" data-plugin-id=\"{id}\"><div class=\"fmt-card-head\">\
             <div class=\"fmt-card-head-main\"><span class=\"fmt-card-icon\">{icon}</span>\
             <div class=\"fmt-card-heading\"><div class=\"fmt-card-title\"><span class=\"plugin-name\">{title}</span>\
             {help_trigger}\
             <span class=\"plugin-config-state {state_class}\">{state_label}</span>\
             </div>\
             <span class=\"plugin-chip plugin-kind\">{subtitle}</span></div></div>\
             <div class=\"fmt-card-side\">{control}</div></div>\
             <div class=\"fmt-card-divider\"></div>{alert_body}{path_config}\
             <code class=\"plugin-id\">{id}</code>{help_panel}</div>",
            core_class = if self.core { " is-core" } else { "" },
            expandable_class = if self.path_config.is_empty() {
                ""
            } else {
                " plugin-card-expandable"
            },
            id = escape_html(&descriptor.id),
            icon = icon(icon_name),
            title = escape_html(title),
            subtitle = escape_html(&subtitle),
            state_class = state_class,
            state_label = state_label,
            control = self.control,
            alert_body = alert_body,
            path_config = self.path_config,
            help_trigger = self.help_trigger,
            help_panel = self.help_panel
        )
    }
}

pub(super) fn plugin_card_html(
    record: &crate::plugin::PluginRecord,
    form: Option<&HashMap<String, String>>,
    overrides: &std::collections::BTreeMap<String, bool>,
    providers: &std::collections::BTreeMap<String, Vec<&crate::plugin::PluginRecord>>,
    formatter_paths: &BTreeMap<String, String>,
    formatter_style: bool,
) -> String {
    let descriptor = &record.descriptor;
    let core = descriptor.kind == crate::plugin::PluginKind::Core;
    let system_command = descriptor
        .id
        .strip_prefix("format-system-")
        .filter(|command| crate::plugin::is_supported_system_tool(command));
    let checked = if core {
        false
    } else if let Some(form) = form {
        form_checkbox(form, &format!("plugin:{}", descriptor.id))
    } else {
        record.status != crate::plugin::PluginStatus::Disabled
            && overrides.get(&descriptor.id) != Some(&false)
    };
    let status_class = match record.status {
        crate::plugin::PluginStatus::Active => "is-active",
        crate::plugin::PluginStatus::Disabled => "is-muted",
        crate::plugin::PluginStatus::Blocked | crate::plugin::PluginStatus::Unavailable => {
            "is-warn"
        }
        crate::plugin::PluginStatus::Failed => "is-error",
    };
    let status_chip = plugin_status_chip(record, system_command, status_class);
    let reason = record
        .reason
        .as_ref()
        .map(|reason| {
            format!(
                "<p class=\"plugin-reason\">原因：{}</p>",
                escape_html(reason)
            )
        })
        .unwrap_or_default();
    let deps = plugin_deps_html(descriptor, providers);
    let control = plugin_control_html(descriptor, core, checked, formatter_style);
    let path_config = system_command
        .map(|command| plugin_path_config_html(command, record, form, formatter_paths))
        .unwrap_or_default();
    let (help_trigger, help_panel) = settings_help::plugin_help(record);
    let expandable_class = if path_config.is_empty() {
        ""
    } else {
        " plugin-card-expandable"
    };
    if formatter_style {
        return FormatterCard {
            record,
            system_command,
            core,
            control,
            path_config,
            help_trigger,
            help_panel,
        }
        .render();
    }
    format!(
        "<div class=\"plugin-card{core_class}{expandable_class}\"><div class=\"plugin-card-row\">\
         <div class=\"plugin-card-main\">\
         <div class=\"plugin-card-title\"><span class=\"plugin-name\">{name}</span>\
         {help_trigger}\
         <span class=\"plugin-chip plugin-kind\">{kind}</span>{status_chip}</div>\
         <p class=\"plugin-desc\">{description}</p>{reason}{deps}\
         <code class=\"plugin-id\">{id}</code></div>{control}</div>{path_config}{help_panel}</div>",
        core_class = if core { " is-core" } else { "" },
        expandable_class = expandable_class,
        deps = deps,
        name = escape_html(&descriptor.name),
        kind = escape_html(descriptor.kind.label()),
        description = escape_html(&descriptor.description),
        id = escape_html(&descriptor.id),
        path_config = path_config,
        help_trigger = help_trigger,
        help_panel = help_panel
    )
}

pub(super) fn plugin_path_config_html(
    command: &str,
    record: &crate::plugin::PluginRecord,
    form: Option<&HashMap<String, String>>,
    saved: &BTreeMap<String, String>,
) -> String {
    let saved_path = saved.get(command).map(String::as_str).unwrap_or("");
    let value = match form {
        Some(form) => form
            .get(&format!("formatter_path_{command}"))
            .map(|value| value.trim())
            .unwrap_or(saved_path),
        None => saved_path,
    };
    let effective = record
        .effective_path
        .as_ref()
        .map(|path| path.to_string_lossy().to_string());
    let source = effective.as_deref().map(|path| {
        if saved_path.trim() == path.trim() {
            "设置路径"
        } else {
            "PATH 探测"
        }
    });
    let placeholder = format!("/usr/local/bin/{command}");
    let open_attr = "";
    let (help_trigger, help_panel) = settings_help::plugin_path_help(command);
    let summary_text = if record.active {
        if let Some(path) = effective.as_deref() {
            let source = source.unwrap_or("PATH 探测");
            format!("{path}（{source}）")
        } else {
            "尚未配置有效的执行路径".to_string()
        }
    } else if record.status == crate::plugin::PluginStatus::Disabled {
        if value.is_empty() {
            "尚未配置有效的执行路径".to_string()
        } else {
            value.to_string()
        }
    } else if let Some(path) = effective.as_deref() {
        format!("{path}（不可用）")
    } else if value.is_empty() {
        "尚未配置有效的执行路径".to_string()
    } else {
        format!("{value}（不可用）")
    };
    format!(
        "<details class=\"plugin-config\"{open_attr}><summary class=\"plugin-config-summary\">\
         <span class=\"fmt-path-icon\">{folder_icon}</span>\
         <span class=\"fmt-path-copy\"><span class=\"plugin-config-label\">可执行文件路径</span>\
         <span class=\"plugin-config-value\" title=\"{summary}\">{summary}</span></span>\
         <span class=\"plugin-config-chevron\">{chevron}</span></summary>\
         <div class=\"plugin-config-body\">\
         <div class=\"settings-field\"><span>服务器上的工具路径{help_trigger}</span>\
         <div class=\"path-picker\">\
         <input class=\"path-picker-input\" name=\"formatter_path_{command}\" value=\"{value}\" placeholder=\"{placeholder}\" autocomplete=\"off\" spellcheck=\"false\">\
         <label class=\"path-picker-button\" title=\"选择本机可执行文件上传\"><span class=\"path-picker-label\">选择文件</span>\
         <input class=\"path-picker-file\" type=\"file\" name=\"formatter_file_{command}\" aria-label=\"上传 {command} 可执行文件\"></label>\
         </div></div>{help_panel}\
         <p class=\"settings-path\">填写服务器上的工具路径，或点击“选择文件”上传；上传的文件会保存到全局 <code>tools/</code> 目录并自动填入路径，优先于手动填写。留空时会从系统 PATH 自动查找同名工具；找不到或无法使用时改用内置 Prettier。</p>\
         </div></details>",
        open_attr = open_attr,
        summary = escape_html(&summary_text),
        folder_icon = icon("folder"),
        chevron = icon("chevron"),
        command = escape_html(command),
        value = escape_html(value),
        placeholder = escape_html(&placeholder),
        help_trigger = help_trigger,
        help_panel = help_panel
    )
}

#[allow(clippy::too_many_arguments)]
pub(super) fn plugin_group_html(
    title: &str,
    description: &str,
    records: &[&crate::plugin::PluginRecord],
    form: Option<&HashMap<String, String>>,
    overrides: &std::collections::BTreeMap<String, bool>,
    providers: &std::collections::BTreeMap<String, Vec<&crate::plugin::PluginRecord>>,
    formatter_paths: &BTreeMap<String, String>,
    extra: &str,
    formatter_style: bool,
) -> String {
    if records.is_empty() && extra.is_empty() {
        return String::new();
    }
    let cards = records
        .iter()
        .map(|record| {
            plugin_card_html(
                record,
                form,
                overrides,
                providers,
                formatter_paths,
                formatter_style,
            )
        })
        .collect::<String>();
    let open_attr = "";
    format!(
        "<details class=\"plugin-group\"{open_attr}><summary class=\"plugin-group-head\">\
         <span class=\"plugin-group-title\">{title}</span>\
         <span class=\"plugin-group-meta\"><span class=\"plugin-group-count\">{count} 项</span>\
         <span class=\"plugin-group-chevron\">{chevron}</span></span></summary>\
         <div class=\"plugin-group-body\"><p class=\"plugin-group-desc\">{description}</p>\
         <div class=\"plugin-cards\">{cards}</div>{extra}</div></details>",
        count = records.len(),
        description = escape_html(description),
        chevron = icon("chevron"),
        open_attr = open_attr
    )
}

pub(super) fn is_format_plugin(record: &crate::plugin::PluginRecord) -> bool {
    !record.provider_ids.is_empty()
        || record.descriptor.id.starts_with("format-")
        || record.descriptor.id.starts_with("plugin.")
}

pub(super) fn formatter_paths_from_form(
    form: &HashMap<String, String>,
) -> Result<BTreeMap<String, String>, String> {
    let mut paths = BTreeMap::new();
    for (name, raw) in form {
        let Some(command) = name.strip_prefix("formatter_path_") else {
            continue;
        };
        if command.is_empty() {
            continue;
        }
        if !crate::plugin::is_supported_system_tool(command) {
            return Err(format!("不支持的格式化工具：{command}"));
        }
        let path = raw.trim();
        if path.is_empty() {
            continue;
        }
        if path.len() > 4096
            || path
                .chars()
                .any(|ch| ch == '\0' || ch == '\n' || ch == '\r')
        {
            return Err(format!("{command} 的路径格式不正确"));
        }
        if !Path::new(path).is_absolute() {
            return Err(format!("{command} 的路径必须是服务器上的绝对路径"));
        }
        paths.insert(command.to_string(), path.to_string());
    }
    Ok(paths)
}

pub(super) fn plugin_summary_html(
    state: &AppState,
    form: Option<&HashMap<String, String>>,
) -> String {
    let host = &state.plugins;
    let (plugin_config, _) = crate::plugin::load_plugin_config();
    let overrides = plugin_config.overrides;
    let formatter_paths = plugin_config.formatter_paths;
    let core: Vec<_> = host
        .records
        .iter()
        .filter(|record| record.descriptor.kind == crate::plugin::PluginKind::Core)
        .collect();
    let content: Vec<_> = host
        .records
        .iter()
        .filter(|record| {
            record.descriptor.kind != crate::plugin::PluginKind::Core && !is_format_plugin(record)
        })
        .collect();
    let formatters: Vec<_> = host
        .records
        .iter()
        .filter(|record| {
            record.descriptor.kind != crate::plugin::PluginKind::Core && is_format_plugin(record)
        })
        .collect();
    let dirs_lines = if host.plugin_dirs.is_empty() {
        "（仅内置插件）".to_string()
    } else {
        host.plugin_dirs
            .iter()
            .map(|dir| escape_html(&dir.display().to_string()))
            .collect::<Vec<_>>()
            .join("<br>")
    };
    let diagnostics = if host.diagnostics.is_empty() {
        String::new()
    } else {
        format!(
            "<div class=\"plugin-diagnostics-wrap\"><p class=\"plugin-missing-title\">清单与配置诊断</p>\
             <ul class=\"plugin-diagnostics\">{}</ul></div>",
            host.diagnostics
                .iter()
                .map(|message| format!("<li>{}</li>", escape_html(message)))
                .collect::<String>()
        )
    };
    let mut providers: std::collections::BTreeMap<String, Vec<&crate::plugin::PluginRecord>> =
        std::collections::BTreeMap::new();
    for record in &host.records {
        for capability in &record.descriptor.provides {
            providers
                .entry(capability.clone())
                .or_default()
                .push(record);
        }
    }
    let core_html = plugin_group_html(
        "核心能力",
        "文件树、原始文件打开/下载、导航、文件名搜索、主题设置与安全外壳。核心服务始终内嵌，不可关闭。",
        &core,
        form,
        &overrides,
        &providers,
        &formatter_paths,
        "",
        false,
    );
    let content_html = plugin_group_html(
        "内容与预览",
        "对文件内容做理解、渲染和操作的内置扩展。关闭后回落到基础行为：浏览器直接打开原文件，或搜索只匹配文件名。",
        &content,
        form,
        &overrides,
        &providers,
        &formatter_paths,
        "",
        false,
    );
    let format_extra = format!(
        "<input type=\"hidden\" name=\"format_paths_form\" value=\"1\">\
         <input type=\"hidden\" name=\"plugins_revision\" value=\"{}\">",
        escape_html(
            &form
                .and_then(|values| values.get("plugins_revision").cloned())
                .unwrap_or_else(crate::plugin::plugin_config_revision)
        )
    );
    let format_html = plugin_group_html(
        "格式化器",
        "为源码页提供临时格式化的能力。Prettier 随程序内置；外部工具优先读取每个插件的路径配置，留空则按 PATH 探测，不可用时回落内置 Prettier。",
        &formatters,
        form,
        &overrides,
        &providers,
        &formatter_paths,
        &format_extra,
        true,
    );
    let open_attr = "";
    format!(
        "<details class=\"settings-group settings-disclosure settings-plugins\" id=\"settings-plugins\"{open_attr}>\
         <summary class=\"settings-summary\"><span class=\"settings-summary-text\"><span class=\"settings-summary-title\">插件与能力</span>\
         <span class=\"settings-summary-desc\">核心能力、内容与预览、格式化器的启用状态与开关</span></span>\
         <span class=\"settings-summary-actions\"><span class=\"settings-summary-flags\" data-summary-flags></span><span class=\"settings-disclosure-chevron\">{chevron}</span></span></summary>\
         <div class=\"settings-disclosure-body\">\
         <p class=\"settings-path\">插件开关随设置一起写入，点击“保存”或“保存并重启”后生效；核心能力不可关闭。</p>\
         {core_html}{content_html}{format_html}\
         <div class=\"plugin-footnote\"><p class=\"settings-path\">插件目录：<br>{dirs_lines}</p>{diagnostics}</div>\
         <input type=\"hidden\" name=\"plugins_form\" value=\"1\"></div></details>",
        chevron = icon("chevron"),
        dirs_lines = dirs_lines,
        open_attr = open_attr
    )
}

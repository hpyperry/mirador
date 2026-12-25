//! `mirador instances` output rendering.
//!
//! Instance discovery and liveness checks stay in [`crate::instance`]; this
//! module only formats the live runtime records for the CLI:
//!
//! * non-TTY (pipes/scripts): the historical seven-column TSV with full values;
//! * `--json`: full values plus settings-page state for scripting;
//! * TTY: aligned columns on wide terminals and a multi-line summary on narrow
//!   ones. Long values are truncated for display only; the full value remains
//!   available through `--json` and the non-TTY TSV.

use std::io::{IsTerminal, Write};

use anyhow::Context;
use serde::Serialize;

use crate::instance::{InstanceKind, RuntimeRecord};

/// Terminal width at or above which the aligned table is used. Narrower
/// terminals get the multi-line summary instead.
const TABLE_MIN_WIDTH: usize = 120;
/// Fallback when neither `COLUMNS` nor the terminal ioctl reports a width.
const DEFAULT_WIDTH: usize = 100;
/// Keep summary/next-step lines readable even on absurdly narrow terminals.
const MIN_WIDTH: usize = 40;
const COLUMN_GAP: usize = 2;
const TSV_HEADER: &str = "运行码\t类型\t配置标识\t根目录\t主地址\t设置页地址\t配置目录";
const HEADERS: [&str; 7] = [
    "运行码",
    "类型",
    "配置标识",
    "根目录",
    "主地址",
    "设置页地址",
    "配置目录",
];
/// Summary labels are padded to this display width so values line up.
const SUMMARY_LABEL_WIDTH: usize = 10;
const TRUNCATION_HINT: &str = "提示：… 表示已截断；完整值可用 mirador instances --json 查看，或重定向输出（非 TTY 为完整 TSV）。";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OutputOptions {
    pub json: bool,
    pub tty: bool,
    pub width: usize,
}

impl OutputOptions {
    pub fn plain() -> Self {
        Self {
            json: false,
            tty: false,
            width: 0,
        }
    }

    pub fn json() -> Self {
        Self {
            json: true,
            tty: false,
            width: 0,
        }
    }

    pub fn tty(width: usize) -> Self {
        Self {
            json: false,
            tty: true,
            width,
        }
    }
}

#[derive(Debug, Serialize)]
struct InstanceRow {
    code: String,
    /// Machine-readable kind: `ephemeral` or `profile`.
    kind: &'static str,
    kind_label: &'static str,
    config_id: String,
    root: String,
    main_origin: String,
    settings_origin: String,
    settings_started: bool,
    settings_link_command: String,
    config_dir: String,
}

fn kind_key(kind: InstanceKind) -> &'static str {
    match kind {
        InstanceKind::Ephemeral => "ephemeral",
        InstanceKind::Profile => "profile",
    }
}

fn row_from_record(record: &RuntimeRecord) -> InstanceRow {
    let (config_id, config_dir) = match record.kind {
        InstanceKind::Ephemeral => ("无（内存配置）".to_string(), "—".to_string()),
        InstanceKind::Profile => (
            record
                .config_id
                .clone()
                .or_else(|| record.profile.clone())
                .unwrap_or_else(|| "—".to_string()),
            record.config_dir.clone().unwrap_or_else(|| "—".to_string()),
        ),
    };
    let settings_origin = record.settings_origin.trim().to_string();
    let link_name = record
        .config_dir
        .as_deref()
        .and_then(|dir| std::path::Path::new(dir).file_name())
        .and_then(|name| name.to_str())
        .map(str::to_string)
        .unwrap_or_else(|| record.code.clone());
    InstanceRow {
        kind: kind_key(record.kind),
        kind_label: record.kind.label(),
        settings_started: !settings_origin.is_empty(),
        settings_link_command: format!("mirador settings-link {link_name}"),
        code: record.code.clone(),
        config_id,
        root: record.root.clone(),
        main_origin: record.main_origin.clone(),
        settings_origin,
        config_dir,
    }
}

/// Render `mirador instances` output for the given records.
pub fn render_instances(records: &[RuntimeRecord], options: OutputOptions) -> String {
    let rows: Vec<InstanceRow> = records.iter().map(row_from_record).collect();
    if options.json {
        let text = serde_json::to_string_pretty(&rows).unwrap_or_else(|_| "[]".to_string());
        return format!("{text}\n");
    }
    if rows.is_empty() {
        return "没有正在运行的 mirador 实例\n".to_string();
    }
    if !options.tty {
        return render_tsv(&rows);
    }
    let width = options.width.max(MIN_WIDTH);
    if width >= TABLE_MIN_WIDTH {
        render_table(&rows, width)
    } else {
        render_summary(&rows, width)
    }
}

/// Print records to stdout, picking TSV/JSON or the terminal layout.
pub fn print_instances(records: &[RuntimeRecord], json: bool) -> anyhow::Result<()> {
    let tty = std::io::stdout().is_terminal();
    let width = if tty { terminal_width() } else { 0 };
    let text = render_instances(records, OutputOptions { json, tty, width });
    let mut stdout = std::io::stdout().lock();
    stdout
        .write_all(text.as_bytes())
        .context("无法写入终端输出")?;
    stdout.flush().context("无法刷新终端输出")?;
    Ok(())
}

fn terminal_width() -> usize {
    if let Ok(value) = std::env::var("COLUMNS")
        && let Ok(width) = value.trim().parse::<usize>()
        && width > 0
    {
        return width.max(MIN_WIDTH);
    }
    #[cfg(unix)]
    if let Some(width) = unix_terminal_width()
        && width > 0
    {
        return width.max(MIN_WIDTH);
    }
    DEFAULT_WIDTH
}

#[cfg(unix)]
fn unix_terminal_width() -> Option<usize> {
    use std::os::fd::AsRawFd;

    let stdout = std::io::stdout();
    let mut size: libc::winsize = unsafe { std::mem::zeroed() };
    // SAFETY: TIOCGWINSZ writes a `winsize` into the valid `size` pointer.
    let result = unsafe { libc::ioctl(stdout.as_raw_fd(), libc::TIOCGWINSZ, &mut size) };
    if result == 0 && size.ws_col > 0 {
        Some(size.ws_col as usize)
    } else {
        None
    }
}

fn settings_cell(row: &InstanceRow) -> String {
    if row.settings_started {
        row.settings_origin.clone()
    } else {
        format!("未启动（{}）", row.settings_link_command)
    }
}

fn render_tsv(rows: &[InstanceRow]) -> String {
    let mut out = String::from(TSV_HEADER);
    out.push('\n');
    for row in rows {
        let settings = settings_cell(row);
        let cells = [
            row.code.as_str(),
            row.kind_label,
            row.config_id.as_str(),
            row.root.as_str(),
            row.main_origin.as_str(),
            settings.as_str(),
            row.config_dir.as_str(),
        ];
        out.push_str(&cells.join("\t"));
        out.push('\n');
    }
    out
}

fn char_width(ch: char) -> usize {
    let code = ch as u32;
    if code < 0x20 || (0x7f..0xa0).contains(&code) {
        return 0;
    }
    if is_wide_char(code) { 2 } else { 1 }
}

fn is_wide_char(code: u32) -> bool {
    matches!(
        code,
        0x1100..=0x115f
            | 0x2e80..=0x303e
            | 0x3041..=0x33ff
            | 0x3400..=0x4dbf
            | 0x4e00..=0x9fff
            | 0xa000..=0xa4cf
            | 0xac00..=0xd7a3
            | 0xf900..=0xfaff
            | 0xfe30..=0xfe4f
            | 0xff00..=0xff60
            | 0xffe0..=0xffe6
            | 0x1f300..=0x1faff
            | 0x20000..=0x3fffd
    )
}

fn display_width(text: &str) -> usize {
    text.chars().map(char_width).sum()
}

/// Truncate at the end, keeping `max_width` columns including the ellipsis.
fn truncate_end(text: &str, max_width: usize) -> (String, bool) {
    if display_width(text) <= max_width {
        return (text.to_string(), false);
    }
    if max_width == 0 {
        return (String::new(), true);
    }
    let budget = max_width - 1;
    let mut out = String::new();
    let mut used = 0;
    for ch in text.chars() {
        let width = char_width(ch);
        if used + width > budget {
            break;
        }
        out.push(ch);
        used += width;
    }
    out.push('…');
    (out, true)
}

/// Truncate in the middle so both the leading path and the trailing name stay
/// visible; the result never exceeds `max_width` display columns.
fn truncate_middle(text: &str, max_width: usize) -> (String, bool) {
    if display_width(text) <= max_width {
        return (text.to_string(), false);
    }
    if max_width <= 1 {
        return ("…".to_string(), true);
    }
    let budget = max_width - 1;
    let left_budget = budget * 2 / 5;
    let right_budget = budget - left_budget;
    let mut left = String::new();
    let mut used = 0;
    for ch in text.chars() {
        let width = char_width(ch);
        if used + width > left_budget {
            break;
        }
        left.push(ch);
        used += width;
    }
    let mut right_chars = Vec::new();
    let mut used = 0;
    for ch in text.chars().rev() {
        let width = char_width(ch);
        if used + width > right_budget {
            break;
        }
        right_chars.push(ch);
        used += width;
    }
    right_chars.reverse();
    let right: String = right_chars.into_iter().collect();
    (format!("{left}…{right}"), true)
}

fn push_wrapped(out: &mut String, text: &str, width: usize) {
    let mut line = String::new();
    let mut used = 0;
    for ch in text.chars() {
        let w = char_width(ch);
        if used > 0 && used + w > width {
            out.push_str(&line);
            out.push('\n');
            line.clear();
            used = 0;
        }
        line.push(ch);
        used += w;
    }
    if !line.is_empty() {
        out.push_str(&line);
        out.push('\n');
    }
}

fn pad_cell(cell: &str, width: usize) -> String {
    let padding = width.saturating_sub(display_width(cell));
    format!("{cell}{}", " ".repeat(padding))
}

fn render_table(rows: &[InstanceRow], width: usize) -> String {
    let gap = " ".repeat(COLUMN_GAP);
    let mut natural = [0usize; 7];
    for (index, header) in HEADERS.iter().enumerate() {
        natural[index] = display_width(header);
    }
    for row in rows {
        let settings = settings_cell(row);
        let cells = [
            row.code.as_str(),
            row.kind_label,
            row.config_id.as_str(),
            row.root.as_str(),
            row.main_origin.as_str(),
            settings.as_str(),
            row.config_dir.as_str(),
        ];
        for (index, cell) in cells.iter().enumerate() {
            natural[index] = natural[index].max(display_width(cell));
        }
    }
    let natural_total = natural.iter().sum::<usize>() + COLUMN_GAP * (HEADERS.len() - 1);
    let mut widths = natural;
    if natural_total > width {
        // Fixed-ish columns are capped so the two paths keep a useful share.
        widths[0] = widths[0].min(12);
        widths[2] = widths[2].min(16);
        widths[4] = widths[4].min(28);
        widths[5] = widths[5].min(30);
        let fixed: usize = widths
            .iter()
            .enumerate()
            .filter(|(index, _)| *index != 3 && *index != 6)
            .map(|(_, value)| *value)
            .sum::<usize>()
            + COLUMN_GAP * (HEADERS.len() - 1);
        let remaining = width.saturating_sub(fixed);
        let root_width = (remaining * 9 / 20).max(display_width(HEADERS[3]));
        let dir_width = remaining
            .saturating_sub(root_width)
            .max(display_width(HEADERS[6]));
        widths[3] = root_width;
        widths[6] = dir_width;
    }
    let mut out = String::new();
    for (index, header) in HEADERS.iter().enumerate() {
        if index > 0 {
            out.push_str(&gap);
        }
        out.push_str(&pad_cell(header, widths[index]));
    }
    out.push('\n');
    let mut truncated = false;
    for row in rows {
        let settings = settings_cell(row);
        let cells = [
            row.code.as_str(),
            row.kind_label,
            row.config_id.as_str(),
            row.root.as_str(),
            row.main_origin.as_str(),
            settings.as_str(),
            row.config_dir.as_str(),
        ];
        let mut line = String::new();
        for (index, cell) in cells.iter().enumerate() {
            let is_path = index == 3 || index == 6;
            let (shown, cut) = if is_path {
                truncate_middle(cell, widths[index])
            } else {
                truncate_end(cell, widths[index])
            };
            truncated |= cut;
            if index > 0 {
                line.push_str(&gap);
            }
            line.push_str(&pad_cell(&shown, widths[index]));
        }
        out.push_str(line.trim_end());
        out.push('\n');
    }
    for row in rows.iter().filter(|row| !row.settings_started) {
        out.push_str(&format!(
            "设置页未启动：运行 {} 生成设置链接。\n",
            row.settings_link_command
        ));
    }
    if truncated {
        push_wrapped(&mut out, TRUNCATION_HINT, width);
    }
    out
}

fn render_summary(rows: &[InstanceRow], width: usize) -> String {
    let mut out = String::new();
    let mut truncated = false;
    for (index, row) in rows.iter().enumerate() {
        if index > 0 {
            out.push('\n');
        }
        out.push_str(&format!("运行码 {} · {}\n", row.code, row.kind_label));
        let settings = if row.settings_started {
            row.settings_origin.clone()
        } else {
            "未启动".to_string()
        };
        let fields: [(&str, &str, bool); 5] = [
            ("配置标识", row.config_id.as_str(), false),
            ("根目录", row.root.as_str(), true),
            ("主地址", row.main_origin.as_str(), false),
            ("设置页地址", settings.as_str(), false),
            ("配置目录", row.config_dir.as_str(), true),
        ];
        for (label, value, is_path) in fields {
            let value_budget = width.saturating_sub(2 + SUMMARY_LABEL_WIDTH + 2).max(1);
            let (shown, cut) = if is_path {
                truncate_middle(value, value_budget)
            } else {
                truncate_end(value, value_budget)
            };
            truncated |= cut;
            let label_pad = " ".repeat(SUMMARY_LABEL_WIDTH.saturating_sub(display_width(label)));
            out.push_str(&format!("  {label}{label_pad}  {shown}\n"));
        }
        if !row.settings_started {
            let next_step_pad =
                " ".repeat(SUMMARY_LABEL_WIDTH.saturating_sub(display_width("下一步")));
            out.push_str(&format!("  下一步{next_step_pad}  启动设置页：\n"));
            out.push_str(&format!("    {}\n", row.settings_link_command));
        }
    }
    if truncated {
        out.push('\n');
        push_wrapped(&mut out, TRUNCATION_HINT, width);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn base_record(code: &str, kind: InstanceKind) -> RuntimeRecord {
        RuntimeRecord {
            code: code.to_string(),
            kind,
            profile: None,
            pid: 4242,
            started_unix: 1,
            version: "test".to_string(),
            root: "/tmp/root".to_string(),
            default_root: None,
            config_id: None,
            config_dir: None,
            settings_path: None,
            lock_path: "/tmp/run/locks/test.lock".to_string(),
            main_origin: "http://127.0.0.1:8000".to_string(),
            main_port: 8000,
            html_port: None,
            settings_origin: String::new(),
            settings_port: None,
            effective: None,
            trusted: None,
            security_level: None,
            cli_overrides: Vec::new(),
        }
    }

    fn ephemeral(code: &str) -> RuntimeRecord {
        base_record(code, InstanceKind::Ephemeral)
    }

    fn profile(code: &str, name: &str, dir: &str) -> RuntimeRecord {
        let mut record = base_record(code, InstanceKind::Profile);
        record.profile = Some(name.to_string());
        record.config_id = Some(name.to_string());
        record.config_dir = Some(dir.to_string());
        record
    }

    fn column_of(line: &str, needle: &str) -> usize {
        let byte = line.find(needle).expect(needle);
        display_width(&line[..byte])
    }

    #[test]
    fn plain_output_keeps_seven_column_tsv_with_full_values() {
        let long_root = "/Users/someone/very/deep/workspace/with/a/long/project/root";
        let long_dir = "/Users/someone/very/deep/workspace/config/instances/team-alpha";
        let mut ephemeral = ephemeral("abcd2345");
        ephemeral.root = long_root.to_string();
        let mut profile = profile("wxyz6789", "team-alpha", long_dir);
        profile.root = "/tmp/other".to_string();
        profile.settings_origin = "http://127.0.0.1:8002".to_string();
        profile.settings_port = Some(8002);
        let text = render_instances(&[ephemeral, profile], OutputOptions::plain());
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(lines[0], TSV_HEADER);
        let first: Vec<&str> = lines[1].split('\t').collect();
        assert_eq!(first.len(), 7);
        assert_eq!(first[0], "abcd2345");
        assert_eq!(first[1], "临时");
        assert_eq!(first[2], "无（内存配置）");
        assert_eq!(first[3], long_root);
        assert_eq!(first[4], "http://127.0.0.1:8000");
        assert_eq!(first[5], "未启动（mirador settings-link abcd2345）");
        assert_eq!(first[6], "—");
        let second: Vec<&str> = lines[2].split('\t').collect();
        assert_eq!(second.len(), 7);
        assert_eq!(second[1], "持久");
        assert_eq!(second[2], "team-alpha");
        assert_eq!(second[5], "http://127.0.0.1:8002");
        assert_eq!(second[6], long_dir);
    }

    #[test]
    fn empty_output_matches_existing_message_and_json_is_empty_array() {
        assert_eq!(
            render_instances(&[], OutputOptions::plain()),
            "没有正在运行的 mirador 实例\n"
        );
        assert_eq!(render_instances(&[], OutputOptions::json()), "[]\n");
    }

    #[test]
    fn json_output_keeps_full_values_and_settings_state() {
        let long_root = "/Users/someone/very/deep/workspace/with/a/long/project/root";
        let long_dir = "/Users/someone/very/deep/workspace/config/instances/team-alpha";
        let mut ephemeral = ephemeral("abcd2345");
        ephemeral.root = long_root.to_string();
        let mut profile = profile("wxyz6789", "team-alpha", long_dir);
        profile.settings_origin = "http://127.0.0.1:8002".to_string();
        let text = render_instances(&[ephemeral, profile], OutputOptions::json());
        let value: serde_json::Value = serde_json::from_str(&text).unwrap();
        let rows = value.as_array().unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0]["code"], "abcd2345");
        assert_eq!(rows[0]["kind"], "ephemeral");
        assert_eq!(rows[0]["kind_label"], "临时");
        assert_eq!(rows[0]["config_id"], "无（内存配置）");
        assert_eq!(rows[0]["config_dir"], "—");
        assert_eq!(rows[0]["root"], long_root);
        assert_eq!(rows[0]["settings_started"], false);
        assert_eq!(rows[0]["settings_origin"], "");
        assert_eq!(
            rows[0]["settings_link_command"],
            "mirador settings-link abcd2345"
        );
        assert_eq!(rows[1]["kind"], "profile");
        assert_eq!(rows[1]["kind_label"], "持久");
        assert_eq!(rows[1]["config_dir"], long_dir);
        assert_eq!(rows[1]["settings_started"], true);
        assert_eq!(rows[1]["settings_origin"], "http://127.0.0.1:8002");
    }

    #[test]
    fn display_width_counts_wide_cjk_and_truncation_is_utf8_safe() {
        assert_eq!(display_width("运行码"), 6);
        assert_eq!(display_width("无（内存配置）"), 14);
        assert_eq!(display_width("abcd2345"), 8);
        let (shown, cut) = truncate_end("无（内存配置）", 8);
        assert!(cut);
        assert!(display_width(&shown) <= 8);
        assert!(shown.ends_with('…'));
        let (shown, cut) = truncate_middle("/用户/很长的目录/项目/根目录", 12);
        assert!(cut);
        assert!(display_width(&shown) <= 12);
        assert!(shown.contains('…'));
        assert!(shown.starts_with('/'));
        assert!(shown.ends_with('录'));
        let (same, cut) = truncate_middle("/tmp/root", 20);
        assert!(!cut);
        assert_eq!(same, "/tmp/root");
    }

    #[test]
    fn wide_tty_table_aligns_columns_and_shows_not_started_next_step() {
        let mut ephemeral = ephemeral("abcd2345");
        ephemeral.root = "/tmp/root".to_string();
        let mut profile = profile("wxyz6789", "team-alpha", "/tmp/config/team-alpha");
        profile.root = "/tmp/other".to_string();
        profile.settings_origin = "http://127.0.0.1:8002".to_string();
        let text = render_instances(&[ephemeral, profile], OutputOptions::tty(160));
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 4);
        assert!(lines[0].starts_with("运行码"));
        for (header, value) in [
            ("运行码", "abcd2345"),
            ("类型", "临时"),
            ("配置标识", "无（内存配置）"),
            ("根目录", "/tmp/root"),
            ("主地址", "http://127.0.0.1:8000"),
            ("设置页地址", "未启动"),
            ("配置目录", "—"),
        ] {
            assert_eq!(
                column_of(lines[0], header),
                column_of(lines[1], value),
                "header {header} should align with {value}"
            );
        }
        assert_eq!(
            column_of(lines[0], "设置页地址"),
            column_of(lines[2], "http://127.0.0.1:8002")
        );
        assert_eq!(column_of(lines[0], "类型"), column_of(lines[2], "持久"));
        assert!(lines[3].contains("设置页未启动"));
        assert!(lines[3].contains("mirador settings-link abcd2345"));
        for line in &lines {
            assert!(display_width(line) <= 160, "line too wide: {line}");
        }
        assert!(!text.contains("提示：…"));
    }

    #[test]
    fn wide_tty_table_truncates_long_paths_but_json_and_tsv_keep_them() {
        let long_root = "/Users/someone/very/deep/workspace/with/a/long/project/root/directory";
        let long_dir =
            "/Users/someone/very/deep/workspace/config/instances/team-alpha-with-long-name";
        let mut record = ephemeral("abcd2345");
        record.root = long_root.to_string();
        record.settings_origin = "http://127.0.0.1:8002".to_string();
        let mut profile = profile("wxyz6789", "team-alpha", long_dir);
        profile.root = "/tmp/a-fairly-long-but-not-huge-root-path".to_string();
        let text = render_instances(&[record.clone(), profile.clone()], OutputOptions::tty(120));
        assert!(text.contains('…'));
        assert!(!text.contains(long_root));
        assert!(!text.contains(long_dir));
        assert!(text.contains("--json"));
        assert!(text.contains("完整值"));
        for line in text.lines() {
            assert!(
                display_width(line) <= 120,
                "line too wide ({}): {line}",
                display_width(line)
            );
        }
        let tsv = render_instances(&[record.clone(), profile.clone()], OutputOptions::plain());
        assert!(tsv.contains(long_root));
        assert!(tsv.contains(long_dir));
        let json = render_instances(&[record, profile], OutputOptions::json());
        assert!(json.contains(long_root));
        assert!(json.contains(long_dir));
    }

    #[test]
    fn narrow_tty_summary_stays_within_width_and_points_to_next_step() {
        let long_root = "/Users/someone/very/deep/workspace/with/a/long/project/root/directory";
        let long_dir =
            "/Users/someone/very/deep/workspace/config/instances/team-alpha-with-long-name";
        let mut ephemeral = ephemeral("abcd2345");
        ephemeral.root = long_root.to_string();
        let mut profile = profile("wxyz6789", "team-alpha", long_dir);
        profile.root = "/tmp/other".to_string();
        profile.settings_origin = "http://127.0.0.1:8002".to_string();
        let text = render_instances(&[ephemeral, profile], OutputOptions::tty(60));
        assert!(text.contains("运行码 abcd2345 · 临时"));
        assert!(text.contains("运行码 wxyz6789 · 持久"));
        assert!(text.contains("  配置标识"));
        assert!(text.contains("  根目录"));
        assert!(text.contains("  主地址"));
        assert!(text.contains("  设置页地址"));
        assert!(text.contains("  配置目录"));
        assert!(text.contains("未启动"));
        assert!(text.contains("启动设置页："));
        assert!(text.contains("mirador settings-link abcd2345"));
        assert!(text.contains("http://127.0.0.1:8002"));
        assert!(text.contains('…'));
        assert!(text.contains("--json"));
        assert!(!text.contains(long_root));
        for line in text.lines() {
            assert!(
                display_width(line) <= 60,
                "line too wide ({}): {line}",
                display_width(line)
            );
        }
    }

    #[test]
    fn narrow_tty_summary_without_truncation_omits_hint() {
        let text = render_instances(&[ephemeral("abcd2345")], OutputOptions::tty(60));
        assert!(text.contains("运行码 abcd2345 · 临时"));
        assert!(!text.contains('…'));
        assert!(!text.contains("--json"));
        assert!(text.contains("mirador settings-link abcd2345"));
    }

    #[test]
    fn tty_at_table_threshold_uses_table_and_just_below_uses_summary() {
        let record = ephemeral("abcd2345");
        let table = render_instances(std::slice::from_ref(&record), OutputOptions::tty(120));
        let header = table.lines().next().unwrap();
        assert!(header.starts_with("运行码"));
        assert!(header.contains("类型"));
        assert!(header.contains("设置页地址"));
        let summary = render_instances(std::slice::from_ref(&record), OutputOptions::tty(119));
        assert!(summary.starts_with("运行码 abcd2345 · 临时\n"));
    }
}

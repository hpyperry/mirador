//! `mirador instances` output rendering.
//!
//! Instance discovery and liveness checks stay in [`crate::instance`]; this
//! module only formats the live runtime records for the CLI:
//!
//! * non-TTY (pipes/scripts): the five-column TSV with full values;
//! * `--json`: full values plus settings-page state for scripting;
//! * TTY: aligned columns on wide terminals and a multi-line summary on narrow
//!   ones. Long values are truncated for display only; the full value remains
//!   available through `--json` and the non-TTY TSV.

use std::io::{IsTerminal, Write};

use anyhow::Context;
use serde::Serialize;

use crate::instance::RuntimeRecord;

/// Terminal width at or above which the aligned table is used. Narrower
/// terminals get the multi-line summary instead.
const TABLE_MIN_WIDTH: usize = 120;
/// Fallback when neither `COLUMNS` nor the terminal ioctl reports a width.
const DEFAULT_WIDTH: usize = 100;
/// Keep summary/next-step lines readable even on absurdly narrow terminals.
const MIN_WIDTH: usize = 40;
const COLUMN_GAP: usize = 2;
const TSV_HEADER: &str = "运行单元\t根目录\t主地址\t设置页地址\t配置目录";
const HEADERS: [&str; 5] = ["运行单元", "根目录", "主地址", "设置页地址", "配置目录"];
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
    unit: String,
    root: String,
    main_origin: String,
    settings_origin: String,
    settings_started: bool,
    settings_link_command: String,
    config_dir: String,
}

fn row_from_record(record: &RuntimeRecord) -> InstanceRow {
    let config_dir = record.config_dir.clone().unwrap_or_else(|| "—".to_string());
    let settings_origin = record.settings_origin.trim().to_string();
    let link_name = record.profile.clone().unwrap_or_else(|| {
        record
            .config_dir
            .as_deref()
            .and_then(|dir| std::path::Path::new(dir).file_name())
            .and_then(|name| name.to_str())
            .map(str::to_string)
            .unwrap_or_else(|| record.code.clone())
    });
    InstanceRow {
        settings_started: !settings_origin.is_empty(),
        settings_link_command: format!("mirador settings-link {link_name}"),
        unit: link_name,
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
            row.unit.as_str(),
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
    let mut natural = [0usize; 5];
    for (index, header) in HEADERS.iter().enumerate() {
        natural[index] = display_width(header);
    }
    for row in rows {
        let settings = settings_cell(row);
        let cells = [
            row.unit.as_str(),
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
        widths[0] = widths[0].min(20);
        widths[2] = widths[2].min(28);
        widths[3] = widths[3].min(30);
        let fixed: usize = widths
            .iter()
            .enumerate()
            .filter(|(index, _)| *index != 1 && *index != 4)
            .map(|(_, value)| *value)
            .sum::<usize>()
            + COLUMN_GAP * (HEADERS.len() - 1);
        let remaining = width.saturating_sub(fixed);
        let root_width = (remaining * 9 / 20).max(display_width(HEADERS[1]));
        let dir_width = remaining
            .saturating_sub(root_width)
            .max(display_width(HEADERS[4]));
        widths[1] = root_width;
        widths[4] = dir_width;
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
            row.unit.as_str(),
            row.root.as_str(),
            row.main_origin.as_str(),
            settings.as_str(),
            row.config_dir.as_str(),
        ];
        let mut line = String::new();
        for (index, cell) in cells.iter().enumerate() {
            let is_path = index == 1 || index == 4;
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
        out.push_str(&format!("运行单元 {}\n", row.unit));
        let settings = if row.settings_started {
            row.settings_origin.clone()
        } else {
            "未启动".to_string()
        };
        let fields: [(&str, &str, bool); 4] = [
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

    fn record(unit: &str, dir: &str) -> RuntimeRecord {
        RuntimeRecord {
            code: "wxyz6789".to_string(),
            profile: Some(unit.to_string()),
            pid: 4242,
            started_unix: 1,
            version: "test".to_string(),
            root: "/tmp/root".to_string(),
            default_root: None,
            config_id: Some(unit.to_string()),
            config_dir: Some(dir.to_string()),
            settings_path: Some(format!("{dir}/settings.toml")),
            lock_path: "/tmp/run/locks/test.lock".to_string(),
            main_origin: "http://127.0.0.1:8000".to_string(),
            main_port: 8000,
            html_port: None,
            settings_origin: String::new(),
            settings_port: None,
            effective: None,
            trusted: None,
            security_level: None,
        }
    }

    fn column_of(line: &str, needle: &str) -> usize {
        let byte = line.find(needle).expect(needle);
        display_width(&line[..byte])
    }

    #[test]
    fn plain_output_keeps_five_column_tsv_with_full_values() {
        let long_root = "/Users/someone/very/deep/workspace/with/a/long/project/root";
        let long_dir = "/Users/someone/very/deep/workspace/config/instances/team-alpha";
        let mut row = record("team-alpha", long_dir);
        row.root = long_root.to_string();
        let text = render_instances(&[row], OutputOptions::plain());
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 2);
        assert_eq!(lines[0], TSV_HEADER);
        let cells: Vec<&str> = lines[1].split('\t').collect();
        assert_eq!(cells.len(), 5);
        assert_eq!(cells[0], "team-alpha");
        assert_eq!(cells[1], long_root);
        assert_eq!(cells[2], "http://127.0.0.1:8000");
        assert_eq!(cells[3], "未启动（mirador settings-link team-alpha）");
        assert_eq!(cells[4], long_dir);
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
        let long_dir = "/Users/someone/very/deep/workspace/config/instances/team-alpha";
        let text = render_instances(&[record("team-alpha", long_dir)], OutputOptions::json());
        let value: serde_json::Value = serde_json::from_str(&text).unwrap();
        let rows = value.as_array().unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0]["unit"], "team-alpha");
        assert_eq!(rows[0]["root"], "/tmp/root");
        assert_eq!(rows[0]["config_dir"], long_dir);
        assert_eq!(rows[0]["settings_started"], false);
        assert_eq!(rows[0]["settings_origin"], "");
        assert_eq!(
            rows[0]["settings_link_command"],
            "mirador settings-link team-alpha"
        );
        assert!(rows[0].get("kind").is_none());
    }

    #[test]
    fn display_width_counts_wide_cjk_and_truncation_is_utf8_safe() {
        assert_eq!(display_width("运行单元"), 8);
        assert_eq!(display_width("abcd2345"), 8);
        let (shown, cut) = truncate_end("一个很长的名字", 8);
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
        let row = record("team-alpha", "/tmp/config/team-alpha");
        let text = render_instances(&[row], OutputOptions::tty(160));
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 3);
        assert!(lines[0].starts_with("运行单元"));
        for (header, value) in [
            ("运行单元", "team-alpha"),
            ("根目录", "/tmp/root"),
            ("主地址", "http://127.0.0.1:8000"),
            ("设置页地址", "未启动"),
            ("配置目录", "/tmp/config/team-alpha"),
        ] {
            assert_eq!(
                column_of(lines[0], header),
                column_of(lines[1], value),
                "header {header} should align with {value}"
            );
        }
        assert!(lines[2].contains("设置页未启动"));
        assert!(lines[2].contains("mirador settings-link team-alpha"));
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
        let mut row = record("team-alpha-with-long-name", long_dir);
        row.root = long_root.to_string();
        let text = render_instances(&[row.clone()], OutputOptions::tty(120));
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
        let tsv = render_instances(&[row.clone()], OutputOptions::plain());
        assert!(tsv.contains(long_root));
        assert!(tsv.contains(long_dir));
        let json = render_instances(&[row], OutputOptions::json());
        assert!(json.contains(long_root));
        assert!(json.contains(long_dir));
    }

    #[test]
    fn narrow_tty_summary_stays_within_width_and_points_to_next_step() {
        let long_root = "/Users/someone/very/deep/workspace/with/a/long/project/root/directory";
        let long_dir =
            "/Users/someone/very/deep/workspace/config/instances/team-alpha-with-long-name";
        let mut row = record("team-alpha-with-long-name", long_dir);
        row.root = long_root.to_string();
        let text = render_instances(&[row], OutputOptions::tty(60));
        assert!(text.starts_with("运行单元 team-alpha-with-long-name\n"));
        assert!(!text.contains("运行码"));
        assert!(!text.contains("类型"));
        assert!(text.contains("  根目录"));
        assert!(text.contains("  主地址"));
        assert!(text.contains("  设置页地址"));
        assert!(text.contains("  配置目录"));
        assert!(text.contains("未启动"));
        assert!(text.contains("启动设置页："));
        assert!(text.contains("mirador settings-link team-alpha-with-long-name"));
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
        let text = render_instances(
            &[record("team-alpha", "/tmp/config/team-alpha")],
            OutputOptions::tty(60),
        );
        assert!(text.starts_with("运行单元 team-alpha\n"));
        assert!(!text.contains('…'));
        assert!(!text.contains("--json"));
        assert!(text.contains("mirador settings-link team-alpha"));
    }

    #[test]
    fn tty_at_table_threshold_uses_table_and_just_below_uses_summary() {
        let row = record("team-alpha", "/tmp/config/team-alpha");
        let table = render_instances(std::slice::from_ref(&row), OutputOptions::tty(120));
        let header = table.lines().next().unwrap();
        assert!(header.starts_with("运行单元"));
        assert!(header.contains("设置页地址"));
        assert!(!header.contains("类型"));
        let summary = render_instances(std::slice::from_ref(&row), OutputOptions::tty(119));
        assert!(summary.starts_with("运行单元 team-alpha\n"));
    }
}

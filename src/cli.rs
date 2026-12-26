//! CLI definition and startup-time validation.

use std::path::{Path, PathBuf};

use anyhow::{Context, Result, bail};
use clap::{Parser, Subcommand};

use crate::limits::{
    ArchiveLimits, FolderZipLimits, FormatLimits, Limits, SearchLimits, TEXT_ARCHIVE_CACHE_BYTES,
    TEXT_ARCHIVE_MAX_BYTES, TEXT_ARCHIVE_MAX_ENTRY_BYTES, TEXT_ARCHIVE_MAX_EXTRACTED_BYTES,
    TEXT_FOLDER_ZIP_MAX_BYTES, TEXT_FORMAT_MAX_OUTPUT_BYTES,
};

/// Default maximum archive nesting layers: outermost archive = layer 1, so 2
/// allows one nested archive to be entered. Configurable to 1..=5.
pub const DEFAULT_ARCHIVE_MAX_DEPTH: u32 = 2;

/// Server options accepted by the `run` subcommand.
#[derive(Debug, Clone, PartialEq, Eq, Parser)]
pub struct Cli {
    /// 监听地址；默认只监听本机，局域网访问设为 0.0.0.0（无认证，整个 root 可读）
    #[arg(global = true, long, default_value = "127.0.0.1")]
    pub host: String,

    /// 监听端口
    #[arg(global = true, long, default_value_t = 8000)]
    pub port: u16,

    /// HTML 第二 origin 端口；默认实际主端口 + 1
    #[arg(global = true, long = "html-port")]
    pub html_port: Option<u16>,

    /// 服务根目录；默认当前目录
    #[arg(global = true, long)]
    pub root: Option<PathBuf>,

    /// 只放行 .md/.markdown、图片与 HTML 源码；HTML 只给源码
    #[arg(global = true, long)]
    pub safe: bool,

    /// 超过该大小的 Markdown 直接显示源码，源码页启用轻量模式（关闭高亮/缩略图/页内搜索/行锚点）；0 = 不限制
    #[arg(global = true, long = "max-preview", default_value = "20M")]
    pub max_preview: String,

    /// 单文件 HTML 导出可内嵌资源总量上限；支持 K/M/G；0 = 不限制
    #[arg(global = true, long = "export-max-bytes", default_value = "50M")]
    pub export_max_bytes: String,

    /// 单文件 HTML 导出最多内嵌多少篇链接文档；0 = 不限制
    #[arg(global = true, long = "export-max-pages", default_value_t = 200)]
    pub export_max_pages: u32,

    /// 单文件 HTML 导出链接递归最大层数（根文档为第 0 层）；0 = 不限制
    #[arg(global = true, long = "export-max-depth", default_value_t = 16)]
    pub export_max_depth: u32,

    /// 压缩包最大嵌套层数（最外层算第 1 层，默认 2 = 支持一层嵌套）；1–5
    #[arg(global = true,
        long = "archive-max-depth",
        default_value_t = DEFAULT_ARCHIVE_MAX_DEPTH,
        value_parser = clap::value_parser!(u32).range(1..=5)
    )]
    pub archive_max_depth: u32,

    /// 压缩包文件大小上限；支持 K/M/G；必须大于 0
    #[arg(global = true, long = "archive-max-bytes", default_value = TEXT_ARCHIVE_MAX_BYTES)]
    pub archive_max_bytes: String,

    /// 压缩包解压后总量上限；支持 K/M/G；必须大于 0
    #[arg(global = true, long = "archive-max-extracted-bytes", default_value = TEXT_ARCHIVE_MAX_EXTRACTED_BYTES)]
    pub archive_max_extracted_bytes: String,

    /// 压缩包最多条目数；必须大于 0
    #[arg(global = true, long = "archive-max-entries", default_value_t = 20000)]
    pub archive_max_entries: usize,

    /// 压缩包单条目大小上限；支持 K/M/G；必须大于 0
    #[arg(global = true, long = "archive-max-entry-bytes", default_value = TEXT_ARCHIVE_MAX_ENTRY_BYTES)]
    pub archive_max_entry_bytes: String,

    /// 压缩包解压缓存总量上限；支持 K/M/G；必须大于 0
    #[arg(global = true, long = "archive-cache-bytes", default_value = TEXT_ARCHIVE_CACHE_BYTES)]
    pub archive_cache_bytes: String,

    /// 搜索单批最多扫描的文件数
    #[arg(global = true, long = "search-scan-files", default_value_t = 2000)]
    pub search_scan_files: usize,

    /// 搜索单批扫描时间上限（毫秒）
    #[arg(global = true, long = "search-scan-time-ms", default_value_t = 1200)]
    pub search_scan_time_ms: u64,

    /// 搜索结果最多返回的组数
    #[arg(global = true, long = "search-max-groups", default_value_t = 40)]
    pub search_max_groups: usize,

    /// 搜索结果最多返回的条数
    #[arg(global = true, long = "search-max-hits", default_value_t = 200)]
    pub search_max_hits: usize,

    /// 搜索单个文件最多返回的条数
    #[arg(global = true, long = "search-hits-per-file", default_value_t = 5)]
    pub search_hits_per_file: usize,

    /// 文件夹打包下载的临时 zip 上限；支持 K/M/G；必须大于 0
    #[arg(global = true, long = "folder-zip-max-bytes", default_value = TEXT_FOLDER_ZIP_MAX_BYTES)]
    pub folder_zip_max_bytes: String,

    /// 系统格式化器的输出上限；支持 K/M/G；必须大于 0
    #[arg(global = true, long = "format-max-output-bytes", default_value = TEXT_FORMAT_MAX_OUTPUT_BYTES)]
    pub format_max_output_bytes: String,

    /// 系统格式化器的最大并发数（1–16）
    #[arg(global = true, long = "format-max-concurrency", default_value_t = 2)]
    pub format_max_concurrency: usize,

    /// 关闭全文搜索页
    #[arg(global = true, long = "no-search")]
    pub no_search: bool,

    /// 本次运行强制信任根目录（允许该目录 HTML 在主站点无 CSP、以同源脚本运行）
    #[arg(global = true, long, conflicts_with = "untrusted")]
    pub trust: bool,

    /// 本次运行强制不信任根目录
    #[arg(global = true, long, conflicts_with = "trust")]
    pub untrusted: bool,

    /// 安全级别：0 Strict / 1 HTTP / 2 Disable / 3 localhost HTTP
    #[arg(global = true, long = "security-level", value_parser = clap::value_parser!(u8).range(0..=3))]
    pub security_level: Option<u8>,

    /// TLS 证书链 PEM 文件；必须与 --tls-key 同时提供，启用后只监听 HTTPS
    #[arg(global = true, long = "tls-cert", value_name = "PEM")]
    pub tls_cert: Option<PathBuf>,

    /// TLS 私钥 PEM 文件；必须与 --tls-cert 同时提供
    #[arg(global = true, long = "tls-key", value_name = "PEM")]
    pub tls_key: Option<PathBuf>,

    /// 把每个请求与耗时打到 stderr，用于诊断样式/导航等客户端问题
    #[arg(global = true, long)]
    pub verbose: bool,
}

/// Single-binary offline read-only directory and workspace browser.
#[derive(Debug, Clone, Parser)]
#[command(
    name = "mirador",
    version,
    about = "单文件离线只读目录与工作区浏览服务器"
)]
pub struct RootCli {
    #[command(subcommand)]
    pub command: Option<Commands>,
}

#[derive(Debug, Clone, PartialEq, Eq, Subcommand)]
pub enum Commands {
    /// 创建或启动一个运行单元（前台运行）
    Run {
        /// 运行单元名
        name: String,
        /// 从已有运行单元复制配置到本次新建的运行单元
        #[arg(long)]
        from: Option<String>,
        #[command(flatten)]
        options: Box<Cli>,
    },
    /// 生成设置页访问链接（10 分钟内有效，可重复打开；保存并重启后失效）
    SettingsLink {
        /// 运行单元名；--global 时不填
        name: Option<String>,
        /// 生成全局设置页链接（不绑定运行单元）
        #[arg(long)]
        global: bool,
    },
    /// 列出本机正在运行的 mirador 实例
    Instances {
        /// 以 JSON 输出完整字段（路径不截断，含设置页状态），便于脚本解析
        #[arg(long)]
        json: bool,
    },
    /// 内部：按需运行的设置页服务进程
    #[command(hide = true, name = "__settings-serve")]
    SettingsServe {
        code: String,
        #[arg(long)]
        ready_file: PathBuf,
    },
    /// 内部：按需运行的全局设置页服务进程
    #[command(hide = true, name = "__settings-serve-global")]
    SettingsServeGlobal {
        #[arg(long)]
        ready_file: PathBuf,
    },
}

impl Cli {
    /// Resolve and validate `--root` (or the current directory).
    pub fn resolve_root(&self) -> Result<PathBuf> {
        let raw = match &self.root {
            Some(path) => path.clone(),
            None => std::env::current_dir().context("无法获取当前目录")?,
        };
        let root = std::fs::canonicalize(&raw)
            .with_context(|| format!("无法解析根目录: {}", raw.display()))?;
        if !root.is_dir() {
            bail!("根目录不是目录: {}", root.display());
        }
        Ok(root)
    }

    /// Parse `--max-preview` into bytes. Supports bare bytes, K, M, G (case-insensitive).
    pub fn max_preview_bytes(&self) -> Result<u64> {
        parse_size_for(&self.max_preview, "--max-preview")
    }

    /// Parse `--export-max-bytes` into bytes. Supports bare bytes, K, M, G; 0 = unlimited.
    pub fn export_max_bytes_value(&self) -> Result<u64> {
        parse_size_for(&self.export_max_bytes, "--export-max-bytes")
    }

    /// Parse and validate the resource limits (#207). Unlike `--max-preview`
    /// and `--export-max-*`, zero is rejected instead of meaning unlimited.
    pub fn limits(&self) -> Result<Limits> {
        let limits = Limits {
            archive: ArchiveLimits {
                max_bytes: parse_size_for(&self.archive_max_bytes, "--archive-max-bytes")?,
                max_extracted_bytes: parse_size_for(
                    &self.archive_max_extracted_bytes,
                    "--archive-max-extracted-bytes",
                )?,
                max_entries: self.archive_max_entries,
                max_entry_bytes: parse_size_for(
                    &self.archive_max_entry_bytes,
                    "--archive-max-entry-bytes",
                )?,
                cache_bytes: parse_size_for(&self.archive_cache_bytes, "--archive-cache-bytes")?,
            },
            search: SearchLimits {
                scan_files: self.search_scan_files,
                scan_time_ms: self.search_scan_time_ms,
                max_groups: self.search_max_groups,
                max_hits: self.search_max_hits,
                hits_per_file: self.search_hits_per_file,
            },
            folder_zip: FolderZipLimits {
                max_bytes: parse_size_for(&self.folder_zip_max_bytes, "--folder-zip-max-bytes")?,
            },
            format: FormatLimits {
                max_output_bytes: parse_size_for(
                    &self.format_max_output_bytes,
                    "--format-max-output-bytes",
                )?,
                max_concurrency: self.format_max_concurrency,
            },
        };
        limits.validate().map_err(anyhow::Error::msg)?;
        Ok(limits)
    }

    /// TLS needs both certificate and private key; one without the other is an error.
    pub fn tls_files(&self) -> Result<Option<(&Path, &Path)>> {
        match (&self.tls_cert, &self.tls_key) {
            (None, None) => Ok(None),
            (Some(cert), Some(key)) => Ok(Some((cert.as_path(), key.as_path()))),
            _ => bail!(
                "TLS 启动信息不完整：必须同时指定 --tls-cert 和 --tls-key，只提供其中一个无法启动"
            ),
        }
    }
}

#[cfg(test)]
fn parse_size(raw: &str) -> Result<u64> {
    parse_size_for(raw, "--max-preview")
}

pub fn parse_size_for(raw: &str, flag: &str) -> Result<u64> {
    let text = raw.trim();
    if text.is_empty() {
        bail!("{flag} 不能为空");
    }
    if text == "0" {
        return Ok(0);
    }
    let (number, multiplier) = match text.chars().last().map(|c| c.to_ascii_uppercase()) {
        Some('K') => (&text[..text.len() - 1], 1024u64),
        Some('M') => (&text[..text.len() - 1], 1024u64 * 1024),
        Some('G') => (&text[..text.len() - 1], 1024u64 * 1024 * 1024),
        _ => (text, 1),
    };
    let value: u64 = number
        .trim()
        .parse()
        .with_context(|| format!("无效的 {flag}: {raw}"))?;
    value
        .checked_mul(multiplier)
        .with_context(|| format!("{flag} 溢出: {raw}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_sizes() {
        assert_eq!(parse_size("0").unwrap(), 0);
        assert_eq!(parse_size("123").unwrap(), 123);
        assert_eq!(parse_size("512K").unwrap(), 512 * 1024);
        assert_eq!(parse_size("20M").unwrap(), 20 * 1024 * 1024);
        assert_eq!(parse_size("2G").unwrap(), 2 * 1024 * 1024 * 1024);
        assert_eq!(parse_size(" 20m ").unwrap(), 20 * 1024 * 1024);
        let cli = Cli::try_parse_from(["mirador", "--export-max-bytes", "8M"]).unwrap();
        assert_eq!(cli.export_max_bytes_value().unwrap(), 8 * 1024 * 1024);
        assert_eq!(cli.export_max_pages, 200);
        assert_eq!(cli.export_max_depth, 16);
        assert_eq!(cli.archive_max_depth, DEFAULT_ARCHIVE_MAX_DEPTH);
        assert_eq!(cli.archive_max_depth, 2);
        assert!(
            Cli::try_parse_from(["mirador", "--export-max-bytes", "bad"])
                .unwrap()
                .export_max_bytes_value()
                .is_err()
        );
    }

    #[test]
    fn rejects_bad_sizes() {
        for raw in ["", "abc", "20X", "-1", "1.5M"] {
            assert!(parse_size(raw).is_err(), "{raw:?} should be rejected");
        }
    }

    #[test]
    fn tls_requires_cert_and_key_together() {
        let both =
            Cli::try_parse_from(["mirador", "--tls-cert", "cert.pem", "--tls-key", "key.pem"])
                .unwrap();
        let (cert, key) = both.tls_files().unwrap().unwrap();
        assert_eq!(cert, Path::new("cert.pem"));
        assert_eq!(key, Path::new("key.pem"));
        for args in [
            vec!["mirador", "--tls-cert", "cert.pem"],
            vec!["mirador", "--tls-key", "key.pem"],
        ] {
            let cli = Cli::try_parse_from(args).unwrap();
            let err = cli.tls_files().unwrap_err().to_string();
            assert!(
                err.contains("--tls-cert") && err.contains("--tls-key"),
                "{err}"
            );
        }
    }

    #[test]
    fn trust_flags_conflict() {
        assert!(Cli::try_parse_from(["mirador", "--trust", "--untrusted"]).is_err());
    }

    #[test]
    fn archive_max_depth_is_range_checked() {
        for depth in 1..=5 {
            let cli = Cli::try_parse_from(["mirador", "--archive-max-depth", &depth.to_string()])
                .unwrap();
            assert_eq!(cli.archive_max_depth, depth);
        }
        for bad in ["0", "6", "abc", "-1", "1.5"] {
            assert!(
                Cli::try_parse_from(["mirador", "--archive-max-depth", bad]).is_err(),
                "{bad:?} should be rejected"
            );
        }
    }

    #[test]
    fn security_level_is_range_checked() {
        assert!(Cli::try_parse_from(["mirador", "--security-level", "3"]).is_ok());
        assert!(Cli::try_parse_from(["mirador", "--security-level", "4"]).is_err());
    }

    #[test]
    fn defaults_are_stable() {
        let cli = Cli::try_parse_from(["mirador"]).unwrap();
        assert_eq!(cli.host, "127.0.0.1");
        assert_eq!(cli.port, 8000);
        assert_eq!(cli.max_preview, "20M");
        assert_eq!(cli.export_max_bytes, "50M");
        assert_eq!(cli.export_max_pages, 200);
        assert_eq!(cli.export_max_depth, 16);
        assert_eq!(cli.archive_max_bytes, "200M");
        assert_eq!(cli.archive_max_extracted_bytes, "1G");
        assert_eq!(cli.archive_max_entries, 20000);
        assert_eq!(cli.archive_max_entry_bytes, "100M");
        assert_eq!(cli.archive_cache_bytes, "4G");
        assert_eq!(cli.search_scan_files, 2000);
        assert_eq!(cli.search_scan_time_ms, 1200);
        assert_eq!(cli.search_max_groups, 40);
        assert_eq!(cli.search_max_hits, 200);
        assert_eq!(cli.search_hits_per_file, 5);
        assert_eq!(cli.folder_zip_max_bytes, "256M");
        assert_eq!(cli.format_max_output_bytes, "32M");
        assert_eq!(cli.format_max_concurrency, 2);
        let limits = cli.limits().unwrap();
        assert_eq!(limits, crate::limits::Limits::default());
        assert_eq!(cli.archive_max_depth, 2);
        assert!(cli.root.is_none());
        assert!(!cli.safe);
        assert!(!cli.no_search);
        assert!(!cli.trust);
        assert!(!cli.untrusted);
        assert!(cli.security_level.is_none());
        assert!(cli.tls_cert.is_none());
        assert!(cli.tls_key.is_none());
        assert!(cli.html_port.is_none());
        assert!(!cli.verbose);
        let link = RootCli::try_parse_from(["mirador", "settings-link", "abcd2345"]).unwrap();
        assert_eq!(
            link.command,
            Some(Commands::SettingsLink {
                name: Some("abcd2345".to_string()),
                global: false,
            })
        );
        let instances = RootCli::try_parse_from(["mirador", "instances"]).unwrap();
        assert_eq!(instances.command, Some(Commands::Instances { json: false }));
        let instances_json = RootCli::try_parse_from(["mirador", "instances", "--json"]).unwrap();
        assert_eq!(
            instances_json.command,
            Some(Commands::Instances { json: true })
        );
    }

    #[test]
    fn resource_limit_flags_parse_and_validate() {
        let cli = Cli::try_parse_from([
            "mirador",
            "--archive-max-bytes",
            "150M",
            "--archive-max-extracted-bytes",
            "2G",
            "--archive-max-entries",
            "1234",
            "--archive-max-entry-bytes",
            "50M",
            "--archive-cache-bytes",
            "3G",
            "--search-scan-files",
            "1800",
            "--search-scan-time-ms",
            "900",
            "--search-max-groups",
            "25",
            "--search-max-hits",
            "150",
            "--search-hits-per-file",
            "4",
            "--folder-zip-max-bytes",
            "128M",
            "--format-max-output-bytes",
            "16M",
            "--format-max-concurrency",
            "3",
        ])
        .unwrap();
        let limits = cli.limits().unwrap();
        assert_eq!(limits.archive.max_bytes, 150 * 1024 * 1024);
        assert_eq!(limits.archive.max_extracted_bytes, 2 * 1024 * 1024 * 1024);
        assert_eq!(limits.archive.max_entries, 1234);
        assert_eq!(limits.archive.max_entry_bytes, 50 * 1024 * 1024);
        assert_eq!(limits.archive.cache_bytes, 3 * 1024 * 1024 * 1024);
        assert_eq!(limits.search.scan_files, 1800);
        assert_eq!(limits.search.scan_time_ms, 900);
        assert_eq!(limits.search.max_groups, 25);
        assert_eq!(limits.search.max_hits, 150);
        assert_eq!(limits.search.hits_per_file, 4);
        assert_eq!(limits.folder_zip.max_bytes, 128 * 1024 * 1024);
        assert_eq!(limits.format.max_output_bytes, 16 * 1024 * 1024);
        assert_eq!(limits.format.max_concurrency, 3);
    }

    #[test]
    fn resource_limits_reject_zero_and_out_of_range_values() {
        for (args, expected) in [
            (vec!["--archive-max-bytes", "0"], "压缩包最大体积"),
            (
                vec!["--archive-max-extracted-bytes", "0"],
                "压缩包解压后总量",
            ),
            (vec!["--archive-max-entries", "0"], "压缩包最多条目数"),
            (vec!["--archive-max-entry-bytes", "0"], "压缩包单条目大小"),
            (vec!["--archive-cache-bytes", "0"], "压缩包解压缓存"),
            (vec!["--search-scan-files", "0"], "搜索单批最多扫描文件数"),
            (vec!["--search-scan-time-ms", "0"], "搜索单批扫描时间上限"),
            (vec!["--search-max-groups", "0"], "搜索结果最多组数"),
            (vec!["--search-max-hits", "0"], "搜索结果最多条数"),
            (vec!["--search-hits-per-file", "0"], "搜索单文件最多条数"),
            (vec!["--folder-zip-max-bytes", "0"], "文件夹打包临时 zip"),
            (vec!["--format-max-output-bytes", "0"], "格式化输出"),
            (vec!["--format-max-concurrency", "0"], "格式化并发数"),
            (vec!["--format-max-concurrency", "17"], "格式化并发数"),
            (
                vec!["--search-scan-files", "10000001"],
                "搜索单批最多扫描文件数",
            ),
            (vec!["--archive-max-bytes", "bad"], "archive-max-bytes"),
        ] {
            let mut argv = vec!["mirador"];
            argv.extend(args.iter().copied());
            let cli = Cli::try_parse_from(argv).unwrap();
            let error = cli.limits().expect_err("invalid limits must be rejected");
            assert!(error.to_string().contains(expected), "{args:?}: {error}");
        }
    }

    #[test]
    fn run_subcommand_accepts_server_options_and_from() {
        let cli = RootCli::try_parse_from([
            "mirador",
            "run",
            "docs",
            "--from",
            "base",
            "--port",
            "9123",
            "--root",
            "/tmp/docs",
            "--trust",
        ])
        .unwrap();
        let Some(Commands::Run {
            name,
            from,
            options,
        }) = cli.command
        else {
            panic!("expected run command")
        };
        assert_eq!(name, "docs");
        assert_eq!(from.as_deref(), Some("base"));
        assert_eq!(options.port, 9123);
        assert_eq!(options.root, Some(PathBuf::from("/tmp/docs")));
        assert!(options.trust);
    }

    #[test]
    fn subcommands_only_accept_their_own_options() {
        use clap::CommandFactory;

        assert!(RootCli::try_parse_from(["mirador", "instances", "--json"]).is_ok());
        assert!(RootCli::try_parse_from(["mirador", "instances", "--port", "9123"]).is_err());
        assert!(RootCli::try_parse_from(["mirador", "instances", "--root", "/tmp"]).is_err());
        assert!(
            RootCli::try_parse_from(["mirador", "settings-link", "docs", "--port", "9123"])
                .is_err()
        );
        assert!(
            RootCli::try_parse_from(["mirador", "settings-link", "--global", "--json"]).is_err()
        );

        let mut command = RootCli::command();
        let instances = command
            .find_subcommand_mut("instances")
            .unwrap()
            .render_long_help()
            .to_string();
        assert!(instances.contains("--json"));
        assert!(!instances.contains("--port"));
        let settings_link = command
            .find_subcommand_mut("settings-link")
            .unwrap()
            .render_long_help()
            .to_string();
        assert!(settings_link.contains("--global"));
        assert!(!settings_link.contains("--port"));
        let run = command
            .find_subcommand_mut("run")
            .unwrap()
            .render_long_help()
            .to_string();
        assert!(run.contains("--port"));
    }
}

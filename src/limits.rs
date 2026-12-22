//! User-tunable resource and behavior limits (#207).
//!
//! Every limit here can be set from the command line, persisted in a profile's
//! `settings.toml`, or edited from the settings page. Defaults match the
//! historical hard-coded constants exactly. Unlike `--max-preview` and
//! `--export-max-*`, none of these limits accept `0` as "unlimited": a zero
//! value would either disable a safety bound or make the feature unusable, so
//! validation rejects it explicitly instead of silently broadening the limit.

/// Archive container size limit (bytes).
pub const DEFAULT_ARCHIVE_MAX_BYTES: u64 = 200 * 1024 * 1024;
/// Total extracted bytes per archive.
pub const DEFAULT_ARCHIVE_MAX_EXTRACTED_BYTES: u64 = 1024 * 1024 * 1024;
/// Maximum number of entries in one archive.
pub const DEFAULT_ARCHIVE_MAX_ENTRIES: usize = 20_000;
/// Maximum size of a single extracted entry (bytes).
pub const DEFAULT_ARCHIVE_MAX_ENTRY_BYTES: u64 = 100 * 1024 * 1024;
/// Total extracted cache budget across archives (bytes).
pub const DEFAULT_ARCHIVE_CACHE_BYTES: u64 = 4 * 1024 * 1024 * 1024;
/// Search batch file-scan cap.
pub const DEFAULT_SEARCH_SCAN_FILES: usize = 2000;
/// Search batch wall-clock cap (milliseconds).
pub const DEFAULT_SEARCH_SCAN_TIME_MS: u64 = 1200;
/// Maximum result groups returned by one search batch.
pub const DEFAULT_SEARCH_MAX_GROUPS: usize = 40;
/// Maximum result rows returned by one search batch.
pub const DEFAULT_SEARCH_MAX_HITS: usize = 200;
/// Maximum content hits recorded for one file.
pub const DEFAULT_SEARCH_HITS_PER_FILE: usize = 5;
/// Temp zip size cap for folder download (per token and total).
pub const DEFAULT_FOLDER_ZIP_MAX_BYTES: u64 = 256 * 1024 * 1024;
/// Formatter executable upload cap in the settings page.
pub const DEFAULT_FORMAT_MAX_UPLOAD_BYTES: u64 = 256 * 1024 * 1024;
/// System formatter stdout cap.
pub const DEFAULT_FORMAT_MAX_OUTPUT_BYTES: u64 = 32 * 1024 * 1024;
/// System formatter concurrent process cap.
pub const DEFAULT_FORMAT_MAX_CONCURRENCY: usize = 2;

/// Hard upper bounds kept so a typo cannot effectively disable a safety cap.
pub const MAX_SEARCH_SCAN_FILES: usize = 10_000_000;
pub const MAX_SEARCH_SCAN_TIME_MS: u64 = 3_600_000;
pub const MAX_SEARCH_MAX_GROUPS: usize = 10_000;
pub const MAX_SEARCH_MAX_HITS: usize = 100_000;
pub const MAX_SEARCH_HITS_PER_FILE: usize = 10_000;
pub const MAX_FORMAT_CONCURRENCY: usize = 16;

/// Text defaults persisted into `settings.toml` and shown by the settings page.
pub const TEXT_ARCHIVE_MAX_BYTES: &str = "200M";
pub const TEXT_ARCHIVE_MAX_EXTRACTED_BYTES: &str = "1G";
pub const TEXT_ARCHIVE_MAX_ENTRY_BYTES: &str = "100M";
pub const TEXT_ARCHIVE_CACHE_BYTES: &str = "4G";
pub const TEXT_FOLDER_ZIP_MAX_BYTES: &str = "256M";
pub const TEXT_FORMAT_MAX_UPLOAD_BYTES: &str = "256M";
pub const TEXT_FORMAT_MAX_OUTPUT_BYTES: &str = "32M";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ArchiveLimits {
    pub max_bytes: u64,
    pub max_extracted_bytes: u64,
    pub max_entries: usize,
    pub max_entry_bytes: u64,
    pub cache_bytes: u64,
}

impl Default for ArchiveLimits {
    fn default() -> Self {
        Self {
            max_bytes: DEFAULT_ARCHIVE_MAX_BYTES,
            max_extracted_bytes: DEFAULT_ARCHIVE_MAX_EXTRACTED_BYTES,
            max_entries: DEFAULT_ARCHIVE_MAX_ENTRIES,
            max_entry_bytes: DEFAULT_ARCHIVE_MAX_ENTRY_BYTES,
            cache_bytes: DEFAULT_ARCHIVE_CACHE_BYTES,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SearchLimits {
    pub scan_files: usize,
    pub scan_time_ms: u64,
    pub max_groups: usize,
    pub max_hits: usize,
    pub hits_per_file: usize,
}

impl Default for SearchLimits {
    fn default() -> Self {
        Self {
            scan_files: DEFAULT_SEARCH_SCAN_FILES,
            scan_time_ms: DEFAULT_SEARCH_SCAN_TIME_MS,
            max_groups: DEFAULT_SEARCH_MAX_GROUPS,
            max_hits: DEFAULT_SEARCH_MAX_HITS,
            hits_per_file: DEFAULT_SEARCH_HITS_PER_FILE,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FolderZipLimits {
    pub max_bytes: u64,
}

impl Default for FolderZipLimits {
    fn default() -> Self {
        Self {
            max_bytes: DEFAULT_FOLDER_ZIP_MAX_BYTES,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FormatLimits {
    pub max_upload_bytes: u64,
    pub max_output_bytes: u64,
    pub max_concurrency: usize,
}

impl Default for FormatLimits {
    fn default() -> Self {
        Self {
            max_upload_bytes: DEFAULT_FORMAT_MAX_UPLOAD_BYTES,
            max_output_bytes: DEFAULT_FORMAT_MAX_OUTPUT_BYTES,
            max_concurrency: DEFAULT_FORMAT_MAX_CONCURRENCY,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Limits {
    pub archive: ArchiveLimits,
    pub search: SearchLimits,
    pub folder_zip: FolderZipLimits,
    pub format: FormatLimits,
}

impl Limits {
    /// Validate the effective limits. All values must be positive; `0` never
    /// means unlimited here. Search and format caps also have hard upper
    /// bounds so a malformed profile cannot turn a batch or process guard off.
    pub fn validate(&self) -> Result<(), String> {
        let archive = &self.archive;
        if archive.max_bytes == 0 {
            return Err("压缩包最大体积上限必须大于 0（0 不表示不限制）".to_string());
        }
        if archive.max_extracted_bytes == 0 {
            return Err("压缩包解压后总量上限必须大于 0（0 不表示不限制）".to_string());
        }
        if archive.max_entries == 0 {
            return Err("压缩包最多条目数必须大于 0（0 不表示不限制）".to_string());
        }
        if archive.max_entry_bytes == 0 {
            return Err("压缩包单条目大小上限必须大于 0（0 不表示不限制）".to_string());
        }
        if archive.cache_bytes == 0 {
            return Err("压缩包解压缓存上限必须大于 0（0 不表示不限制）".to_string());
        }
        let search = &self.search;
        check_range(
            search.scan_files,
            1,
            MAX_SEARCH_SCAN_FILES,
            "搜索单批最多扫描文件数",
        )?;
        check_range(
            search.scan_time_ms,
            1,
            MAX_SEARCH_SCAN_TIME_MS,
            "搜索单批扫描时间上限",
        )?;
        check_range(
            search.max_groups,
            1,
            MAX_SEARCH_MAX_GROUPS,
            "搜索结果最多组数",
        )?;
        check_range(search.max_hits, 1, MAX_SEARCH_MAX_HITS, "搜索结果最多条数")?;
        check_range(
            search.hits_per_file,
            1,
            MAX_SEARCH_HITS_PER_FILE,
            "搜索单文件最多条数",
        )?;
        if self.folder_zip.max_bytes == 0 {
            return Err("文件夹打包临时 zip 上限必须大于 0（0 不表示不限制）".to_string());
        }
        let format = &self.format;
        if format.max_upload_bytes == 0 {
            return Err("格式化器上传上限必须大于 0（0 不表示不限制）".to_string());
        }
        if format.max_output_bytes == 0 {
            return Err("格式化输出上限必须大于 0（0 不表示不限制）".to_string());
        }
        check_range(
            format.max_concurrency,
            1,
            MAX_FORMAT_CONCURRENCY,
            "格式化并发数",
        )?;
        Ok(())
    }
}

fn check_range<T: PartialOrd + std::fmt::Display>(
    value: T,
    min: T,
    max: T,
    label: &str,
) -> Result<(), String> {
    if value < min {
        return Err(format!("{label}必须大于 0（0 不表示不限制）"));
    }
    if value > max {
        return Err(format!("{label}不能超过 {max}"));
    }
    Ok(())
}

/// Human-readable byte label used in limit error messages and the settings
/// page. Keeps the historical `format_size` output for KB and above.
pub fn size_label(bytes: u64) -> String {
    if bytes < 1024 {
        return format!("{bytes} 字节");
    }
    const KIB: u64 = 1024;
    const UNITS: [&str; 5] = ["KB", "MB", "GB", "TB", "PB"];
    let mut value = bytes as f64 / KIB as f64;
    let mut unit = 0usize;
    while value >= 1024.0 && unit + 1 < UNITS.len() {
        value /= 1024.0;
        unit += 1;
    }
    let mut rounded = (value * 10.0).round() / 10.0;
    if rounded >= 1024.0 && unit + 1 < UNITS.len() {
        rounded /= 1024.0;
        unit += 1;
        rounded = (rounded * 10.0).round() / 10.0;
    }
    if rounded.fract() == 0.0 {
        format!("{} {}", rounded as u64, UNITS[unit])
    } else {
        format!("{rounded:.1} {}", UNITS[unit])
    }
}

// Serde defaults for `EffectiveSettings`: runtime records written before the
// limits existed still load with the historical defaults instead of failing.
macro_rules! text_default {
    ($name:ident, $value:expr) => {
        pub fn $name() -> String {
            $value.to_string()
        }
    };
}

text_default!(text_archive_max_bytes, TEXT_ARCHIVE_MAX_BYTES);
text_default!(
    text_archive_max_extracted_bytes,
    TEXT_ARCHIVE_MAX_EXTRACTED_BYTES
);
text_default!(text_archive_max_entry_bytes, TEXT_ARCHIVE_MAX_ENTRY_BYTES);
text_default!(text_archive_cache_bytes, TEXT_ARCHIVE_CACHE_BYTES);
text_default!(text_folder_zip_max_bytes, TEXT_FOLDER_ZIP_MAX_BYTES);
text_default!(text_format_max_upload_bytes, TEXT_FORMAT_MAX_UPLOAD_BYTES);
text_default!(text_format_max_output_bytes, TEXT_FORMAT_MAX_OUTPUT_BYTES);
pub fn default_archive_max_entries() -> usize {
    DEFAULT_ARCHIVE_MAX_ENTRIES
}
pub fn default_search_scan_files() -> usize {
    DEFAULT_SEARCH_SCAN_FILES
}
pub fn default_search_scan_time_ms() -> u64 {
    DEFAULT_SEARCH_SCAN_TIME_MS
}
pub fn default_search_max_groups() -> usize {
    DEFAULT_SEARCH_MAX_GROUPS
}
pub fn default_search_max_hits() -> usize {
    DEFAULT_SEARCH_MAX_HITS
}
pub fn default_search_hits_per_file() -> usize {
    DEFAULT_SEARCH_HITS_PER_FILE
}
pub fn default_format_max_concurrency() -> usize {
    DEFAULT_FORMAT_MAX_CONCURRENCY
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_match_the_previous_hard_coded_limits() {
        let limits = Limits::default();
        assert_eq!(limits.archive.max_bytes, 200 * 1024 * 1024);
        assert_eq!(limits.archive.max_extracted_bytes, 1024 * 1024 * 1024);
        assert_eq!(limits.archive.max_entries, 20_000);
        assert_eq!(limits.archive.max_entry_bytes, 100 * 1024 * 1024);
        assert_eq!(limits.archive.cache_bytes, 4 * 1024 * 1024 * 1024);
        assert_eq!(limits.search.scan_files, 2000);
        assert_eq!(limits.search.scan_time_ms, 1200);
        assert_eq!(limits.search.max_groups, 40);
        assert_eq!(limits.search.max_hits, 200);
        assert_eq!(limits.search.hits_per_file, 5);
        assert_eq!(limits.folder_zip.max_bytes, 256 * 1024 * 1024);
        assert_eq!(limits.format.max_upload_bytes, 256 * 1024 * 1024);
        assert_eq!(limits.format.max_output_bytes, 32 * 1024 * 1024);
        assert_eq!(limits.format.max_concurrency, 2);
        assert!(limits.validate().is_ok());
        assert_eq!(size_label(200 * 1024 * 1024), "200 MB");
        assert_eq!(size_label(1024 * 1024 * 1024), "1 GB");
        assert_eq!(size_label(100 * 1024 * 1024), "100 MB");
        assert_eq!(size_label(100), "100 字节");
    }

    #[test]
    fn zero_never_means_unlimited_and_bounds_are_enforced() {
        let cases: [(&str, Limits); 12] = [
            (
                "压缩包最大体积",
                Limits {
                    archive: ArchiveLimits {
                        max_bytes: 0,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ),
            (
                "压缩包解压后总量",
                Limits {
                    archive: ArchiveLimits {
                        max_extracted_bytes: 0,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ),
            (
                "压缩包最多条目数",
                Limits {
                    archive: ArchiveLimits {
                        max_entries: 0,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ),
            (
                "压缩包单条目大小",
                Limits {
                    archive: ArchiveLimits {
                        max_entry_bytes: 0,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ),
            (
                "压缩包解压缓存",
                Limits {
                    archive: ArchiveLimits {
                        cache_bytes: 0,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ),
            (
                "搜索单批最多扫描文件数",
                Limits {
                    search: SearchLimits {
                        scan_files: 0,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ),
            (
                "搜索单批扫描时间上限",
                Limits {
                    search: SearchLimits {
                        scan_time_ms: 0,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ),
            (
                "搜索结果最多组数",
                Limits {
                    search: SearchLimits {
                        max_groups: 0,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ),
            (
                "搜索结果最多条数",
                Limits {
                    search: SearchLimits {
                        max_hits: 0,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ),
            (
                "搜索单文件最多条数",
                Limits {
                    search: SearchLimits {
                        hits_per_file: 0,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ),
            (
                "文件夹打包临时 zip",
                Limits {
                    folder_zip: FolderZipLimits { max_bytes: 0 },
                    ..Default::default()
                },
            ),
            (
                "格式化器上传",
                Limits {
                    format: FormatLimits {
                        max_upload_bytes: 0,
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ),
        ];
        for (label, limits) in cases {
            let error = limits.validate().expect_err(label);
            assert!(error.contains("必须大于 0"), "{label}: {error}");
            assert!(error.contains("0 不表示不限制"), "{label}: {error}");
        }
        let output = Limits {
            format: FormatLimits {
                max_output_bytes: 0,
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(output.validate().unwrap_err().contains("格式化输出上限"));
        let concurrency = Limits {
            format: FormatLimits {
                max_concurrency: 17,
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(
            concurrency
                .validate()
                .unwrap_err()
                .contains("格式化并发数不能超过 16")
        );
        let concurrency_zero = Limits {
            format: FormatLimits {
                max_concurrency: 0,
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(concurrency_zero.validate().is_err());
        let scan = Limits {
            search: SearchLimits {
                scan_files: MAX_SEARCH_SCAN_FILES + 1,
                ..Default::default()
            },
            ..Default::default()
        };
        assert!(scan.validate().unwrap_err().contains("不能超过"));
    }
}

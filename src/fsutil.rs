//! Shared filesystem primitives for persisted configuration: private writes,
//! atomic replace and advisory file locks.
//!
//! Only the low-level operations live here. Transaction ordering (the TLS
//! two-file staging, the settings write-lock order and the plugins
//! prepare/commit handshake) stays with the callers that own those semantics.

use std::fs::{File, OpenOptions, TryLockError};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Permission policy for newly created files. On Unix `Private` uses 0600,
/// which (like `OpenOptions::mode`) only applies on creation and never
/// changes an existing file's permissions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WriteMode {
    /// 0600 for newly created files on Unix; default permissions elsewhere.
    Private,
    /// Default permissions, equivalent to [`std::fs::write`].
    Default,
}

/// Fallback used when the atomic `rename` fails (for example a Windows
/// sharing violation or a cross-volume target). The existing callers differ
/// intentionally, so both behaviors are kept as separate variants:
///
/// - `Memory` rewrites the target from the bytes still in memory
///   (`instance`, `settings_link`);
/// - `ReadTempOrEmpty` reads the temp file back and rewrites the target, with
///   an unreadable temp falling back to an empty file, preserving the existing
///   `read_to_string(...).unwrap_or_default()` behavior (`settings`, `trust`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AtomicFallback {
    Memory,
    ReadTempOrEmpty,
}

/// Which step of an atomic write failed. [`Display`](std::fmt::Display) keeps
/// the existing short "无法写入/无法读取 <路径>" wording so `anyhow` callers
/// see the same top-level message and source chain as before;
/// [`WriteError::to_message`] adds the cause for callers that return `String`.
#[derive(Debug)]
pub enum WriteError {
    /// Writing the temp file failed.
    Temp { path: PathBuf, source: io::Error },
    /// Reading the temp file back during the plugin commit fallback failed.
    ReadTemp { path: PathBuf, source: io::Error },
    /// Writing the target file (including the fallback) failed.
    Target { path: PathBuf, source: io::Error },
}

impl WriteError {
    /// Single-line Chinese message `无法读取/写入 <路径>：<原因>` for callers
    /// that surface errors as `String` (plugins).
    pub fn to_message(&self) -> String {
        match self {
            Self::Temp { path, source } | Self::Target { path, source } => {
                format!("无法写入 {}：{source}", path.display())
            }
            Self::ReadTemp { path, source } => format!("无法读取 {}：{source}", path.display()),
        }
    }
}

impl std::fmt::Display for WriteError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Temp { path, .. } | Self::Target { path, .. } => {
                write!(f, "无法写入 {}", path.display())
            }
            Self::ReadTemp { path, .. } => write!(f, "无法读取 {}", path.display()),
        }
    }
}

impl std::error::Error for WriteError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Temp { source, .. }
            | Self::ReadTemp { source, .. }
            | Self::Target { source, .. } => Some(source),
        }
    }
}

/// The temp path convention shared by every config write: the extension is
/// replaced with `toml.tmp` (`settings.toml` → `settings.toml.tmp`).
pub fn atomic_temp_path(path: &Path) -> PathBuf {
    path.with_extension("toml.tmp")
}

/// Write `bytes` to `path` (create or truncate), without any rename.
pub fn write_file(path: &Path, bytes: &[u8], mode: WriteMode) -> io::Result<()> {
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    #[cfg(unix)]
    {
        if mode == WriteMode::Private {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
    }
    #[cfg(not(unix))]
    let _ = mode;
    let mut file = options.open(path)?;
    file.write_all(bytes)
}

/// Owner-only (0600) write on Unix; equivalent to `std::fs::write` elsewhere.
pub fn write_private(path: &Path, bytes: &[u8]) -> io::Result<()> {
    write_file(path, bytes, WriteMode::Private)
}

/// Write the temp file and rename it over `path`; when the rename fails, fall
/// back according to `fallback`. On success the temp file is removed.
pub fn write_atomic(
    path: &Path,
    bytes: &[u8],
    mode: WriteMode,
    fallback: AtomicFallback,
) -> Result<(), WriteError> {
    write_atomic_with(path, bytes, mode, fallback, |temp, target| {
        std::fs::rename(temp, target)
    })
}

fn write_atomic_with(
    path: &Path,
    bytes: &[u8],
    mode: WriteMode,
    fallback: AtomicFallback,
    rename: impl FnOnce(&Path, &Path) -> io::Result<()>,
) -> Result<(), WriteError> {
    let temp = atomic_temp_path(path);
    write_file(&temp, bytes, mode).map_err(|source| WriteError::Temp {
        path: temp.clone(),
        source,
    })?;
    let result = if rename(&temp, path).is_ok() {
        Ok(())
    } else {
        match fallback {
            AtomicFallback::Memory => write_target(path, bytes, mode),
            AtomicFallback::ReadTempOrEmpty => {
                let contents = std::fs::read_to_string(&temp).unwrap_or_default();
                write_target(path, contents.as_bytes(), mode)
            }
        }
    };
    if result.is_ok() {
        let _ = std::fs::remove_file(&temp);
    }
    result
}

/// Publish an already-written temp file (used by the plugins
/// prepare/commit flow that stages the temp file under its config lock).
/// If the rename fails, the temp file is read back and rewritten to `path`;
/// a read failure is an error rather than an empty file.
pub fn publish_temp_file(temp: &Path, path: &Path) -> Result<(), WriteError> {
    publish_temp_with(temp, path, |temp, target| std::fs::rename(temp, target))
}

fn publish_temp_with(
    temp: &Path,
    path: &Path,
    rename: impl FnOnce(&Path, &Path) -> io::Result<()>,
) -> Result<(), WriteError> {
    if rename(temp, path).is_ok() {
        return Ok(());
    }
    let contents = std::fs::read_to_string(temp).map_err(|source| WriteError::ReadTemp {
        path: temp.to_path_buf(),
        source,
    })?;
    write_target(path, contents.as_bytes(), WriteMode::Default)?;
    let _ = std::fs::remove_file(temp);
    Ok(())
}

fn write_target(path: &Path, bytes: &[u8], mode: WriteMode) -> Result<(), WriteError> {
    write_file(path, bytes, mode).map_err(|source| WriteError::Target {
        path: path.to_path_buf(),
        source,
    })
}

/// How [`acquire_lock`] waits for a lock file.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LockMode {
    /// Block until the lock is granted (`trust` / `plugins` config locks).
    Blocking,
    /// Try once; a held lock returns [`io::ErrorKind::WouldBlock`]
    /// (instance lock / settings process lock).
    Immediate,
    /// Retry 400 times every 5ms, then return [`io::ErrorKind::WouldBlock`]
    /// (settings write lock / settings-link lock / profile-create lock).
    Retry,
}

/// Existing retry budget: 400 attempts, 5ms apart.
pub const LOCK_RETRIES: usize = 400;
/// Existing retry interval.
pub const LOCK_RETRY_DELAY: Duration = Duration::from_millis(5);

/// Open (creating when missing) a lock file without locking it.
pub fn open_lock(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(path)
}

/// Lock an already-open lock file with the requested waiting semantics.
///
/// `Immediate` and `Retry` report a held lock as
/// [`io::ErrorKind::WouldBlock`]; `Blocking` waits. Other I/O errors pass
/// through unchanged.
pub fn acquire_lock(file: &File, mode: LockMode) -> io::Result<()> {
    match mode {
        LockMode::Blocking => file.lock(),
        LockMode::Immediate => file.try_lock().map_err(try_lock_error),
        LockMode::Retry => retry_lock(file, LOCK_RETRIES, LOCK_RETRY_DELAY),
    }
}

/// Retry `try_lock` up to `attempts` times, sleeping `delay` between tries.
/// Exhausting the budget returns [`io::ErrorKind::WouldBlock`].
pub fn retry_lock(file: &File, attempts: usize, delay: Duration) -> io::Result<()> {
    for _ in 0..attempts {
        match file.try_lock() {
            Ok(()) => return Ok(()),
            Err(TryLockError::WouldBlock) => std::thread::sleep(delay),
            Err(TryLockError::Error(error)) => return Err(error),
        }
    }
    Err(io::Error::new(io::ErrorKind::WouldBlock, "等待文件锁超时"))
}

fn try_lock_error(error: TryLockError) -> io::Error {
    match error {
        TryLockError::WouldBlock => io::Error::new(io::ErrorKind::WouldBlock, "文件锁已被占用"),
        TryLockError::Error(error) => error,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn failing_rename(_temp: &Path, _target: &Path) -> io::Result<()> {
        Err(io::Error::other("simulated rename failure"))
    }

    #[test]
    fn write_private_creates_owner_only_file_on_unix() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("private.toml");
        write_private(&path, b"secret = true\n").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "secret = true\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[test]
    fn write_private_leaves_existing_file_permissions_alone() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("existing.toml");
        std::fs::write(&path, "old\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        }
        write_private(&path, b"new\n").unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o644);
        }
    }

    #[test]
    fn write_atomic_replaces_target_and_cleans_up_temp() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "old = true\n").unwrap();
        write_atomic(
            &path,
            b"new = true\n",
            WriteMode::Private,
            AtomicFallback::Memory,
        )
        .unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "new = true\n");
        assert!(!atomic_temp_path(&path).exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
    }

    #[test]
    fn rename_failure_falls_back_to_in_memory_content() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        write_atomic_with(
            &path,
            b"full = \"memory\"\n",
            WriteMode::Default,
            AtomicFallback::Memory,
            failing_rename,
        )
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(&path).unwrap(),
            "full = \"memory\"\n"
        );
        assert!(!atomic_temp_path(&path).exists());
    }

    #[test]
    fn rename_failure_reads_the_temp_file_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("trust.toml");
        write_atomic_with(
            &path,
            b"trusted = true\n",
            WriteMode::Default,
            AtomicFallback::ReadTempOrEmpty,
            failing_rename,
        )
        .unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "trusted = true\n");
        assert!(!atomic_temp_path(&path).exists());
    }

    #[test]
    fn read_back_fallback_preserves_unwrap_or_default_behavior() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("trust.toml");
        write_atomic_with(
            &path,
            b"trusted = true\n",
            WriteMode::Default,
            AtomicFallback::ReadTempOrEmpty,
            |temp, _target| {
                std::fs::remove_file(temp).unwrap();
                Err(io::Error::other("simulated rename failure"))
            },
        )
        .unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "");
    }

    #[test]
    fn publish_temp_file_renames_and_falls_back_with_readback() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("plugins.toml");
        let temp = atomic_temp_path(&path);
        std::fs::write(&temp, "plugins = {}\n").unwrap();
        publish_temp_file(&temp, &path).unwrap();
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "plugins = {}\n");
        assert!(!temp.exists());

        let fallback_path = dir.path().join("fallback.toml");
        let fallback_temp = atomic_temp_path(&fallback_path);
        std::fs::write(&fallback_temp, "plugins = { fallback = true }\n").unwrap();
        publish_temp_with(&fallback_temp, &fallback_path, failing_rename).unwrap();
        assert_eq!(
            std::fs::read_to_string(&fallback_path).unwrap(),
            "plugins = { fallback = true }\n"
        );
        assert!(!fallback_temp.exists());
    }

    #[test]
    fn publish_temp_file_errors_when_fallback_cannot_read_temp() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("plugins.toml");
        let temp = atomic_temp_path(&path);
        let error = publish_temp_file(&temp, &path).unwrap_err();
        assert!(matches!(error, WriteError::ReadTemp { .. }));
        assert!(error.to_message().starts_with("无法读取 "));
        assert!(!path.exists());
    }

    #[test]
    fn immediate_lock_reports_busy_without_waiting() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml.lock");
        let held = open_lock(&path).unwrap();
        acquire_lock(&held, LockMode::Immediate).unwrap();
        let contender = open_lock(&path).unwrap();
        let error = acquire_lock(&contender, LockMode::Immediate).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
    }

    #[test]
    fn retry_lock_times_out_while_the_lock_stays_held() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml.lock");
        let held = open_lock(&path).unwrap();
        acquire_lock(&held, LockMode::Immediate).unwrap();
        let contender = open_lock(&path).unwrap();
        let started = std::time::Instant::now();
        let error = retry_lock(&contender, 4, Duration::from_millis(1)).unwrap_err();
        assert_eq!(error.kind(), io::ErrorKind::WouldBlock);
        assert!(started.elapsed() < Duration::from_secs(1));
    }

    #[test]
    fn retry_lock_acquires_after_the_holder_releases() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml.lock");
        let held = open_lock(&path).unwrap();
        acquire_lock(&held, LockMode::Immediate).unwrap();
        let contender = open_lock(&path).unwrap();
        let releaser = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            drop(held);
        });
        retry_lock(&contender, 400, Duration::from_millis(2)).unwrap();
        releaser.join().unwrap();
    }

    #[test]
    fn blocking_lock_waits_for_the_holder_to_release() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("trust.lock");
        let held = open_lock(&path).unwrap();
        acquire_lock(&held, LockMode::Immediate).unwrap();
        let contender = open_lock(&path).unwrap();
        let releaser = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(30));
            drop(held);
        });
        acquire_lock(&contender, LockMode::Blocking).unwrap();
        releaser.join().unwrap();
    }
}

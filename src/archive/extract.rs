use super::*;

pub(super) fn extract_archive(
    request: &ArchiveRequest,
    dest: &Path,
    limits: ArchiveLimits,
    links: LinkPolicy,
    password: Option<&str>,
) -> Result<ExtractedMeta, ArchiveError> {
    let mut budget = Budget::with_limits(limits, links);
    match request.kind {
        ArchiveKind::Zip => extract_zip(&request.path, dest, &mut budget, password)?,
        ArchiveKind::Tar => extract_tar(&request.path, dest, &mut budget)?,
        ArchiveKind::TarGz => extract_tar_gz(&request.path, dest, &mut budget)?,
        ArchiveKind::TarBz2 => extract_tar_bz2(&request.path, dest, &mut budget)?,
        ArchiveKind::TarXz => extract_tar_xz(&request.path, dest, &mut budget)?,
        ArchiveKind::SevenZ => extract_7z(&request.path, dest, &mut budget, password)?,
    }
    Ok(ExtractedMeta {
        bytes: budget.bytes,
        entries: budget.entries,
        skipped: budget.skipped,
        followed: budget.followed,
    })
}

pub fn safe_entry_path(name: &str) -> Result<PathBuf, ArchiveError> {
    if name.is_empty() || name.contains('\0') || name.starts_with('/') || name.starts_with('\\') {
        return Err(ArchiveError::new("压缩包包含非法路径"));
    }
    let mut path = PathBuf::new();
    for part in name.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains('\\') || part.contains(':') {
            return Err(ArchiveError::new("压缩包包含越界路径"));
        }
        path.push(part);
    }
    if path.as_os_str().is_empty() {
        return Err(ArchiveError::new("压缩包包含空路径"));
    }
    Ok(path)
}

/// Resolve an archive entry name for extraction. A root directory entry such
/// as `./` (emitted by `tar -czf dot.tgz .`) normalizes to an empty path; it is
/// skipped when it is a directory instead of failing the whole archive.
pub(super) fn entry_relative_path(
    name: &str,
    is_dir: bool,
) -> Result<Option<PathBuf>, ArchiveError> {
    if name.is_empty() || name.contains('\0') || name.starts_with('/') || name.starts_with('\\') {
        return Err(ArchiveError::new("压缩包包含非法路径"));
    }
    let mut path = PathBuf::new();
    for part in name.split('/') {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." || part.contains('\\') || part.contains(':') {
            return Err(ArchiveError::new("压缩包包含越界路径"));
        }
        path.push(part);
    }
    if path.as_os_str().is_empty() {
        if is_dir && name.split('/').all(|part| part.is_empty() || part == ".") {
            return Ok(None);
        }
        return Err(ArchiveError::new("压缩包包含空路径"));
    }
    Ok(Some(path))
}

/// Ensure every existing parent component of `rel` under `root` is a real
/// directory, creating missing ones. Returns `Ok(false)` when an existing
/// parent component is a symlink (or a non-directory), so no entry is ever
/// written through a link materialized by an earlier archive entry. Without
/// this guard a trusted archive could pair `dir -> /host` with `dir/file` and
/// turn extraction into a host write.
pub(super) fn ensure_real_parent(root: &Path, rel: &Path) -> Result<bool, ArchiveError> {
    let Some(parent) = rel.parent() else {
        return Ok(true);
    };
    let mut current = root.to_path_buf();
    for component in parent.components() {
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(meta) if meta.file_type().is_symlink() => return Ok(false),
            Ok(meta) if meta.is_dir() => {}
            Ok(_) => {
                return Err(ArchiveError::new("无法创建解压目录: 路径已被普通文件占用"));
            }
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                fs::create_dir_all(&current)
                    .map_err(|error| ArchiveError::new(format!("无法创建解压目录: {error}")))?;
            }
            Err(error) => {
                return Err(ArchiveError::new(format!("无法读取解压路径: {error}")));
            }
        }
    }
    Ok(true)
}

/// Whether the entry itself already exists as a symlink. Case-insensitive
/// filesystems can alias a previously materialized link under a different
/// spelling, so file/directory writes must refuse it instead of truncating
/// through the link.
pub(super) fn existing_symlink(root: &Path, rel: &Path) -> bool {
    fs::symlink_metadata(root.join(rel)).is_ok_and(|meta| meta.file_type().is_symlink())
}

pub(super) fn write_file(
    root: &Path,
    rel: &Path,
    reader: &mut dyn Read,
    declared: u64,
    mtime: Option<SystemTime>,
    budget: &mut Budget,
) -> Result<(), ArchiveError> {
    if declared > budget.limits.max_entry_bytes {
        return Err(ArchiveError::too_large(format!(
            "压缩包单个条目超过 {} 上限",
            size_label(budget.limits.max_entry_bytes)
        )));
    }
    if budget.bytes.saturating_add(declared) > budget.limits.max_extracted_bytes {
        return Err(ArchiveError::too_large(format!(
            "压缩包解压后超过 {} 上限",
            size_label(budget.limits.max_extracted_bytes)
        )));
    }
    if !ensure_real_parent(root, rel)? {
        return Err(ArchiveError::new("压缩包包含经过软链接的路径"));
    }
    if existing_symlink(root, rel) {
        return Err(ArchiveError::new("压缩包包含经过软链接的路径"));
    }
    let target = root.join(rel);
    let mut file = fs::File::create(&target)
        .map_err(|error| ArchiveError::new(format!("无法写入解压文件: {error}")))?;
    let mut limited = reader.take(budget.limits.max_entry_bytes.saturating_add(1));
    let written = io::copy(&mut limited, &mut file)
        .map_err(|error| ArchiveError::new(format!("解压写入失败: {error}")))?;
    if written > budget.limits.max_entry_bytes {
        return Err(ArchiveError::too_large(format!(
            "压缩包单个条目超过 {} 上限",
            size_label(budget.limits.max_entry_bytes)
        )));
    }
    budget.bytes = budget.bytes.saturating_add(written);
    if budget.bytes > budget.limits.max_extracted_bytes {
        return Err(ArchiveError::too_large(format!(
            "压缩包解压后超过 {} 上限",
            size_label(budget.limits.max_extracted_bytes)
        )));
    }
    if let Some(mtime) = mtime {
        let _ = file.set_times(fs::FileTimes::new().set_modified(mtime));
    }
    Ok(())
}

pub(super) fn create_dir_entry(root: &Path, rel: &Path) -> Result<(), ArchiveError> {
    if !ensure_real_parent(root, rel)? {
        return Err(ArchiveError::new("压缩包包含经过软链接的路径"));
    }
    if existing_symlink(root, rel) {
        return Err(ArchiveError::new("压缩包包含经过软链接的路径"));
    }
    fs::create_dir_all(root.join(rel))
        .map_err(|error| ArchiveError::new(format!("无法创建解压目录: {error}")))
}

/// Read a symlink target stream. ZIP and 7z store the target as the entry's
/// file content; bound the read so a crafted entry cannot allocate without
/// limit. Returns `None` when the target is too long to materialize.
pub(super) fn read_link_target(reader: &mut dyn Read) -> io::Result<Option<Vec<u8>>> {
    let mut target = Vec::new();
    let mut limited = reader.take((MAX_SYMLINK_TARGET + 1) as u64);
    limited.read_to_end(&mut target)?;
    Ok((target.len() <= MAX_SYMLINK_TARGET).then_some(target))
}

/// Materialize a trusted symlink with the target bytes exactly as stored in
/// the archive (relative, absolute or host path). Returns `false` when the
/// target is invalid, too long, or the current platform cannot create the
/// link; the caller then counts the entry as skipped.
#[cfg(unix)]
pub(super) fn write_symlink(root: &Path, rel: &Path, target: &[u8]) -> bool {
    use std::os::unix::ffi::OsStrExt;
    if target.is_empty() || target.contains(&0) || target.len() > MAX_SYMLINK_TARGET {
        return false;
    }
    if !matches!(ensure_real_parent(root, rel), Ok(true)) {
        return false;
    }
    let path = root.join(rel);
    std::os::unix::fs::symlink(OsStr::from_bytes(target), &path).is_ok()
}

#[cfg(not(unix))]
pub(super) fn write_symlink(_root: &Path, _rel: &Path, _target: &[u8]) -> bool {
    false
}

/// Materialize a hard link to an already extracted regular file inside the
/// extraction root. Targets that are missing, not regular files, or resolve
/// outside the root (for example through an earlier symlink) are refused and
/// reported as skipped by the caller.
pub(super) fn write_hardlink(root: &Path, rel: &Path, target: &Path) -> bool {
    let Ok(root_canon) = fs::canonicalize(root) else {
        return false;
    };
    // Canonicalize the target so an intermediate symlink can never escape the
    // extraction root, and link the real file (not the final symlink itself).
    let Ok(target_canon) = fs::canonicalize(root.join(target)) else {
        return false;
    };
    if !target_canon.starts_with(&root_canon) {
        return false;
    }
    let Ok(metadata) = fs::symlink_metadata(&target_canon) else {
        return false;
    };
    if !metadata.file_type().is_file() {
        return false;
    }
    if !matches!(ensure_real_parent(root, rel), Ok(true)) {
        return false;
    }
    let path = root.join(rel);
    fs::hard_link(&target_canon, &path).is_ok()
}

pub(super) fn decode_text(raw: &[u8]) -> String {
    if let Ok(text) = std::str::from_utf8(raw) {
        return text.to_string();
    }
    let (decoded, _, had_errors) = encoding_rs::GBK.decode(raw);
    if !had_errors {
        return decoded.into_owned();
    }
    String::from_utf8_lossy(raw).into_owned()
}

pub(super) fn zip_name(
    file: &zip::read::ZipFile<'_, fs::File>,
    utf8_flag: bool,
) -> Result<String, ArchiveError> {
    let raw = file.name_raw();
    if let Ok(text) = std::str::from_utf8(raw) {
        return Ok(text.to_string());
    }
    if !utf8_flag {
        let (decoded, _, had_errors) = encoding_rs::GBK.decode(raw);
        if !had_errors {
            return Ok(decoded.into_owned());
        }
    }
    file.name()
        .map(|name| name.into_owned())
        .map_err(|error| ArchiveError::new(format!("ZIP 文件名编码无法解析: {error}")))
}

pub(super) fn zip_mtime(value: zip::DateTime) -> Option<SystemTime> {
    let month = time::Month::try_from(value.month()).ok()?;
    let date = time::Date::from_calendar_date(i32::from(value.year()), month, value.day()).ok()?;
    let hour = value.hour();
    let minute = value.minute();
    let second = value.second();
    let clock = time::Time::from_hms(hour, minute, second).ok()?;
    let stamp = time::PrimitiveDateTime::new(date, clock)
        .assume_utc()
        .unix_timestamp();
    (stamp >= 0).then(|| UNIX_EPOCH + Duration::from_secs(stamp as u64))
}

pub(super) const UNIX_FILE_TYPE_MASK: u32 = 0o170000;

/// Classify a Unix `st_mode` that names an entry we must not materialize.
/// Type bits of 0 and regular/dir files are left to the normal extraction
/// path; a symlink is counted separately from devices, FIFOs, sockets and
/// unknown special types. Nothing is ever created from the returned kind.
pub(super) fn unix_special_kind(mode: u32) -> Option<SkipKind> {
    match mode & UNIX_FILE_TYPE_MASK {
        0 | 0o100000 | 0o040000 => None,
        0o120000 => Some(SkipKind::Symlink),
        _ => Some(SkipKind::Special),
    }
}

/// 7-Zip on Unix stores `st_mode` in the high 16 bits of the Windows
/// attributes and flags it with 0x8000 in the low word. Without that flag the
/// entry carries ordinary DOS attributes and is treated as a regular file.
pub(super) fn seven_z_special_kind(entry: &sevenz_rust2::ArchiveEntry) -> Option<SkipKind> {
    if !entry.has_windows_attributes || entry.windows_attributes & 0x8000 == 0 {
        return None;
    }
    unix_special_kind(entry.windows_attributes >> 16)
}

pub(super) fn zip_entry_error(error: zip::result::ZipError) -> ArchiveError {
    match error {
        zip::result::ZipError::UnsupportedArchive(message)
            if message == zip::result::ZipError::PASSWORD_REQUIRED =>
        {
            ArchiveError::password_required()
        }
        zip::result::ZipError::InvalidPassword => ArchiveError::bad_password(),
        other => ArchiveError::new(format!("ZIP 条目读取失败: {other}")),
    }
}

pub(super) fn extract_zip(
    path: &Path,
    dest: &Path,
    budget: &mut Budget,
    password: Option<&str>,
) -> Result<(), ArchiveError> {
    let file = fs::File::open(path)
        .map_err(|error| ArchiveError::new(format!("无法打开 ZIP: {error}")))?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|error| ArchiveError::new(format!("ZIP 格式错误: {error}")))?;
    // Inspect the encryption flags before writing anything: a mixed ZIP
    // (some plain entries, some encrypted) must not expose the plain entries
    // to a request that never supplied a password.
    let mut encrypted_entries = 0usize;
    for index in 0..archive.len() {
        let entry = archive.by_index_raw(index).map_err(zip_entry_error)?;
        if entry.encrypted() {
            encrypted_entries += 1;
        }
    }
    if encrypted_entries > 0 && password.is_none() {
        return Err(ArchiveError::password_required());
    }
    for index in 0..archive.len() {
        // `by_index_decrypt` ignores the password for plain entries, so one
        // password can open partially encrypted ZIPs (all encrypted entries
        // share the archive password).
        let opened = match password {
            Some(password) => archive.by_index_decrypt(index, password.as_bytes()),
            None => archive.by_index(index),
        };
        let mut file = opened.map_err(zip_entry_error)?;
        let encrypted = file.encrypted();
        let unix_mode = file.unix_mode();
        let skip = unix_mode.and_then(unix_special_kind);
        let utf8_flag = file.flags().as_u16() & 0x0800 != 0;
        let name = zip_name(&file, utf8_flag)?;
        let is_dir =
            file.is_dir() || unix_mode.is_some_and(|mode| mode & UNIX_FILE_TYPE_MASK == 0o040000);
        let Some(rel) = entry_relative_path(&name, is_dir)? else {
            continue;
        };
        budget.add_entry(&rel)?;
        if let Some(kind) = skip {
            if kind == SkipKind::Symlink
                && budget.follows_links()
                && file.size() <= MAX_SYMLINK_TARGET as u64
            {
                let target = read_link_target(&mut file).map_err(|error| {
                    ArchiveError::new(format!("ZIP 软链接目标读取失败: {error}"))
                })?;
                if let Some(target) = target
                    && write_symlink(dest, &rel, &target)
                {
                    budget.follow(kind);
                    continue;
                }
            }
            budget.skip(kind);
            continue;
        }
        if is_dir {
            create_dir_entry(dest, &rel)?;
            continue;
        }
        let mtime = file.last_modified().and_then(zip_mtime);
        let size = file.size();
        match write_file(dest, &rel, &mut file, size, mtime, budget) {
            Ok(()) => {}
            // ZipCrypto has no authentication and AES checks its HMAC at EOF;
            // either way a read failure on an encrypted entry is best reported
            // as a rejected password rather than a generic write error.
            Err(error) if encrypted && error.kind == ArchiveErrorKind::Other => {
                return Err(ArchiveError::bad_password());
            }
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

pub(super) fn extract_tar(
    path: &Path,
    dest: &Path,
    budget: &mut Budget,
) -> Result<(), ArchiveError> {
    let file = fs::File::open(path)
        .map_err(|error| ArchiveError::new(format!("无法打开 tar: {error}")))?;
    extract_tar_reader(file, "tar", dest, budget)
}

pub(super) fn extract_tar_gz(
    path: &Path,
    dest: &Path,
    budget: &mut Budget,
) -> Result<(), ArchiveError> {
    let file = fs::File::open(path)
        .map_err(|error| ArchiveError::new(format!("无法打开 tar.gz: {error}")))?;
    let decoder = flate2::read::GzDecoder::new(file);
    extract_tar_reader(decoder, "tar.gz", dest, budget)
}

pub(super) fn extract_tar_bz2(
    path: &Path,
    dest: &Path,
    budget: &mut Budget,
) -> Result<(), ArchiveError> {
    let file = fs::File::open(path)
        .map_err(|error| ArchiveError::new(format!("无法打开 tar.bz2: {error}")))?;
    let decoder = bzip2::read::MultiBzDecoder::new(file);
    extract_tar_reader(decoder, "tar.bz2", dest, budget)
}

pub(super) fn extract_tar_xz(
    path: &Path,
    dest: &Path,
    budget: &mut Budget,
) -> Result<(), ArchiveError> {
    let file = fs::File::open(path)
        .map_err(|error| ArchiveError::new(format!("无法打开 tar.xz: {error}")))?;
    let decoder = lzma_rust2::XzReader::new_mem_limit(file, true, XZ_MEM_LIMIT_KB);
    extract_tar_reader(decoder, "tar.xz", dest, budget)
}

/// Materialize a trusted tar symlink or hard link entry. Symlinks keep their
/// stored target verbatim; hard links only resolve against regular files that
/// are already inside the extraction root. Returns `false` when the entry
/// cannot be followed and must be counted as skipped.
pub(super) fn follow_tar_link<R: Read>(
    entry: &mut tar::Entry<'_, R>,
    dest: &Path,
    rel: &Path,
    skip_kind: SkipKind,
) -> bool {
    match skip_kind {
        SkipKind::Symlink => {
            let target = entry.link_name_bytes().unwrap_or_default();
            write_symlink(dest, rel, &target)
        }
        SkipKind::Hardlink => {
            let target = entry
                .link_name_bytes()
                .map(|raw| decode_text(&raw))
                .unwrap_or_default();
            match entry_relative_path(&target, false) {
                Ok(Some(target_rel)) => write_hardlink(dest, rel, &target_rel),
                _ => false,
            }
        }
        SkipKind::Special => false,
    }
}

pub(super) fn extract_tar_reader<R: Read>(
    reader: R,
    label: &str,
    dest: &Path,
    budget: &mut Budget,
) -> Result<(), ArchiveError> {
    let mut archive = tar::Archive::new(reader);
    let entries = archive
        .entries()
        .map_err(|error| ArchiveError::new(format!("{label} 格式错误: {error}")))?;
    for entry in entries {
        let mut entry =
            entry.map_err(|error| ArchiveError::new(format!("{label} 条目读取失败: {error}")))?;
        let kind = entry.header().entry_type();
        if kind.is_gnu_longname()
            || kind.is_gnu_longlink()
            || kind.is_pax_global_extensions()
            || kind.is_pax_local_extensions()
        {
            continue;
        }
        let name = decode_text(&entry.path_bytes());
        let is_dir = kind.is_dir();
        let skip = if kind.is_symlink() {
            Some(SkipKind::Symlink)
        } else if kind.is_hard_link() {
            Some(SkipKind::Hardlink)
        } else if kind.is_character_special() || kind.is_block_special() || kind.is_fifo() {
            Some(SkipKind::Special)
        } else {
            None
        };
        let Some(rel) = entry_relative_path(&name, is_dir)? else {
            continue;
        };
        budget.add_entry(&rel)?;
        if let Some(skip_kind) = skip {
            if budget.follows_links() && follow_tar_link(&mut entry, dest, &rel, skip_kind) {
                budget.follow(skip_kind);
                continue;
            }
            budget.skip(skip_kind);
            continue;
        }
        if is_dir {
            create_dir_entry(dest, &rel)?;
            continue;
        }
        if !kind.is_file() {
            continue;
        }
        let mtime = entry
            .header()
            .mtime()
            .ok()
            .and_then(|seconds| UNIX_EPOCH.checked_add(Duration::from_secs(seconds)));
        let size = entry.size();
        write_file(dest, &rel, &mut entry, size, mtime, budget)?;
    }
    Ok(())
}

pub(super) fn seven_z_error(error: sevenz_rust2::Error, password_supplied: bool) -> ArchiveError {
    match error {
        sevenz_rust2::Error::PasswordRequired => ArchiveError::password_required(),
        sevenz_rust2::Error::MaybeBadPassword(_) => ArchiveError::bad_password(),
        // Wrong passwords for header-encrypted archives usually surface as a
        // CRC/next-header check failure before any entry is decoded. Without a
        // supplied password the same errors mean a corrupt archive.
        sevenz_rust2::Error::ChecksumVerificationFailed
        | sevenz_rust2::Error::NextHeaderCrcMismatch
            if password_supplied =>
        {
            ArchiveError::bad_password()
        }
        sevenz_rust2::Error::MaxMemLimited { .. } => ArchiveError::new("7z 解压内存超过上限"),
        other => ArchiveError::new(format!("7z 解压失败: {other}")),
    }
}

pub(super) fn extract_7z(
    path: &Path,
    dest: &Path,
    budget: &mut Budget,
    password: Option<&str>,
) -> Result<(), ArchiveError> {
    let root = dest.to_path_buf();
    let file =
        fs::File::open(path).map_err(|error| ArchiveError::new(format!("无法打开 7z: {error}")))?;
    let limits = sevenz_rust2::ExtractLimits::new()
        .max_total_size(budget.limits.max_extracted_bytes)
        .max_entries(budget.limits.max_entries)
        .max_memory_kb(SEVEN_Z_MEM_LIMIT_KB);
    let seven_password = match password {
        Some(password) => sevenz_rust2::Password::from(password),
        None => sevenz_rust2::Password::empty(),
    };
    let result = sevenz_rust2::decompress_with_extract_fn_password_and_limits(
        file,
        dest,
        seven_password,
        limits,
        |entry, reader, _| {
            if entry.is_anti_item || entry.name.is_empty() {
                return Ok(true);
            }
            let Some(rel) = entry_relative_path(&entry.name, entry.is_directory)
                .map_err(|error| sevenz_rust2::Error::Other(error.message.into()))?
            else {
                return Ok(true);
            };
            budget
                .add_entry(&rel)
                .map_err(|error| sevenz_rust2::Error::Other(error.message.into()))?;
            if let Some(kind) = seven_z_special_kind(entry) {
                if kind == SkipKind::Symlink
                    && budget.follows_links()
                    && entry.size <= MAX_SYMLINK_TARGET as u64
                {
                    let target = read_link_target(reader).map_err(|error| {
                        sevenz_rust2::Error::Other(format!("7z 软链接目标读取失败: {error}").into())
                    })?;
                    if let Some(target) = target
                        && write_symlink(&root, &rel, &target)
                    {
                        budget.follow(kind);
                        return Ok(true);
                    }
                }
                budget.skip(kind);
                return Ok(true);
            }
            if entry.is_directory {
                create_dir_entry(&root, &rel)
                    .map_err(|error| sevenz_rust2::Error::Other(error.message.into()))?;
                return Ok(true);
            }
            let mtime = entry
                .has_last_modified_date
                .then(|| SystemTime::from(entry.last_modified_date));
            match write_file(&root, &rel, reader, entry.size, mtime, budget) {
                Ok(()) => {}
                // Data-only 7z encryption fails while decoding the stream; a
                // write error under a supplied password is a rejected password
                // (budget errors stay budget errors).
                Err(error) if password.is_some() && error.kind == ArchiveErrorKind::Other => {
                    return Err(sevenz_rust2::Error::MaybeBadPassword(io::Error::new(
                        io::ErrorKind::InvalidData,
                        error.message,
                    )));
                }
                Err(error) => {
                    return Err(sevenz_rust2::Error::Other(error.message.into()));
                }
            }
            Ok(true)
        },
    );
    result.map_err(|error| seven_z_error(error, password.is_some()))
}

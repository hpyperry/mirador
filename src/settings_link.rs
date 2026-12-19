//! One-time settings page links.
//!
//! `mirador settings-link <运行码>` writes a random link token hashed with
//! SHA-256 (plus a ten-minute expiry) into the selected instance's
//! `settings-link.toml` and prints the full URL once. The server's standalone
//! settings origin comes from the instance's runtime record under `run/`. The
//! server consumes the record on the first visit, so the same link cannot be
//! opened again.

#[cfg(unix)]
use std::io::Write as _;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anyhow::{Context, Result};
use rand::Rng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const LINK_TTL: Duration = Duration::from_secs(10 * 60);
pub const SESSION_TTL: Duration = Duration::from_secs(10 * 60);
const LINK_FILE: &str = "settings-link.toml";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LinkRecord {
    pub hash: String,
    pub expires_unix: u64,
}

#[derive(Debug, Clone)]
pub struct GeneratedLink {
    pub token: String,
    pub expires_unix: u64,
    pub expires_label: String,
}

pub fn link_path_in(dir: &Path) -> PathBuf {
    dir.join(LINK_FILE)
}

pub fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub fn link_url(origin: &str, token: &str) -> String {
    format!("{origin}/settings?__mirador=settings&access={token}")
}

pub fn generate_in_dir(dir: &Path) -> Result<GeneratedLink> {
    std::fs::create_dir_all(dir).with_context(|| format!("无法创建配置目录: {}", dir.display()))?;
    let token = random_token();
    let expires_unix = now_unix().saturating_add(LINK_TTL.as_secs());
    let record = LinkRecord {
        hash: sha256_hex(&token),
        expires_unix,
    };
    let path = link_path_in(dir);
    let text = toml::to_string(&record).context("无法序列化设置链接")?;
    let temp = path.with_extension("toml.tmp");
    write_private(&temp, &text)?;
    if std::fs::rename(&temp, &path).is_err() {
        write_private(&path, &text)?;
        let _ = std::fs::remove_file(&temp);
    }
    Ok(GeneratedLink {
        token,
        expires_unix,
        expires_label: format_unix(expires_unix),
    })
}

pub fn load_active(path: &Path) -> Option<LinkRecord> {
    let text = std::fs::read_to_string(path).ok()?;
    let record: LinkRecord = toml::from_str(&text).ok()?;
    if record.expires_unix <= now_unix() {
        return None;
    }
    Some(record)
}

/// Match a supplied token against the active link and consume it by removing
/// the record. Callers must serialize concurrent consumes (the server holds a
/// mutex around this call).
pub fn consume(path: &Path, supplied: &str) -> Option<LinkRecord> {
    let supplied = supplied.trim();
    if supplied.is_empty() {
        return None;
    }
    let record = load_active(path)?;
    let candidate = sha256_hex(supplied);
    if !constant_time_eq(candidate.as_bytes(), record.hash.as_bytes()) {
        return None;
    }
    std::fs::remove_file(path).ok()?;
    Some(record)
}

/// Best-effort TCP check for a local settings origin recorded in a runtime file.
pub fn origin_reachable(origin: &str) -> bool {
    use std::net::{TcpStream, ToSocketAddrs};
    use std::time::Duration;

    let Some((scheme, rest)) = origin.split_once("://") else {
        return false;
    };
    let host_port = rest.split('/').next().unwrap_or(rest);
    let default_port = if scheme == "https" { 443 } else { 80 };
    let (host, port) = if let Some(rest) = host_port.strip_prefix('[') {
        let Some((host, tail)) = rest.split_once(']') else {
            return false;
        };
        let port = tail
            .strip_prefix(':')
            .and_then(|value| value.parse::<u16>().ok())
            .unwrap_or(default_port);
        (host.to_string(), port)
    } else if let Some((host, port)) = host_port.rsplit_once(':')
        && let Ok(port) = port.parse::<u16>()
    {
        (host.to_string(), port)
    } else {
        (host_port.to_string(), default_port)
    };
    let Ok(addresses) = (host.as_str(), port).to_socket_addrs() else {
        return false;
    };
    for address in addresses.take(4) {
        if TcpStream::connect_timeout(&address, Duration::from_millis(300)).is_ok() {
            return true;
        }
    }
    false
}

fn random_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rng().fill_bytes(&mut bytes);
    let mut out = String::with_capacity(64);
    for byte in bytes {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn sha256_hex(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    let mut out = String::with_capacity(digest.len() * 2);
    for byte in digest {
        out.push_str(&format!("{byte:02x}"));
    }
    out
}

fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (left, right) in a.iter().zip(b.iter()) {
        diff |= left ^ right;
    }
    diff == 0
}

fn format_unix(secs: u64) -> String {
    let offset = time::UtcOffset::current_local_offset().unwrap_or(time::UtcOffset::UTC);
    match time::OffsetDateTime::from_unix_timestamp(secs as i64) {
        Ok(datetime) => {
            let local = datetime.to_offset(offset);
            format!(
                "{:04}-{:02}-{:02} {:02}:{:02}:{:02}",
                local.year(),
                local.month() as u8,
                local.day(),
                local.hour(),
                local.minute(),
                local.second()
            )
        }
        Err(_) => format!("unix:{secs}"),
    }
}

fn write_private(path: &Path, text: &str) -> Result<()> {
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true).mode(0o600);
        let mut file = options
            .open(path)
            .with_context(|| format!("无法写入 {}", path.display()))?;
        file.write_all(text.as_bytes())
            .with_context(|| format!("无法写入 {}", path.display()))?;
        Ok(())
    }
    #[cfg(not(unix))]
    {
        std::fs::write(path, text).with_context(|| format!("无法写入 {}", path.display()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn generates_consumes_and_replaces_links() {
        let dir = tempfile::tempdir().unwrap();
        let path = link_path_in(dir.path());
        let first = generate_in_dir(dir.path()).unwrap();
        assert_eq!(first.token.len(), 64);
        assert!(first.expires_unix > now_unix());
        assert!(consume(&path, "wrong").is_none());
        assert!(consume(&path, &first.token).is_some());
        assert!(!path.exists());
        assert!(consume(&path, &first.token).is_none());

        let second = generate_in_dir(dir.path()).unwrap();
        let third = generate_in_dir(dir.path()).unwrap();
        assert_ne!(second.token, third.token);
        assert!(consume(&path, &second.token).is_none());
        assert!(consume(&path, &third.token).is_some());
        let text = std::fs::read_to_string(link_path_in(dir.path())).unwrap_err();
        assert!(
            text.to_string().contains("No such file") || text.to_string().contains("cannot find")
        );
    }

    #[test]
    fn expired_link_is_rejected() {
        let dir = tempfile::tempdir().unwrap();
        let path = link_path_in(dir.path());
        let generated = generate_in_dir(dir.path()).unwrap();
        let expired = LinkRecord {
            hash: sha256_hex(&generated.token),
            expires_unix: now_unix().saturating_sub(1),
        };
        std::fs::write(&path, toml::to_string(&expired).unwrap()).unwrap();
        assert!(load_active(&path).is_none());
        assert!(consume(&path, &generated.token).is_none());
    }

    #[test]
    fn reachability_checks_tcp_listener() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        assert!(origin_reachable(&format!("http://127.0.0.1:{port}")));
        drop(listener);
        assert!(!origin_reachable(&format!("http://127.0.0.1:{port}")));
    }
}

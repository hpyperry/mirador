//! Small cross-module helpers: wall-clock seconds, random hex tokens and
//! SHA-256 hex digests. Kept in one place so settings links, instance runtime
//! codes and server nonces cannot drift into slightly different encodings.

use std::time::{SystemTime, UNIX_EPOCH};

use rand::Rng as _;
use sha2::{Digest, Sha256};

/// Seconds since the Unix epoch. Falls back to `0` if the system clock is
/// before the epoch.
pub fn now_unix() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

/// Lowercase hex encoding, two characters per byte.
pub fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write as _;
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        // Writing to a `String` never fails.
        let _ = write!(out, "{byte:02x}");
    }
    out
}

/// `bytes` random bytes rendered as lowercase hex (`bytes * 2` characters).
pub fn random_hex(bytes: usize) -> String {
    let mut buf = vec![0u8; bytes];
    rand::rng().fill_bytes(&mut buf);
    hex(&buf)
}

/// SHA-256 digest rendered as lowercase hex.
pub fn sha256_hex(text: &str) -> String {
    hex(&Sha256::digest(text.as_bytes()))
}

/// First `bytes` bytes of the SHA-256 digest as lowercase hex.
pub fn sha256_hex_prefix(text: &str, bytes: usize) -> String {
    let digest = Sha256::digest(text.as_bytes());
    hex(&digest[..bytes.min(digest.len())])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hex_encoding_is_lowercase_and_padded() {
        assert_eq!(hex(&[0x00, 0x0f, 0xa5, 0xff]), "000fa5ff");
        assert_eq!(hex(&[]), "");
    }

    #[test]
    fn random_hex_has_requested_length_and_varies() {
        let first = random_hex(32);
        let second = random_hex(32);
        assert_eq!(first.len(), 64);
        assert_eq!(second.len(), 64);
        assert_ne!(first, second);
        assert!(
            first
                .chars()
                .all(|ch| ch.is_ascii_hexdigit() && !ch.is_ascii_uppercase())
        );
    }

    #[test]
    fn sha256_hex_matches_known_digest_and_prefix() {
        let full = sha256_hex("abc");
        assert_eq!(
            full,
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(sha256_hex_prefix("abc", 6), &full[..12]);
        // A prefix larger than the digest is clamped instead of panicking.
        assert_eq!(sha256_hex_prefix("abc", 64), full);
    }
}

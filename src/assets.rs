//! Embedded assets.
//!
//! Static vendor assets live in `assets/`; the island bundle and application
//! styles are produced by `web/build.mjs` into Cargo's OUT_DIR.

pub const HIGHLIGHT_JS: &[u8] = include_bytes!("../assets/highlight.min.js");
pub const ROBOTO_NORMAL: &[u8] = include_bytes!("../assets/fonts/roboto-latin-wght-normal.woff2");
pub const ROBOTO_ITALIC: &[u8] = include_bytes!("../assets/fonts/roboto-latin-wght-italic.woff2");
pub const ROBOTO_MONO: &[u8] =
    include_bytes!("../assets/fonts/roboto-mono-latin-wght-normal.woff2");
pub const MATERIAL_SYMBOLS_FONT: &[u8] =
    include_bytes!("../assets/fonts/material-symbols-rounded.woff2");
pub const MATERIAL_SYMBOLS_UI_FONT: &[u8] =
    include_bytes!("../assets/fonts/material-symbols-rounded-ui.woff2");
pub const HIGHLIGHT_CSS: &str = include_str!(concat!(env!("OUT_DIR"), "/highlight.css"));
pub const MARKDOWN_CSS: &str = include_str!(concat!(env!("OUT_DIR"), "/markdown.css"));
pub const APP_JS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/app.js"));
pub const HLWORKER_JS: &[u8] = include_bytes!(concat!(env!("OUT_DIR"), "/hlworker.js"));
pub const FORMATWORKER_CORE_JS: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/formatworker-core.js"));
pub const FORMATWORKER_JAVA_JS: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/formatworker-java.js"));
pub const WEB_TREE_SITTER_WASM: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/web-tree-sitter.wasm"));
pub const TREE_SITTER_JAVA_WASM: &[u8] =
    include_bytes!(concat!(env!("OUT_DIR"), "/tree-sitter-java_orchard.wasm"));
pub const APP_CSS: &str = include_str!(concat!(env!("OUT_DIR"), "/app.css"));

/// FNV-1a over all cacheable assets. The query string on
/// `/_assets/...?__mirador=asset` carries this value and the responses are
/// `immutable`, so a rebuilt bundle gets a new URL without restarting config or
/// clearing browser caches.
pub fn asset_version() -> &'static str {
    use std::sync::OnceLock;
    static VERSION: OnceLock<String> = OnceLock::new();
    VERSION.get_or_init(|| {
        let mut hash = 0xcbf2_9ce4_8422_2325u64;
        for bytes in [
            HIGHLIGHT_JS,
            HIGHLIGHT_CSS.as_bytes(),
            MARKDOWN_CSS.as_bytes(),
            APP_JS,
            HLWORKER_JS,
            FORMATWORKER_CORE_JS,
            FORMATWORKER_JAVA_JS,
            WEB_TREE_SITTER_WASM,
            TREE_SITTER_JAVA_WASM,
            APP_CSS.as_bytes(),
            ROBOTO_NORMAL,
            ROBOTO_ITALIC,
            ROBOTO_MONO,
            MATERIAL_SYMBOLS_FONT,
            MATERIAL_SYMBOLS_UI_FONT,
        ] {
            for &byte in bytes {
                hash ^= u64::from(byte);
                hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
            }
        }
        format!("{hash:016x}")
    })
}

/// App stylesheet with the cache-busting asset version substituted into the
/// embedded @font-face URLs. The source CSS keeps a placeholder so the version
/// stays a single source of truth across fonts, icons and styles.
pub fn app_css() -> String {
    APP_CSS
        .replace("https://mirador.invalid", "")
        .replace("__MIRADOR_ASSET_VERSION__", asset_version())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn embedded_fonts_present() {
        assert!(ROBOTO_NORMAL.starts_with(b"wOF2"));
        assert!(ROBOTO_ITALIC.starts_with(b"wOF2"));
        assert!(ROBOTO_MONO.starts_with(b"wOF2"));
        assert!(MATERIAL_SYMBOLS_FONT.starts_with(b"wOF2"));
        assert!(MATERIAL_SYMBOLS_FONT.len() > 4_000_000);
        assert!(MATERIAL_SYMBOLS_UI_FONT.starts_with(b"wOF2"));
        assert!(MATERIAL_SYMBOLS_UI_FONT.len() < 200_000);
    }

    #[test]
    fn app_css_embeds_current_asset_version() {
        let css = app_css();
        assert!(!css.contains("__MIRADOR_ASSET_VERSION__"));
        assert!(css.contains(&format!("v={}", asset_version())));
        assert!(css.contains("/_assets/material-symbols-rounded.woff2"));
        assert!(css.contains("/_assets/material-symbols-rounded-ui.woff2"));
    }

    #[test]
    fn asset_version_is_stable_hex() {
        let version = asset_version();
        assert_eq!(version.len(), 16);
        assert!(version.chars().all(|ch| ch.is_ascii_hexdigit()));
        assert_eq!(version, asset_version());
    }
}

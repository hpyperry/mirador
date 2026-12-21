//! Complete offline package builder for the current Markdown document.
//!
//! The package keeps the root-relative directory layout, copies original
//! assets, renders reachable Markdown documents to offline HTML and copies
//! reachable HTML documents with their local links rewritten.

use crate::assets::{
    APP_CSS, HIGHLIGHT_CSS, HIGHLIGHT_JS, MARKDOWN_CSS, ROBOTO_ITALIC, ROBOTO_MONO, ROBOTO_NORMAL,
};
use crate::encoding;
use crate::render::render_markdown_with_sourcepos;
use std::collections::{BTreeMap, BTreeSet, VecDeque};
use std::io::Write;
use std::path::{Component, Path, PathBuf};

#[derive(Debug)]
pub struct BuiltPackage {
    pub temp: tempfile::TempPath,
    pub size: u64,
    pub files: usize,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DocKind {
    Markdown,
    Html,
    Dir,
}

fn decode_html_entities(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    let mut rest = value;
    while let Some(index) = rest.find('&') {
        out.push_str(&rest[..index]);
        let tail = &rest[index..];
        let Some(semicolon) = tail.find(';').filter(|&end| end <= 12) else {
            out.push('&');
            rest = &tail[1..];
            continue;
        };
        let entity = &tail[1..semicolon];
        let decoded = match entity {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" | "#39" | "#x27" | "#X27" => Some('\''),
            _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                u32::from_str_radix(&entity[2..], 16)
                    .ok()
                    .and_then(char::from_u32)
            }
            _ if entity.starts_with('#') => {
                entity[1..].parse::<u32>().ok().and_then(char::from_u32)
            }
            _ => None,
        };
        if let Some(decoded) = decoded {
            out.push(decoded);
            rest = &tail[semicolon + 1..];
        } else {
            out.push('&');
            rest = &tail[1..];
        }
    }
    out.push_str(rest);
    out
}

fn escape_html_attr(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for ch in value.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            _ => out.push(ch),
        }
    }
    out
}

fn normalize_relative(base_doc: &str, raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("//") {
        return None;
    }
    let path_part = trimmed.split(['#', '?']).next().unwrap_or("").trim();
    if path_part.is_empty() || path_part.starts_with("//") {
        return None;
    }
    if let Some(colon) = path_part.find(':') {
        let scheme = &path_part[..colon];
        if !scheme.is_empty()
            && scheme
                .chars()
                .next()
                .is_some_and(|ch| ch.is_ascii_alphabetic())
            && scheme
                .chars()
                .all(|ch| ch.is_ascii_alphanumeric() || matches!(ch, '+' | '-' | '.'))
        {
            return None;
        }
    }
    let decoded = percent_encoding::percent_decode_str(path_part)
        .decode_utf8_lossy()
        .replace('\\', "/");
    if decoded.contains('\0') {
        return None;
    }
    let candidate = if let Some(stripped) = decoded.strip_prefix('/') {
        PathBuf::from(stripped)
    } else {
        let parent = Path::new(base_doc).parent().unwrap_or(Path::new(""));
        parent.join(decoded)
    };
    let mut parts: Vec<String> = Vec::new();
    for component in candidate.components() {
        match component {
            Component::Normal(value) => parts.push(value.to_string_lossy().to_string()),
            Component::CurDir => {}
            Component::ParentDir => {
                parts.pop()?;
            }
            Component::RootDir | Component::Prefix(_) => return None,
        }
    }
    if parts.is_empty() {
        return None;
    }
    Some(parts.join("/"))
}

fn doc_kind(rel: &str) -> Option<DocKind> {
    let lower = rel.to_ascii_lowercase();
    if lower.ends_with(".md") || lower.ends_with(".markdown") {
        Some(DocKind::Markdown)
    } else if lower.ends_with(".html") || lower.ends_with(".htm") {
        Some(DocKind::Html)
    } else {
        None
    }
}

fn extract_html_refs(text: &str) -> Vec<String> {
    let mut refs = Vec::new();
    let bytes = text.as_bytes();
    let mut index = 0;
    while index < bytes.len() {
        let ch = bytes[index] as char;
        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = index;
            while index < bytes.len() && {
                let b = bytes[index] as char;
                b.is_ascii_alphanumeric() || b == '-' || b == '_'
            } {
                index += 1;
            }
            let name = &text[start..index];
            let lower = name.to_ascii_lowercase();
            let wanted = matches!(lower.as_str(), "href" | "src" | "poster" | "srcset");
            let mut cursor = index;
            while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                cursor += 1;
            }
            if wanted && cursor < bytes.len() && bytes[cursor] == b'=' {
                cursor += 1;
                while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                    cursor += 1;
                }
                if cursor < bytes.len() && (bytes[cursor] == b'"' || bytes[cursor] == b'\'') {
                    let quote = bytes[cursor] as char;
                    cursor += 1;
                    let value_start = cursor;
                    while cursor < bytes.len() && bytes[cursor] as char != quote {
                        cursor += 1;
                    }
                    let value = &text[value_start..cursor];
                    if lower == "srcset" {
                        for candidate in value.split(',') {
                            if let Some(url) = candidate.split_whitespace().next() {
                                refs.push(url.to_string());
                            }
                        }
                    } else {
                        refs.push(value.to_string());
                    }
                    index = cursor;
                }
            }
            continue;
        }
        index += 1;
    }
    refs
}

fn extract_markdown_refs(text: &str) -> Vec<String> {
    let mut refs = extract_html_refs(text);
    let bytes = text.as_bytes();
    let mut mode = 0u8; // 1 = ordinary link, 2 = code span, 3 = fence
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'`' {
            let tick = bytes[index] as char;
            let _ = tick;
            if index + 1 < bytes.len() && bytes[index + 1] == b'`' {
                mode = if mode == 3 { 0 } else { 3 };
                index += 2;
                continue;
            }
            mode = if mode == 2 {
                0
            } else if mode == 0 {
                2
            } else {
                mode
            };
            index += 1;
            continue;
        }
        if mode == 0 && bytes[index] == b'\n' {
            // reset inline code state at line end
            mode = mode.min(1);
            index += 1;
            continue;
        }
        if mode <= 1 && bytes[index] == b']' && index + 1 < bytes.len() && bytes[index + 1] == b'('
        {
            let mut cursor = index + 2;
            while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                cursor += 1;
            }
            let start = cursor;
            if cursor < bytes.len() && bytes[cursor] == b'<' {
                cursor += 1;
                let close_start = cursor;
                while cursor < bytes.len() && bytes[cursor] != b'>' {
                    cursor += 1;
                }
                refs.push(text[close_start..cursor.min(text.len())].to_string());
            } else {
                let mut depth = 0usize;
                while cursor < bytes.len() {
                    let Some(ch) = text[cursor..].chars().next() else {
                        break;
                    };
                    if ch == '(' {
                        depth += 1;
                    } else if ch == ')' && depth == 0 {
                        break;
                    } else if ch == ')' {
                        depth -= 1;
                    } else if ch.is_whitespace() {
                        break;
                    }
                    cursor += ch.len_utf8();
                }
                refs.push(text[start..cursor].to_string());
            }
            index = cursor;
            continue;
        }
        if mode == 2 && bytes[index] == b'`' {
            mode = 0;
        }
        let _ = mode;
        index += 1;
    }
    refs
}

fn extract_css_refs(text: &str) -> Vec<String> {
    let mut refs = Vec::new();
    let lower = text.to_ascii_lowercase();
    let mut index = 0;
    while let Some(found) = lower[index..].find("url(") {
        let start = index + found + 4;
        let Some(end_rel) = text[start..].find(')') else {
            break;
        };
        let value = text[start..start + end_rel]
            .trim()
            .trim_matches(['"', '\''])
            .trim();
        if !value.is_empty() {
            refs.push(value.to_string());
        }
        index = start + end_rel + 1;
    }
    let mut index = 0;
    while let Some(found) = lower[index..].find("@import") {
        let start = index + found + 7;
        let tail = &text[start..];
        let trimmed = tail.trim_start();
        let offset = start + (tail.len() - trimmed.len());
        let value = if let Some(rest) = trimmed.strip_prefix("url(") {
            rest.split(')')
                .next()
                .unwrap_or("")
                .trim()
                .trim_matches(['"', '\''])
        } else if let Some(rest) = trimmed.strip_prefix('"') {
            rest.split('"').next().unwrap_or("")
        } else if let Some(rest) = trimmed.strip_prefix('\'') {
            rest.split('\'').next().unwrap_or("")
        } else {
            ""
        };
        if !value.is_empty() {
            refs.push(value.to_string());
        }
        index = offset + value.len().max(1);
    }
    refs
}

fn read_decoded(path: &Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    let decoded = encoding::decode(&bytes, true)?;
    Some(decoded.text)
}

fn safe_file(root: &Path, root_canon: &Path, rel: &str) -> Option<PathBuf> {
    if rel
        .split('/')
        .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return None;
    }
    let path = root.join(rel);
    let canon = path.canonicalize().ok()?;
    if canon.starts_with(root_canon) && canon.is_file() {
        Some(canon)
    } else {
        None
    }
}

fn safe_dir(root: &Path, root_canon: &Path, rel: &str) -> Option<PathBuf> {
    if rel.is_empty()
        || rel
            .split('/')
            .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return None;
    }
    let path = root.join(rel);
    let canon = path.canonicalize().ok()?;
    if canon.starts_with(root_canon) && canon.is_dir() {
        Some(canon)
    } else {
        None
    }
}

fn relative_url(from_pkg: &str, target_pkg: &str) -> String {
    let from_parts: Vec<&str> = from_pkg.split('/').collect();
    let to_parts: Vec<&str> = target_pkg.split('/').collect();
    let from_dir = &from_parts[..from_parts.len().saturating_sub(1)];
    let to_dir = &to_parts[..to_parts.len().saturating_sub(1)];
    let mut common = 0;
    while common < from_dir.len() && common < to_dir.len() && from_dir[common] == to_dir[common] {
        common += 1;
    }
    let mut parts: Vec<String> = Vec::new();
    for _ in common..from_dir.len() {
        parts.push("..".to_string());
    }
    for part in &to_dir[common..] {
        parts.push((*part).to_string());
    }
    if let Some(last) = to_parts.last() {
        parts.push((*last).to_string());
    }
    if parts.is_empty() {
        ".".to_string()
    } else {
        parts.join("/")
    }
}

fn encode_url_segment(segment: &str) -> String {
    let mut out = String::with_capacity(segment.len());
    for ch in segment.chars() {
        if !ch.is_ascii() {
            out.push(ch);
            continue;
        }
        let encode = ch.is_ascii_control()
            || ch.is_ascii_whitespace()
            || matches!(
                ch,
                '%' | '#' | '?' | '&' | '"' | '\'' | '<' | '>' | '\\' | '`' | '{' | '}' | '|'
            );
        if encode {
            out.push_str(&format!("%{:02X}", ch as u8));
        } else {
            out.push(ch);
        }
    }
    out
}

fn encode_relative_url(path: &str) -> String {
    path.split('/')
        .map(|segment| {
            if segment == ".." || segment == "." {
                segment.to_string()
            } else {
                encode_url_segment(segment)
            }
        })
        .collect::<Vec<_>>()
        .join("/")
}

fn rewrite_url(
    current_rel: &str,
    current_pkg: &str,
    raw: &str,
    map: &BTreeMap<String, String>,
) -> String {
    let trimmed = raw.trim();
    let lower = trimmed.to_ascii_lowercase();
    if trimmed.is_empty()
        || trimmed.starts_with('#')
        || trimmed.starts_with("//")
        || lower.starts_with("data:")
        || lower.starts_with("blob:")
        || lower.starts_with("mailto:")
        || lower.starts_with("javascript:")
        || lower.starts_with("http://")
        || lower.starts_with("https://")
    {
        return trimmed.to_string();
    }
    let (before_hash, hash) = match trimmed.find('#') {
        Some(pos) => (&trimmed[..pos], &trimmed[pos..]),
        None => (trimmed, ""),
    };
    let (path_part, query) = match before_hash.find('?') {
        Some(pos) => (&before_hash[..pos], &before_hash[pos..]),
        None => (before_hash, ""),
    };
    let Some(target_rel) = normalize_relative(current_rel, path_part) else {
        return trimmed.to_string();
    };
    let Some(target_pkg) = map.get(&target_rel) else {
        return trimmed.to_string();
    };
    let rel_url = encode_relative_url(&relative_url(current_pkg, target_pkg));
    format!("{rel_url}{query}{hash}")
}

fn rewrite_srcset(
    current_rel: &str,
    current_pkg: &str,
    value: &str,
    map: &BTreeMap<String, String>,
) -> String {
    value
        .split(',')
        .map(|candidate| {
            let trimmed = candidate.trim();
            if trimmed.is_empty() {
                return String::new();
            }
            let mut parts = trimmed.split_whitespace();
            let url = parts.next().unwrap_or("");
            let descriptor = parts.collect::<Vec<_>>().join(" ");
            let rewritten = rewrite_url(current_rel, current_pkg, url, map);
            if descriptor.is_empty() {
                rewritten
            } else {
                format!("{rewritten} {descriptor}")
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

fn rewrite_html_text(
    text: &str,
    current_rel: &str,
    current_pkg: &str,
    map: &BTreeMap<String, String>,
) -> String {
    let mut out = String::with_capacity(text.len());
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        let ch = bytes[i] as char;
        if ch.is_ascii_alphabetic() || ch == '_' {
            let start = i;
            while i < bytes.len() && {
                let b = bytes[i] as char;
                b.is_ascii_alphanumeric() || b == '-' || b == '_'
            } {
                i += 1;
            }
            let name = &text[start..i];
            let lower = name.to_ascii_lowercase();
            out.push_str(name);
            if matches!(lower.as_str(), "href" | "src" | "poster" | "srcset") {
                let mut cursor = i;
                while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                    cursor += 1;
                }
                if cursor < bytes.len() && bytes[cursor] == b'=' {
                    out.push_str(&text[i..=cursor]);
                    cursor += 1;
                    while cursor < bytes.len() && bytes[cursor].is_ascii_whitespace() {
                        out.push(bytes[cursor] as char);
                        cursor += 1;
                    }
                    if cursor < bytes.len() && (bytes[cursor] == b'"' || bytes[cursor] == b'\'') {
                        let quote = bytes[cursor] as char;
                        out.push(quote);
                        cursor += 1;
                        let value_start = cursor;
                        while cursor < bytes.len() && bytes[cursor] as char != quote {
                            cursor += 1;
                        }
                        let value = decode_html_entities(&text[value_start..cursor]);
                        let rewritten = if lower == "srcset" {
                            rewrite_srcset(current_rel, current_pkg, &value, map)
                        } else {
                            rewrite_url(current_rel, current_pkg, &value, map)
                        };
                        out.push_str(&escape_html_attr(&rewritten));
                        if cursor < bytes.len() {
                            out.push(quote);
                            cursor += 1;
                        }
                        i = cursor;
                        continue;
                    }
                }
            }
            continue;
        }
        let c = text[i..].chars().next().unwrap();
        out.push(c);
        i += c.len_utf8();
    }
    out
}

fn rewrite_css_text(
    text: &str,
    current_rel: &str,
    current_pkg: &str,
    map: &BTreeMap<String, String>,
) -> String {
    let mut out = text.to_string();
    let lower = out.to_ascii_lowercase();
    let mut positions = Vec::new();
    let mut index = 0;
    while let Some(found) = lower[index..].find("url(") {
        let start = index + found + 4;
        let Some(end_rel) = out[start..].find(')') else {
            break;
        };
        let raw = out[start..start + end_rel].trim().to_string();
        let unquoted = raw.trim_matches(['"', '\'']).trim();
        positions.push((start, start + end_rel, unquoted.to_string()));
        index = start + end_rel + 1;
    }
    for (start, end, value) in positions.into_iter().rev() {
        let rewritten = rewrite_url(current_rel, current_pkg, &value, map);
        let escaped = rewritten.replace('\\', "\\\\").replace('"', "\\\"");
        out.replace_range(start..end, &format!("\"{escaped}\""));
    }
    out
}

fn base64_encode(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = if chunk.len() > 1 {
            u32::from(chunk[1])
        } else {
            0
        };
        let b2 = if chunk.len() > 2 {
            u32::from(chunk[2])
        } else {
            0
        };
        out.push(TABLE[((b0 >> 2) & 63) as usize] as char);
        out.push(TABLE[(((b0 << 4) | (b1 >> 4)) & 63) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[(((b1 << 2) | (b2 >> 6)) & 63) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(b2 & 63) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

fn strip_font_faces(css: &str) -> String {
    let mut out = String::with_capacity(css.len());
    let mut rest = css;
    while let Some(index) = rest.find("@font-face") {
        out.push_str(&rest[..index]);
        let after = &rest[index + "@font-face".len()..];
        if let Some(end) = after.find('}') {
            rest = &after[end + 1..];
        } else {
            rest = "";
        }
    }
    out.push_str(rest);
    out
}

/// 导出离线包时只内嵌文档实际会用到的字体：正体总是需要；斜体按 em/i 等
/// 元素决定；Roboto Mono 仅在出现代码/等宽元素时内嵌。
fn offline_fonts_css(need_italic: bool, need_mono: bool) -> String {
    let face = |family: &str, style: &str, weight: &str, bytes: &[u8]| {
        format!(
            "@font-face{{font-family:\"{family}\";font-style:{style};font-weight:{weight};font-display:swap;src:url(\"data:font/woff2;base64,{}\") format(\"woff2\");}}",
            base64_encode(bytes)
        )
    };
    let mut faces = vec![face("Roboto", "normal", "100 900", ROBOTO_NORMAL)];
    if need_italic {
        faces.push(face("Roboto", "italic", "100 900", ROBOTO_ITALIC));
    }
    if need_mono {
        faces.push(face("Roboto Mono", "normal", "100 700", ROBOTO_MONO));
    }
    faces.join("\n")
}

const OFFLINE_EXTRA_CSS: &str = "\nhtml, body { height: auto; overflow: visible; }\nhtml { background: var(--surface); }\nbody { margin: 0; background: var(--surface); color: var(--fg); }\nbody > .doc-prose { padding: 0 16px 48px; }\n.doc-prose .markdown-body { max-width: min(1200px, calc(100vw - 32px)); margin: 0 auto; padding: 25px 30px 40px; }\nhtml.no-export-js .copy-btn { display: none; }\n@media print { .code-bar, .copy-btn { display: none; } body > .doc-prose { padding: 0; } .doc-prose .markdown-body { max-width: none; padding: 0; } }\n";

const OFFLINE_PAGE_SCRIPT: &str = r#"<script>
(function () {
  document.documentElement.classList.remove('no-export-js');
  var NS = 'http://www.w3.org/2000/svg';
  var COPY_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
  function language(code) {
    var match = (code.className || '').match(/(?:^|\s)language-([\w-]+)/);
    return match ? match[1] : '代码';
  }
  function addCopyUi() {
    var codes = document.querySelectorAll('.markdown-body pre > code');
    for (var i = 0; i < codes.length; i += 1) {
      var code = codes[i];
      var pre = code.parentElement;
      var block = pre.closest('.code-block');
      if (!block) {
        block = document.createElement('div');
        block.className = 'code-block';
        pre.parentNode.insertBefore(block, pre);
        block.appendChild(pre);
      }
      var bar = document.createElement('div');
      bar.className = 'code-bar';
      var lang = document.createElement('span');
      lang.className = 'lang';
      lang.textContent = language(code);
      var button = document.createElement('button');
      button.className = 'copy-btn';
      button.type = 'button';
      button.setAttribute('aria-label', '复制代码');
      button.setAttribute('aria-live', 'polite');
      button.innerHTML = COPY_ICON + '<span class="copy-label">复制</span>';
      bar.appendChild(lang);
      bar.appendChild(button);
      block.insertBefore(bar, pre);
      if (window.hljs && /(?:^|\s)language-[\w-]+/.test(code.className || '') && (code.textContent || '').length <= 256 * 1024) {
        try { window.hljs.highlightElement(code); } catch (error) {}
      }
    }
  }
  function copyText(text, done) {
    function legacy() {
      var area = document.createElement('textarea');
      area.value = text;
      area.setAttribute('readonly', '');
      area.style.position = 'fixed';
      area.style.top = '-1000px';
      document.body.appendChild(area);
      area.select();
      var ok = false;
      try { ok = document.execCommand('copy'); } catch (error) {}
      area.remove();
      if (!ok) throw new Error('copy failed');
    }
    done = done || legacy;
    return done();
  }
  function setIcon(button, state) {
    var svg = button.querySelector('svg');
    if (!svg) return;
    while (svg.firstChild) svg.removeChild(svg.firstChild);
    if (state === 'copied') {
      var check = document.createElementNS(NS, 'path');
      check.setAttribute('d', 'M20 6 9 17l-5-5');
      svg.appendChild(check);
      return;
    }
    if (state === 'failed') {
      var cross = document.createElementNS(NS, 'path');
      cross.setAttribute('d', 'M4 4l16 16M20 4 4 20');
      svg.appendChild(cross);
      return;
    }
    var rect = document.createElementNS(NS, 'rect');
    rect.setAttribute('x', '9');
    rect.setAttribute('y', '9');
    rect.setAttribute('width', '11');
    rect.setAttribute('height', '11');
    rect.setAttribute('rx', '2');
    svg.appendChild(rect);
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1');
    svg.appendChild(path);
  }
  function setState(button, state) {
    var label = button.querySelector('.copy-label');
    button.setAttribute('data-copy-state', state);
    if (label) label.textContent = state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : '复制';
    if (!button.__miradorCopyAria) button.__miradorCopyAria = button.getAttribute('aria-label') || '复制代码';
    button.setAttribute('aria-label', state === 'copied' ? '已复制' : state === 'failed' ? '复制失败' : button.__miradorCopyAria);
    setIcon(button, state);
    if (button.__miradorCopyTimer) window.clearTimeout(button.__miradorCopyTimer);
    if (state === 'idle') {
      button.__miradorCopyTimer = 0;
      return;
    }
    button.__miradorCopyTimer = window.setTimeout(function () { setState(button, 'idle'); }, 3000);
  }
  document.addEventListener('click', function (event) {
    var button = event.target && event.target.closest ? event.target.closest('.copy-btn') : null;
    if (!button) return;
    var block = button.closest('.code-block');
    var code = block ? block.querySelector('pre > code') : null;
    if (!code) return;
    var text = code.textContent || '';
    function finish(ok) { setState(button, ok ? 'copied' : 'failed'); }
    if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(function () { finish(true); }, function () {
        try { copyText(text); finish(true); } catch (error) { finish(false); }
      });
    } else {
      try { copyText(text); finish(true); } catch (error) { finish(false); }
    }
  });
  addCopyUi();
})();
</script>"#;

#[derive(Clone)]
struct HtmlAttr {
    name: String,
    value_start: usize,
    value_end: usize,
}

fn tag_end(lower: &str, start: usize) -> Option<usize> {
    let bytes = lower.as_bytes();
    let mut quote = 0u8;
    let mut index = start + 1;
    while index < bytes.len() {
        let byte = bytes[index];
        if quote != 0 {
            if byte == quote {
                quote = 0;
            }
        } else if byte == b'"' || byte == b'\'' {
            quote = byte;
        } else if byte == b'>' {
            return Some(index + 1);
        }
        index += 1;
    }
    None
}

fn parse_html_attrs(tag: &str, tag_lower: &str) -> Vec<HtmlAttr> {
    let bytes = tag_lower.as_bytes();
    let mut attrs = Vec::new();
    let mut index = 0usize;
    // Skip `<meta`
    while index < bytes.len() && bytes[index] != b'>' {
        while index < bytes.len()
            && (bytes[index].is_ascii_whitespace() || matches!(bytes[index], b'/' | b'>'))
        {
            index += 1;
        }
        if index >= bytes.len() || bytes[index] == b'>' {
            break;
        }
        let name_start = index;
        while index < bytes.len()
            && !bytes[index].is_ascii_whitespace()
            && !matches!(bytes[index], b'=' | b'>' | b'/')
        {
            index += 1;
        }
        if index == name_start {
            index += 1;
            continue;
        }
        let name = tag_lower[name_start..index].to_string();
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        if index >= bytes.len() || bytes[index] != b'=' {
            continue;
        }
        index += 1;
        while index < bytes.len() && bytes[index].is_ascii_whitespace() {
            index += 1;
        }
        if index >= bytes.len() || bytes[index] == b'>' {
            break;
        }
        let (value_start, value_end) = if bytes[index] == b'"' || bytes[index] == b'\'' {
            let quote = bytes[index];
            index += 1;
            let start = index;
            while index < bytes.len() && bytes[index] != quote {
                index += 1;
            }
            let end = index;
            if index < bytes.len() {
                index += 1;
            }
            (start, end)
        } else {
            let start = index;
            while index < bytes.len() && !bytes[index].is_ascii_whitespace() && bytes[index] != b'>'
            {
                index += 1;
            }
            (start, index)
        };
        let _ = tag;
        attrs.push(HtmlAttr {
            name,
            value_start,
            value_end,
        });
    }
    attrs
}

fn charset_value_range(tag: &str, tag_lower: &str, attrs: &[HtmlAttr]) -> Option<(usize, usize)> {
    if let Some(attr) = attrs.iter().find(|attr| attr.name == "charset")
        && attr.value_end >= attr.value_start
    {
        return Some((attr.value_start, attr.value_end));
    }
    let http_equiv = attrs
        .iter()
        .find(|attr| attr.name == "http-equiv")
        .map(|attr| {
            tag_lower[attr.value_start..attr.value_end]
                .trim()
                .to_string()
        });
    if http_equiv.as_deref() != Some("content-type") {
        return None;
    }
    let content = attrs
        .iter()
        .find(|attr| {
            attr.name == "content"
                && tag_lower[attr.value_start..attr.value_end]
                    .to_ascii_lowercase()
                    .contains("charset")
        })
        .cloned()?;
    let _ = tag;
    let value_lower = tag_lower[..].to_string();
    let search_start = content.value_start;
    let search_end = content.value_end;
    let local = &tag_lower[search_start..search_end];
    let pos = local.find("charset")?;
    let mut cursor = search_start + pos + "charset".len();
    let bytes = value_lower.as_bytes();
    while cursor < search_end && bytes[cursor].is_ascii_whitespace() {
        cursor += 1;
    }
    if cursor >= search_end || bytes[cursor] != b'=' {
        return None;
    }
    cursor += 1;
    while cursor < search_end && bytes[cursor].is_ascii_whitespace() {
        cursor += 1;
    }
    if cursor >= search_end {
        return None;
    }
    if bytes[cursor] == b'"' || bytes[cursor] == b'\'' {
        let quote = bytes[cursor];
        let value_start = cursor + 1;
        let value_end = tag_lower[value_start..search_end]
            .find(quote as char)
            .map(|offset| value_start + offset)
            .unwrap_or(search_end);
        return Some((value_start, value_end));
    }
    let value_end = tag_lower[cursor..search_end]
        .find(|ch: char| ch.is_ascii_whitespace() || ch == ';')
        .map(|offset| cursor + offset)
        .unwrap_or(search_end);
    Some((cursor, value_end))
}

fn find_insert_after_tag(lower: &str, name: &str) -> Option<usize> {
    let needle = format!("<{name}");
    let mut search = 0usize;
    while let Some(pos) = lower[search..].find(&needle) {
        let start = search + pos;
        let after = start + needle.len();
        let boundary = lower[after..].chars().next();
        if boundary.is_none_or(|ch| ch.is_ascii_whitespace() || ch == '>' || ch == '/') {
            return tag_end(lower, start);
        }
        search = after;
    }
    None
}

fn normalize_html_charset(text: &str) -> String {
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len() + 64);
    let mut cursor = 0usize;
    let mut found = false;
    let bytes = lower.as_bytes();
    let mut index = 0usize;
    while index < bytes.len() {
        if bytes[index] != b'<' {
            index += 1;
            continue;
        }
        if lower[index..].starts_with("<!--") {
            if let Some(end) = lower[index + 4..].find("-->") {
                index += 4 + end + 3;
            } else {
                break;
            }
            continue;
        }
        let name_start = index + 1;
        if lower[name_start..].starts_with("meta") {
            let after = name_start + 4;
            let boundary = lower[after..].chars().next();
            if boundary.is_none_or(|ch| ch.is_ascii_whitespace() || ch == '>' || ch == '/')
                && let Some(end) = tag_end(&lower, index)
            {
                let tag = &text[index..end];
                let tag_lower = &lower[index..end];
                let attrs = parse_html_attrs(tag, tag_lower);
                if let Some((value_start, value_end)) = charset_value_range(tag, tag_lower, &attrs)
                {
                    found = true;
                    out.push_str(&text[cursor..index]);
                    out.push_str(&tag[..value_start]);
                    out.push_str("utf-8");
                    out.push_str(&tag[value_end..]);
                    cursor = end;
                }
                index = end;
                continue;
            }
        }
        if let Some(end) = tag_end(&lower, index) {
            index = end;
            continue;
        }
        index += 1;
    }
    out.push_str(&text[cursor..]);
    if found {
        return out;
    }
    let mut result = out;
    let lower_result = result.to_ascii_lowercase();
    let insert = find_insert_after_tag(&lower_result, "head")
        .or_else(|| find_insert_after_tag(&lower_result, "html"))
        .or_else(|| {
            let pos = lower_result.find("<!doctype")?;
            tag_end(&lower_result, pos)
        })
        .unwrap_or(0);
    result.insert_str(insert, "<meta charset=\"utf-8\">");
    result
}
fn markdown_page_path(rel: &str, entry_rel: &str) -> String {
    if rel == entry_rel {
        "index.html".to_string()
    } else {
        format!("{rel}.html")
    }
}

fn package_path(rel: &str, kind: Option<DocKind>, entry_rel: &str) -> String {
    match kind {
        Some(DocKind::Markdown) => markdown_page_path(rel, entry_rel),
        Some(DocKind::Dir) => format!("{rel}/index.html"),
        _ => rel.to_string(),
    }
}

fn unique_package_path(candidate: String, used: &mut BTreeSet<String>) -> String {
    if used.insert(candidate.clone()) {
        return candidate;
    }
    let slash = candidate.rfind('/').map(|index| index + 1).unwrap_or(0);
    let dot = candidate[slash..].rfind('.').map(|index| slash + index);
    let (stem, ext) = match dot {
        Some(index) if index > slash => (&candidate[..index], &candidate[index..]),
        _ => (candidate.as_str(), ""),
    };
    let mut counter = 1usize;
    loop {
        let next = format!("{stem}.{counter}{ext}");
        if used.insert(next.clone()) {
            return next;
        }
        counter += 1;
    }
}

/// Build a simple semantic directory listing reused by offline export pages
/// and link discovery.
fn dir_listing_html(root: &Path, root_canon: &Path, rel: &str) -> Option<String> {
    let dir = safe_dir(root, root_canon, rel)?;
    let mut entries: Vec<(bool, String)> = Vec::new();
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        let is_dir = entry.file_type().map(|kind| kind.is_dir()).unwrap_or(false);
        if is_dir && matches!(name.as_str(), "node_modules" | "target") {
            continue;
        }
        entries.push((is_dir, name));
    }
    entries.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let name = rel.rsplit('/').next().unwrap_or(rel);
    let mut html = format!("<h1>{}/</h1>", escape_html_attr(name));
    if entries.is_empty() {
        html.push_str("<p>这个目录是空的。</p>");
        return Some(html);
    }
    html.push_str("<ul>");
    let rel_encoded = rel
        .split('/')
        .map(encode_url_segment)
        .collect::<Vec<_>>()
        .join("/");
    for (is_dir, entry) in entries {
        let suffix = if is_dir { "/" } else { "" };
        let href = format!("/{rel_encoded}/{}{suffix}", encode_url_segment(&entry));
        html.push_str(&format!(
            "<li><a href=\"{}\">{}{}</a></li>",
            escape_html_attr(&href),
            escape_html_attr(&entry),
            suffix
        ));
    }
    html.push_str("</ul>");
    Some(html)
}

/// Build the complete zip package. `entry_rel` is the Markdown document
/// currently open in the browser.
pub fn build_zip(
    root: &Path,
    entry_rel: &str,
    follow_links: bool,
    _style: &str,
    theme: &str,
    palette: &str,
) -> std::io::Result<BuiltPackage> {
    let root_canon = root.canonicalize().unwrap_or_else(|_| root.to_path_buf());
    let entry_rel = entry_rel.trim_start_matches('/').to_string();
    let mut docs: Vec<(String, DocKind)> = Vec::new();
    let mut assets: BTreeSet<String> = BTreeSet::new();
    let mut seen_docs: BTreeSet<String> = BTreeSet::new();
    let mut seen_assets: BTreeSet<String> = BTreeSet::new();
    let mut needs_italic = false;
    let mut needs_mono = false;
    let mut queue: VecDeque<(String, DocKind)> = VecDeque::new();
    if let Some(kind) = doc_kind(&entry_rel)
        && kind == DocKind::Markdown
    {
        queue.push_back((entry_rel.clone(), kind));
        seen_docs.insert(entry_rel.clone());
    }
    while let Some((rel, kind)) = queue.pop_front() {
        docs.push((rel.clone(), kind));
        let text = match kind {
            DocKind::Markdown => {
                let Some(path) = safe_file(root, &root_canon, &rel) else {
                    continue;
                };
                match read_decoded(&path) {
                    Some(source) => render_markdown_with_sourcepos(&source, &rel),
                    None => continue,
                }
            }
            DocKind::Html => {
                let Some(path) = safe_file(root, &root_canon, &rel) else {
                    continue;
                };
                read_decoded(&path).unwrap_or_default()
            }
            DocKind::Dir => match dir_listing_html(root, &root_canon, &rel) {
                Some(html) => html,
                None => continue,
            },
        };
        let lower = text.to_ascii_lowercase();
        needs_italic |= lower.contains("<em")
            || lower.contains("<i>")
            || lower.contains("<i ")
            || lower.contains("<cite")
            || lower.contains("<var")
            || lower.contains("<dfn");
        needs_mono |= lower.contains("<code")
            || lower.contains("<pre")
            || lower.contains("<kbd")
            || lower.contains("<samp");
        let refs = if kind == DocKind::Markdown {
            extract_markdown_refs(&text)
        } else {
            extract_html_refs(&text)
        };
        for raw in refs {
            let raw = decode_html_entities(&raw);
            let Some(target) = normalize_relative(&rel, &raw) else {
                continue;
            };
            if let Some(target_path) = safe_file(root, &root_canon, &target) {
                match doc_kind(&target) {
                    Some(target_kind) if follow_links => {
                        if seen_docs.insert(target.clone()) {
                            queue.push_back((target.clone(), target_kind));
                        }
                    }
                    Some(_) => {
                        // Untrusted roots do not follow linked documents.
                    }
                    None => {
                        if seen_assets.insert(target.clone()) {
                            assets.insert(target.clone());
                            if target.to_ascii_lowercase().ends_with(".css")
                                && let Some(css) = read_decoded(&target_path)
                            {
                                for css_raw in extract_css_refs(&css) {
                                    let Some(css_target) = normalize_relative(&target, &css_raw)
                                    else {
                                        continue;
                                    };
                                    if safe_file(root, &root_canon, &css_target).is_some()
                                        && doc_kind(&css_target).is_none()
                                        && seen_assets.insert(css_target.clone())
                                    {
                                        assets.insert(css_target);
                                    }
                                }
                            }
                        }
                    }
                }
            } else if follow_links
                && safe_dir(root, &root_canon, &target).is_some()
                && seen_docs.insert(target.clone())
            {
                queue.push_back((target.clone(), DocKind::Dir));
            }
        }
    }

    let mut used_paths: BTreeSet<String> = BTreeSet::new();
    used_paths.insert("_mirador/offline.css".to_string());
    used_paths.insert("_mirador/highlight.min.js".to_string());
    let mut map: BTreeMap<String, String> = BTreeMap::new();
    for (rel, kind) in &docs {
        let candidate = package_path(rel, Some(*kind), &entry_rel);
        let target = unique_package_path(candidate, &mut used_paths);
        map.insert(rel.clone(), target);
    }
    for rel in &assets {
        let candidate = rel.clone();
        let target = unique_package_path(candidate, &mut used_paths);
        map.insert(rel.clone(), target);
    }

    let mut page_entries: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let css = format!(
        "{}
{}
{}
{}
{}",
        offline_fonts_css(needs_italic, needs_mono),
        strip_font_faces(APP_CSS),
        MARKDOWN_CSS,
        HIGHLIGHT_CSS,
        OFFLINE_EXTRA_CSS
    );
    page_entries.insert("_mirador/offline.css".to_string(), css.into_bytes());
    page_entries.insert(
        "_mirador/highlight.min.js".to_string(),
        HIGHLIGHT_JS.to_vec(),
    );

    let normalized_theme = if theme == "dark" { "dark" } else { "light" };
    let normalized_palette = match palette {
        "fog" | "moss" | "tide" | "clay" | "dusk" | "rose" => palette,
        _ => "tide",
    };

    for (rel, kind) in &docs {
        let pkg_path = map.get(rel).cloned().unwrap_or_else(|| rel.clone());
        match kind {
            DocKind::Markdown => {
                let Some(path) = safe_file(root, &root_canon, rel) else {
                    continue;
                };
                let Some(source) = read_decoded(&path) else {
                    continue;
                };
                let rendered = render_markdown_with_sourcepos(&source, rel);
                let rewritten = rewrite_html_text(&rendered, rel, &pkg_path, &map);
                let depth = pkg_path.matches('/').count();
                let prefix = "../".repeat(depth);
                let title = Path::new(rel)
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("document");
                let title = escape_html_attr(title);
                let page = format!(
                    "<!doctype html><html lang=\"zh-CN\" class=\"no-export-js\" data-theme=\"{normalized_theme}\" data-palette=\"{normalized_palette}\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{title}</title><link rel=\"stylesheet\" href=\"{prefix}_mirador/offline.css\"><script src=\"{prefix}_mirador/highlight.min.js\"></script></head><body><div class=\"doc-prose\" data-mirador-markdown=\"1\"><article class=\"markdown-body\">{rewritten}</article></div>{OFFLINE_PAGE_SCRIPT}</body></html>"
                );
                page_entries.insert(pkg_path, page.into_bytes());
            }
            DocKind::Html => {
                let Some(path) = safe_file(root, &root_canon, rel) else {
                    continue;
                };
                let Some(text) = read_decoded(&path) else {
                    continue;
                };
                let rewritten = rewrite_html_text(&text, rel, &pkg_path, &map);
                let rewritten = normalize_html_charset(&rewritten);
                page_entries.insert(pkg_path, rewritten.into_bytes());
            }
            DocKind::Dir => {
                let Some(listing) = dir_listing_html(root, &root_canon, rel) else {
                    continue;
                };
                let rewritten = rewrite_html_text(&listing, rel, &pkg_path, &map);
                let depth = pkg_path.matches('/').count();
                let prefix = "../".repeat(depth);
                let title = rel.rsplit('/').next().unwrap_or("目录");
                let title = escape_html_attr(title);
                let page = format!(
                    "<!doctype html><html lang=\"zh-CN\" class=\"no-export-js\" data-theme=\"{normalized_theme}\" data-palette=\"{normalized_palette}\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{title}</title><link rel=\"stylesheet\" href=\"{prefix}_mirador/offline.css\"><script src=\"{prefix}_mirador/highlight.min.js\"></script></head><body><div class=\"doc-prose\" data-mirador-markdown=\"1\"><article class=\"markdown-body\">{rewritten}</article></div>{OFFLINE_PAGE_SCRIPT}</body></html>"
                );
                page_entries.insert(pkg_path, page.into_bytes());
            }
        }
    }

    for rel in &assets {
        let Some(path) = safe_file(root, &root_canon, rel) else {
            continue;
        };
        if rel.to_ascii_lowercase().ends_with(".css") {
            let Some(text) = read_decoded(&path) else {
                continue;
            };
            let target = map.get(rel).cloned().unwrap_or_else(|| rel.clone());
            let rewritten = rewrite_css_text(&text, rel, &target, &map);
            page_entries.insert(target, rewritten.into_bytes());
        }
    }

    let mut temp = tempfile::Builder::new()
        .prefix("mirador-offline-")
        .suffix(".zip")
        .tempfile()?;
    let files_count = page_entries.len() + assets.len();
    {
        let mut writer = zip::ZipWriter::new(temp.as_file_mut());
        let file_options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .unix_permissions(0o644);
        for (name, bytes) in &page_entries {
            if name.ends_with(".css") && assets.contains(name) {
                // rewritten CSS already in page_entries
            }
            writer
                .start_file(name, file_options)
                .map_err(|e| std::io::Error::other(e.to_string()))?;
            writer.write_all(bytes)?;
        }
        for rel in &assets {
            if rel.to_ascii_lowercase().ends_with(".css") && page_entries.contains_key(rel) {
                continue;
            }
            let Some(path) = safe_file(root, &root_canon, rel) else {
                continue;
            };
            let Ok(mut file) = std::fs::File::open(path) else {
                continue;
            };
            let target = map.get(rel).cloned().unwrap_or_else(|| rel.clone());
            writer
                .start_file(&target, file_options)
                .map_err(|e| std::io::Error::other(e.to_string()))?;
            std::io::copy(&mut file, &mut writer)?;
        }
        writer
            .finish()
            .map_err(|e| std::io::Error::other(e.to_string()))?;
    }
    temp.as_file_mut().flush()?;
    let size = temp.as_file().metadata()?.len();
    let temp = temp.into_temp_path();
    Ok(BuiltPackage {
        temp,
        size,
        files: files_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn markdown_refs_preserve_multibyte_links() {
        let text = "<p><code>[说明](目录/标.md)</code> <a href=\"/目录/标.md\">中文</a></p>";
        let refs = extract_markdown_refs(text);
        assert!(refs.iter().any(|item| item == "目录/标.md"), "{refs:?}");
        assert!(refs.iter().any(|item| item == "/目录/标.md"), "{refs:?}");
    }

    #[test]
    fn build_zip_handles_chinese_markdown_links() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("目录")).unwrap();
        std::fs::write(root.join("目录").join("标.md"), "# 标\n").unwrap();
        std::fs::write(
            root.join("doc.md"),
            "# 文档\n\n[标](目录/标.md)\n\n`[说明](目录/标.md)`\n",
        )
        .unwrap();
        let built = build_zip(root, "doc.md", true, "xcode", "light", "tide").unwrap();
        assert!(built.size > 0);
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
        let names: Vec<String> = (0..archive.len())
            .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
            .collect();
        assert!(names.iter().any(|name| name == "index.html"), "{names:?}");
        assert!(
            names.iter().any(|name| name == "目录/标.md.html"),
            "{names:?}"
        );
        let mut index_html = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut index_html)
            .unwrap();
        assert!(
            index_html.contains("href=\"目录/标.md.html\""),
            "{index_html}"
        );
        assert!(!index_html.contains("data-style="), "{index_html}");
        let mut offline_css = String::new();
        std::io::Read::read_to_string(
            &mut archive.by_name("_mirador/offline.css").unwrap(),
            &mut offline_css,
        )
        .unwrap();
        assert!(offline_css.contains("@font-face"), "{offline_css:.200}");
        assert!(offline_css.contains("Roboto Mono"), "{offline_css:.200}");
        assert_eq!(
            offline_css.matches("data:font/woff2;base64,").count(),
            2,
            "offline css should embed normal + mono font faces for a doc with code"
        );
        assert_eq!(offline_css.matches("@font-face").count(), 2);
        assert!(!offline_css.contains("mirador.invalid"), "stale font host");
        assert!(
            !offline_css.contains("/_assets/roboto-latin-wght-normal.woff2"),
            "offline css should not reference server font URL"
        );
    }

    #[test]
    fn build_zip_exports_linked_directories_as_html() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("sub").join("child.md"), "# Child\n").unwrap();
        std::fs::write(root.join("guide.md"), "# Guide\n\n[子目录](sub/)\n").unwrap();
        let built = build_zip(root, "guide.md", true, "xcode", "light", "tide").unwrap();
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
        let names: Vec<String> = (0..archive.len())
            .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
            .collect();
        assert!(
            names.iter().any(|name| name == "sub/index.html"),
            "{names:?}"
        );
        assert!(
            names.iter().any(|name| name == "sub/child.md.html"),
            "{names:?}"
        );
        let mut guide = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut guide)
            .unwrap();
        assert!(guide.contains("href=\"sub/index.html\""), "{guide}");
        let mut sub = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("sub/index.html").unwrap(), &mut sub)
            .unwrap();
        assert!(sub.contains("href=\"child.md.html\""), "{sub}");
    }

    #[test]
    fn query_colon_and_entities_are_not_external_links() {
        assert_eq!(
            normalize_relative("docs/a.md", "b.md?t=12:30").as_deref(),
            Some("docs/b.md")
        );
        assert!(normalize_relative("docs/a.md", "https://example.com/x").is_none());
        assert!(normalize_relative("docs/a.md", "javascript:alert(1)").is_none());
        assert_eq!(
            normalize_relative("docs/a.md", "a&amp;b.md").as_deref(),
            Some("docs/a&amp;b.md")
        );
    }

    #[test]
    fn build_zip_decodes_gbk_html_and_escapes_titles() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (gbk_html, _, _) = encoding_rs::GBK.encode(
            "<!doctype html><html><head><meta charset=\"gbk\"><title>中文页面</title></head><body><a href=\"doc.md\">文档</a></body></html>",
        );
        std::fs::write(root.join("page.html"), &gbk_html).unwrap();
        std::fs::write(root.join("doc.md"), "# 文档\n\n[页面](page.html)\n").unwrap();
        std::fs::write(root.join("rock&roll.md"), "# title\n").unwrap();
        let built = build_zip(root, "doc.md", true, "xcode", "light", "tide").unwrap();
        // Linked GBK HTML should be decoded, have links rewritten and carry a UTF-8 meta.
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
        let names: Vec<String> = (0..archive.len())
            .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
            .collect();
        assert!(names.iter().any(|name| name == "page.html"), "{names:?}");
        assert!(names.iter().any(|name| name == "index.html"), "{names:?}");
        let mut page = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("page.html").unwrap(), &mut page)
            .unwrap();
        assert!(page.contains("charset=\"utf-8\""), "{page}");
        assert!(page.contains("index.html"), "{page}");
        assert!(page.contains("中文页面"), "{page}");
        let no_head = normalize_html_charset("<!doctype html><html><body>中文</body></html>");
        assert!(no_head.starts_with("<!doctype html>"), "{no_head}");
        assert!(no_head.contains("<meta charset=\"utf-8\">"), "{no_head}");
        let bare = normalize_html_charset("<html><body>中文</body></html>");
        assert!(bare.contains("<meta charset=\"utf-8\">"), "{bare}");
        let description = normalize_html_charset(
            "<html><head><meta name=\"description\" content=\"charset=gbk\"></head><body></body></html>",
        );
        assert!(
            description.contains("content=\"charset=gbk\""),
            "{description}"
        );
        assert!(
            description.contains("<meta charset=\"utf-8\">"),
            "{description}"
        );
        let http_equiv = normalize_html_charset(
            "<html><head><meta http-equiv=\"Content-Type\" content=\"text/html; charset=gbk\"></head></html>",
        );
        assert!(
            http_equiv.contains("content=\"text/html; charset=utf-8\""),
            "{http_equiv}"
        );

        assert_eq!(
            escape_html_attr("<b>\"'&.md"),
            "&lt;b&gt;&quot;&#39;&amp;.md"
        );
        let built_title = build_zip(root, "rock&roll.md", true, "xcode", "light", "tide").unwrap();
        let mut archive =
            zip::ZipArchive::new(std::fs::File::open(&built_title.temp).unwrap()).unwrap();
        let mut index = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut index)
            .unwrap();
        assert!(index.contains("<title>rock&amp;roll.md</title>"), "{index}");
        assert!(!index.contains("<title>rock&roll.md</title>"), "{index}");
    }

    #[test]
    fn build_zip_encodes_hash_and_ampersand_names() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("a#b.md"), "# hash\n").unwrap();
        std::fs::write(root.join("a&b.md"), "# amp\n").unwrap();
        std::fs::write(root.join("doc.md"), "[hash](a%23b.md) [amp](a&amp;b.md)\n").unwrap();
        let built = build_zip(root, "doc.md", true, "xcode", "light", "tide").unwrap();
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
        let mut index = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut index)
            .unwrap();
        assert!(index.contains("href=\"a%23b.md.html\""), "{index}");
        assert!(index.contains("href=\"a%26b.md.html\""), "{index}");
    }
    #[test]
    fn build_zip_avoids_package_path_collisions() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("index.md"), "# Entry\n\n[html](index.html)\n").unwrap();
        std::fs::write(
            root.join("index.html"),
            "<!doctype html><html><body><h1>HTML</h1></body></html>",
        )
        .unwrap();
        let built = build_zip(root, "index.md", true, "xcode", "light", "tide").unwrap();
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
        let names: Vec<String> = (0..archive.len())
            .map(|index| archive.by_index(index).unwrap().name().unwrap().to_string())
            .collect();
        assert!(names.iter().any(|name| name == "index.html"), "{names:?}");
        assert!(names.iter().any(|name| name == "index.1.html"), "{names:?}");
        let mut entry = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut entry)
            .unwrap();
        assert!(entry.contains(">Entry<"), "{entry}");
        assert!(entry.contains("index.1.html"), "{entry}");
        let mut html = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("index.1.html").unwrap(), &mut html)
            .unwrap();
        assert!(html.contains("<h1>HTML</h1>"), "{html}");
    }

    #[test]
    fn build_zip_directory_listing_encodes_special_names() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::create_dir_all(root.join("sub")).unwrap();
        std::fs::write(root.join("sub").join("a#b&c.md"), "# special\n").unwrap();
        std::fs::write(root.join("doc.md"), "# Doc\n\n[dir](sub/)\n").unwrap();
        let built = build_zip(root, "doc.md", true, "xcode", "light", "tide").unwrap();
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
        let mut listing = String::new();
        std::io::Read::read_to_string(
            &mut archive.by_name("sub/index.html").unwrap(),
            &mut listing,
        )
        .unwrap();
        assert!(listing.contains("a%23b%26c.md.html"), "{listing}");
    }

    #[test]
    fn build_zip_writes_selected_palette() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        std::fs::write(root.join("doc.md"), "# Doc\n").unwrap();
        let built = build_zip(root, "doc.md", true, "xcode", "dark", "rose").unwrap();
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
        let mut html = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut html)
            .unwrap();
        assert!(html.contains("data-theme=\"dark\""), "{html}");
        assert!(html.contains("data-palette=\"rose\""), "{html}");
        let built = build_zip(root, "doc.md", true, "xcode", "light", "unknown").unwrap();
        let mut archive = zip::ZipArchive::new(std::fs::File::open(&built.temp).unwrap()).unwrap();
        let mut html = String::new();
        std::io::Read::read_to_string(&mut archive.by_name("index.html").unwrap(), &mut html)
            .unwrap();
        assert!(html.contains("data-palette=\"tide\""), "{html}");
    }
}

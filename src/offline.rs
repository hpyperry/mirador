//! Complete offline package builder for the current Markdown document.
//!
//! The package keeps the root-relative directory layout, copies original
//! assets, renders reachable Markdown documents to offline HTML and copies
//! reachable HTML documents with their local links rewritten.

use crate::assets::{
    APP_CSS, HIGHLIGHT_CSS, HIGHLIGHT_JS, MARKDOWN_CSS, ROBOTO_ITALIC, ROBOTO_MONO, ROBOTO_NORMAL,
};
use crate::encoding;
use crate::html_escape::escape_html;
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
    let mut html = format!("<h1>{}/</h1>", escape_html(name));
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
            escape_html(&href),
            escape_html(&entry),
            suffix
        ));
    }
    html.push_str("</ul>");
    Some(html)
}

/// Build the complete zip package. `entry_rel` is the Markdown document
/// currently open in the browser.
/// Collected package contents: documents to render, assets to copy and the
/// package path for every source file.
struct PackagePlan {
    docs: Vec<(String, DocKind)>,
    assets: BTreeSet<String>,
    map: BTreeMap<String, String>,
    needs_italic: bool,
    needs_mono: bool,
}

/// Walk the entry document's link graph, collecting documents (when
/// `follow_links`) and assets, and note which font styles are needed.
fn collect_package_sources(
    root: &Path,
    root_canon: &Path,
    entry_rel: &str,
    follow_links: bool,
) -> (Vec<(String, DocKind)>, BTreeSet<String>, bool, bool) {
    let mut docs: Vec<(String, DocKind)> = Vec::new();
    let mut assets: BTreeSet<String> = BTreeSet::new();
    let mut seen_docs: BTreeSet<String> = BTreeSet::new();
    let mut seen_assets: BTreeSet<String> = BTreeSet::new();
    let mut needs_italic = false;
    let mut needs_mono = false;
    let mut queue: VecDeque<(String, DocKind)> = VecDeque::new();
    if let Some(kind) = doc_kind(entry_rel)
        && kind == DocKind::Markdown
    {
        queue.push_back((entry_rel.to_string(), kind));
        seen_docs.insert(entry_rel.to_string());
    }
    while let Some((rel, kind)) = queue.pop_front() {
        docs.push((rel.clone(), kind));
        let text = match kind {
            DocKind::Markdown => {
                let Some(path) = safe_file(root, root_canon, &rel) else {
                    continue;
                };
                match read_decoded(&path) {
                    Some(source) => render_markdown_with_sourcepos(&source, &rel),
                    None => continue,
                }
            }
            DocKind::Html => {
                let Some(path) = safe_file(root, root_canon, &rel) else {
                    continue;
                };
                read_decoded(&path).unwrap_or_default()
            }
            DocKind::Dir => match dir_listing_html(root, root_canon, &rel) {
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
            if let Some(target_path) = safe_file(root, root_canon, &target) {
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
                                    if safe_file(root, root_canon, &css_target).is_some()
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
                && safe_dir(root, root_canon, &target).is_some()
                && seen_docs.insert(target.clone())
            {
                queue.push_back((target.clone(), DocKind::Dir));
            }
        }
    }
    (docs, assets, needs_italic, needs_mono)
}

/// Assign every document and asset a collision-free package path.
fn package_path_map(
    docs: &[(String, DocKind)],
    assets: &BTreeSet<String>,
    entry_rel: &str,
) -> BTreeMap<String, String> {
    let mut used_paths: BTreeSet<String> = BTreeSet::new();
    used_paths.insert("_mirador/offline.css".to_string());
    used_paths.insert("_mirador/highlight.min.js".to_string());
    let mut map: BTreeMap<String, String> = BTreeMap::new();
    for (rel, kind) in docs {
        let candidate = package_path(rel, Some(*kind), entry_rel);
        let target = unique_package_path(candidate, &mut used_paths);
        map.insert(rel.clone(), target);
    }
    for rel in assets {
        let candidate = rel.clone();
        let target = unique_package_path(candidate, &mut used_paths);
        map.insert(rel.clone(), target);
    }
    map
}

/// Render every document and rewrite every CSS asset into its final bytes.
fn build_page_entries(
    root: &Path,
    root_canon: &Path,
    plan: &PackagePlan,
    theme: &str,
    palette: &str,
) -> BTreeMap<String, Vec<u8>> {
    let mut page_entries: BTreeMap<String, Vec<u8>> = BTreeMap::new();
    let css = format!(
        "{}
{}
{}
{}
{}",
        offline_fonts_css(plan.needs_italic, plan.needs_mono),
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

    let normalized_theme = crate::theme::normalize_export_theme(theme);
    let normalized_palette = crate::theme::normalize_palette(palette);

    for (rel, kind) in &plan.docs {
        let pkg_path = plan.map.get(rel).cloned().unwrap_or_else(|| rel.clone());
        match kind {
            DocKind::Markdown => {
                let Some(path) = safe_file(root, root_canon, rel) else {
                    continue;
                };
                let Some(source) = read_decoded(&path) else {
                    continue;
                };
                let rendered = render_markdown_with_sourcepos(&source, rel);
                let rewritten = rewrite_html_text(&rendered, rel, &pkg_path, &plan.map);
                let depth = pkg_path.matches('/').count();
                let prefix = "../".repeat(depth);
                let title = Path::new(rel)
                    .file_name()
                    .and_then(|name| name.to_str())
                    .unwrap_or("document");
                let title = escape_html(title);
                let page = offline_page_html(
                    &title,
                    &prefix,
                    &rewritten,
                    &normalized_theme,
                    &normalized_palette,
                );
                page_entries.insert(pkg_path, page.into_bytes());
            }
            DocKind::Html => {
                let Some(path) = safe_file(root, root_canon, rel) else {
                    continue;
                };
                let Some(text) = read_decoded(&path) else {
                    continue;
                };
                let rewritten = rewrite_html_text(&text, rel, &pkg_path, &plan.map);
                let rewritten = normalize_html_charset(&rewritten);
                page_entries.insert(pkg_path, rewritten.into_bytes());
            }
            DocKind::Dir => {
                let Some(listing) = dir_listing_html(root, root_canon, rel) else {
                    continue;
                };
                let rewritten = rewrite_html_text(&listing, rel, &pkg_path, &plan.map);
                let depth = pkg_path.matches('/').count();
                let prefix = "../".repeat(depth);
                let title = rel.rsplit('/').next().unwrap_or("目录");
                let title = escape_html(title);
                let page = offline_page_html(
                    &title,
                    &prefix,
                    &rewritten,
                    &normalized_theme,
                    &normalized_palette,
                );
                page_entries.insert(pkg_path, page.into_bytes());
            }
        }
    }

    for rel in &plan.assets {
        let Some(path) = safe_file(root, root_canon, rel) else {
            continue;
        };
        if rel.to_ascii_lowercase().ends_with(".css") {
            let Some(text) = read_decoded(&path) else {
                continue;
            };
            let target = plan.map.get(rel).cloned().unwrap_or_else(|| rel.clone());
            let rewritten = rewrite_css_text(&text, rel, &target, &plan.map);
            page_entries.insert(target, rewritten.into_bytes());
        }
    }
    page_entries
}

/// One standalone offline page around already rewritten content.
fn offline_page_html(
    title: &str,
    prefix: &str,
    content: &str,
    normalized_theme: &str,
    normalized_palette: &str,
) -> String {
    format!(
        "<!doctype html><html lang=\"zh-CN\" class=\"no-export-js\" data-theme=\"{normalized_theme}\" data-palette=\"{normalized_palette}\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width, initial-scale=1\"><title>{title}</title><link rel=\"stylesheet\" href=\"{prefix}_mirador/offline.css\"><script src=\"{prefix}_mirador/highlight.min.js\"></script></head><body><div class=\"doc-prose\" data-mirador-markdown=\"1\"><article class=\"markdown-body\">{content}</article></div>{OFFLINE_PAGE_SCRIPT}</body></html>"
    )
}

/// Write the collected entries and raw assets into a temporary zip.
fn write_package_zip(
    root: &Path,
    root_canon: &Path,
    plan: &PackagePlan,
    page_entries: BTreeMap<String, Vec<u8>>,
) -> std::io::Result<BuiltPackage> {
    let mut temp = tempfile::Builder::new()
        .prefix("mirador-offline-")
        .suffix(".zip")
        .tempfile()?;
    let files_count = page_entries.len() + plan.assets.len();
    {
        let mut writer = zip::ZipWriter::new(temp.as_file_mut());
        let file_options = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .unix_permissions(0o644);
        for (name, bytes) in &page_entries {
            if name.ends_with(".css") && plan.assets.contains(name) {
                // rewritten CSS already in page_entries
            }
            writer
                .start_file(name, file_options)
                .map_err(|e| std::io::Error::other(e.to_string()))?;
            writer.write_all(bytes)?;
        }
        for rel in &plan.assets {
            if rel.to_ascii_lowercase().ends_with(".css") && page_entries.contains_key(rel) {
                continue;
            }
            let Some(path) = safe_file(root, root_canon, rel) else {
                continue;
            };
            let Ok(mut file) = std::fs::File::open(path) else {
                continue;
            };
            let target = plan.map.get(rel).cloned().unwrap_or_else(|| rel.clone());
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
    let (docs, assets, needs_italic, needs_mono) =
        collect_package_sources(root, &root_canon, &entry_rel, follow_links);
    let map = package_path_map(&docs, &assets, &entry_rel);
    let plan = PackagePlan {
        docs,
        assets,
        map,
        needs_italic,
        needs_mono,
    };
    let page_entries = build_page_entries(root, &root_canon, &plan, theme, palette);
    write_package_zip(root, &root_canon, &plan, page_entries)
}

mod html;
mod rewrite;
use html::*;
use rewrite::*;
#[cfg(test)]
mod tests;

#[derive(Clone)]
pub(super) struct HtmlAttr {
    name: String,
    value_start: usize,
    value_end: usize,
}

pub(super) fn tag_end(lower: &str, start: usize) -> Option<usize> {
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

pub(super) fn parse_html_attrs(tag: &str, tag_lower: &str) -> Vec<HtmlAttr> {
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

pub(super) fn charset_value_range(
    tag: &str,
    tag_lower: &str,
    attrs: &[HtmlAttr],
) -> Option<(usize, usize)> {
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

pub(super) fn find_insert_after_tag(lower: &str, name: &str) -> Option<usize> {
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

pub(super) fn normalize_html_charset(text: &str) -> String {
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

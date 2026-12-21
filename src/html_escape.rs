//! Shared HTML escaping for page and offline templates.
//!
//! Escapes the five characters that matter in both element text and quoted
//! attribute values. Callers that build large HTML strings can append into an
//! existing buffer with [`escape_html_into`].

pub(crate) fn escape_html(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    escape_html_into(&mut out, value);
    out
}

pub(crate) fn escape_html_into(out: &mut String, value: &str) {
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
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn escapes_text_and_attribute_characters() {
        assert_eq!(escape_html("<b>\"'&.md"), "&lt;b&gt;&quot;&#39;&amp;.md");
        let mut out = String::from("prefix:");
        escape_html_into(&mut out, "a & b");
        assert_eq!(out, "prefix:a &amp; b");
    }
}

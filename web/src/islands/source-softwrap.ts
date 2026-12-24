/**
 * Soft-wrap support for very long source lines (#233).
 *
 * The server marks those pages with data-soft-wrap; this module wraps the
 * highlighted lines in block spans, keeps gutters aligned to the real wrapped
 * height, and re-runs #L<n> overlays after sizes change.
 */

const SOFT_WRAP_VOID_TAGS = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

/**
 * Split already-escaped/highlighted HTML at real newlines while closing and
 * reopening the span wrappers around the break. This lets soft-wrapped code
 * use block line elements without breaking multi-line hljs spans (#233).
 */
function splitHighlightedLines(html: string): string[] {
  const lines: string[] = [];
  const open: Array<{ token: string; name: string }> = [];
  let current = "";
  let i = 0;
  while (i < html.length) {
    if (html[i] === "<") {
      const end = html.indexOf(">", i);
      if (end < 0) {
        current += html.slice(i);
        break;
      }
      const token = html.slice(i, end + 1);
      const match = /^<(\/?)([A-Za-z][\w-]*)/.exec(token);
      if (match && match[1] === "/") {
        const index = open.map((entry) => entry.name).lastIndexOf(match[2].toLowerCase());
        if (index >= 0) open.splice(index, 1);
      } else if (
        match &&
        !SOFT_WRAP_VOID_TAGS.has(match[2].toLowerCase()) &&
        !token.endsWith("/>")
      ) {
        open.push({ token, name: match[2].toLowerCase() });
      }
      current += token;
      i = end + 1;
    } else if (html[i] === "\n") {
      current += open
        .slice()
        .reverse()
        .map((entry) => `</${entry.name}>`)
        .join("");
      lines.push(current);
      current = open.map((entry) => entry.token).join("");
      i += 1;
    } else {
      current += html[i];
      i += 1;
    }
  }
  lines.push(current);
  return lines;
}

function wrapSoftCode(code: HTMLElement): void {
  if (
    code.children.length > 0 &&
    Array.from(code.children).every((child) => child.classList.contains("source-text-line"))
  ) {
    return;
  }
  const lines = splitHighlightedLines(code.innerHTML);
  code.innerHTML = lines
    .map((line) => `<span class="source-text-line">${line}</span>`)
    .join("\n");
}

/** Give each gutter anchor the real height of its (possibly wrapped) line. */
function syncSoftGutter(code: HTMLElement): boolean {
  if (!code.getClientRects().length) return false;
  const host = code.closest<HTMLElement>(".source, .source-chunk");
  const gutter = host?.querySelector<HTMLElement>(".gutter");
  if (!host || !gutter) return false;
  const anchors = Array.from(gutter.querySelectorAll<HTMLElement>("a"));
  const lines = Array.from(code.children).filter(
    (child): child is HTMLElement => child.classList.contains("source-text-line"),
  );
  let changed = false;
  for (let i = 0; i < anchors.length && i < lines.length; i += 1) {
    const height = `${Math.round(lines[i].getBoundingClientRect().height)}px`;
    if (anchors[i].style.height !== height) {
      anchors[i].style.height = height;
      changed = true;
    }
  }
  return changed;
}

/**
 * Long source lines get per-line block wrappers after each (lazy) highlight
 * pass, and their gutter anchors are resized to keep numbers aligned. A
 * MutationObserver catches the async worker/highlight rewrites; a changed
 * line anchor re-runs the hash target overlay so #L<n> remains accurate.
 */
export function initSoftWrap(source: HTMLElement): void {
  let scheduled = 0;
  const refresh = (): void => {
    scheduled = 0;
    if (!source.isConnected || source.hidden) return;
    let changed = false;
    source
      .querySelectorAll<HTMLElement>(".source .code code, .source-chunk .code code")
      .forEach((code) => {
        wrapSoftCode(code);
        if (syncSoftGutter(code)) changed = true;
      });
    if (changed && window.location.hash) window.dispatchEvent(new Event("hashchange"));
  };
  const schedule = (): void => {
    if (!scheduled) scheduled = window.setTimeout(refresh, 0);
  };
  new MutationObserver(schedule).observe(source, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ["hidden"],
  });
  window.addEventListener("resize", schedule);
  schedule();
}

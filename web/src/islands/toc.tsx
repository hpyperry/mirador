import { createPortal } from "preact/compat";
import { render } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { Icon } from "../icons";
import { pushLayer } from "../ui/layers";

type HeadingLevel = 1 | 2 | 3 | 4 | 5 | 6;

interface Heading {
  id: string;
  text: string;
  level: HeadingLevel;
}

interface TocProps {
  headings: Heading[];
  inlineNav: HTMLElement | null;
  rail: HTMLElement;
}

interface Tip {
  text: string;
  top: number;
}

function collectHeadings(): Heading[] {
  const article = document.querySelector(".markdown-body");
  if (!article) return [];
  const headings = Array.from(
    article.querySelectorAll<HTMLElement>("h1, h2, h3, h4, h5, h6"),
  );
  return headings.map((heading, index) => {
    if (!heading.id) {
      const base = `toc-${index + 1}`;
      let id = base;
      let suffix = 1;
      while (document.getElementById(id)) {
        suffix += 1;
        id = `${base}-${suffix}`;
      }
      heading.id = id;
    }
    return {
      id: heading.id,
      text: (heading.textContent || "").trim(),
      level: Number(heading.tagName.slice(1)) as HeadingLevel,
    };
  });
}

/// The desktop shell keeps the main island fixed and scrolls its body.
/// Mobile falls back to document scrolling.
function contentScroller(): HTMLElement | null {
  const card = document.querySelector<HTMLElement>(".content-card");
  if (!card) return null;
  return getComputedStyle(card).overflowY === "auto" ? card : null;
}

/// TOC jumps are navigation, not decoration. Some embedded/older Chromium
/// builds stall or ignore smooth scrolling, so always jump immediately.
function scrollWindowTo(top: number): void {
  const scroller = contentScroller();
  if (scroller) {
    scroller.scrollTo({ top: Math.max(0, top), behavior: "auto" });
  } else {
    window.scrollTo({ top: Math.max(0, top), behavior: "auto" });
  }
}

function headingOffset(): number {
  const bar = document.querySelector<HTMLElement>(".topbar");
  return (bar?.getBoundingClientRect().height || 56) + 32;
}

/// The island head is sticky inside the main island; headings must land
/// below it. The rest of the page scrolls away.
function fixedHeadOffset(): number {
  const head = document.querySelector<HTMLElement>(".island-head");
  if (head && getComputedStyle(head).position === "sticky") {
    return head.getBoundingClientRect().height + 20;
  }
  return 20;
}

function scrollToHeading(id: string): number | null {
  const target = document.getElementById(id);
  if (!target) return null;
  const scroller = contentScroller();
  if (scroller) {
    const raw =
      scroller.scrollTop +
      target.getBoundingClientRect().top -
      scroller.getBoundingClientRect().top -
      fixedHeadOffset();
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const top = Math.max(0, Math.min(raw, max));
    scrollWindowTo(top);
    return top;
  }
  const raw =
    window.scrollY + target.getBoundingClientRect().top - headingOffset();
  const max = Math.max(
    0,
    document.documentElement.scrollHeight - window.innerHeight,
  );
  const top = Math.max(0, Math.min(raw, max));
  scrollWindowTo(top);
  return top;
}

function scrollToTop(): void {
  scrollWindowTo(0);
}

function TocLinks({
  headings,
  active,
  onSelect,
}: {
  headings: Heading[];
  active: string;
  onSelect: (id: string) => void;
}) {
  return (
    <>
      {headings.map((heading) => (
        <a
          key={heading.id}
          class={`toc-link toc-h${heading.level}${active === heading.id ? " active" : ""}`}
          href={`#${heading.id}`}
          data-target={heading.id}
          title={heading.text}
          onClick={(event) => {
            event.preventDefault();
            onSelect(heading.id);
          }}
        >
          {heading.text}
        </a>
      ))}
    </>
  );
}

/** Scroll-spy: keep the heading nearest the sticky offset active. */
function useScrollSpy(
  headings: Heading[],
  pendingSelectRef: { current: { id: string; top: number } | null },
  setActive: (updater: (current: string) => string) => void,
): void {
  useEffect(() => {
    let scheduled = false;
    function spy(): void {
      const bar = document.querySelector(".topbar");
      const scroller = contentScroller();
      const currentTop = scroller ? scroller.scrollTop : window.scrollY;
      const pending = pendingSelectRef.current;
      if (pending) {
        if (Math.abs(currentTop - pending.top) <= 2) {
          pendingSelectRef.current = null;
          return;
        }
        pendingSelectRef.current = null;
      }
      const offset = scroller
        ? scroller.getBoundingClientRect().top + fixedHeadOffset() + 14
        : (bar?.getBoundingClientRect().height || 56) + 34;
      let next = headings[0]?.id || "";
      for (const heading of headings) {
        const element = document.getElementById(heading.id);
        if (!element) continue;
        if (element.getBoundingClientRect().top <= offset) next = heading.id;
        else break;
      }
      if (headings.length > 0) {
        const root = document.documentElement;
        const atBottom = scroller
          ? scroller.scrollHeight - scroller.clientHeight > 0 &&
            scroller.scrollTop >=
              scroller.scrollHeight - scroller.clientHeight - 1
          : root.scrollHeight - window.innerHeight > 0 &&
            window.scrollY + window.innerHeight >= root.scrollHeight - 1;
        if (atBottom) next = headings[headings.length - 1].id;
      }
      setActive((current) => (current === next ? current : next));
    }
    function schedule(): void {
      if (scheduled) return;
      scheduled = true;
      window.requestAnimationFrame(() => {
        scheduled = false;
        spy();
      });
    }
    function onVisibility(): void {
      if (!document.hidden) spy();
    }
    let boundCard: HTMLElement | null = null;
    function bindScroller(): void {
      const next = contentScroller();
      if (next === boundCard) return;
      boundCard?.removeEventListener("scroll", schedule);
      boundCard = next;
      boundCard?.addEventListener("scroll", schedule, { passive: true });
    }
    function onLayout(): void {
      bindScroller();
      schedule();
    }
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", onLayout);
    const breakpoint = window.matchMedia("(max-width: 900px)");
    breakpoint.addEventListener("change", onLayout);
    document.addEventListener("visibilitychange", onVisibility);
    bindScroller();
    spy();
    return () => {
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", onLayout);
      breakpoint.removeEventListener("change", onLayout);
      boundCard?.removeEventListener("scroll", schedule);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [headings]);
}

/** Keep the active heading visible in the rail ticks, popover and island list. */
function useKeepActiveVisible(
  active: string,
  pinned: boolean,
  ticksRef: { current: HTMLElement | null },
  panelRef: { current: HTMLElement | null },
  islandListRef: { current: HTMLElement | null },
): void {
  useEffect(() => {
    const container = ticksRef.current;
    if (!container) return;
    const tick = container.querySelector<HTMLElement>(
      `.toc-tick[data-target="${CSS.escape(active)}"]`,
    );
    if (!tick) return;
    const box = container.getBoundingClientRect();
    const rect = tick.getBoundingClientRect();
    if (rect.top < box.top) container.scrollTop += rect.top - box.top;
    else if (rect.bottom > box.bottom)
      container.scrollTop += rect.bottom - box.bottom;
  }, [active]);

  useEffect(() => {
    if (!pinned) return;
    const panel = panelRef.current;
    if (!panel) return;
    const link = panel.querySelector<HTMLElement>(
      `.toc-link[data-target="${CSS.escape(active)}"]`,
    );
    if (!link) return;
    const panelRect = panel.getBoundingClientRect();
    const linkRect = link.getBoundingClientRect();
    if (linkRect.top < panelRect.top + 8)
      panel.scrollTop += linkRect.top - panelRect.top - 8;
    else if (linkRect.bottom > panelRect.bottom - 8)
      panel.scrollTop += linkRect.bottom - panelRect.bottom + 8;
  }, [active, pinned]);

  useEffect(() => {
    const container = islandListRef.current;
    if (!container) return;
    const link = container.querySelector<HTMLElement>(
      `.toc-link[data-target="${CSS.escape(active)}"]`,
    );
    if (!link) return;
    const box = container.getBoundingClientRect();
    const rect = link.getBoundingClientRect();
    if (rect.top < box.top) container.scrollTop += rect.top - box.top;
    else if (rect.bottom > box.bottom)
      container.scrollTop += rect.bottom - box.bottom;
  }, [active]);
}

function Toc({ headings, inlineNav, rail }: TocProps) {
  const [active, setActive] = useState(headings[0]?.id || "");
  const [pinned, setPinned] = useState(false);
  const [tip, setTip] = useState<Tip | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const ticksRef = useRef<HTMLDivElement>(null);
  const islandListRef = useRef<HTMLElement>(null);
  const pendingSelectRef = useRef<{ id: string; top: number } | null>(null);

  function close(restoreFocus = false): void {
    setPinned(false);
    setTip(null);
    if (restoreFocus) triggerRef.current?.focus();
  }

  function select(id: string): void {
    setActive(id);
    close();
    // Clicked TOC items near the end of a short page cannot scroll all the way
    // to the sticky offset; keep the clicked item active for the programmatic
    // scroll event instead of letting scroll-spy immediately revert it.
    const top = scrollToHeading(id);
    pendingSelectRef.current = top === null ? null : { id, top };
  }

  function showTip(heading: Heading, event: Event): void {
    const target = event.currentTarget as HTMLElement | null;
    if (!target) return;
    const railRect = rail.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    setTip({
      text: heading.text,
      top: rect.top - railRect.top + rect.height / 2,
    });
  }

  function hideTip(): void {
    setTip(null);
  }

  useScrollSpy(headings, pendingSelectRef, setActive);
  useLayoutEffect(() => {
    if (!pinned) return;
    return pushLayer({
      id: "toc-pop",
      contains: (target) => rail.contains(target),
      onDismiss: () => close(true),
    });
  }, [pinned]);

  useKeepActiveVisible(active, pinned, ticksRef, panelRef, islandListRef);
  useEffect(() => {
    const narrow = window.matchMedia("(max-width: 1099px)");
    function onNarrow(): void {
      if (narrow.matches) close();
    }
    narrow.addEventListener("change", onNarrow);
    return () => narrow.removeEventListener("change", onNarrow);
  }, []);

  return (
    <>
      <div class="toc-island" id="toc-island">
        <nav class="toc-island-list" aria-label="本页目录" ref={islandListRef}>
          <TocLinks headings={headings} active={active} onSelect={select} />
        </nav>
        <button class="toc-top" type="button" onClick={scrollToTop}>
          <span aria-hidden="true">↑</span>
          <span>回到顶部</span>
        </button>
      </div>
      <button
        ref={triggerRef}
        class="toc-rail-btn"
        type="button"
        aria-label="本页目录"
        aria-expanded={pinned}
        aria-pressed={pinned}
        title={pinned ? "收起本页目录" : "展开本页目录"}
        onClick={() => setPinned((current) => !current)}
      >
        <Icon name="toc" />
      </button>
      <div class="toc-ticks" ref={ticksRef}>
        {headings.map((heading) => (
          <button
            key={heading.id}
            class={`toc-tick is-h${heading.level}${active === heading.id ? " is-active" : ""}`}
            type="button"
            data-target={heading.id}
            aria-label={heading.text}
            title={heading.text}
            onPointerEnter={(event) => showTip(heading, event)}
            onPointerLeave={hideTip}
            onFocus={(event) => showTip(heading, event)}
            onBlur={hideTip}
            onClick={() => select(heading.id)}
          />
        ))}
      </div>
      {tip && (
        <div class="toc-tip" role="tooltip" style={{ top: `${tip.top}px` }}>
          {tip.text}
        </div>
      )}
      {pinned && (
        <div class="toc-pop" ref={panelRef}>
          <div class="toc-pop-head">
            <button
              class="toc-close"
              type="button"
              aria-label="收起本页目录"
              onClick={() => close(true)}
            >
              <Icon name="chevrons-right" />
            </button>
          </div>
          <nav class="toc-pop-list" aria-label="本页目录">
            <TocLinks headings={headings} active={active} onSelect={select} />
          </nav>
        </div>
      )}
      {inlineNav
        ? createPortal(
            <TocLinks headings={headings} active={active} onSelect={select} />,
            inlineNav,
          )
        : null}
    </>
  );
}

export function mountToc(): void {
  const rail = document.getElementById("toc-rail");
  const slot = document.getElementById("toc-slot");
  const inlineNav = slot?.querySelector<HTMLElement>(".toc-list") || null;
  const headings = collectHeadings();
  if (!headings.length) {
    if (rail) rail.hidden = true;
    if (slot) slot.hidden = true;
    document.getElementById("shell")?.classList.add("no-toc");
    delete document.body.dataset.hasToc;
    delete document.body.dataset.split;
    return;
  }
  document.body.dataset.hasToc = "1";
  document.body.dataset.split = "1";
  document.getElementById("shell")?.classList.remove("no-toc");
  if (rail) {
    rail.hidden = false;
    render(<Toc headings={headings} inlineNav={inlineNav} rail={rail} />, rail);
  }
  if (slot) {
    slot.hidden = false;
    const summary = slot.querySelector("summary");
    if (summary) summary.textContent = `本页目录（${headings.length}）`;
  }
}

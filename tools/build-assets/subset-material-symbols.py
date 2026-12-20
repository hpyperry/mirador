#!/usr/bin/env python3
"""Rebuild the small UI subset of Material Symbols Rounded.

The full 5 MB font stays embedded as fallback for unknown icon names; the
~54 KB subset contains every ligature referenced by server templates and
web/src/icons.tsx so the first paint already has icons.

Requires: pip install fonttools brotli

Usage:
  python3 tools/build-assets/subset-material-symbols.py
  node -e "..." # update the :is([data-icon=...]) list in app.css if the script reports missing names
"""

from pathlib import Path
import re
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

ROOT = Path(__file__).resolve().parents[2]
FULL = ROOT / "assets/fonts/material-symbols-rounded.woff2"
OUT = ROOT / "assets/fonts/material-symbols-rounded-ui.woff2"
CSS = ROOT / "web/src/styles/app.css"

EXTRA = {
    # meta_symbol() outputs and other dynamic icon references
    "description", "database", "translate", "format_list_numbered",
    "format_list_bulleted", "schedule", "folder", "code",
}


def collect_names():
    names = set(EXTRA)
    for pattern in ("src/**/*.rs", "web/src/**/*.ts", "web/src/**/*.tsx"):
        for path in ROOT.glob(pattern):
            text = path.read_text(encoding="utf-8")
            for match in re.findall(r'data-icon=\\*"([a-z0-9_]+)\\*"', text):
                names.add(match)
            for match in re.findall(r"data-icon=\\*'([a-z0-9_]+)\\*'", text):
                names.add(match)
            if path.name == "icons.tsx":
                for match in re.findall(r":\s*'([a-z0-9_]+)'", text):
                    names.add(match)
    return names


def main():
    full = TTFont(FULL)
    glyphs = set(full.getGlyphOrder())
    ligature_targets = {}
    for subtable in full["GSUB"].table.LookupList.Lookup[0].SubTable:
        for first, ligatures in subtable.ExtSubTable.ligatures.items():
            for ligature in ligatures:
                sequence = first + "".join(ligature.Component)
                sequence = sequence.replace("underscore", "_")
                ligature_targets[sequence] = ligature.LigGlyph

    wanted = sorted(collect_names())
    icon_names = []
    missing = []
    for name in wanted:
        if name in ligature_targets:
            icon_names.append(name)
        elif name in glyphs:
            icon_names.append(name)
        else:
            missing.append(name)
    if missing:
        print(f"skip names missing from full font: {', '.join(missing)}")

    css = CSS.read_text(encoding="utf-8")
    css_names = set(re.findall(r'\.icon\.material-symbols-rounded:is\((.*?)\)\s*\{', css, re.S))
    css_icon_names = set(re.findall(r'\[data-icon="([a-z0-9_]+)"\]', " ".join(css_names)))
    not_in_css = [name for name in icon_names if name not in css_icon_names]
    if not_in_css:
        print(f"add to app.css UI selector: {', '.join(not_in_css)}")

    letters = [chr(code) for code in range(ord("a"), ord("z") + 1)]
    extra_glyphs = ["space", "period", "underscore", "hyphen"]
    extra_glyphs += [
        f"digit_{word}" for word in
        ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"]
    ]
    targets = {ligature_targets.get(name, name) for name in icon_names}
    keep = set(letters) | set(extra_glyphs) | {".notdef"} | targets
    keep &= glyphs

    options = subset.Options()
    options.flavor = "woff2"
    options.layout_features = ["rlig"]
    options.layout_closure = False
    options.glyph_names = True
    options.hinting = False
    options.desubroutinize = True
    options.name_IDs = ["*"]
    options.notdef_outline = True
    options.ignore_missing_glyphs = True

    font = subset.load_font(str(FULL), options)
    subsetter = subset.Subsetter(options=options)
    subsetter.populate(glyphs=keep)
    subsetter.subset(font)
    subset.save_font(font, str(OUT), options)
    print(f"wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size} bytes, {len(icon_names)} icons)")


if __name__ == "__main__":
    sys.exit(main())

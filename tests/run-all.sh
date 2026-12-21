#!/usr/bin/env bash
# Run the full local acceptance suite in the same order as docs/testing/agent-guide.md.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

section() {
  local now
  now=$(date +%s)
  if [ -n "${LAST_SECTION_START:-}" ]; then
    printf '  (%ss)\n' "$((now - LAST_SECTION_START))"
  fi
  printf '\n== %s ==\n' "$1"
  LAST_SECTION_START=$now
}

section "web typecheck"
npm --prefix web run typecheck

section "rust fmt"
cargo fmt --all --check

section "rust clippy"
cargo clippy --all-targets -- -D warnings

section "rust tests"
cargo test

section "doc links"
node tests/check-doc-links.mjs

section "css baseline"
node tests/check-css-baseline.mjs

section "js baseline"
node tests/check-js-baseline.mjs

section "code standards"
node tests/check-code-standards.mjs

section "build release binary"
cargo build --release --quiet

section "feature suites"
node tests/run-feature.mjs

section "TTY trust"
bash tests/trust-tty.sh

section "source performance"
node tests/perf-source.mjs

section "artifact smoke"
bash tests/smoke-artifact.sh target/release/mirador

printf '\nALL LOCAL CHECKS PASSED\n'

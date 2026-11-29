#!/usr/bin/env bash
# Environment sanity check for local development, in the order a fresh clone hits it.
# Each check prints pass/fail/warn with the fix inline.
#
# Usage: `make doctor` (or scripts/doctor.sh). Exits 0 if every hard requirement passes;
# warnings don't fail the run.

set -uo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO"

FAILS=0
WARNS=0

# ANSI colors, off when stdout isn't a terminal or NO_COLOR is set.
if [[ -t 1 && -z "${NO_COLOR:-}" ]]; then
  C_BOLD=$'\033[1m'; C_DIM=$'\033[2m'
  C_GREEN=$'\033[32m'; C_YELLOW=$'\033[33m'; C_RED=$'\033[31m'
  C_RESET=$'\033[0m'
else
  C_BOLD=''; C_DIM=''; C_GREEN=''; C_YELLOW=''; C_RED=''; C_RESET=''
fi

pass() { printf '  %s[ok]%s   %s\n' "$C_GREEN" "$C_RESET" "$1"; }
fail() { printf '  %s[FAIL]%s %s\n' "$C_RED" "$C_RESET" "$1"; FAILS=$((FAILS + 1)); }
warn() { printf '  %s[warn]%s %s\n' "$C_YELLOW" "$C_RESET" "$1"; WARNS=$((WARNS + 1)); }
info() { printf '  %s[--]%s   %s\n' "$C_DIM" "$C_RESET" "$1"; }
section() { printf '\n%s%s%s\n' "$C_BOLD" "$1" "$C_RESET"; }

# --- Rust toolchain (every recipe needs this) -----------------------------------------------
section "Rust toolchain"
if ! command -v cargo >/dev/null 2>&1 && ! command -v rustup >/dev/null 2>&1; then
  fail "no cargo/rustup found — install via https://rustup.rs:  curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh"
else
  if command -v rustup >/dev/null 2>&1; then
    pass "rustup found ($(rustup --version 2>/dev/null | head -1))"
  else
    warn "cargo found but not via rustup — rust-toolchain.toml (pins 1.96) won't auto-apply; if builds complain about MSRV, install rustup instead"
  fi
  # Resolves (and via rustup installs) the pinned toolchain up front instead of mid-build.
  if VERSION_OUT="$(cargo --version 2>&1)"; then
    pass "cargo resolves: $VERSION_OUT"
  else
    fail "cargo failed to resolve a toolchain for this repo: $VERSION_OUT"
  fi
fi

# --- make itself (informational — you're running this via `make doctor` most likely) --------
# No version floor: the Makefile targets GNU Make 3.81, what Apple's CLT ship. This names
# `make` in case a non-CLT one is first on PATH.
section "make"
if command -v make >/dev/null 2>&1; then
  pass "make found ($(make --version 2>/dev/null | head -1))"
else
  warn "make not found — it ships with the Xcode Command Line Tools (run: xcode-select --install) or Linux's build-essential; cargo/cargo run still work without it."
fi

# --- Node + npm (needed to build and test obsidian-plugin/) ----------------------------------
# Version floor: the plugin's suite runs TypeScript with `node --experimental-strip-types`,
# which needs Node 22.6 or later.
section "Node.js + npm (Obsidian plugin)"
nvm_available() {
  [[ -n "${NVM_DIR:-}" && -s "${NVM_DIR}/nvm.sh" ]] || [[ -s "$HOME/.nvm/nvm.sh" ]]
}
node_install_hint() {
  if nvm_available; then
    echo "you have nvm — run: nvm install --lts && nvm use --lts"
  else
    echo "install via nvm (recommended: https://github.com/nvm-sh/nvm, then: nvm install --lts), https://nodejs.org, or: brew install node"
  fi
}
if command -v node >/dev/null 2>&1; then
  NODE_VERSION_STR="$(node --version)"
  NODE_MAJOR="${NODE_VERSION_STR#v}"
  NODE_MAJOR="${NODE_MAJOR%%.*}"
  if [[ "$NODE_MAJOR" =~ ^[0-9]+$ ]]; then
    if (( NODE_MAJOR >= 22 )); then
      pass "node found ($NODE_VERSION_STR)"
    else
      fail "node $NODE_VERSION_STR is too old — the plugin's test runner needs Node 22.6 or later; $(node_install_hint)"
    fi
  else
    pass "node found ($NODE_VERSION_STR)"
  fi
else
  fail "node not found — $(node_install_hint)"
fi
if command -v npm >/dev/null 2>&1; then
  pass "npm found ($(npm --version))"
else
  fail "npm not found — comes with Node; $(node_install_hint)"
fi
if [[ -d "obsidian-plugin/node_modules" ]] && [[ -n "$(ls -A obsidian-plugin/node_modules 2>/dev/null)" ]]; then
  pass "obsidian-plugin/node_modules present"
else
  fail "the plugin's dependencies are not installed — run: make plugin-install"
fi

# --- Platform native build toolchain (needed to compile candle and the bundled SQLite) ------
section "Platform build toolchain"
case "$(uname -s)" in
  Darwin)
    if xcode-select -p >/dev/null 2>&1; then
      pass "Xcode Command Line Tools installed ($(xcode-select -p))"
    else
      fail "Xcode Command Line Tools not found — run: xcode-select --install"
    fi
    ;;
  Linux)
    if command -v cc >/dev/null 2>&1; then
      pass "C compiler found ($(command -v cc))"
    else
      fail "no C compiler found — install your distribution's build tools (Debian/Ubuntu: sudo apt install build-essential)"
    fi
    ;;
  *)
    warn "unrecognized platform ($(uname -s)) — B2 is developed on macOS; native build prerequisites are unverified here"
    ;;
esac

# --- Optional: the real embedder's model cache (skip entirely with B2_EMBEDDER=fake) --------
section "Embedding model (optional — skip if you use B2_EMBEDDER=fake)"
case "$(uname -s)" in
  Darwin) MODEL_CACHE="$HOME/Library/Application Support/b2/models/BAAI_bge-base-en-v1.5" ;;
  Linux) MODEL_CACHE="${XDG_DATA_HOME:-$HOME/.local/share}/b2/models/BAAI_bge-base-en-v1.5" ;;
  *) MODEL_CACHE="" ;;
esac
if [[ -n "$MODEL_CACHE" && -f "$MODEL_CACHE/model.safetensors" ]]; then
  pass "default model (bge-base-en-v1.5) found in cache"
else
  warn "default model not found at the default cache path — this only checks the default location (a custom cache_dir in config.toml won't show up here); run: make init (idempotent — a no-op if already installed). Not needed if you run with B2_EMBEDDER=fake."
fi

# --- Optional: coverage tooling (`make coverage*`) ------------------------------------------
# Needs both the subcommand and its rustup component (per-toolchain, so it can be missing
# even when the binary is installed).
section "Coverage tooling (optional — needed by \`make coverage\`)"
if cargo llvm-cov --version >/dev/null 2>&1; then
  pass "cargo-llvm-cov found ($(cargo llvm-cov --version 2>/dev/null))"
else
  warn "cargo-llvm-cov not found — run: cargo install cargo-llvm-cov (or: brew install cargo-llvm-cov). Only needed for \`make coverage\`."
fi
if command -v rustup >/dev/null 2>&1; then
  if rustup component list --installed 2>/dev/null | grep -q '^llvm-tools'; then
    pass "llvm-tools-preview component installed"
  else
    warn "rustup component llvm-tools-preview missing — run: rustup component add llvm-tools-preview. Only needed for \`make coverage\`."
  fi
fi

# --- The installed binary and Obsidian (what daily use needs) --------------------------------
# The plugin runs the installed `b2`, never this checkout's target/ build.
section "Daily use (the installed b2 and Obsidian)"
if command -v b2 >/dev/null 2>&1; then
  pass "b2 found on PATH ($(command -v b2))"
else
  warn "b2 is not installed — run: make install. The Obsidian plugin needs it."
fi
if [[ "$(uname -s)" == "Darwin" ]]; then
  if [[ -d "/Applications/Obsidian.app" || -d "$HOME/Applications/Obsidian.app" ]]; then
    pass "Obsidian found"
  else
    warn "Obsidian not found in an Applications folder — the plugin runs inside it: https://obsidian.md"
  fi
fi

# --- Summary ---------------------------------------------------------------------------------
section "Summary"
if [[ "$FAILS" -eq 0 ]]; then
  printf '  %sAll required checks passed%s (%d warning(s)). Try: make check\n' "$C_GREEN" "$C_RESET" "$WARNS"
  exit 0
else
  printf '  %s%d check(s) failed%s, %d warning(s). Fix the [FAIL] items above, then re-run: make doctor\n' "$C_RED" "$FAILS" "$C_RESET" "$WARNS"
  exit 1
fi

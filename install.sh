#!/usr/bin/env bash
# Installs agent-gh into ~/.local/bin and configures the global commit-msg hook. Safe to rerun.
#
#   curl -fsSL https://raw.githubusercontent.com/johnrees/agent-gh/main/install.sh | bash
set -euo pipefail

REPO="johnrees/agent-gh"
RELEASES="${AGENT_GH_RELEASES:-https://github.com/$REPO/releases}"
VERSION="${AGENT_GH_VERSION:-latest}"
BIN="$HOME/.local/bin"

say() { printf 'agent-gh install: %s\n' "$*" >&2; }
die() { say "$*"; exit 1; }

case "$(uname -s)" in
  Darwin) os=darwin ;;
  Linux) os=linux ;;
  *) die "no agent-gh build for $(uname -s)" ;;
esac
case "$(uname -m)" in
  arm64 | aarch64) arch=arm64 ;;
  x86_64 | amd64) arch=x64 ;;
  *) die "no agent-gh build for $(uname -m)" ;;
esac

sha256() {
  if command -v sha256sum > /dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi
}
fetch() { curl -fsSL --retry 3 -o "$2" "$1"; }
listed() { awk -v f="$2" '$2 == f || $2 == "*" f { print $1; exit }' "$1"; }

tmp="$(mktemp -d)"
staged=""
trap 'rm -rf "$tmp"; [ -z "$staged" ] || rm -f "$staged"' EXIT
mkdir -p "$BIN"

place() {
  staged="$(mktemp "$(dirname "$2")/.$(basename "$2").XXXXXX")"
  cp "$1" "$staged"
  chmod 755 "$staged"
  mv -f "$staged" "$2"
  staged=""
}

asset="agent-gh-$os-$arch"
if [ "$VERSION" = latest ]; then base="$RELEASES/latest/download"; else base="$RELEASES/download/$VERSION"; fi
fetch "$base/$asset" "$tmp/$asset" || die "could not download $asset from $base"
fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS" || die "could not download SHA256SUMS from $base"
want="$(listed "$tmp/SHA256SUMS" "$asset")"
[ -n "$want" ] || die "SHA256SUMS lists no $asset"
[ "$(sha256 "$tmp/$asset")" = "$want" ] || die "$asset does not match SHA256SUMS; nothing was installed"

if [ -x "$BIN/agent-gh" ] && [ "$(sha256 "$BIN/agent-gh")" = "$want" ]; then
  say "$("$BIN/agent-gh" --version) at $BIN/agent-gh: already installed"
else
  chmod 755 "$tmp/$asset"
  "$tmp/$asset" --version > /dev/null || die "the downloaded $asset does not run on this machine"
  place "$tmp/$asset" "$BIN/agent-gh"
  say "installed $("$BIN/agent-gh" --version) at $BIN/agent-gh"
fi

case ":$PATH:" in
  *":$BIN:"*) ;;
  *) say "note: add $BIN to your PATH (e.g. export PATH=\"\$HOME/.local/bin:\$PATH\") so new shells find agent-gh" ;;
esac
export PATH="$BIN:$PATH"
"$BIN/agent-gh" install
"$BIN/agent-gh" doctor

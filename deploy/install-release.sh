#!/usr/bin/env bash
# Unpacks a release into a folder, installs its production packages and recreates the build's package links.
# Usage: install-release.sh <release.tgz> <folder>
set -euo pipefail
tgz="${1:?release file}"; dir="${2:?folder}"
mkdir -p "$dir"
tar -C "$dir" -xzf "$tgz"
cd "$dir"
npm ci --omit=dev --no-audit --no-fund --loglevel=error
mkdir -p .next/node_modules
while read -r link pkg; do
  [ -n "$link" ] || continue
  mkdir -p ".next/node_modules/$(dirname "$link")"
  depth="$(echo "$link" | tr -cd '/' | wc -c)"
  up="../.."; for _ in $(seq 1 "$depth"); do up="../$up"; done
  ln -sfn "$up/node_modules/$pkg" ".next/node_modules/$link"
  [ -e ".next/node_modules/$link" ] || { echo "missing package for $link"; exit 1; }
done < .next-links.txt
echo "installed release $(cat RELEASE) in $dir"

# --- prune old releases ---
# Keeps the newest KEEP_RELEASES releases (default 3), always counting the new one and the one `current` points to,
# so there is still a release to roll back to. KEEP_RELEASES=0 keeps everything. Only folders named like a git sha
# that hold a RELEASE file, inside the releases folder, are ever removed.
keep="${KEEP_RELEASES:-3}"
if [ "$keep" -gt 0 ]; then
  parent="$(cd "$dir/.." && pwd -P)"; new="$(cd "$dir" && pwd -P)"
  cur="$(readlink -f "${CURRENT_LINK:-$parent/../current}" 2>/dev/null || true)"
  n=1; [ -n "$cur" ] && [ "$cur" != "$new" ] && [ -d "$cur" ] && n=2
  for r in $(ls -1dt "$parent"/*/ 2>/dev/null); do
    r="${r%/}"; name="$(basename "$r")"
    if [ "$r" = "$new" ] || [ "$r" = "$cur" ]; then continue; fi
    if ! { [[ "$name" =~ ^[0-9a-f]{7,40}$ ]] && [ -f "$r/RELEASE" ] && [ "$(dirname "$r")" = "$parent" ]; }; then echo "left $r alone (not a release folder)"; continue; fi
    if [ "$n" -lt "$keep" ]; then n=$((n + 1)); continue; fi
    rm -rf -- "$r" && echo "removed old release $name"
  done
fi

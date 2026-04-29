#!/usr/bin/env bash
# Capture responsive screenshots of each prototype HTML page at three
# canonical viewports (desktop, tablet, mobile) using headless Chrome.
# Output → docs/designs/snapshots/<page>-<viewport>.png
#
# Usage: bash scripts/responsive-snapshots.sh

set -euo pipefail

CHROME="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PAGES_DIR="$ROOT/docs/claude designs/Command center"
OUT_DIR="$ROOT/docs/designs/snapshots"
mkdir -p "$OUT_DIR"

PAGES=(command activity context skills pains harness costs doctor)
declare -a VIEWPORTS=("1440x900" "768x1024" "375x812")

for page in "${PAGES[@]}"; do
  src="$PAGES_DIR/$page.html"
  if [ ! -f "$src" ]; then
    echo "skip · $page.html not found" >&2
    continue
  fi
  for vp in "${VIEWPORTS[@]}"; do
    w="${vp%x*}"
    h="${vp#*x}"
    out="$OUT_DIR/$page-$w.png"
    echo "snap · $page @ ${w}x${h} → $(basename "$out")"
    "$CHROME" \
      --headless=new \
      --disable-gpu \
      --hide-scrollbars \
      --no-sandbox \
      --window-size="$w,$h" \
      --screenshot="$out" \
      --virtual-time-budget=4000 \
      "file://$src" 2>/dev/null || echo "  ⚠ exit=$? on $page @ ${w}px"
  done
done

echo
echo "Done. Snapshots in $OUT_DIR"
ls -la "$OUT_DIR"

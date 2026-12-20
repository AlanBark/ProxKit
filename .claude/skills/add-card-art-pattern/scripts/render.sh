#!/bin/sh
# Draws a fill pattern across the card to a PNG at the pen's width, to look at with Read.
# usage: render.sh OUT.png PATTERN_ID ['{"key":value,...}'] [x,y,w,h crop in mm] [pen mm]
#   full card: 12 px/mm (756x1056); a crop is drawn 1200 px wide.
#   e.g. render.sh "$SCRATCH/music.png" music '{"style":1,"staff":8}'
#        render.sh "$SCRATCH/zoom.png" music '{}' 0,0,30,15
set -e
DIR=$(cd "$(dirname "$0")" && pwd)
ROOT=$(git -C "$DIR" rev-parse --show-toplevel)
OUT=$(cygpath -m "$1" 2>/dev/null || echo "$1")
BASE=${OUT%.png}
PARAMS=${3:-'{}'}
"$ROOT/node_modules/.bin/esbuild" "$DIR/preview.ts" --bundle --platform=node --format=esm \
    --outfile="$BASE.mjs" --log-level=error
SIZE=$(node "$BASE.mjs" "$BASE.svg" "$2" "$PARAMS" "${4:-}" "${5:-0.4}")
EDGE="/c/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"
[ -x "$EDGE" ] || EDGE="/c/Program Files/Microsoft/Edge/Application/msedge.exe"
"$EDGE" --headless=new --disable-gpu --hide-scrollbars --screenshot="$OUT" \
    --window-size="${SIZE% *},${SIZE#* }" "file:///$BASE.svg" >/dev/null 2>&1
rm -f "$BASE.mjs"
echo "$OUT"

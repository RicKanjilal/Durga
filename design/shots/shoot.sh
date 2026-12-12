#!/bin/sh
# Usage: shoot.sh NAME WIDTH,HEIGHT "query"   -> design/shots/NAME.png
D=$(cd "$(dirname "$0")/.." && pwd); P=$(mktemp -d)
timeout 90 firefox --headless --no-remote --profile "$P" --window-size="$2" --screenshot "$D/shots/$1.png" "file://$D/mockup/index.html?$3" >/dev/null 2>&1
rm -rf "$P"

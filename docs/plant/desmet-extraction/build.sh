#!/usr/bin/env bash
# Rebuild the improved Desmet extraction building document from the plans (headless CLI): ./build.sh [doc] [first-plan-number]
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
L="node $HERE/../../../server/bin/llull.cjs"
DOC="${1:-$HERE/desmet-extraction.llull.json}"
FIRST="${2:-01}"
if [ "$FIRST" = "01" ]; then rm -f "$DOC" "$DOC.bak"; fi
for plan in "$HERE"/plans/*.json; do
  n="$(basename "$plan" | cut -c1-2)"
  if [[ "$n" < "$FIRST" ]]; then continue; fi
  echo "== $(basename "$plan")"
  $L run "$plan" --doc "$DOC" --no-fit 2>&1 | grep -v '^\[llull\]' | grep -E 'FAIL|Plan |aborted' || true
done

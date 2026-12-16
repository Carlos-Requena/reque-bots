#!/usr/bin/env bash
set -euo pipefail

if [ "$#" -ne 5 ]; then
  echo "Usage: $0 <phase> <decision> <why> <evidence> <result>" >&2
  exit 1
fi

sanitize() {
  local value="${1//$'\t'/ }"
  value="${value//$'\r'/ }"
  value="${value//$'\n'/ }"
  value="${value#"${value%%[![:space:]]*}"}"
  case "$value" in
    =*|+*) value="'$value" ;;
    -*|@*) value="'$value" ;;
  esac
  printf '%s' "$value"
}

TS="$(date -Iseconds)"
PHASE="$(sanitize "$1")"
DECISION="$(sanitize "$2")"
WHY="$(sanitize "$3")"
EVIDENCE="$(sanitize "$4")"
RESULT="$(sanitize "$5")"

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
TSV_FILE="$SCRIPT_DIR/../decisions.tsv"

printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$TS" "$PHASE" "$DECISION" "$WHY" "$EVIDENCE" "$RESULT" >> "$TSV_FILE"

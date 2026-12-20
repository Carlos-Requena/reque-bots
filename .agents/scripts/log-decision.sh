#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo "Usage: $0 <phase> <decision> <why> <evidence> <result> <author> [--auditor <party>] [--ref <rN>]" >&2
  echo "Parties: owner, or provider:model with provider codex, claude or antigravity." >&2
  echo "pending_review opens a new submission and prints its ref; audit, accept, commit and withdraw rows pass it with --ref." >&2
  exit 1
}

[ "$#" -ge 6 ] || usage
AUDITOR=""
REF=""
ARGS=("$@")
i=6
while [ "$i" -lt "$#" ]; do
  case "${ARGS[$i]}" in
    --auditor) AUDITOR="${ARGS[$((i + 1))]:-}"; i=$((i + 2)) ;;
    --ref) REF="${ARGS[$((i + 1))]:-}"; i=$((i + 2)) ;;
    *) usage ;;
  esac
done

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

PHASE="$(sanitize "$1")"
if [ -z "${PHASE//[[:space:]]/}" ]; then
  echo "The phase is empty." >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
TSV_FILE="$SCRIPT_DIR/../decisions.tsv"
VALIDATOR="${DECISION_VALIDATOR:-$SCRIPT_DIR/../../scripts/check-features.mjs}"

node "$VALIDATOR" --append "$TSV_FILE" \
  "$(date -Iseconds)" "$PHASE" "$(sanitize "$2")" "$(sanitize "$3")" "$(sanitize "$4")" \
  "$(sanitize "$5")" "$(sanitize "$6")" "$(sanitize "$AUDITOR")" "$(sanitize "$REF")"

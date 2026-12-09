#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

find_es2abc() {
  if [[ -n "${ES2ABC:-}" && -x "${ES2ABC}" ]]; then
    echo "${ES2ABC}"
    return 0
  fi
  local candidates=(
    "/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/ets/build-tools/ets-loader/bin/ark/build-mac/bin/es2abc"
    "/Applications/DevEco-Studio.app/Contents/sdk/default/openharmony/js/build-tools/ace-loader/bin/ark/build-mac/bin/es2abc"
  )
  for c in "${candidates[@]}"; do
    if [[ -x "$c" ]]; then
      echo "$c"
      return 0
    fi
  done
  local found
  found="$(find "$HOME/Library/OpenHarmony" "$HOME/Library/Huawei" -name "es2abc" -type f 2>/dev/null | head -n 1 || true)"
  if [[ -n "$found" && -x "$found" ]]; then
    echo "$found"
    return 0
  fi
  return 1
}

ES2ABC_BIN="$(find_es2abc)" || {
  echo "error: es2abc not found. Set ES2ABC=/path/to/es2abc" >&2
  exit 1
}

echo "Using es2abc: ${ES2ABC_BIN}"
"${ES2ABC_BIN}" "${SCRIPT_DIR}/hook_install.js" --output "${SCRIPT_DIR}/install.abc"
"${ES2ABC_BIN}" "${SCRIPT_DIR}/hook_uninstall.js" --output "${SCRIPT_DIR}/uninstall.abc"
ls -lh "${SCRIPT_DIR}/install.abc" "${SCRIPT_DIR}/uninstall.abc"

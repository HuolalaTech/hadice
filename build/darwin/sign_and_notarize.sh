#!/usr/bin/env bash
# macOS Developer ID code signing & Apple notarization helper for Hadice.
#
# Usage:
#   bash build/darwin/sign_and_notarize.sh sign-app <path/to/Hadice.app>
#   bash build/darwin/sign_and_notarize.sh sign-and-notarize-dmg <path/to/Hadice.dmg> [path/to/Hadice.app]
#
# Configuration (environment variables take precedence over `.env.ci`):
#   APPLE_SIGN_IDENTITY     Developer ID Application identity in Keychain
#   APPLE_NOTARY_KEY_PATH   Path to App Store Connect AuthKey_*.p8
#   APPLE_NOTARY_KEY_ID     App Store Connect API Key ID
#   APPLE_NOTARY_ISSUER_ID  App Store Connect Issuer ID (UUID)
#   SKIP_NOTARIZE=true      Skip notarization even when credentials are present

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
ENTITLEMENTS="$SCRIPT_DIR/entitlements.plist"
ENV_FILE="$ROOT_DIR/.env.ci"

# Load fallback values from .env.ci without overriding already-set env vars
load_env_fallback() {
  [ -f "$ENV_FILE" ] || return 0
  while IFS= read -r raw_line || [ -n "$raw_line" ]; do
    line="${raw_line#"${raw_line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    [ -z "$line" ] && continue
    [[ "$line" == \#* ]] && continue
    line="${line#export }"
    [[ "$line" != *=* ]] && continue
    key="${line%%=*}"
    val="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    val="${val#"${val%%[![:space:]]*}"}"
    # Strip matching surrounding quotes
    if [[ "$val" == \"*\" && "${#val}" -ge 2 ]]; then
      val="${val:1:${#val}-2}"
    elif [[ "$val" == \'*\' && "${#val}" -ge 2 ]]; then
      val="${val:1:${#val}-2}"
    fi
    case "$key" in
      APPLE_SIGN_IDENTITY|APPLE_NOTARY_KEY_PATH|APPLE_NOTARY_KEY_ID|APPLE_NOTARY_ISSUER_ID)
        if [ -z "${!key:-}" ] && [ -n "$val" ]; then
          export "$key=$val"
        fi
        ;;
    esac
  done < "$ENV_FILE"
}

expand_tilde() {
  local p="$1"
  case "$p" in
    "~"*) printf '%s\n' "${HOME}${p#\~}" ;;
    *) printf '%s\n' "$p" ;;
  esac
}

sign_app() {
  local app_bundle="$1"
  if [ ! -d "$app_bundle" ]; then
    echo "Error: app bundle not found: $app_bundle" >&2
    exit 1
  fi

  if [ "$(uname -s)" != "Darwin" ]; then
    echo "Skipping macOS codesign on non-Darwin host."
    return 0
  fi

  if [ -z "${APPLE_SIGN_IDENTITY:-}" ]; then
    echo "APPLE_SIGN_IDENTITY not set; falling back to ad-hoc signing: $app_bundle"
    codesign --force --deep --sign - "$app_bundle"
    return 0
  fi

  echo "Signing nested macOS Mach-O binaries inside $app_bundle..."
  # Sign inside-out: nested Mach-O executables and .dylibs first, skipping ELF .so / DEX / JAR files
  local search_dirs=()
  [ -d "$app_bundle/Contents/Frameworks" ] && search_dirs+=("$app_bundle/Contents/Frameworks")
  [ -d "$app_bundle/Contents/Resources" ] && search_dirs+=("$app_bundle/Contents/Resources")

  if [ "${#search_dirs[@]}" -gt 0 ]; then
    while IFS= read -r -d '' file_path; do
      if file -b "$file_path" | grep -q "Mach-O"; then
        echo "  codesign: $file_path"
        codesign --force --options runtime --timestamp \
          --sign "$APPLE_SIGN_IDENTITY" \
          "$file_path"
      fi
    done < <(find "${search_dirs[@]}" -type f -print0)
  fi

  echo "Signing app bundle: $app_bundle"
  codesign --force --options runtime --timestamp \
    --entitlements "$ENTITLEMENTS" \
    --sign "$APPLE_SIGN_IDENTITY" \
    "$app_bundle"

  echo "Verifying app bundle signature..."
  codesign --verify --deep --strict --verbose=2 "$app_bundle"
}

sign_and_notarize_dmg() {
  local dmg_path="$1"
  local app_bundle="${2:-}"

  if [ ! -f "$dmg_path" ]; then
    echo "Error: DMG not found: $dmg_path" >&2
    exit 1
  fi

  if [ "$(uname -s)" != "Darwin" ]; then
    echo "Skipping macOS DMG signing/notarization on non-Darwin host."
    return 0
  fi

  if [ -z "${APPLE_SIGN_IDENTITY:-}" ]; then
    echo "APPLE_SIGN_IDENTITY not set; skipping DMG signing & notarization."
    return 0
  fi

  echo "Signing DMG: $dmg_path"
  codesign --force --timestamp \
    --sign "$APPLE_SIGN_IDENTITY" \
    "$dmg_path"

  if [ "${SKIP_NOTARIZE:-false}" = "true" ]; then
    echo "SKIP_NOTARIZE=true; skipping Apple notarization."
    return 0
  fi

  if [ -z "${APPLE_NOTARY_KEY_PATH:-}" ] || [ -z "${APPLE_NOTARY_KEY_ID:-}" ] || [ -z "${APPLE_NOTARY_ISSUER_ID:-}" ]; then
    echo "APPLE_NOTARY_KEY_PATH / APPLE_NOTARY_KEY_ID / APPLE_NOTARY_ISSUER_ID not fully set; skipping notarization."
    return 0
  fi

  local key_path
  key_path="$(expand_tilde "$APPLE_NOTARY_KEY_PATH")"
  if [ ! -f "$key_path" ]; then
    echo "Error: notary API key file not found: $key_path" >&2
    exit 1
  fi

  echo "Submitting DMG to Apple notarization service (this may take 1-5 minutes)..."
  xcrun notarytool submit "$dmg_path" \
    --key "$key_path" \
    --key-id "$APPLE_NOTARY_KEY_ID" \
    --issuer "$APPLE_NOTARY_ISSUER_ID" \
    --wait

  echo "Stapling notarization ticket to DMG..."
  xcrun stapler staple "$dmg_path"
  xcrun stapler validate "$dmg_path"

  if [ -n "$app_bundle" ] && [ -d "$app_bundle" ]; then
    echo "Stapling notarization ticket to app bundle..."
    xcrun stapler staple "$app_bundle"
    xcrun stapler validate "$app_bundle"
  fi

  echo "Verifying Gatekeeper assessment on DMG..."
  spctl -a -t open --context context:primary-signature -v "$dmg_path"
}

load_env_fallback

ACTION="${1:-}"
case "$ACTION" in
  sign-app)
    [ "$#" -ge 2 ] || { echo "Usage: $0 sign-app <path/to/Hadice.app>" >&2; exit 1; }
    sign_app "$2"
    ;;
  sign-and-notarize-dmg)
    [ "$#" -ge 2 ] || { echo "Usage: $0 sign-and-notarize-dmg <path/to/Hadice.dmg> [path/to/Hadice.app]" >&2; exit 1; }
    sign_and_notarize_dmg "$2" "${3:-}"
    ;;
  *)
    echo "Usage: $0 {sign-app <app>|sign-and-notarize-dmg <dmg> [app]}" >&2
    exit 1
    ;;
esac

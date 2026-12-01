#!/usr/bin/env bash
# Downloads CREA_total.zip into the given directory: RAE first, archive.org copy as fallback.
# corpus.rae.es sits behind a Cloudflare bot check, so scripted downloads from it usually fail.
set -euo pipefail

out="${1:?usage: fetch-data.sh <output-dir>}"
mkdir -p "$out"
tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT

sources=(
  "https://corpus.rae.es/frec/CREA_total.zip"
  "https://web.archive.org/web/20091213182138id_/http://corpus.rae.es/frec/CREA_total.zip"
)

for url in "${sources[@]}"; do
  echo "Downloading $url"
  if ! curl -fsSL --retry 3 --retry-delay 10 --max-time 600 -o "$tmp" "$url"; then
    echo "  download failed"
    continue
  fi
  if ! unzip -tq "$tmp" >/dev/null 2>&1; then
    echo "  not a valid zip"
    continue
  fi
  name="$(unzip -Z1 "$tmp" | grep -i '\.txt$' | head -n1 || true)"
  lines="$( [ -n "$name" ] && unzip -p "$tmp" "$name" | wc -l || echo 0)"
  if [ "$lines" -lt 700000 ]; then
    echo "  unexpected content ($name, $lines lines)"
    continue
  fi
  mv "$tmp" "$out/CREA_total.zip"
  chmod 644 "$out/CREA_total.zip"
  trap - EXIT
  echo "OK: $name, $lines lines, from $url"
  exit 0
done

echo "Could not download CREA_total.zip from any source" >&2
exit 1

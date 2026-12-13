#!/usr/bin/env bash
# Smoke the development shell after build:artifacts, under xvfb on Linux.
set -euo pipefail

log=$(mktemp)
setsid env DSH_DESKTOP_OPEN_DEVTOOLS=0 pnpm run start:desktop >"$log" 2>&1 &
launcher=$!
cleanup() {
  kill -TERM -- "-$launcher" 2>/dev/null || true
  wait "$launcher" 2>/dev/null || true
  rm -f "$log"
}
trap cleanup EXIT

deadline=$((SECONDS + 360))
while (( SECONDS < deadline )) && kill -0 "$launcher" 2>/dev/null; do
  if grep -q '^dsh web: http://127.0.0.1:' "$log" && node --input-type=module - <<'JS'
const url = 'http://127.0.0.1:' + process.env.DSH_DESKTOP_RENDERER_DEBUG_PORT + '/json/list'
try {
  const response = await fetch(url, { signal: AbortSignal.timeout(1000) })
  const targets = await response.json()
  process.exitCode = targets.some(target => target.type === 'page' && target.url === 'dsh-app://app/') ? 0 : 1
} catch {
  process.exitCode = 1
}
JS
  then
    echo 'Electron created its application page and the Desktop Host is listening.'
    exit 0
  fi
  sleep 1
done

echo 'Electron or Desktop Host did not start before the smoke test deadline.' >&2
sed -E 's/(token=)[^[:space:]]+/\1[redacted]/g' "$log" >&2
exit 1

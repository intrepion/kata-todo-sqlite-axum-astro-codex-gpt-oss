#!/usr/bin/env bash
set -euo pipefail
workspace="$PWD"
export COVERAGE_WEB_PORT="${COVERAGE_WEB_PORT:-4321}"
[[ "$COVERAGE_WEB_PORT" =~ ^[0-9]{1,5}$ ]] && ((10#$COVERAGE_WEB_PORT >= 1 && 10#$COVERAGE_WEB_PORT <= 65535))
web_origin="http://127.0.0.1:$COVERAGE_WEB_PORT"
work=$(mktemp -d)
trap 'if [ -n "${web_pid:-}" ]; then kill "$web_pid" || true; fi; if [ -n "${api_pid:-}" ]; then kill "$api_pid" || true; fi' EXIT
(cd server; python3 ../.github/coverage/report-rust.py "$work/rust.json")
(cd server; cargo +nightly-2026-11-26 build --locked --bin server)
npm ci --ignore-scripts --prefix .github/coverage
(cd web/web; npm ci; npm run build)
(cd "$work"; exec "$workspace/server/target/debug/server") >"$work/api.log" 2>&1 & api_pid=$!
(cd web/web; exec ./node_modules/.bin/astro dev --host 127.0.0.1 --port "$COVERAGE_WEB_PORT" --config ../../.github/coverage/astro.config.mjs) >"$work/web.log" 2>&1 & web_pid=$!
for i in $(seq 1 60); do
  if curl -fsS -o /dev/null "$web_origin/api/tasks"; then break; fi
  if ! kill -0 "$web_pid" 2>/dev/null; then cat "$work/web.log"; exit 1; fi
  sleep 1
done
if ! curl -fsS -o /dev/null "$web_origin/api/tasks"; then cat "$work/api.log" "$work/web.log"; exit 1; fi
export CHROME
CHROME=$(command -v google-chrome || command -v chromium || command -v chromium-browser)
"$CHROME" --version
if ! node .github/coverage/browser.mjs "$work/web.json"; then cat "$work/api.log" "$work/web.log"; exit 1; fi
python3 .github/coverage/combine.py "$work/rust.json" "$work/web.json"

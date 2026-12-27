#!/usr/bin/env bash
set -euo pipefail

# End-to-end compose smoke/failure-injection test using fake H&G endpoint so CI needs no real credentials.
#
# Isolation guarantees:
# - Runs under a unique Compose project name, so `down -v` can only remove this
#   run's containers and volumes, never an existing stack's data.
# - Uses a dedicated empty env file plus explicitly overridden variables, so the
#   repo's .env / .env.prod files and caller credentials are ignored.
# - Aborts if the target localhost port is already occupied.
# - Keeps scratch files and logs in a mktemp directory removed by the EXIT trap.

SCRIPT_DIR=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
REPO_ROOT=$(cd -- "$SCRIPT_DIR/.." && pwd)
cd "$REPO_ROOT"

FRONTEND_PORT="${E2E_PORT:-8080}"
export FRONTEND_PORT
export HOST_BIND_IP=127.0.0.1
export COMPOSE_PROJECT_NAME="${E2E_COMPOSE_PROJECT:-hng-e2e-$(date -u +%Y%m%d%H%M%S)-$$}"

# Ignore any caller compose overrides/profiles and always use throwaway test
# credentials; never inherit caller/production secrets or webhook URLs.
unset COMPOSE_FILE COMPOSE_PROFILES COMPOSE_ENV_FILES
export HNG_BACKEND_IMAGE="ghcr.io/x-rays5/hng-stats-backend:latest"
export HNG_FRONTEND_IMAGE="ghcr.io/x-rays5/hng-stats-frontend:latest"
export POSTGRES_PASSWORD="hng_e2e_pg"
export HNG_APP_PASSWORD="hng_e2e_app"
export HNG_USER="e2e_user"
export HNG_PASS="e2e_pass"
export REFRESH_TOKEN="e2e_refresh_token"
export SETTINGS_URL="http://127.0.0.1:9/settings.js"
export ALLOWED_ORIGIN="http://localhost:${FRONTEND_PORT}"
export CLOUDFLARE_API_TOKEN=""
export ALERT_WEBHOOK_URL=""
export VAPID_PUBLIC_KEY=""
export VAPID_PRIVATE_KEY=""
export VAPID_SUBJECT=""
export PROMETHEUS_ENABLED=false
export BACKUP_ENABLED=true
export BACKUP_RETENTION_DAYS=1
export POLLER_ENABLED=true
export FETCH_ON_STARTUP=true
export REFRESH_RATE_LIMIT_PER_MINUTE=1
export RUST_LOG=info

TMP_DIR=$(mktemp -d "${TMPDIR:-/tmp}/hng-e2e.XXXXXX")
: > "$TMP_DIR/compose.env"
SSE_PID=""
STACK_STARTED=0

dc() {
  docker compose --project-name "$COMPOSE_PROJECT_NAME" --env-file "$TMP_DIR/compose.env" "$@"
}

cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [ -n "$SSE_PID" ]; then
    kill "$SSE_PID" 2>/dev/null || true
    wait "$SSE_PID" 2>/dev/null || true
    SSE_PID=""
  fi
  if [ "$STACK_STARTED" = "1" ]; then
    dc logs --no-color migrate backend frontend postgres valkey > "$TMP_DIR/compose-logs.txt" 2>&1 || true
    if [ "$status" -ne 0 ]; then
      echo "== compose logs on failure ==" >&2
      tail -n 120 "$TMP_DIR/compose-logs.txt" >&2 || true
    fi
    dc down -v --remove-orphans >/dev/null 2>&1 || true
  fi
  rm -rf "$TMP_DIR"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if (exec 3<>"/dev/tcp/127.0.0.1/${FRONTEND_PORT}") 2>/dev/null; then
  echo "Refusing to run e2e: 127.0.0.1:${FRONTEND_PORT} is already in use. Set E2E_PORT to a free port." >&2
  exit 1
fi

BASE_URL="http://127.0.0.1:${FRONTEND_PORT}"
echo "== using compose project ${COMPOSE_PROJECT_NAME} on ${BASE_URL} =="

STACK_STARTED=1
if [ "${E2E_SKIP_BUILD:-false}" = "true" ]; then
  echo "== starting compose stack with prebuilt images =="
  dc up -d
else
  echo "== building and starting compose stack =="
  dc up -d --build
fi

for i in $(seq 1 60); do
  if curl -fsS "${BASE_URL}/api/health" >/dev/null 2>&1; then
    break
  fi
  sleep 2
  if [ "$i" = "60" ]; then
    echo "frontend/backend did not become ready" >&2
    exit 1
  fi
done

echo "== check frontend SPA routes =="
curl -fsS "${BASE_URL}/" | grep -q '<div id="root"></div>'
curl -fsS "${BASE_URL}/war" | grep -q '<div id="root"></div>'
curl -fsS "${BASE_URL}/currency" | grep -q '<div id="root"></div>'
curl -fsS "${BASE_URL}/weapons" | grep -q '<div id="root"></div>'
curl -fsS "${BASE_URL}/vehicles" | grep -q '<div id="root"></div>'
curl -fsS "${BASE_URL}/robots.txt" | grep -q 'Sitemap: https://sunrise.scheenen.dev/sitemap.xml'
curl -fsS "${BASE_URL}/sitemap.xml" | grep -q '<urlset'
curl -fsSI "${BASE_URL}/sitemap.xml" | grep -qi '^content-type: application/xml'
curl -fsS -o /dev/null "${BASE_URL}/warmap-background.webp"
curl -fsS -o /dev/null "${BASE_URL}/warmap-water.webp"

echo "== check nginx security headers (including SPA index fallback) =="
HEADERS=$(curl -fsSI "${BASE_URL}/")
echo "$HEADERS" | grep -qi '^content-security-policy:'
echo "$HEADERS" | grep -qi '^x-content-type-options: nosniff'
echo "$HEADERS" | grep -qi '^x-frame-options: DENY'
echo "$HEADERS" | grep -qi '^referrer-policy:'
echo "$HEADERS" | grep -qi '^permissions-policy:'
SPA_HEADERS=$(curl -fsSI "${BASE_URL}/war")
echo "$SPA_HEADERS" | grep -qi '^content-security-policy:'
echo "$SPA_HEADERS" | grep -qi '^cache-control: no-cache'
ASSET_PATH=$(curl -fsS "${BASE_URL}/" | grep -o '/assets/[^"]*\.js' | head -n1)
test -n "$ASSET_PATH"
ASSET_HEADERS=$(curl -fsSI "${BASE_URL}${ASSET_PATH}")
echo "$ASSET_HEADERS" | grep -qi '^content-security-policy:'
echo "$ASSET_HEADERS" | grep -qi '^cache-control:.*immutable'

echo "== wait for startup poll snapshot via frontend proxy =="
LATEST=""
for i in $(seq 1 30); do
  LATEST=$(curl -fsS "${BASE_URL}/api/latest" || true)
  if echo "$LATEST" | grep -q '"capturedAt"'; then
    break
  fi
  sleep 2
done
echo "$LATEST" | grep -q '"capturedAt"'
echo "$LATEST" | head -c 300; echo

echo "== status/history/trends API through nginx =="
curl -fsS "${BASE_URL}/api/status/latest" | grep -q '"overallStatus"'
curl -fsS "${BASE_URL}/api/history?hours=24" | grep -q '"bucketMs"'
curl -fsS "${BASE_URL}/api/status/trends?hours=24" | grep -q '"points"'
curl -fsS "${BASE_URL}/api/config" | grep -q '"maxRangeDays"'
WARDATA_STATUS=$(curl -s -o /dev/null -w '%{http_code}' "${BASE_URL}/api/wardata")
echo "wardata status with unreachable settings: $WARDATA_STATUS"
[ "$WARDATA_STATUS" = "503" ]
ARMORY_STATUS=$(curl -s -o /dev/null -w '%{http_code}' "${BASE_URL}/api/armory")
echo "armory status with unreachable settings: $ARMORY_STATUS"
[ "$ARMORY_STATUS" = "503" ]
curl -fsS "${BASE_URL}/api/wars" | grep -q '"wars"'
curl -fsS "${BASE_URL}/api/wars/history?warId=none" | grep -q '"rows"'
WAR_HISTORY_MISSING=$(curl -s -o /dev/null -w '%{http_code}' "${BASE_URL}/api/wars/history")
echo "war history missing warId status: $WAR_HISTORY_MISSING"
[ "$WAR_HISTORY_MISSING" = "400" ]

echo "== soak script smoke (error-snapshot stack) =="
BASE_URL="$BASE_URL" DURATION_SECONDS=10 INTERVAL_SECONDS=5 REQUIRE_LIVE=false \
  bash scripts/soak-compose.sh

echo "== refresh auth (403 without bearer) =="
STATUS=$(curl -s -o "$TMP_DIR/refresh-forbidden.json" -w '%{http_code}' -X POST "${BASE_URL}/api/refresh")
[ "$STATUS" = "403" ]
grep -q 'Forbidden' "$TMP_DIR/refresh-forbidden.json"

echo "== SSE through nginx + manual refresh with bearer =="
curl -sS -N --max-time 20 "${BASE_URL}/api/events" > "$TMP_DIR/sse.log" &
SSE_PID=$!
sleep 1
REFRESH_STATUS=$(curl -sS -o "$TMP_DIR/refresh.json" -w '%{http_code}' -X POST -H "Authorization: Bearer ${REFRESH_TOKEN}" "${BASE_URL}/api/refresh")
echo "manual refresh status with unreachable settings: $REFRESH_STATUS"
# With an intentionally unreachable SETTINGS_URL the poll stores an error snapshot and returns 502.
[ "$REFRESH_STATUS" = "502" ]
grep -q '"snapshot"' "$TMP_DIR/refresh.json"
wait "$SSE_PID" || true
SSE_PID=""
grep -q 'event: stats-updated' "$TMP_DIR/sse.log"

echo "== shared refresh rate limit (429 on second request) =="
RATE_STATUS=$(curl -sS -o "$TMP_DIR/refresh-limited.json" -w '%{http_code}' -X POST -H "Authorization: Bearer ${REFRESH_TOKEN}" "${BASE_URL}/api/refresh")
echo "second manual refresh status: $RATE_STATUS"
[ "$RATE_STATUS" = "429" ]
grep -q 'Too many refresh requests' "$TMP_DIR/refresh-limited.json"

echo "== Valkey outage fallback (reads work, refresh fails closed) =="
dc stop valkey >/dev/null
curl -fsS "${BASE_URL}/api/latest" >/dev/null
curl -fsS "${BASE_URL}/api/status/latest" >/dev/null
UNAVAILABLE_STATUS=$(curl -sS -o "$TMP_DIR/refresh-unavailable.json" -w '%{http_code}' -X POST -H "Authorization: Bearer ${REFRESH_TOKEN}" "${BASE_URL}/api/refresh")
echo "manual refresh while Valkey down: $UNAVAILABLE_STATUS"
[ "$UNAVAILABLE_STATUS" = "503" ]
dc start valkey >/dev/null

echo "== local disk backup + validation + restore test =="
dc exec -T backend /usr/local/bin/hng-stats backup-once > "$TMP_DIR/backup-run.txt"
BACKUP_FILE=$(dc exec -T backend sh -lc 'ls -1t /backups/hng-stats-*.dump | head -n1' | tr -d '\r')
echo "backup file: $BACKUP_FILE"
dc exec -T backend pg_restore --list "$BACKUP_FILE" >/dev/null
dc cp "backend:${BACKUP_FILE}" "$TMP_DIR/hng-backup.dump" >/dev/null
POSTGRES_CID=$(dc ps -q postgres | tr -d '\r\n')
test -n "$POSTGRES_CID"
docker cp "$TMP_DIR/hng-backup.dump" "${POSTGRES_CID}:/tmp/hng-backup.dump" >/dev/null
dc exec -T postgres createdb -U hng_migrate hng_stats_restore
dc exec -T postgres pg_restore -U hng_migrate -d hng_stats_restore --no-owner --no-privileges /tmp/hng-backup.dump
dc exec -T postgres psql -U hng_migrate -d hng_stats_restore -v ON_ERROR_STOP=1 -c \
  'GRANT CONNECT ON DATABASE hng_stats_restore TO hng_app; GRANT USAGE ON SCHEMA public TO hng_app; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO hng_app; GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO hng_app;' >/dev/null
SAMPLES=$(dc exec -T postgres psql -U hng_migrate -d hng_stats_restore -tAc 'select count(*) from samples' | tr -d '\r')
echo "restored samples rows: $SAMPLES"
[ "$SAMPLES" -ge 1 ]
APP_SAMPLES=$(dc exec -T -e PGPASSWORD="$HNG_APP_PASSWORD" postgres psql -U hng_app -d hng_stats_restore -tAc 'select count(*) from samples' | tr -d '\r')
echo "restored samples rows readable by hng_app: $APP_SAMPLES"
[ "$APP_SAMPLES" = "$SAMPLES" ]

echo "== Postgres outage readiness failure =="
dc stop postgres >/dev/null
READY_STATUS=$(curl -s -o "$TMP_DIR/ready-down.json" -w '%{http_code}' "${BASE_URL}/api/ready")
echo "ready while postgres down: $READY_STATUS"
[ "$READY_STATUS" = "503" ]

echo "E2E compose smoke passed"

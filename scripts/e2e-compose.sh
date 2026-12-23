#!/usr/bin/env bash
set -euo pipefail

# End-to-end compose smoke/failure-injection test using fake H&G endpoint so CI needs no real credentials.
export POSTGRES_PASSWORD="${POSTGRES_PASSWORD:-hng_e2e_pg}"
export HNG_APP_PASSWORD="${HNG_APP_PASSWORD:-hng_e2e_app}"
export HNG_USER="${HNG_USER:-e2e_user}"
export HNG_PASS="${HNG_PASS:-e2e_pass}"
export REFRESH_TOKEN="${REFRESH_TOKEN:-e2e_refresh_token}"
export SETTINGS_URL="${SETTINGS_URL:-http://127.0.0.1:9/settings.js}"
export ALLOWED_ORIGIN="${ALLOWED_ORIGIN:-http://localhost:8080}"
export BACKUP_ENABLED=true
export BACKUP_RETENTION_DAYS=1
export POLLER_ENABLED=true
export FETCH_ON_STARTUP=true
export REFRESH_RATE_LIMIT_PER_MINUTE=1
export RUST_LOG=info

cleanup() {
  status=$?
  docker compose logs --no-color backend frontend postgres valkey > /tmp/hng-compose-logs.txt 2>&1 || true
  if [ "$status" -ne 0 ]; then
    echo "== compose logs on failure =="
    tail -n 120 /tmp/hng-compose-logs.txt || true
  fi
  docker compose down -v --remove-orphans >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker compose down -v --remove-orphans >/dev/null 2>&1 || true

if [ "${E2E_SKIP_BUILD:-false}" = "true" ]; then
  echo "== starting compose stack with prebuilt images =="
  docker compose up -d
else
  echo "== building and starting compose stack =="
  docker compose up -d --build
fi

for i in $(seq 1 60); do
  if curl -fsS http://127.0.0.1:8080/api/health >/dev/null 2>&1; then
    break
  fi
  sleep 2
  if [ "$i" = "60" ]; then
    echo "frontend/backend did not become ready" >&2
    exit 1
  fi
done

echo "== check frontend SPA routes =="
curl -fsS http://127.0.0.1:8080/ | grep -q '<div id="root"></div>'
curl -fsS http://127.0.0.1:8080/war | grep -q '<div id="root"></div>'
curl -fsS http://127.0.0.1:8080/currency | grep -q '<div id="root"></div>'
curl -fsS -o /dev/null http://127.0.0.1:8080/warmap-background.webp
curl -fsS -o /dev/null http://127.0.0.1:8080/warmap-water.webp

echo "== wait for startup poll snapshot via frontend proxy =="
LATEST=""
for i in $(seq 1 30); do
  LATEST=$(curl -fsS http://127.0.0.1:8080/api/latest || true)
  if echo "$LATEST" | grep -q '"capturedAt"'; then
    break
  fi
  sleep 2
done
echo "$LATEST" | grep -q '"capturedAt"'
echo "$LATEST" | head -c 300; echo

echo "== status/history/trends API through nginx =="
curl -fsS http://127.0.0.1:8080/api/status/latest | grep -q '"overallStatus"'
curl -fsS 'http://127.0.0.1:8080/api/history?hours=24' | grep -q '"bucketMs"'
curl -fsS 'http://127.0.0.1:8080/api/status/trends?hours=24' | grep -q '"points"'
curl -fsS http://127.0.0.1:8080/api/config | grep -q '"maxRangeDays"'
curl -fsS http://127.0.0.1:8080/api/wars | grep -q '"wars"'
curl -fsS 'http://127.0.0.1:8080/api/wars/history?warId=none' | grep -q '"rows"'
WAR_HISTORY_MISSING=$(curl -s -o /dev/null -w '%{http_code}' http://127.0.0.1:8080/api/wars/history)
echo "war history missing warId status: $WAR_HISTORY_MISSING"
[ "$WAR_HISTORY_MISSING" = "400" ]

echo "== soak script smoke (error-snapshot stack) =="
BASE_URL=http://127.0.0.1:8080 DURATION_SECONDS=10 INTERVAL_SECONDS=5 REQUIRE_LIVE=false \
  bash scripts/soak-compose.sh

echo "== refresh auth (403 without bearer) =="
STATUS=$(curl -s -o /tmp/hng-refresh-forbidden.json -w '%{http_code}' -X POST http://127.0.0.1:8080/api/refresh)
[ "$STATUS" = "403" ]
grep -q 'Forbidden' /tmp/hng-refresh-forbidden.json

echo "== SSE through nginx + manual refresh with bearer =="
curl -sS -N --max-time 20 http://127.0.0.1:8080/api/events > /tmp/hng-sse.log &
SSE_PID=$!
sleep 1
REFRESH_STATUS=$(curl -sS -o /tmp/hng-refresh.json -w '%{http_code}' -X POST -H "Authorization: Bearer ${REFRESH_TOKEN}" http://127.0.0.1:8080/api/refresh)
echo "manual refresh status with unreachable settings: $REFRESH_STATUS"
# With an intentionally unreachable SETTINGS_URL the poll stores an error snapshot and returns 502.
[ "$REFRESH_STATUS" = "502" ]
grep -q '"snapshot"' /tmp/hng-refresh.json
wait "$SSE_PID" || true
grep -q 'event: stats-updated' /tmp/hng-sse.log

echo "== shared refresh rate limit (429 on second request) =="
RATE_STATUS=$(curl -sS -o /tmp/hng-refresh-limited.json -w '%{http_code}' -X POST -H "Authorization: Bearer ${REFRESH_TOKEN}" http://127.0.0.1:8080/api/refresh)
echo "second manual refresh status: $RATE_STATUS"
[ "$RATE_STATUS" = "429" ]
grep -q 'Too many refresh requests' /tmp/hng-refresh-limited.json

echo "== Valkey outage fallback (reads work, refresh fails closed) =="
docker compose stop valkey >/dev/null
curl -fsS http://127.0.0.1:8080/api/latest >/dev/null
curl -fsS http://127.0.0.1:8080/api/status/latest >/dev/null
UNAVAILABLE_STATUS=$(curl -sS -o /tmp/hng-refresh-unavailable.json -w '%{http_code}' -X POST -H "Authorization: Bearer ${REFRESH_TOKEN}" http://127.0.0.1:8080/api/refresh)
echo "manual refresh while Valkey down: $UNAVAILABLE_STATUS"
[ "$UNAVAILABLE_STATUS" = "503" ]
docker compose start valkey >/dev/null

echo "== local disk backup + validation + restore test =="
docker compose exec -T backend /usr/local/bin/hng-stats backup-once > /tmp/hng-backup-run.txt
BACKUP_FILE=$(docker compose exec -T backend sh -lc 'ls -1t /backups/hng-stats-*.dump | head -n1' | tr -d '\r')
echo "backup file: $BACKUP_FILE"
docker compose exec -T backend pg_restore --list "$BACKUP_FILE" >/dev/null
rm -f /tmp/hng-backup.dump
docker compose cp "backend:${BACKUP_FILE}" /tmp/hng-backup.dump >/dev/null
POSTGRES_CID=$(docker compose ps -q postgres)
docker cp /tmp/hng-backup.dump "${POSTGRES_CID}:/tmp/hng-backup.dump" >/dev/null
docker compose exec -T postgres createdb -U hng_migrate hng_stats_restore
docker compose exec -T postgres pg_restore -U hng_migrate -d hng_stats_restore --no-owner --no-privileges /tmp/hng-backup.dump
docker compose exec -T postgres psql -U hng_migrate -d hng_stats_restore -v ON_ERROR_STOP=1 -c \
  'GRANT CONNECT ON DATABASE hng_stats_restore TO hng_app; GRANT USAGE ON SCHEMA public TO hng_app; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO hng_app; GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO hng_app;' >/dev/null
SAMPLES=$(docker compose exec -T postgres psql -U hng_migrate -d hng_stats_restore -tAc 'select count(*) from samples')
echo "restored samples rows: $SAMPLES"
[ "$SAMPLES" -ge 1 ]
APP_SAMPLES=$(docker compose exec -T -e PGPASSWORD="$HNG_APP_PASSWORD" postgres psql -U hng_app -d hng_stats_restore -tAc 'select count(*) from samples' | tr -d '\r')
echo "restored samples rows readable by hng_app: $APP_SAMPLES"
[ "$APP_SAMPLES" = "$SAMPLES" ]

echo "== Postgres outage readiness failure =="
docker compose stop postgres >/dev/null
READY_STATUS=$(curl -s -o /tmp/hng-ready-down.json -w '%{http_code}' http://127.0.0.1:8080/api/ready)
echo "ready while postgres down: $READY_STATUS"
[ "$READY_STATUS" = "503" ]

echo "E2E compose smoke passed"

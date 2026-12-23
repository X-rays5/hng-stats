#!/usr/bin/env bash
set -euo pipefail

# Read-only soak checker for a running HNG stack (local compose or production).
# Usage:
#   BASE_URL=https://game.example.com REQUIRE_LIVE=true DURATION_SECONDS=86400 \
#     INTERVAL_SECONDS=60 bash scripts/soak-compose.sh
BASE_URL="${BASE_URL:-http://127.0.0.1:8080}"
DURATION_SECONDS="${DURATION_SECONDS:-300}"
INTERVAL_SECONDS="${INTERVAL_SECONDS:-60}"
REQUIRE_LIVE="${REQUIRE_LIVE:-false}"

START=$(date +%s)
ITER=0
LAST_CAPTURED=""
CAPTURE_CHANGES=0

json_top_level() {
  # Minimal extraction for top-level fields emitted first by the API snapshot.
  local field="$1"
  grep -o "\"${field}\":[^,}]*" | head -n1 | cut -d: -f2- | tr -d '"'
}

while true; do
  ITER=$((ITER + 1))
  NOW=$(date -u +%Y-%m-%dT%H:%M:%SZ)

  HEALTH=$(curl -fsS --max-time 10 "${BASE_URL}/api/health")
  echo "${HEALTH}" | grep -q '"ok":true'

  READY=$(curl -fsS --max-time 10 "${BASE_URL}/api/ready")
  echo "${READY}" | grep -q '"database":"ok"'
  if [ "${REQUIRE_LIVE}" = "true" ]; then
    echo "${READY}" | grep -q '"valkey":"ok"'
  fi

  LATEST=$(curl -fsS --max-time 10 "${BASE_URL}/api/latest")
  STATUS=$(curl -fsS --max-time 10 "${BASE_URL}/api/status/latest")
  echo "${STATUS}" | grep -q '"overallStatus"'
  HISTORY=$(curl -fsS --max-time 15 "${BASE_URL}/api/history?hours=1")
  echo "${HISTORY}" | grep -q '"bucketMs"'

  if [ "${LATEST}" = "null" ]; then
    if [ "${REQUIRE_LIVE}" = "true" ]; then
      echo "FAIL ${NOW} latest snapshot is null during live soak" >&2
      exit 1
    fi
    echo "${NOW} iter=${ITER} ready=ok latest=null (waiting for first poll)"
  else
    CAPTURED=$(printf '%s' "${LATEST}" | json_top_level capturedAt)
    OK=$(printf '%s' "${LATEST}" | json_top_level ok)
    if [ -z "${CAPTURED}" ]; then
      echo "FAIL ${NOW} latest snapshot missing capturedAt" >&2
      exit 1
    fi
    if [ "${REQUIRE_LIVE}" = "true" ] && [ "${OK}" != "true" ]; then
      echo "FAIL ${NOW} latest snapshot ok=${OK} during live soak" >&2
      exit 1
    fi
    if [ -n "${LAST_CAPTURED}" ] && [ "${CAPTURED}" != "${LAST_CAPTURED}" ]; then
      CAPTURE_CHANGES=$((CAPTURE_CHANGES + 1))
    fi
    LAST_CAPTURED="${CAPTURED}"
    echo "${NOW} iter=${ITER} ready=ok capturedAt=${CAPTURED} ok=${OK} capturedChanges=${CAPTURE_CHANGES}"
  fi

  ELAPSED=$(( $(date +%s) - START ))
  if [ "${ELAPSED}" -ge "${DURATION_SECONDS}" ]; then
    break
  fi
  REMAINING=$((DURATION_SECONDS - ELAPSED))
  SLEEP_FOR="${INTERVAL_SECONDS}"
  if [ "${SLEEP_FOR}" -gt "${REMAINING}" ]; then
    SLEEP_FOR="${REMAINING}"
  fi
  sleep "${SLEEP_FOR}"
done

if [ "${REQUIRE_LIVE}" = "true" ] && [ "${DURATION_SECONDS}" -ge 600 ] && [ "${CAPTURE_CHANGES}" -eq 0 ]; then
  echo "FAIL live soak duration=${DURATION_SECONDS}s observed no capturedAt change" >&2
  exit 1
fi

echo "SOAK PASS iterations=${ITER} capturedChanges=${CAPTURE_CHANGES} duration=${DURATION_SECONDS}s"

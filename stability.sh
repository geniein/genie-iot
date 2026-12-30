#!/bin/sh
# Local functional suite with disposable PostgreSQL and isolated Agent state.
set -eu
pw=$(openssl rand -hex 20)
db=$(docker run --rm -d -p 127.0.0.1::5432 -e POSTGRES_PASSWORD="$pw" postgres:17-alpine)
trap 'docker stop "$db" >/dev/null' EXIT
port=$(docker port "$db" 5432/tcp | cut -d: -f2)
export DATABASE_URL="postgres://postgres:$pw@127.0.0.1:$port/postgres"
unset FLOW_PKI_DIR MQTT_CERT MQTT_KEY MQTT_HOST FLOW_ALERT_FILE FLOW_TRAFFIC FLOW_CLUSTER FLOW_BROKER_PAIR FLOW_STANDBY FLOW_ADMIN_OTP_FILE
for i in $(seq 1 30); do
  if docker exec "$db" pg_isready -h 127.0.0.1 -U postgres >/dev/null; then break; fi
  sleep 1
done
docker exec "$db" pg_isready -h 127.0.0.1 -U postgres
# Docker Desktop can expose the host port after the container becomes ready.
node --input-type=module <<'JS'
import pg from "pg";
import { setTimeout as sleep } from "node:timers/promises";
for (let attempt = 1; ; attempt++) {
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis: 2000 });
  try {
    await client.connect();
    await client.query("SELECT 1");
    break;
  } catch (err) {
    if (attempt >= 30) throw err;
    await sleep(1000);
  } finally {
    await client.end();
  }
}
JS
if [ "${1:-}" = protected ]; then
  FLOW_TEST_PROTECTED=1 node --test infrastructure.test.mjs
  exit
fi
if [ "${1:-}" = delivery ]; then
  unset FLOW_DATA_KEY_FILE FLOW_DATA_JDBC_URL FLOW_DATA_MQTT_URL FLOW_DATA_SPOOL FLOW_DATA_HA FLOW_BACKUP_KEY_FILE
  node --test --test-concurrency=1 delivery.test.mjs flow-transfer.test.mjs lifecycle.test.mjs \
    packages.test.mjs renewal.test.mjs software.test.mjs release-v2.test.mjs
  exit
fi
if [ "${1:-}" = release ]; then
  unset FLOW_DATA_KEY_FILE FLOW_DATA_JDBC_URL FLOW_DATA_MQTT_URL FLOW_DATA_SPOOL FLOW_DATA_HA FLOW_BACKUP_KEY_FILE
  node --test --test-concurrency=1 accounts.test.mjs control-api.test.mjs editor-sidebar.test.mjs \
    fleet-ops.test.mjs integration.test.mjs monitor.test.mjs platform-ops.test.mjs \
    queue.test.mjs recovery.test.mjs smoke.test.mjs software-policy.test.mjs \
    theme.test.mjs updates.test.mjs vault.test.mjs
  exit
fi
export M70_BROWSER=1
export M70_OBSERVE_SECONDS="${M70_OBSERVE_SECONDS:-60}"
if [ "${1:-}" = m79 ]; then
  M79_BROWSER=1 node --test provision.test.mjs fleet-admin.test.mjs
  exit
fi
if [ "${1:-}" = m76 ]; then
  node --test --test-concurrency=3 vault.test.mjs monitor.test.mjs incident-analysis.test.mjs updates.test.mjs runtime-releases.test.mjs
  exit
fi
node --test --test-concurrency=3 recovery.test.mjs autonomy.test.mjs update.test.mjs updates.test.mjs runtime-releases.test.mjs runtime-logs.test.mjs control-api.test.mjs platform-ops.test.mjs

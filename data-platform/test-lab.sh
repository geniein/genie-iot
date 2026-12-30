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
if [ "${1:-}" = vsf ]; then
  FLOW_INDUSTRIAL_TEST=1 node --test vsf-check.mjs
  exit $?
fi
if [ "${1:-}" = benchmark ]; then
  FLOW_DISPOSABLE_LAB=1 node data-platform/benchmark.mjs --isolated
  exit $?
fi
PG_CONTAINER="$db" FLOW_INDUSTRIAL_TEST=1 node --test --test-concurrency=1 industrial.test.mjs data-platform/broker/recovery.test.mjs

#!/bin/sh
# Functional checks only. Each database suite creates a disposable local PostgreSQL instance.
set -eu
unset FLOW_RUNTIME_POLICY_FILE FLOW_DOCKER_POLICY_FILE FLOW_DENY_BRIDGE FLOW_SERVICE_WATCHDOG_SECONDS FLOW_TEST_PROTECTED FLOW_DATA_TAG_DAYS FLOW_DATA_HISTORY_DAYS
unset DATABASE_URL STATE FLOW_KIT_INDUSTRIAL FLOW_DATA_HA FLOW_DATA_KEY_FILE FLOW_DATA_SPOOL
unset FLOW_DATA_MQTT_URL FLOW_DATA_MQTT_CLIENT_ID FLOW_DATA_JDBC_URL FLOW_LOCAL_BROKER_NAME
unset FLOW_LOCAL_BROKER_DIR FLOW_DATA_DB_PASSWORD_FILE FLOW_EDGE_CLOCK_ORIGIN FLOW_DATA_MQTT_PASSWORD_FILE
unset FLOW_PKI_DIR MQTT_CERT MQTT_KEY MQTT_HOST FLOW_ALERT_FILE FLOW_TRAFFIC FLOW_CLUSTER FLOW_BROKER_PAIR FLOW_STANDBY FLOW_ADMIN_OTP_FILE
unset FLOW_TEST_SIGN FLOW_TEST_MAC_PAYLOAD SOFTWARE_AGENT_PAYLOAD FLOW_BACKUP_KEY_FILE
docker info >/dev/null
for img in postgres:17-alpine eclipse-mosquitto:2 node:24-bookworm-slim flow-network:1 flow-platform-runtime:0.7; do
  docker image inspect "$img" >/dev/null || { echo "Required local image: $img" >&2; exit 1; }
done
npm run kit:build:industrial
cargo clippy --locked --offline --manifest-path agent/Cargo.toml -- -D warnings
cargo test --locked --manifest-path agent/Cargo.toml
node --test agent-supervision.test.mjs
sh stability.sh release
sh stability.sh delivery
FLOW_TEST_PROTECTED=1 sh stability.sh protected
npm run test:industrial
npm run test:candidate
node --test platform-kit.test.mjs
npm run test:kit:industrial
npm run release:inventory

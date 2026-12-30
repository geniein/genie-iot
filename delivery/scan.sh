#!/bin/sh
set -eu
umask 077
mkdir -p .release-check
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/locks/runtime" "$tmp/locks/agent" "$tmp/java"
cp package-lock.json package.json "$tmp/locks/"
cp agent/runtime/package*.json "$tmp/locks/runtime/"
cp agent/Cargo.lock agent/Cargo.toml "$tmp/locks/agent/"
cp data-platform/build/libs/flow-data-platform.jar "$tmp/java/"
for scan in fs rootfs; do
  if [ "$scan" = fs ]; then dir=locks; else dir=java; fi
  "${TRIVY:-trivy}" "$scan" --scanners vuln --no-progress --offline-scan --format json --output "$tmp/$dir.json" "$tmp/$dir"
done
node delivery/audit.mjs "$tmp"

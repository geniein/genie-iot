#!/bin/sh
set -eu
# Run from a trusted, unpacked Linux release.
id=${1:?instance name required}
config=$(realpath "${2:?configuration directory required}")
cd "$(dirname "$0")/.."
case "${3:-}" in --stage|'') ;; *) exit 2;; esac
case "$id" in *[!a-zA-Z0-9_-]*|'') exit 2;; esac
test "$(id -u)" = 0
if [ "${3:-}" != --stage ]; then command -v systemctl >/dev/null; fi
test -x agent/target/release/flow-agent
test ! -e "/etc/flow-agent/$id.token"
test ! -e "/opt/flow-platform-$id"
for file in device.token agent.env update.pub ca.pem; do test -s "$config/$file"; done
grep -Eq '^[0-9a-fA-F]{48}$' "$config/device.token"
grep -q '^MQTT_HOST=' "$config/agent.env"
grep -q '^UPDATE_SOURCE=' "$config/agent.env"
grep -Ev '^(#.*|[[:space:]]*|(MQTT_HOST|MQTT_TLS_PORT|EDITOR_TLS_PORT|RED_PORT|OFFLINE_START|UPDATE_SOURCE)=.+)$' "$config/agent.env" && exit 2
dest="/opt/flow-platform-$id"
test ! -e "/etc/systemd/system/flow-agent@$id.service"
getent group flow-agent >/dev/null || groupadd --system flow-agent
id flow-agent >/dev/null 2>&1 || useradd --system --gid flow-agent --no-create-home --shell /usr/sbin/nologin flow-agent
install -d -m 755 "$dest"
agent/target/release/flow-agent --check-update-key "$config/update.pub"
cp -R agent "$dest/"
if [ -f "$config/runtime.sha256" ]; then
 grep -Eq '^[0-9a-f]{64}$' "$config/runtime.sha256"
 install -m 644 "$config/runtime.sha256" "$dest/runtime.sha256"
fi
chown -R root:root "$dest"
chmod -R go-w "$dest"
install -d -o root -g flow-agent -m 750 /etc/flow-agent
install -g flow-agent -m 640 "$config/device.token" "/etc/flow-agent/$id.token"
install -g flow-agent -m 640 "$config/ca.pem" "/etc/flow-agent/$id.ca"
install -g flow-agent -m 640 "$config/update.pub" "/etc/flow-agent/$id.pub"
install -m 600 "$config/agent.env" "/etc/flow-agent/$id.env"
printf '\nMQTT_CA=/etc/flow-agent/%s.ca\n' "$id" >>"/etc/flow-agent/$id.env"
if [ -f "$config/device.pem" ]; then
 install -g flow-agent -m 640 "$config/device.pem" "/etc/flow-agent/$id.pem"
 install -g flow-agent -m 640 "$config/device.key" "/etc/flow-agent/$id.key"
 printf 'DEVICE_CERT=/etc/flow-agent/%s.pem\nDEVICE_KEY=/etc/flow-agent/%s.key\n' "$id" "$id" >>"/etc/flow-agent/$id.env"
fi
if [ -f "$config/field.json" ]; then
 install -g flow-agent -m 640 "$config/field.json" "/etc/flow-agent/$id.field.json"
 printf 'FIELD_CONFIG=/etc/flow-agent/%s.field.json\n' "$id" >>"/etc/flow-agent/$id.env"
fi
install -d /etc/systemd/system
sed -e "s|/opt/flow-platform|$dest|g" -e "s|/etc/flow-agent/update.pub|/etc/flow-agent/$id.pub|" agent/flow-agent@.service >"/etc/systemd/system/flow-agent@$id.service"
if [ "${3:-}" = --stage ]; then exit 0; fi
systemctl daemon-reload
systemctl enable --now "flow-agent@$id.service"
systemctl is-active "flow-agent@$id.service"

#!/bin/sh
# Local-only broker for the Java service. Keep the bridge distinct from Agent MQTT.
set -eu
umask 077
dir=${FLOW_LOCAL_BROKER_DIR:-"$PWD/.secrets/industrial"}
name=${FLOW_LOCAL_BROKER_NAME:-flow-industrial-local}
port=${FLOW_LOCAL_BROKER_PORT:-3600}
mkdir -p "$dir/config"
newkey() {
  if [ ! -e "$1" ]; then openssl rand -hex 32 > "$1"; fi
}
add_account() {
  id="$1"
  newkey "$dir/$id.key"
  if ! grep -q "^$id:" "$dir/config/passwords" 2>/dev/null; then
    { printf '%s:' "$id"; cat "$dir/$id.key"; } |
      docker run --rm -i eclipse-mosquitto:2 sh -ec '
        umask 077
        cat >/tmp/account
        mosquitto_passwd -U /tmp/account >/dev/null
        cat /tmp/account' >"$dir/hashed"
    grep -q "^$id:" "$dir/hashed"
    cat "$dir/hashed" >> "$dir/config/passwords"
    chmod 644 "$dir/config/passwords"
  fi
}
build_acl() {
  {
    cat data-platform/broker/acl
    for grant in "$dir"/grants/*.acl; do
      if [ -f "$grant" ]; then printf '\n'; cat "$grant"; fi
    done
  } >"$dir/config/acl.tmp"
  chmod 644 "$dir/config/acl.tmp"
  cat "$dir/config/acl.tmp" >"$dir/config/acl"
  rm "$dir/config/acl.tmp"
}
case "${1:-}" in
 start)
   build_acl
   cp data-platform/broker/mosquitto.conf "$dir/config/"
   chmod 755 "$dir/config"
   chmod 644 "$dir/config/acl" "$dir/config/mosquitto.conf"
   newkey "$dir/service.key"
   add_account engine
   docker run --rm -d --name "$name" --mount "type=volume,source=${name}-data,target=/mosquitto/data" --mount "type=bind,source=$dir/config,target=/mosquitto/config,readonly" -p "127.0.0.1:$port:1883" eclipse-mosquitto:2
   ;;
 source)
   [ "${#2}" -eq 36 ] || exit 1
   printf '%s\n' "$2" | grep -Eq '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' || exit 1
   add_account "$2"
   docker kill --signal=HUP "$name" >/dev/null
   echo "Node-RED MQTT password file: $dir/$2.key"
   ;;
 grant|revoke)
   [ "${#2}" -eq 36 ] || exit 1
   printf '%s\n' "$2" | grep -Eq '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' || exit 1
   grep -q "^$2:" "$dir/config/passwords" || exit 1
   mkdir -p "$dir/grants"
   if [ "$1" = grant ]; then
     node -e 'const s=process.argv[1];if(!s||s!==s.trim()||!/^[\p{L}\p{N}_.: -]{1,128}$/u.test(s))process.exit(1)' -- "$3"
     printf 'user %s\ntopic read uns/v1/%s/#\n' "$2" "$3" >"$dir/grants/$2.acl"
   else
     rm -f "$dir/grants/$2.acl"
   fi
   build_acl
   docker kill --signal=HUP "$name" >/dev/null
   ;;
 stop) docker stop "$name";;
 *) echo "Usage: sh data-platform/broker/local.sh start | source UUID | grant UUID TEAM | revoke UUID | stop" >&2; exit 1;;
esac

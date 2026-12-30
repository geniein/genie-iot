#!/bin/sh
# Read-only. Pass the first run's boot ID after reboot.
set -eu
test "$(uname -s)" = Linux
boot=$(cat /proc/sys/kernel/random/boot_id)
if [ "$boot" = "${1:-}" ]; then echo "No reboot detected" >&2; exit 1; fi
unit=flow-agent.service
test "$(systemctl is-enabled "$unit")" = enabled
bin=/opt/flow-agent/agent/target/release/flow-agent
check() {
 systemctl is-active --quiet "$unit" || return 1
 pid=$(systemctl show "$unit" -p MainPID --value)
 test "$pid" -gt 1 || return 1
 test "$(readlink "/proc/$pid/exe")" = "$bin" || return 1
 test "$(stat -c %U "/proc/$pid")" = flowagent || return 1
 echo "$pid"
}
first=$(check) || exit 1
test -n "$first"
sleep 12
last=$(check) || exit 1
test "$first" = "$last"
sha256sum "$bin"
printf 'boot=%s pid=%s enabled=yes active=yes\n' "$boot" "$first"

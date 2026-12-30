#!/bin/sh
set -eu
test "$(uname -s)" = Darwin
boot=$(sysctl -n kern.bootsessionuuid)
test -n "$boot" && test "$boot" != "${1:-}" || exit 1
bin=/opt/flow-agent/agent/target/release/flow-agent
plist=/Library/LaunchDaemons/org.flowplatform.agent.plist
test "$(plutil -extract RunAtLoad raw "$plist")" = true
check() {
  pid=$(launchctl print system/org.flowplatform.agent | awk '$1=="pid" && $2=="=" {print $3; exit}')
  test "$pid" -gt 1 || return 1
  test "$(ps -p "$pid" -o user= | xargs)" = _flowagent || return 1
  test "$(ps -ww -p "$pid" -o command=)" = "$bin --service" || return 1
  echo "$pid"
}
first=$(check)
sleep 12
test "$first" = "$(check)"
shasum -a 256 "$bin"
printf 'boot=%s pid=%s active=yes\n' "$boot" "$first"

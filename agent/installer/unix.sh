#!/bin/sh
set -eu
PATH=/usr/bin:/bin:/usr/sbin:/sbin
export PATH
umask 077
root=/opt/flow-agent
state=/var/lib/flow-agent
os=$(uname -s)
host=""
[ "$(id -u)" = 0 ] || { echo '관리자 권한이 필요합니다.' >&2; exit 1; }
unit=/etc/systemd/system/flow-agent.service
if [ "$os" = Darwin ]; then unit=/Library/LaunchDaemons/org.flowplatform.agent.plist; fi
for item in "$root" "$state" "$unit"; do
 if [ -e "$item" ] || [ -L "$item" ]; then echo "Already exists: $item" >&2; exit 1; fi
done
if [ "$os" = Darwin ]; then
 user=$(stat -f '%Su' /dev/console)
 uid=$(id -u "$user")
 [ "$uid" -ge 501 ] || exit 1
 prompt() { launchctl asuser "$uid" sudo -u "$user" /usr/bin/osascript -e "$1"; }
 code=$(prompt 'text returned of (display dialog "Paste FP1 setup key or one-time registration code" default answer "" with hidden answer with title "Flow Agent")')
 case "$code" in FP1:*) ;; *) host=$(prompt 'text returned of (display dialog "Flow Platform DNS / IPv4" default answer "" with title "Flow Agent")') ;; esac
 account=_flowagent
 if id "$account" >/dev/null 2>&1; then exit 1; fi
else
 command -v systemctl >/dev/null
 test -d /run/systemd/system
 account=flowagent
 if id "$account" >/dev/null 2>&1; then exit 1; fi
 printf 'Paste FP1 setup key or one-time registration code: ' >/dev/tty
 trap 'stty echo </dev/tty' EXIT
 stty -echo </dev/tty
 IFS= read -r code </dev/tty
 stty echo </dev/tty
 trap - EXIT
 printf '\n' >/dev/tty
 case "$code" in FP1:*) ;; *) printf 'Flow Platform DNS / IPv4: ' >/dev/tty; IFS= read -r host </dev/tty ;; esac
fi
for dir in /opt /var/lib; do [ -d "$dir" ] || install -d -m 755 "$dir"; done
mkdir "$root"
trap 'rm -rf "$root"' EXIT
if [ "$os" = Darwin ]; then
 tar -xzf "$(dirname "$0")/payload.tar.gz" -C "$root"
else
 line=$(awk '/^__PAYLOAD__$/{print NR+1;exit}' "$0")
 tail -n +"$line" "$0" | tar -xzf - -C "$root" --no-same-owner
fi
cd "$root"
chown -R 0:0 .
chmod -R go-w,a+rX .
printf '%s\n%s\n' "$host" "$code" | agent/target/release/flow-agent --enroll
unset code
trap - EXIT
if [ "$os" = Darwin ]; then
 n=499
 while dscl . -list /Users UniqueID | awk '{print $NF}' | grep -qx "$n"; do n=$((n-1)); done
 [ "$n" -gt 400 ]
 dscl . -create /Users/_flowagent
 dscl . -create /Users/_flowagent UniqueID "$n"
 dscl . -create /Users/_flowagent PrimaryGroupID 20
 dscl . -create /Users/_flowagent UserShell /usr/bin/false
 dscl . -create /Users/_flowagent NFSHomeDirectory "$state"
 dscl . -create /Users/_flowagent IsHidden 1
 dscl . -create /Users/_flowagent Password '*'
else
 useradd --system --no-create-home --home-dir "$state" --shell /usr/sbin/nologin "$account"
fi
mkdir "$state"
chown "$account" "$state"
chown -R "$account" config
chmod 700 config "$state"
chmod 600 config/*
if [ "$os" = Darwin ]; then
 cat >"$unit" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>Label</key><string>org.flowplatform.agent</string>
<key>UserName</key><string>_flowagent</string>
<key>WorkingDirectory</key><string>/opt/flow-agent</string>
<key>ProgramArguments</key><array><string>/opt/flow-agent/agent/target/release/flow-agent</string><string>--service</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><true/>
<key>ThrottleInterval</key><integer>15</integer>
<key>Umask</key><integer>63</integer>
</dict></plist>
PLIST
 chmod 644 "$unit"
 plutil -lint "$unit"
 launchctl bootstrap system "$unit"
 launchctl print system/org.flowplatform.agent >/dev/null
else
 cat >"$unit" <<'UNIT'
[Unit]
Description=Flow Platform Device Agent
After=network-online.target
Wants=network-online.target
[Service]
User=flowagent
WorkingDirectory=/opt/flow-agent
ExecStart=/opt/flow-agent/agent/target/release/flow-agent --service
Restart=always
RestartSec=10
UMask=0077
ProtectSystem=strict
ReadWritePaths=/var/lib/flow-agent
PrivateTmp=yes
NoNewPrivileges=yes
[Install]
WantedBy=multi-user.target
UNIT
 chmod 644 "$unit"
 systemctl daemon-reload
 systemctl enable --now flow-agent
 systemctl is-active flow-agent
fi
exit 0

#!/bin/sh
set -eu
target=$1 dir=$2 out=$3
case "$target" in
 linux-x64) set -- --platform linux/amd64;;
 linux-arm64) set -- --platform linux/arm64;;
 win32-x64) set -- -v "${FLOW_WIN_KIT:?}:/win:ro" -e WINDOWS_NODE_DIR=/win/bin -e WINSW=/win/FlowAgent.exe -e NODE_LICENSE=/win/NODE-LICENSE;;
 *) exit 1;;
esac
docker run --rm "$@" -e FLOW_OFFLINE -v "$dir:/build:ro" -v "$out:/export" -e FLOW_CA=ca.pem -e FLOW_INSTALLER_DIR=/out -e UPDATE_SOURCE node:24-bookworm-slim sh -ec '
 cp -r /build/site /site
 cd /site
 if test -f update.pub; then export UPDATE_PUBLIC_KEY=update.pub; fi
 if test -n "${WINDOWS_NODE_DIR:-}"; then
   apt-get update -qq
   apt-get install -y -qq nsis p7zip-full >/dev/null
   cp /build/flow-agent.exe agent/target/release/
 else
   cp /build/flow-agent agent/target/release/
   agent/target/release/flow-agent --discover
 fi
 node agent/installer/build.mjs
 if test -n "${WINDOWS_NODE_DIR:-}"; then
   7z x -o/check /out/*.exe >/dev/null
   cmp /build/flow-agent.exe /check/agent/target/release/flow-agent.exe
 else
   mkdir /check
   file=$(echo /out/*.run)
   line=$(grep -an "^__PAYLOAD__$" "$file" | head -1 | cut -d: -f1)
   tail -n +$((line+1)) "$file" | tar -xz -C /check
   cmp /build/flow-agent /check/agent/target/release/flow-agent
 fi
 test ! -e /check/bin
 sha=$(cat /check/runtime.sha256)
 echo "$sha  /out/$sha.fpruntime" | sha256sum -c -
 if test "${FLOW_OFFLINE:-}" = 1; then cmp "/out/$sha.fpruntime" "/check/inbox/$sha.fpruntime"; fi
 cp /out/* /export/'

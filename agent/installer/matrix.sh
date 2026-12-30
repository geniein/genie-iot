#!/bin/sh
# Run from the project root. Stage builds outside the live installer directory.
set -eu
[ "$#" -gt 0 ] || set -- linux-x64 win32-x64
ca=${FLOW_CA:-${FLOW_PKI_DIR:-.state/device-pki}/ca.pem}
test -s "$ca"
for target do
 if [ "$target" = win32-x64 ]; then
   if [ -n "${FLOW_WIN_THUMBPRINT:-}" ]; then echo "Authenticode requires a native Windows build" >&2; exit 1; fi
   : "${FLOW_WIN_KIT:?Set FLOW_WIN_KIT to an absolute Windows kit directory}"
   for f in FlowAgent.exe WinSW-LICENSE NODE-LICENSE bin/node.exe bin/node_modules/npm/bin/npm-cli.js; do test -s "$FLOW_WIN_KIT/$f"; done
 fi
done
mkdir -p agent/target
work=$(mktemp -d "$PWD/agent/target/matrix.XXXXXXXX")
echo "Build directory: $work"
mkdir "$work/out"
for target do
 case "$target" in
 native) FLOW_INSTALLER_DIR="$work/out" npm run agent:installer; continue;;
 linux-x64|win32-x64|linux-arm64) ;;
 *) echo "Unsupported target: $target" >&2; exit 1;;
 esac
 dir="$work/$target"
 mkdir -p "$dir/site/agent/target/release" "$dir/site/agent/profiles" "$dir/site/agent/runtime"
 cp "$ca" "$dir/site/ca.pem"
 cp -R agent/installer agent/Cargo.toml "$dir/site/agent/"
 cp -R agent/profiles/random "$dir/site/agent/profiles/"
 cp agent/runtime/package*.json "$dir/site/agent/runtime/"
 if [ -n "${UPDATE_PUBLIC_KEY:-}${UPDATE_SOURCE:-}" ]; then
   openssl pkey -pubin -in "${UPDATE_PUBLIC_KEY:?}" -pubout -out "$dir/site/update.pub"
   : "${UPDATE_SOURCE:?}"
 fi
 case "$target" in
 linux-x64) FLOW_BUILD_DIR="$dir" sh agent/installer/linux-x64.sh;;
 linux-arm64)
   docker build --platform linux/arm64 --target builder -t flow-agent-builder:arm64 -f agent/Dockerfile .
   docker run --rm --platform linux/arm64 -v "$dir:/build" flow-agent-builder:arm64 cp /src/target/release/flow-agent /build/;;
 win32-x64)
   docker run --rm -v "$dir:/build" -v "$PWD/agent/src:/src/src:ro" -v "$PWD/agent/Cargo.toml:/src/Cargo.toml:ro" -v "$PWD/agent/Cargo.lock:/src/Cargo.lock:ro" -w /src rust:1.94-slim-bookworm sh -ec '
     apt-get update -qq
     apt-get install -y -qq gcc-mingw-w64-x86-64-posix >/dev/null
     rustup target add x86_64-pc-windows-gnu
     cargo build -j 1 --release --locked --target x86_64-pc-windows-gnu
     cp target/x86_64-pc-windows-gnu/release/flow-agent.exe /build/' ;;
 esac
 sh agent/installer/pack-container.sh "$target" "$dir" "$work/out"
done
if [ -n "${FLOW_SIGN_KEY:-}" ]; then
 node agent/installer/verify.mjs "$work/out" --sign
else
 node agent/installer/verify.mjs "$work/out"
fi
echo "Staged files: $work/out"

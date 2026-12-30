#!/bin/sh
set -eu
umask 077
: "${FLOW_SIGN_KEY:?RSA private key required}" "${FLOW_SIGN_PUBLIC:?Trusted public key required}"
out=${1:?New output directory required}
mkdir "$out"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
npm run release:inventory
FLOW_KIT_INDUSTRIAL=1 node platform-kit.mjs export "$tmp/export"
file="$out/flow-$(node -p 'process.platform+"-"+process.arch').tar.gz"
COPYFILE_DISABLE=1 tar -czf "$tmp/kit.tar.gz" -C "$tmp/export" kit
node delivery/signature.mjs sign "$tmp/kit.tar.gz" "$FLOW_SIGN_KEY"
node delivery/signature.mjs verify "$tmp/kit.tar.gz" "$FLOW_SIGN_PUBLIC"
mv "$tmp/kit.tar.gz.sig" "$file.sig"
mv "$tmp/kit.tar.gz" "$file"
echo "$file"

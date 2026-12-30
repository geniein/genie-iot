#!/bin/sh
set -eu
dir=${FLOW_BUILD_DIR:-"$PWD/agent/target/m91"}
mkdir -p "$dir"
docker run --rm -v "$dir:/build" -v "$PWD/agent/src:/src/src:ro" -v "$PWD/agent/Cargo.toml:/src/Cargo.toml:ro" -v "$PWD/agent/Cargo.lock:/src/Cargo.lock:ro" -w /src rust:1.94-slim-bookworm sh -ec '
case $(uname -m) in
aarch64) apt-get update -qq; apt-get install -y -qq gcc-x86-64-linux-gnu libc6-dev-amd64-cross >/dev/null
export CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=x86_64-linux-gnu-gcc CC_x86_64_unknown_linux_gnu=x86_64-linux-gnu-gcc;;
esac
rustup target add x86_64-unknown-linux-gnu
cargo build --locked --release --target x86_64-unknown-linux-gnu
cp target/x86_64-unknown-linux-gnu/release/flow-agent /build/'

FROM rust:1.94-slim-bookworm AS builder
WORKDIR /src
COPY agent/Cargo.toml agent/Cargo.lock ./
RUN mkdir src && echo 'fn main(){}' >src/main.rs && cargo build --locked --release && rm -rf src
COPY node-red-flow-platform /node-red-flow-platform
COPY agent/src ./src
RUN touch src/main.rs && cargo build --locked --release

FROM node:24-bookworm-slim AS with-runtime
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY agent/runtime/package*.json ./agent/runtime/
RUN npm ci --prefix agent/runtime --omit=dev --ignore-scripts --no-audit --no-fund
COPY --from=builder /src/target/release/flow-agent /app/flow-agent
COPY agent/profiles ./agent/profiles
RUN mkdir /data && chown node:node /data
ENV STATE=/data
USER node
ENTRYPOINT ["/app/flow-agent"]

FROM debian:bookworm-slim AS standalone
WORKDIR /app
COPY --from=builder /src/target/release/flow-agent /app/flow-agent
RUN mkdir /data && chown 1000:1000 /data
ENV STATE=/data
USER 1000:1000
ENTRYPOINT ["/app/flow-agent"]

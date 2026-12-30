ARG NODE_VERSION=24
FROM node:${NODE_VERSION}-bookworm-slim
ARG NODE_RED_VERSION
WORKDIR /app
COPY agent/runtime/package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
RUN if [ -n "$NODE_RED_VERSION" ]; then echo "$NODE_RED_VERSION" | grep -Eq '^[0-9]+\.[0-9]+\.[0-9]+$' && npm install --save-exact --omit=dev --ignore-scripts --no-audit --no-fund "node-red@$NODE_RED_VERSION"; fi
COPY agent/profiles/ /opt/profiles/
COPY agent/offline.mjs /app/
RUN set -e; for dir in /opt/profiles/*; do \
      case "$dir" in \
        /opt/profiles/pkg-*) \
          node --input-type=module -e 'import {verify} from "./offline.mjs";verify(process.argv[1],process.argv[1].split("/").pop())' "$dir"; \
          npm ci --prefix "$dir" --offline --ignore-scripts --no-audit --no-fund --omit=dev --engine-strict; \
          node --input-type=module -e 'import {inventory,read,compatible} from "./offline.mjs";const dir=process.argv[1];compatible(inventory(dir,read(dir,"package-lock.json")),read("node_modules/node-red","package.json").version)' "$dir";; \
        *) npm ci --prefix "$dir" --ignore-scripts --no-audit --no-fund;; \
      esac; \
    done; ln -s /opt/profiles/random /opt/random; mkdir /data; chown node:node /data
COPY node-red-flow-platform /opt/industrial
COPY agent/runtime-entry.cjs /app/
USER node
ENV HOME=/data
ENTRYPOINT ["node","/app/runtime-entry.cjs"]

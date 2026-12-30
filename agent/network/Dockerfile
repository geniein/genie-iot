FROM node:24-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends nftables && rm -rf /var/lib/apt/lists/*
COPY guard.cjs /guard.cjs
ENTRYPOINT ["node","/guard.cjs"]

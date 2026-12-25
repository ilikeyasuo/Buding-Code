# Build from the repository root: docker build -f infra/sandbox/Dockerfile -t t3-sandbox:node22-bookworm-slim .
FROM node:22-bookworm-slim AS builder

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    g++ \
    git \
    make \
    python3 \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@12.26.0 && npm cache clean --force

WORKDIR /repo
COPY . .

RUN pnpm install --frozen-lockfile \
  && pnpm --filter @t3tools/web build \
  && pnpm --filter t3 build:bundle \
  && cp -r apps/web/dist apps/server/dist/client \
  && pnpm --filter t3 deploy --prod /opt/t3-server \
  && cp -r apps/server/dist/client /opt/t3-server/dist/client

FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    git \
    jq \
    python3 \
    python3-pip \
    python3-venv \
    ripgrep \
  && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@12.26.0 && npm cache clean --force

RUN curl -fsSL https://mise.run | env MISE_INSTALL_PATH=/usr/local/bin/mise sh

COPY --from=builder /opt/t3-server /opt/t3-server

ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt \
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 \
    AGY_ACP_FORCE_FILE_STORAGE=1 \
    AGY_CLI_DISABLE_AUTO_UPDATE=true \
    SSH_CONNECTION="127.0.0.1 0 127.0.0.1 0" \
    HOME=/var/lib/t3-sandbox/userdata/home \
    T3CODE_HOME=/var/lib/t3-sandbox \
    T3CODE_MODE=web \
    T3CODE_HOST=0.0.0.0 \
    T3CODE_PORT=3773 \
    T3CODE_NO_BROWSER=1 \
    MISE_DATA_DIR=/var/lib/t3-sandbox/toolchains \
    T3_SANDBOX_WORKSPACES_ROOT=/workspaces \
    PATH="/opt/t3-cli/antigravity/current:/var/lib/t3-sandbox/toolchains/shims:${PATH}"

RUN mkdir -p \
    /workspaces \
    /var/lib/t3-sandbox/userdata/home \
    /var/lib/t3-sandbox/toolchains \
    /opt/t3-cli

WORKDIR /workspaces

EXPOSE 3773

CMD ["node", "/opt/t3-server/dist/bin.mjs", "--host", "0.0.0.0", "--port", "3773", "--no-browser"]

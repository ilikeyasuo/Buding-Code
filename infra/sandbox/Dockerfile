# Build from the repository root: docker build -f infra/sandbox/Dockerfile -t bud-sandbox:node22-bookworm-slim .
FROM node:26.14.0-bookworm-slim AS builder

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

RUN --mount=type=cache,id=bud-sandbox-pnpm,target=/root/.local/share/pnpm/store \
  pnpm install --frozen-lockfile --filter "t3..." --filter "@t3tools/web..."

RUN --mount=type=cache,id=bud-sandbox-pnpm,target=/root/.local/share/pnpm/store \
  pnpm --filter @t3tools/web build \
  && pnpm --filter t3 build:bundle \
  && rm -rf apps/server/dist/client \
  && cp -r apps/web/dist apps/server/dist/client \
  && pnpm --filter t3 deploy --prod --legacy /opt/bud-server

FROM node:26.14.0-bookworm-slim
ARG TARGETARCH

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

RUN case "${TARGETARCH}" in \
      arm64) FRP_ARCH="arm64"; FRP_SHA="d3e2be696d70b8e8dc475a81b8b5e4089f3a2acde5e42e47d6fc020fe3ddb180" ;; \
      amd64) FRP_ARCH="amd64"; FRP_SHA="52ced8c5fdf772f48a9909da4c10c7568c061861946ac9af7a86eeaf14b7e4c32" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
  && FRP_NAME="frp_0.65.0_linux_${FRP_ARCH}" \
  && curl -fsSL "https://github.com/fatedier/frp/releases/download/v0.65.0/${FRP_NAME}.tar.gz" -o /tmp/frp.tar.gz \
  && echo "${FRP_SHA}  /tmp/frp.tar.gz" | sha256sum -c - \
  && tar -xzf /tmp/frp.tar.gz -C /tmp "${FRP_NAME}/frpc" \
  && install -m 0755 "/tmp/${FRP_NAME}/frpc" /usr/local/bin/frpc \
  && rm -rf /tmp/frp.tar.gz "/tmp/${FRP_NAME}"

COPY --from=builder /opt/bud-server /opt/bud-server

ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt \
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 \
    AGY_ACP_FORCE_FILE_TOKEN_STORAGE=1 \
    AGY_CLI_DISABLE_AUTO_UPDATE=true \
    SSH_CONNECTION="127.0.0.1 0 127.0.0.1 0" \
    HOME=/var/lib/bud-sandbox/userdata/home \
    CODEX_HOME=/var/lib/bud-sandbox/userdata/home/.codex \
    T3CODE_HOME=/var/lib/bud-sandbox \
    T3CODE_MODE=web \
    T3CODE_HOST=0.0.0.0 \
    T3CODE_PORT=3773 \
    T3CODE_NO_BROWSER=1 \
    MISE_DATA_DIR=/var/lib/bud-sandbox/toolchains \
    T3_SANDBOX_WORKSPACES_ROOT=/workspaces \
    T3CODE_FRPC_PATH=/usr/local/bin/frpc \
    PATH="/opt/bud-cli/codex/current/bin:/opt/bud-cli/antigravity/current:/var/lib/bud-sandbox/toolchains/shims:${PATH}"

RUN mkdir -p \
    /workspaces \
    /var/lib/bud-sandbox/userdata/home/.codex \
    /var/lib/bud-sandbox/toolchains \
    /opt/bud-cli

WORKDIR /workspaces

EXPOSE 3773

CMD ["node", "/opt/bud-server/dist/bin.mjs", "--host", "0.0.0.0", "--port", "3773", "--no-browser"]

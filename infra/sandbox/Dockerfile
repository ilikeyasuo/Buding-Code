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

RUN corepack enable && corepack prepare pnpm@latest --activate

RUN curl -fsSL https://mise.run | env MISE_INSTALL_PATH=/usr/local/bin/mise sh

ENV SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt \
    AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1 \
    AGY_ACP_FORCE_FILE_STORAGE=1 \
    AGY_CLI_DISABLE_AUTO_UPDATE=true \
    SSH_CONNECTION="127.0.0.1 0 127.0.0.1 0" \
    MISE_DATA_DIR=/var/lib/t3-sandbox/toolchains \
    T3_SANDBOX_WORKSPACES_ROOT=/workspaces \
    PATH="/opt/t3-sandbox/cli-cache/antigravity/current:/var/lib/t3-sandbox/toolchains/shims:${PATH}"

RUN mkdir -p \
    /workspaces \
    /var/lib/t3-sandbox/userdata \
    /var/lib/t3-sandbox/toolchains \
    /opt/t3-sandbox/cli-cache

WORKDIR /workspaces

EXPOSE 3773

CMD ["sleep", "infinity"]

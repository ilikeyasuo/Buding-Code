# Build from the repository root: docker build -f infra/relay-node/Dockerfile -t t3-relay-node .
FROM node:26.14.0-bookworm-slim
WORKDIR /repo
RUN npm install -g pnpm@12.26.0 && npm cache clean --force
COPY . .
RUN pnpm install --frozen-lockfile --prod --ignore-scripts --filter "t3code-relay-node..." \
  && rm -rf /root/.cache /root/.local/share/pnpm/store
ENV NODE_ENV=production RELAY_DATA_DIR=/data
VOLUME ["/data"]
EXPOSE 8787
WORKDIR /repo/infra/relay-node
CMD ["node", "src/main.ts"]

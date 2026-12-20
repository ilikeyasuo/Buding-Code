import * as NodeURL from "node:url";
import { defineConfig } from "vite-plus";

const EXTERNAL = [
  "@1password/sdk",
  "@anthropic-ai/claude-agent-sdk",
  "@cacheable/node-cache",
  "@hapi/boom",
  "@near-intents-agent-api/sdk",
  "async-mutex",
  "effect",
  "electron",
  "emoji-regex",
  "imapflow",
  "jimp",
  "long",
  "lru-cache",
  "marked",
  "music-metadata",
  "nodemailer",
  "p-queue",
  "pino",
  "postal-mime",
  "protobufjs",
  "sharp",
  "tldts",
  "ts-log",
  "ws",
];
const here = (path: string) => NodeURL.fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // The same aliases as tsconfig `paths`, for tests that load the vendored sources directly.
  resolve: {
    alias: [
      { find: /^(.*\/SKILL\.md)$/u, replacement: "$1?raw" },
      { find: /^@openbot\/contracts\/(.*)$/, replacement: here("./packages/contracts/src/$1") },
      { find: /^@openbot\/brand\/(.*)$/, replacement: here("./packages/brand/src/$1") },
      { find: "@openbot/i18n/locale", replacement: here("./packages/i18n/src/locale.ts") },
      { find: "@openbot/i18n/source", replacement: here("./packages/i18n/src/source-text.ts") },
      { find: "@openbot/logging", replacement: here("./packages/logging/src/index.ts") },
      { find: "@openbot/telemetry", replacement: here("./packages/telemetry/src/index.ts") },
      { find: /^@openbot\/team-client\/(.*)$/, replacement: here("./packages/team-client/src/$1") },
      { find: /^@openbot\/user-errors\/(.*)$/, replacement: here("./packages/user-errors/src/$1") },
      { find: /^@openbot\/user-errors$/, replacement: here("./packages/user-errors/src/index.ts") },
      { find: /^@noble\/curves\/(.*)$/, replacement: here("./node_modules/noble-curves-v2/$1") },
      { find: /^@noble\/hashes\/(.*)$/, replacement: here("./node_modules/noble-hashes-v2/$1") },
      {
        find: "@openbot/whatsapp/auth-store",
        replacement: here("./packages/whatsapp/src/auth-store.ts"),
      },
      {
        find: "@openbot/whatsapp/signal-repository",
        replacement: here("./packages/whatsapp/src/signal-repository.ts"),
      },
      {
        find: "@openbot/whatsapp/baileys",
        replacement: here("./packages/whatsapp/vendor/baileys/src/index.ts"),
      },
    ],
  },
  test: { include: ["test/**/*.test.ts"] },
  pack: [
    {
      entry: [
        "index.ts",
        "workflow-media.ts",
        "vault.ts",
        "crm.ts",
        "email.ts",
        "password-managers.ts",
        "cua.ts",
        "mac-automation.ts",
        "whatsapp.ts",
        "near.ts",
        "plugins.ts",
        "remote-desktop.ts",
        "dashboard-pages.ts",
        "mcp-access.ts",
        "widgets.ts",
        "client-computer.ts",
        "gemini-live.ts",
        "agent-extras.ts",
        "database-host.ts",
      ],
      outDir: "dist",
      format: "esm",
      platform: "node",
      loader: { ".md": "text" },
      tsconfig: "tsconfig.json",
      dts: true,
      clean: true,
      deps: {
        // The standalone CLI keeps zod on disk for Cursor, but can't load external ESM imports.
        alwaysBundle: (id: string) =>
          [
            "zod",
            "@modelcontextprotocol/sdk",
            "@noble/curves",
            "@noble/hashes",
            "noble-curves-v2",
            "noble-hashes-v2",
          ].some((name) => id === name || id.startsWith(`${name}/`)),
        neverBundle: (id: string) =>
          EXTERNAL.some((name) => id === name || id.startsWith(`${name}/`)) ||
          id.startsWith("node:"),
      },
    },
    {
      // Client-safe entries packed separately so browser/native bundles never share Node runtime chunks.
      entry: ["dashboard.ts", "workflow.ts", "packages/contracts/src/event-filter-value.ts"],
      outDir: "dist/client",
      format: "esm",
      platform: "neutral",
      tsconfig: "tsconfig.json",
      dts: true,
      clean: true,
    },
  ],
});

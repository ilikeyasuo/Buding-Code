import * as NodeURL from "node:url";
import { defineConfig } from "vite-plus";

const EXTERNAL = [
  "@anthropic-ai/claude-agent-sdk",
  "effect",
  "marked",
  "emoji-regex",
  "imapflow",
  "nodemailer",
  "postal-mime",
  "tldts",
  "ts-log",
];
const here = (path: string) => NodeURL.fileURLToPath(new URL(path, import.meta.url));

export default defineConfig({
  // The same aliases as tsconfig `paths`, for tests that load the vendored sources directly.
  resolve: {
    alias: [
      { find: /^(.*\/SKILL\.md)$/u, replacement: "$1?raw" },
      { find: /^@openbot\/contracts\/(.*)$/, replacement: here("./packages/contracts/src/$1") },
      { find: /^@openbot\/brand\/(.*)$/, replacement: here("./packages/brand/src/$1") },
      { find: "@openbot/i18n/source", replacement: here("./packages/i18n/src/source-text.ts") },
      { find: "@openbot/logging", replacement: here("./packages/logging/src/index.ts") },
      { find: "@openbot/telemetry", replacement: here("./packages/telemetry/src/index.ts") },
      { find: /^@openbot\/team-client\/(.*)$/, replacement: here("./packages/team-client/src/$1") },
    ],
  },
  test: { include: ["test/**/*.test.ts"] },
  pack: {
    entry: [
      "index.ts",
      "dashboard.ts",
      "workflow.ts",
      "workflow-media.ts",
      "vault.ts",
      "crm.ts",
      "email.ts",
      "database-host.ts",
      "packages/contracts/src/event-filter-value.ts",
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
        ["zod", "@modelcontextprotocol/sdk"].some(
          (name) => id === name || id.startsWith(`${name}/`),
        ),
      neverBundle: (id: string) =>
        EXTERNAL.some((name) => id === name || id.startsWith(`${name}/`)) || id.startsWith("node:"),
    },
  },
});

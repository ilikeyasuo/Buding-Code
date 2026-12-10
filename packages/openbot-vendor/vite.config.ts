import { defineConfig } from "vite-plus";

const EXTERNAL = ["effect", "zod", "marked", "emoji-regex", "ts-log"];

export default defineConfig({
  pack: {
    entry: ["index.ts"],
    outDir: "dist",
    format: "esm",
    platform: "node",
    tsconfig: "tsconfig.json",
    dts: true,
    clean: true,
    deps: {
      neverBundle: (id: string) =>
        EXTERNAL.some((name) => id === name || id.startsWith(`${name}/`)) || id.startsWith("node:"),
    },
  },
});

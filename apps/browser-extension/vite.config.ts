import { build, defineConfig, type Plugin } from "vite-plus";
import extPackage from "./package.json" with { type: "json" };

const X_CONTENT_SCRIPT = "x-content.js";
const X_PAGES = ["https://x.com/*", "https://twitter.com/*"];
const SERVER_API_ORIGINS = [
  "https://app.t3.codes/*",
  "https://*.t3.codes/*",
  "http://localhost/*",
  "http://127.0.0.1/*",
  "http://[::1]/*",
];
const EXTERNALLY_CONNECTABLE_MATCHES = [...SERVER_API_ORIGINS];
const OPTIONAL_HOST_PERMISSIONS = ["https://*/*", "http://*/*"];

export function buildExtensionManifest(development: boolean) {
  return {
    manifest_version: 3,
    name: development ? "Buding-Code Browser Bridge (Dev)" : "Buding-Code Browser Bridge",
    description:
      "Chat with Buding-Code OpenBot agents in Chrome's side panel, capture X replies, and share browser tabs safely.",
    version: extPackage.version,
    icons: {
      16: "icons/icon-16.png",
      32: "icons/icon-32.png",
      48: "icons/icon-48.png",
      128: "icons/icon-128.png",
    },
    action: {
      default_title: "Buding-Code Browser Bridge",
      default_icon: {
        16: "icons/icon-16.png",
        32: "icons/icon-32.png",
      },
    },
    side_panel: {
      default_path: "sidepanel.html",
    },
    background: {
      service_worker: "background.js",
      type: "module",
    },
    permissions: [
      "sidePanel",
      "storage",
      "offscreen",
      "alarms",
      "notifications",
      "tabs",
      "tabGroups",
      "debugger",
      "downloads",
      "scripting",
    ],
    host_permissions: [...SERVER_API_ORIGINS, ...X_PAGES],
    optional_host_permissions: OPTIONAL_HOST_PERMISSIONS,
    externally_connectable: {
      matches: EXTERNALLY_CONNECTABLE_MATCHES,
    },
    content_scripts: [
      {
        matches: [...X_PAGES, ...(development ? ["http://127.0.0.1/x-fixture/*"] : [])],
        js: [X_CONTENT_SCRIPT],
        css: ["x-content.css"],
        run_at: "document_idle",
      },
    ],
  };
}

function budingCodeExtensionManifest(development: boolean): Plugin {
  return {
    name: "buding-code-extension-manifest",
    generateBundle() {
      const manifest = buildExtensionManifest(development);
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: `${JSON.stringify(manifest, null, 2)}\n`,
      });
    },
  };
}

function xContentScript(development: boolean): Plugin {
  return {
    name: "buding-code-x-content-script",
    apply: "build",
    async closeBundle() {
      await build({
        configFile: false,
        logLevel: "warn",
        define: { __OPENBOT_X_NOTES__: JSON.stringify(development) },
        build: {
          outDir: "dist",
          emptyOutDir: false,
          minify: !development,
          sourcemap: development ? "inline" : false,
          lib: {
            entry: "src/x-content.ts",
            formats: ["iife"],
            name: "openbotX",
            fileName: () => X_CONTENT_SCRIPT,
          },
        },
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const development = mode === "development";
  return {
    base: "./",
    publicDir: "public",
    define: { __OPENBOT_X_NOTES__: JSON.stringify(development) },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      minify: !development,
      sourcemap: development,
      rolldownOptions: {
        input: {
          sidepanel: "sidepanel.html",
          offscreen: "offscreen.html",
          microphone: "microphone.html",
          background: "src/background.ts",
          "x-content": "src/x-content.ts",
        },
        output: {
          entryFileNames: (chunk) =>
            chunk.name === "background"
              ? "background.js"
              : chunk.name === "x-content"
                ? X_CONTENT_SCRIPT
                : "assets/[name]-[hash].js",
        },
      },
    },
    plugins: [budingCodeExtensionManifest(development), xContentScript(development)],
  };
});

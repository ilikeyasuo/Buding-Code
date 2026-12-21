import { defineConfig, type Plugin } from "vite-plus";
import extPackage from "./package.json" with { type: "json" };

function budingCodeExtensionManifest(development: boolean): Plugin {
  return {
    name: "buding-code-extension-manifest",
    generateBundle() {
      const manifest = {
        manifest_version: 3,
        name: development ? "Buding-Code Browser Bridge (Dev)" : "Buding-Code Browser Bridge",
        description:
          "Share your Chrome tabs safely with Buding-Code OpenBot agents for DOM inspection, actions, and screenshots.",
        version: extPackage.version,
        icons: {
          16: "icons/icon-16.png",
          32: "icons/icon-32.png",
          48: "icons/icon-48.png",
          128: "icons/icon-128.png",
        },
        action: {
          default_title: "Buding-Code Browser Bridge",
          default_popup: "popup.html",
          default_icon: {
            16: "icons/icon-16.png",
            32: "icons/icon-32.png",
          },
        },
        side_panel: {
          default_path: "popup.html",
        },
        background: {
          service_worker: "background.js",
          type: "module",
        },
        permissions: [
          "storage",
          "tabs",
          "tabGroups",
          "debugger",
          "downloads",
          "notifications",
          "alarms",
          "scripting",
          "sidePanel",
        ],
        host_permissions: ["http://localhost/*", "http://127.0.0.1/*", "https://*/*", "http://*/*"],
      };
      this.emitFile({
        type: "asset",
        fileName: "manifest.json",
        source: `${JSON.stringify(manifest, null, 2)}\n`,
      });
    },
  };
}

export default defineConfig(({ mode }) => {
  const development = mode === "development";
  return {
    base: "./",
    publicDir: "public",
    build: {
      outDir: "dist",
      emptyOutDir: true,
      minify: !development,
      sourcemap: development,
      rolldownOptions: {
        input: {
          popup: "popup.html",
          background: "src/background.ts",
        },
        output: {
          entryFileNames: (chunk) =>
            chunk.name === "background" ? "background.js" : "assets/[name]-[hash].js",
        },
      },
    },
    plugins: [budingCodeExtensionManifest(development)],
  };
});

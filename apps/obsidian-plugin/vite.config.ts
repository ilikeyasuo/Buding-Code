// oxlint-disable effecttsgo/node-builtin-import -- Standalone Vite+ config runs outside the Effect runtime.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { defineConfig, type Plugin } from "vite-plus";
import manifest from "./manifest.json" with { type: "json" };

const pluginDir = import.meta.dirname;
const outDir = NodePath.join(pluginDir, "dist", manifest.id);

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = CRC32_TABLE[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function createZipArchive(entries: Readonly<Record<string, Uint8Array>>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  let count = 0;
  const dosTime = 0;
  const dosDate = (0 << 9) | (1 << 5) | 1;

  for (const [name, content] of Object.entries(entries)) {
    const nameBytes = Buffer.from(name, "utf8");
    const compressed = NodeZlib.deflateRawSync(content);
    const checksum = crc32(content);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0x0800, 6);
    localHeader.writeUInt16LE(8, 8);
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(compressed.length, 18);
    localHeader.writeUInt32LE(content.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBytes, compressed);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0x0800, 8);
    centralHeader.writeUInt16LE(8, 10);
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(compressed.length, 20);
    centralHeader.writeUInt32LE(content.length, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBytes);

    offset += localHeader.length + nameBytes.length + compressed.length;
    count += 1;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const endOfCentral = Buffer.alloc(22);
  endOfCentral.writeUInt32LE(0x06054b50, 0);
  endOfCentral.writeUInt16LE(0, 4);
  endOfCentral.writeUInt16LE(0, 6);
  endOfCentral.writeUInt16LE(count, 8);
  endOfCentral.writeUInt16LE(count, 10);
  endOfCentral.writeUInt32LE(centralDirectory.length, 12);
  endOfCentral.writeUInt32LE(offset, 16);
  endOfCentral.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, endOfCentral]);
}

export function packageObsidianRelease(): void {
  NodeFS.mkdirSync(outDir, { recursive: true });
  NodeFS.copyFileSync(
    NodePath.join(pluginDir, "manifest.json"),
    NodePath.join(outDir, "manifest.json"),
  );
  NodeFS.copyFileSync(NodePath.join(pluginDir, "styles.css"), NodePath.join(outDir, "styles.css"));
  const files: Record<string, Uint8Array> = {};
  for (const file of ["manifest.json", "styles.css", "main.js"]) {
    files[`${manifest.id}/${file}`] = NodeFS.readFileSync(NodePath.join(outDir, file));
  }
  NodeFS.writeFileSync(`${outDir}.zip`, createZipArchive(files));
}

function obsidianPackagePlugin(): Plugin {
  return {
    name: "openbot-obsidian-package",
    apply: "build",
    closeBundle() {
      packageObsidianRelease();
    },
  };
}

export default defineConfig(({ mode }) => {
  const development = mode === "development";
  return {
    define: {
      OPENBOT_REACTION_PATTERN: JSON.stringify("\\p{Extended_Pictographic}"),
    },
    build: {
      outDir: `dist/${manifest.id}`,
      emptyOutDir: true,
      minify: !development,
      sourcemap: development ? "inline" : false,
      target: ["es2022", "safari16.4"],
      lib: {
        entry: NodePath.join(pluginDir, "src", "main.ts"),
        formats: ["cjs"],
        fileName: () => "main.js",
      },
      rolldownOptions: {
        external: ["obsidian", "electron"],
        output: {
          exports: "default",
        },
      },
    },
    plugins: [obsidianPackagePlugin()],
  };
});

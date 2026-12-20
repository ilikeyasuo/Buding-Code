import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import { BOT_LIBRARY_FILE, makeBotLibrary } from "./BotLibrary.ts";

const testLayer = Layer.merge(NodeServices.layer, SecureRandom.layerWebCrypto);

describe("BotLibrary", () => {
  it.effect(
    "manages virtual folder tree, placements, favorites, search, storage breakdown, and persistence",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const rootTemp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-library-" });
          const stateDir = path.join(rootTemp, "state");
          const codeDir = path.join(rootTemp, "workspace-code");
          const botDir = path.join(rootTemp, "workspace-bot-alpha");
          yield* fs.makeDirectory(path.join(codeDir, "docs"), { recursive: true });
          yield* fs.makeDirectory(path.join(botDir, "reports"), { recursive: true });

          yield* fs.writeFileString(path.join(codeDir, "README.md"), "# Project\nHello world\n");
          yield* fs.writeFileString(path.join(codeDir, "docs", "spec.txt"), "Spec contents");
          yield* fs.writeFileString(
            path.join(botDir, "reports", "q4.csv"),
            "metric,value\nrevenue,1000\n",
          );

          let changeCalls = 0;
          const roots = [
            { ownerId: "code", label: "Code", path: codeDir, source: "workspace" as const },
            { ownerId: "bot-alpha", label: "Alpha", path: botDir, source: "generated" as const },
          ];

          const library = yield* makeBotLibrary({
            stateDir,
            roots,
            changed: () => {
              changeCalls += 1;
            },
          });

          const initial = yield* library.snapshot();
          expect(initial.entries).toHaveLength(3);
          expect(initial.storage.totalFiles).toBe(3);
          expect(initial.storage.owners.map((o) => o.ownerId)).toEqual(["code", "bot-alpha"]);
          expect(initial.storage.owners[0]?.fileCount).toBe(2);
          expect(initial.storage.owners[1]?.fileCount).toBe(1);
          expect(initial.storage.totalBytes).toBeGreaterThan(0);

          const readme = initial.entries.find((e) => e.name === "README.md");
          const q4 = initial.entries.find((e) => e.name === "q4.csv");
          expect(readme).toBeDefined();
          expect(q4).toBeDefined();

          // Create nested folders under bot-alpha.
          const afterRootFolder = yield* library.createFolder({
            ownerId: "bot-alpha",
            folderId: "f-reports",
            name: "Reports",
          });
          expect(afterRootFolder.folders).toHaveLength(1);

          const afterChildFolder = yield* library.createFolder({
            ownerId: "bot-alpha",
            folderId: "f-2026",
            name: "2026",
            parentId: "f-reports",
            fileIds: [q4!.id],
          });
          expect(afterChildFolder.folders).toHaveLength(2);
          expect(afterChildFolder.placement[q4!.id]).toBe("f-2026");

          // Cannot place code's file into bot-alpha's folder.
          const crossOwnerPlace = yield* library
            .placeFile({ fileId: readme!.id, folderId: "f-2026" })
            .pipe(Effect.flip);
          expect(crossOwnerPlace.reason).toBe("refused");

          // Cannot move parent folder into its own child.
          const cycleMove = yield* library
            .moveFolder({ folderId: "f-reports", parentId: "f-2026" })
            .pipe(Effect.flip);
          expect(cycleMove.reason).toBe("refused");

          // Rename folder and move child to top level.
          yield* library.renameFolder({ folderId: "f-2026", name: "FY2026" });
          const afterMove = yield* library.moveFolder({ folderId: "f-2026", parentId: null });
          const movedFolder = afterMove.folders.find((f) => f.id === "f-2026");
          expect(movedFolder?.name).toBe("FY2026");
          expect(movedFolder?.parentId).toBeUndefined();

          // Star a file and search with query + starredOnly + folder path match.
          yield* library.toggleStar({ fileId: q4!.id });
          const searchStarred = yield* library.search({ starredOnly: true });
          expect(searchStarred.entries.map((e) => e.id)).toEqual([q4!.id]);

          const searchByFolder = yield* library.search({ query: "fy2026" });
          expect(searchByFolder.entries.map((e) => e.id)).toEqual([q4!.id]);

          // Unfile and delete folder cleanly.
          yield* library.deleteFolder({ folderId: "f-2026" });
          const afterDelete = yield* library.snapshot();
          expect(afterDelete.folders.map((f) => f.id)).toEqual(["f-reports"]);
          expect(afterDelete.placement[q4!.id]).toBeUndefined();

          // Reload from persisted JSON file on disk.
          expect(yield* fs.exists(path.join(stateDir, BOT_LIBRARY_FILE))).toBe(true);
          const reloaded = yield* makeBotLibrary({ stateDir, roots });
          const reloadedSnap = yield* reloaded.snapshot();
          expect(reloadedSnap.folders.map((f) => f.id)).toEqual(["f-reports"]);
          expect(reloadedSnap.starredIds).toEqual([q4!.id]);
          expect(changeCalls).toBeGreaterThan(0);

          // Remove entry from index without deleting from disk.
          yield* reloaded.removeEntry({ fileId: readme!.id, deleteFromDisk: false });
          expect(yield* fs.exists(path.join(codeDir, "README.md"))).toBe(true);
          expect((yield* reloaded.snapshot()).entries.some((e) => e.id === readme!.id)).toBe(false);

          // Remove entry with deleteFromDisk removes file from disk.
          const spec = (yield* reloaded.snapshot()).entries.find((e) => e.name === "spec.txt");
          expect(spec).toBeDefined();
          yield* reloaded.removeEntry({ fileId: spec!.id, deleteFromDisk: true });
          expect(yield* fs.exists(path.join(codeDir, "docs", "spec.txt"))).toBe(false);
        }).pipe(Effect.provide(testLayer)),
      ),
  );

  it.effect(
    "enforces strict root bounds on file preview and rejects traversal or symlink escapes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const rootTemp = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-library-sec-" });
          const stateDir = path.join(rootTemp, "state");
          const allowedDir = path.join(rootTemp, "allowed");
          const outsideDir = path.join(rootTemp, "outside");
          yield* fs.makeDirectory(allowedDir, { recursive: true });
          yield* fs.makeDirectory(outsideDir, { recursive: true });

          const allowedFile = path.join(allowedDir, "notes.md");
          const binaryFile = path.join(allowedDir, "image.png");
          const secretFile = path.join(outsideDir, "secret.txt");
          yield* fs.writeFileString(allowedFile, "Hello world from safe workspace!");
          yield* fs.writeFile(binaryFile, new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
          yield* fs.writeFileString(secretFile, "TOP SECRET OUTSIDE ROOT");

          const escapeLink = path.join(allowedDir, "escape-link.txt");
          yield* fs.symlink(secretFile, escapeLink);

          const library = yield* makeBotLibrary({
            stateDir,
            roots: [{ ownerId: "code", path: allowedDir }],
          });

          // Symlink escaping allowed root must NOT be indexed during scan.
          const snap = yield* library.snapshot();
          expect(snap.entries.map((e) => e.name).sort()).toEqual(["image.png", "notes.md"]);

          // Safe text preview with truncation.
          const preview = yield* library.previewFile({ path: allowedFile, maxBytes: 11 });
          expect(preview.encoding).toBe("utf8");
          expect(preview.content).toBe("Hello world");
          expect(preview.truncated).toBe(true);
          expect(preview.sizeBytes).toBe(32);

          // Safe binary preview encodes as base64.
          const binPreview = yield* library.action({
            _tag: "preview",
            path: binaryFile,
          });
          expect(binPreview._tag).toBe("preview");
          if (binPreview._tag === "preview") {
            expect(binPreview.preview.encoding).toBe("base64");
            expect(binPreview.preview.mimeType).toBe("image/png");
          }

          // Reject direct path outside allowed root.
          const outsideError = yield* library.previewFile({ path: secretFile }).pipe(Effect.flip);
          expect(outsideError.reason).toBe("refused");

          // Reject `..` traversal escaping allowed root.
          const traversalError = yield* library
            .previewFile({ path: path.join(allowedDir, "..", "outside", "secret.txt") })
            .pipe(Effect.flip);
          expect(traversalError.reason).toBe("refused");

          // Reject symlink inside allowed root that resolves outside allowed root.
          const symlinkError = yield* library.previewFile({ path: escapeLink }).pipe(Effect.flip);
          expect(symlinkError.reason).toBe("refused");

          // Defense-in-depth: never index or preview internal stateDir secrets/SQLite even if stateDir is a root.
          const secretsDir = path.join(stateDir, "secrets");
          const safeSharedDir = path.join(stateDir, "openbot-shared");
          yield* fs.makeDirectory(secretsDir, { recursive: true });
          yield* fs.makeDirectory(safeSharedDir, { recursive: true });
          const secretKeyFile = path.join(secretsDir, "token.json");
          const sqliteFile = path.join(stateDir, "statev2.sqlite");
          const vaultFile = path.join(stateDir, "openbot-vault.json");
          const sharedDoc = path.join(safeSharedDir, "report.md");
          yield* fs.writeFileString(secretKeyFile, '{"token":"sk-live-secret"}');
          yield* fs.writeFileString(sqliteFile, "sqlite-binary");
          yield* fs.writeFileString(vaultFile, '{"vault":"secret"}');
          yield* fs.writeFileString(sharedDoc, "# Safe shared report");

          const stateRootLibrary = yield* makeBotLibrary({
            stateDir,
            roots: [{ ownerId: "state", path: stateDir, source: "generated" }],
          });
          const stateSnap = yield* stateRootLibrary.snapshot();
          expect(stateSnap.entries.map((entry) => entry.name)).toEqual(["report.md"]);
          expect(
            (yield* stateRootLibrary.previewFile({ path: secretKeyFile }).pipe(Effect.flip)).reason,
          ).toBe("refused");
          expect(
            (yield* stateRootLibrary.previewFile({ path: sqliteFile }).pipe(Effect.flip)).reason,
          ).toBe("refused");
          expect(
            (yield* stateRootLibrary.previewFile({ path: vaultFile }).pipe(Effect.flip)).reason,
          ).toBe("refused");
          const sharedPreview = yield* stateRootLibrary.previewFile({ path: sharedDoc });
          expect(sharedPreview.content).toBe("# Safe shared report");
        }).pipe(Effect.provide(testLayer)),
      ),
  );
});

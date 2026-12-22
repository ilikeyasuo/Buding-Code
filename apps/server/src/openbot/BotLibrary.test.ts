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

  it.effect(
    "supports nested placeInPath, duplicate sibling checks, bot placement of shared/attachment entries, restoreFolder, unhideEntry, removeAgent, excludedFolders, and storageOverview",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-library-m4-" });
          const workRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-library-work-" });
          const botDir = path.join(workRoot, "bot-alpha");
          const sharedDir = path.join(workRoot, "shared");
          const excludedDir = path.join(botDir, "ignored-dir");
          yield* fs.makeDirectory(excludedDir, { recursive: true });
          yield* fs.makeDirectory(sharedDir, { recursive: true });

          const botDoc = path.join(botDir, "summary.md");
          const sharedDoc = path.join(sharedDir, "team-plan.md");
          const ignoredDoc = path.join(excludedDir, "skip.txt");
          yield* fs.writeFileString(botDoc, "# Summary");
          yield* fs.writeFileString(sharedDoc, "# Team plan");
          yield* fs.writeFileString(ignoredDoc, "ignored");

          const library = yield* makeBotLibrary({
            stateDir,
            roots: [
              {
                ownerId: "bot-alpha",
                path: botDir,
                source: "workspace",
                excludedFolders: [excludedDir],
              },
              { ownerId: "shared", path: sharedDir, source: "generated" },
            ],
          });

          // 1. excludedFolders are skipped during scan.
          const initial = yield* library.snapshot();
          expect(initial.entries.map((e) => e.name).sort()).toEqual(["summary.md", "team-plan.md"]);
          const botEntry = initial.entries.find((e) => e.name === "summary.md")!;
          const sharedEntry = initial.entries.find((e) => e.name === "team-plan.md")!;

          // 2. Nested placeInPath creates Reports -> Q4 and places both bot & shared files.
          const placedResult = yield* library.placeInPath("bot-alpha", "Reports/Q4", [
            botEntry.id,
            sharedEntry.id,
          ]);
          const placed = placedResult.snapshot;
          expect(placed.folders.map((f) => f.name)).toEqual(["Reports", "Q4"]);
          const q4Folder = placed.folders.find((f) => f.name === "Q4")!;
          expect(placed.placement[botEntry.id]).toBe(q4Folder.id);
          expect(placed.placement[sharedEntry.id]).toBe(q4Folder.id);

          // 3. Duplicate sibling folder name is rejected.
          const dupErr = yield* library
            .action({ _tag: "createFolder", ownerId: "bot-alpha", name: "reports" })
            .pipe(Effect.flip);
          expect(dupErr.reason).toBe("refused");

          // 4. Delete + restoreFolder restores folder and file placements.
          const reportsFolder = placed.folders.find((f) => f.name === "Reports")!;
          yield* library.action({ _tag: "deleteFolder", folderId: reportsFolder.id });
          expect((yield* library.snapshot()).folders).toEqual([]);
          const restored = yield* library.action({
            _tag: "restoreFolder",
            folderId: reportsFolder.id,
          });
          expect(restored._tag).toBe("snapshot");
          if (restored._tag === "snapshot") {
            expect(restored.snapshot.folders.map((f) => f.name).sort()).toEqual(["Q4", "Reports"]);
            expect(restored.snapshot.placement[botEntry.id]).toBe(q4Folder.id);
          }

          // 5. Hide (removeEntry) + unhideEntry round-trip.
          yield* library.action({ _tag: "removeEntry", fileId: botEntry.id });
          expect((yield* library.snapshot()).entries.some((e) => e.id === botEntry.id)).toBe(false);
          yield* library.action({ _tag: "unhideEntry", fileId: botEntry.id });
          expect((yield* library.snapshot()).entries.some((e) => e.id === botEntry.id)).toBe(true);

          // 6. Newly written files inside the 60s scan cache window succeed on createFolder & placeFile via automatic cache refresh.
          yield* library.snapshot();
          yield* fs.writeFileString(path.join(botDir, "fresh-create.md"), "# Fresh create");
          yield* fs.writeFileString(path.join(botDir, "fresh-place.md"), "# Fresh place");
          const freshCreateId = "bot-alpha:workspace:fresh-create.md";
          const freshPlaceId = "bot-alpha:workspace:fresh-place.md";
          const createdFresh = yield* library.createFolder({
            ownerId: "bot-alpha",
            folderId: "f-fresh",
            name: "Fresh",
            fileIds: [freshCreateId],
          });
          expect(createdFresh.placement[freshCreateId]).toBe("f-fresh");
          const placedFresh = yield* library.placeFile({
            fileId: freshPlaceId,
            folderId: "f-fresh",
          });
          expect(placedFresh.placement[freshPlaceId]).toBe("f-fresh");

          // 7. storageOverview reports buckets and removeAgent cleans agent folders/placements.
          const overview = yield* library.action({ _tag: "storageOverview" });
          expect(overview._tag).toBe("storageOverview");
          yield* library.removeAgent("bot-alpha");
          const afterRemove = yield* library.snapshot();
          expect(afterRemove.folders).toEqual([]);
          expect(afterRemove.placement).toEqual({});
        }).pipe(Effect.provide(testLayer)),
      ),
  );

  it.effect(
    "enforces relative excludedFolders in previewFile, cross-agent attachment ownership, restoreFolder validation, and non-destructive storageClear",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const stateDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-library-sec-" });
          const workRoot = yield* fs.makeTempDirectoryScoped({ prefix: "t3-library-sec-work-" });
          const botAlphaDir = path.join(workRoot, "bot-alpha");
          const botBetaDir = path.join(workRoot, "bot-beta");
          const privateSubdir = path.join(botAlphaDir, "private-notes");
          const attachmentsDir = path.join(stateDir, "attachments");
          const cachesDir = path.join(stateDir, "caches");
          const logsDir = path.join(stateDir, "logs");
          yield* fs.makeDirectory(privateSubdir, { recursive: true });
          yield* fs.makeDirectory(botBetaDir, { recursive: true });
          yield* fs.makeDirectory(attachmentsDir, { recursive: true });
          yield* fs.makeDirectory(cachesDir, { recursive: true });
          yield* fs.makeDirectory(logsDir, { recursive: true });

          const secretNote = path.join(privateSubdir, "secret.md");
          const alphaAttachment = path.join(attachmentsDir, "alpha-upload.txt");
          const cacheFile = path.join(cachesDir, "thumb.cache");
          const logFile = path.join(logsDir, "server.log");
          yield* fs.writeFileString(secretNote, "top secret");
          yield* fs.writeFileString(alphaAttachment, "alpha private attachment");
          yield* fs.writeFileString(cacheFile, "cached-bytes");
          yield* fs.writeFileString(logFile, "log-entry");

          const library = yield* makeBotLibrary({
            stateDir,
            roots: [
              {
                ownerId: "bot-alpha",
                path: botAlphaDir,
                source: "workspace",
                // Relative excluded folder resolved against botAlphaDir, not process.cwd()
                excludedFolders: ["private-notes"],
              },
              { ownerId: "bot-beta", path: botBetaDir, source: "workspace" },
              { ownerId: "attachments", path: attachmentsDir, source: "attachment" },
            ],
          });

          // 1. Relative excludedFolders blocks both scan and direct previewFile by path.
          const snap = yield* library.snapshot();
          expect(snap.entries.some((e) => e.name === "secret.md")).toBe(false);
          const previewErr = yield* library.previewFile({ path: secretNote }).pipe(Effect.flip);
          expect(previewErr.reason).toBe("refused");

          // 2. bot-beta cannot claim bot-alpha's unfiled attachment entry.
          const alphaAttId = yield* library.registerEntry({
            id: "att-alpha-1",
            ownerId: "bot-alpha",
            name: "alpha-upload.txt",
            absolutePath: alphaAttachment,
            source: "attachment",
          });
          yield* library.createFolder({
            ownerId: "bot-beta",
            folderId: "f-beta",
            name: "BetaFolder",
          });
          const crossClaimErr = yield* library
            .placeFile({ fileId: alphaAttId, folderId: "f-beta" })
            .pipe(Effect.flip);
          expect(crossClaimErr.reason).toBe("refused");

          // 3. restoreFolder rejects cycles and cross-owner nesting.
          const cycleErr = yield* library
            .restoreFolder({
              folderId: "cyc-a",
              folders: [
                { id: "cyc-a", ownerId: "bot-alpha", name: "A", parentId: "cyc-b" },
                { id: "cyc-b", ownerId: "bot-alpha", name: "B", parentId: "cyc-a" },
              ],
            })
            .pipe(Effect.flip);
          expect(cycleErr.reason).toBe("refused");

          const crossOwnerErr = yield* library
            .restoreFolder({
              folderId: "nested-bad",
              folders: [
                { id: "nested-bad", ownerId: "bot-alpha", name: "Child", parentId: "f-beta" },
              ],
            })
            .pipe(Effect.flip);
          expect(crossOwnerErr.reason).toBe("refused");

          // 4. storageOverview marks attachments non-clearable, and storageClear refuses attachments while clearing caches & logs.
          const overview = yield* library.storageOverview();
          const attCat = overview.categories.find((c) => c.id === "attachments");
          const cacheCat = overview.categories.find((c) => c.id === "caches");
          const logCat = overview.categories.find((c) => c.id === "logs");
          expect(attCat?.clearable).toBe(false);
          expect(cacheCat?.clearable).toBe(true);
          expect(logCat?.clearable).toBe(true);

          const clearAttErr = yield* library
            .storageClear({ categoryId: "attachments" })
            .pipe(Effect.flip);
          expect(clearAttErr.reason).toBe("refused");
          expect(yield* fs.exists(alphaAttachment)).toBe(true);

          const clearedCache = yield* library.storageClear({ categoryId: "caches" });
          expect(clearedCache.removedFiles).toBeGreaterThanOrEqual(1);
          expect(yield* fs.exists(cacheFile)).toBe(false);

          const clearedLogs = yield* library.storageClear({ categoryId: "logs" });
          expect(clearedLogs.removedFiles).toBe(1);
          expect(yield* fs.exists(logFile)).toBe(false);
        }).pipe(Effect.provide(testLayer)),
      ),
  );
});

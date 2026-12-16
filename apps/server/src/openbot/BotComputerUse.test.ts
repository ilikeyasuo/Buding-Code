import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import { makeBotComputerUse } from "./BotComputerUse.ts";

describe("OpenBot Host Computer Use", () => {
  it.effect(
    "defaults to disabled, persists permission toggles, and refuses capture/control when off",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-cua-" });

          const computerUse = yield* makeBotComputerUse(baseDir, () => {});
          expect(computerUse.snapshot().enabled).toBe(false);
          expect(computerUse.snapshot().allowScreenCapture).toBe(false);
          expect(computerUse.snapshot().allowInputControl).toBe(false);

          // Must refuse while disabled
          const blockedCapture = yield* computerUse.captureScreen().pipe(Effect.exit);
          expect(blockedCapture._tag).toBe("Failure");
          const blockedControl = yield* computerUse
            .control({ kind: "typeText", text: "hello" })
            .pipe(Effect.exit);
          expect(blockedControl._tag).toBe("Failure");

          // Enable settings and verify persistence on reload
          const updated = yield* computerUse.action({
            _tag: "setSettings",
            enabled: true,
            allowScreenCapture: true,
            allowInputControl: false,
          });
          expect(updated._tag).toBe("snapshot");
          if (updated._tag === "snapshot") {
            expect(updated.snapshot.enabled).toBe(true);
            expect(updated.snapshot.allowScreenCapture).toBe(true);
            expect(updated.snapshot.allowInputControl).toBe(false);
          }

          const reloaded = yield* makeBotComputerUse(baseDir, () => {});
          expect(reloaded.snapshot().enabled).toBe(true);
          expect(reloaded.snapshot().allowScreenCapture).toBe(true);
          expect(reloaded.snapshot().allowInputControl).toBe(false);
        }),
      ).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto))),
  );
});

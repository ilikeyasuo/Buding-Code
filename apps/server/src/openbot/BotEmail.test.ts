import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import { ServerConfig } from "../config.ts";
import { makeBotEmail } from "./BotEmail.ts";

const testLayer = (prefix: string) => {
  const infraLayer = Layer.mergeAll(NodeServices.layer, SecureRandom.layerWebCrypto);
  const configLayer = ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provideMerge(infraLayer),
  );
  return ServerSecretStore.layer.pipe(Layer.provideMerge(configLayer));
};

describe("OpenBot Email Center", () => {
  it.effect(
    "toggles Email Center, detects provider presets, and persists tags, templates, and signatures",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-openbot-email-" });

          const outcome = yield* Effect.scoped(
            Effect.gen(function* () {
              let changes = 0;
              const email = yield* makeBotEmail(baseDir, () => {
                changes += 1;
              });

              const initial = yield* email.snapshot();
              expect(initial.enabled).toBe(false);

              const enabled = yield* email.action({ _tag: "setSettings", enabled: true });
              expect(enabled._tag).toBe("snapshot");
              if (enabled._tag === "snapshot") {
                expect(enabled.snapshot.enabled).toBe(true);
              }

              const gmail = yield* email.action({ _tag: "detect", address: "alice@gmail.com" });
              expect(gmail._tag).toBe("detected");
              if (gmail._tag === "detected") {
                expect(gmail.providerId).toBe("gmail");
                expect(gmail.auth).toBe("app-password");
                expect(gmail.imap?.host).toBe("imap.gmail.com");
                expect(gmail.smtp?.host).toBe("smtp.gmail.com");
              }

              const outlook = yield* email.action({ _tag: "detect", address: "bob@outlook.com" });
              expect(outlook._tag).toBe("detected");
              if (outlook._tag === "detected") {
                expect(outlook.auth).toBe("oauth-only");
              }

              const tagCreated = yield* email.action({
                _tag: "apply",
                change: { kind: "tag-create", name: "Urgent", hue: 15 },
              });
              expect(tagCreated._tag).toBe("applied");

              const tplSaved = yield* email.action({
                _tag: "saveTemplate",
                id: null,
                name: "Welcome",
                subject: "Welcome aboard",
                text: "Hello {{name}}",
                design: "card",
                color: "#7c5cbf",
              });
              expect(tplSaved._tag).toBe("snapshot");

              const sigSaved = yield* email.action({
                _tag: "saveSignature",
                id: null,
                name: "Work",
                text: "Best,\nAlice",
              });
              expect(sigSaved._tag).toBe("snapshot");

              const finalSnap = yield* email.snapshot();
              return { finalSnap, changes };
            }),
          ).pipe(Effect.provide(testLayer("t3-openbot-email-cfg-")));

          expect(outcome.finalSnap.enabled).toBe(true);
          expect(outcome.finalSnap.overview.tags).toHaveLength(1);
          expect(outcome.finalSnap.overview.tags[0]?.name).toBe("Urgent");
          expect(outcome.finalSnap.templates.templates).toHaveLength(1);
          expect(outcome.finalSnap.templates.templates[0]?.name).toBe("Welcome");
          expect(outcome.finalSnap.templates.signatures).toHaveLength(1);
          expect(outcome.finalSnap.templates.signatures[0]?.name).toBe("Work");
          expect(outcome.changes).toBeGreaterThanOrEqual(4);
        }),
      ).pipe(Effect.provide(NodeServices.layer)),
  );
});

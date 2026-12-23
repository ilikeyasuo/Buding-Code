import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { AgentRoutineStore, OpenBotDatabase } from "@t3tools/openbot-vendor";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { describe, expect } from "vite-plus/test";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { makeBotWebhooks } from "./BotWebhooks.ts";

const makeSecretLayer = (baseDir: string) => {
  const configLayer = ServerConfig.layerTest(baseDir, baseDir);
  return ServerSecretStore.layer.pipe(
    Layer.provideMerge(configLayer),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(SecureRandom.layerWebCrypto),
  );
};

describe("BotWebhooks relay mode (P1-21)", () => {
  it.effect(
    "registers and revokes public relay routes, retries on host_unauthorized, and reports relay mode",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-webhooks-relay-" });
        const database = new OpenBotDatabase(path.join(dir, "openbot.sqlite"));
        yield* database.initialize();
        yield* Effect.addFinalizer(() => Effect.sync(() => database.close()));
        const agentStore = new AgentRoutineStore(database);

        const registeredRoutes: string[] = [];
        const revokedRoutes: string[] = [];
        let registerAttempts = 0;
        let ensuredCalls = 0;

        const webhooks = yield* makeBotWebhooks(
          database,
          dir,
          { get: (id: string) => (id === "bot-1" ? { id: "bot-1", name: "Ops" } : null) } as never,
          {
            listRecords: (botId: string) => agentStore.listRecords(botId),
            getRecord: (botId: string, routineId: string) => agentStore.getRecord(botId, routineId),
            saveRecord: (botId: string, routineId: string, input: never) =>
              agentStore.saveRecord(botId, routineId, input),
            listRuns: () => [],
            deleteRoutine: (botId: string, routineId: string) =>
              Effect.sync(() => {
                agentStore.delete(botId, routineId);
              }),
            test: () => Effect.void,
            deliverWebhook: () => Effect.succeed({ kind: "started" }),
          } as never,
          {
            records: {
              listRecords: () => [],
              getRecord: () => null,
              saveRecord: () => {
                throw new Error("unused");
              },
              listRuns: () => [],
            },
            delete: () => Effect.void,
            test: () => Effect.void,
            deliverWebhook: () => Effect.succeed({ kind: "started" }),
          } as never,
          () => false,
          () => {},
          true,
          () => {},
          {
            receive: () => Effect.succeed({ kind: "bad-answer" as const }),
            changed: () => {},
          },
          null,
          {
            relayOrigin: "https://relay.example.test",
            hostId: () => "host-relay-1",
            ensureHost: () =>
              Effect.sync(() => {
                ensuredCalls += 1;
                return "registered" as const;
              }),
            account: {
              registerWebhookRoute: (_hostId, routeId) =>
                Effect.suspend(() => {
                  registerAttempts += 1;
                  if (registerAttempts === 1) {
                    const err = new Error("unauthorized") as Error & { code?: string };
                    err.code = "host_unauthorized";
                    return Effect.fail({ cause: err });
                  }
                  registeredRoutes.push(routeId);
                  return Effect.void;
                }),
              revokeWebhookRoute: (_hostId, routeId) =>
                Effect.sync(() => {
                  revokedRoutes.push(routeId);
                }),
              issueRemoteHostTicket: () =>
                Effect.succeed({ signalUrl: "wss://signal.example.test/connect" }),
            },
          },
        ).pipe(Effect.provide(makeSecretLayer(dir)));

        const initial = webhooks.getStatus();
        expect(initial.mode).toBe("relay");

        const saved = yield* webhooks.change({
          target: { botId: "bot-1" },
          change: {
            _tag: "save",
            name: "Stripe hook",
            instruction: "Handle event",
            active: true,
            timezone: "UTC",
            trigger: {
              kind: "webhook",
              eventType: "payment.succeeded",
              filters: [],
            },
          },
        });
        expect(saved._tag).toBe("saved");
        expect(ensuredCalls).toBeGreaterThanOrEqual(1);
        expect(registeredRoutes).toHaveLength(1);

        const listed = webhooks.list({ botId: "bot-1" });
        expect(listed.routines).toHaveLength(1);
        expect(listed.routines[0]?.url).toContain("https://signal.example.test/v1/webhooks/");

        const afterSave = webhooks.getStatus();
        expect(afterSave.mode).toBe("relay");
        expect(afterSave.connected).toBe(true);
        expect(afterSave.url).toBe("https://signal.example.test/v1/webhooks");

        if (saved._tag === "saved") {
          yield* webhooks.change({
            target: { botId: "bot-1" },
            change: { _tag: "delete", routineId: saved.routineId },
          });
        }
        expect(revokedRoutes).toEqual(registeredRoutes);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as HttpRouter from "effect/http/HttpRouter";
import { describe, expect } from "vite-plus/test";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { makeBotExtensions, OPENBOT_REMOTE_DESKTOP_SESSIONS_PREFIX } from "./BotExtensions.ts";
import {
  extractRoutineFeedToken,
  makeBotRoutineFeed,
  OPENBOT_ROUTINE_FEED_PATH_PREFIX,
} from "./BotRoutineFeed.ts";
import { OpenBotChannels } from "./OpenBotChannels.ts";
import { layerBotWebhookRoute } from "./webhookRoute.ts";

const makeSecretLayer = (baseDir: string) => {
  const configLayer = ServerConfig.layerTest(baseDir, baseDir);
  return ServerSecretStore.layer.pipe(
    Layer.provideMerge(configLayer),
    Layer.provideMerge(NodeServices.layer),
    Layer.provideMerge(SecureRandom.layerWebCrypto),
  );
};

describe("Single-origin OpenBot HTTP routes (P1-1 & P1-23)", () => {
  it.effect(
    "returns origin-relative / public-origin URLs when mounted on webhookRoute and serves .ics",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-routine-feed-" });
        const secretLayer = makeSecretLayer(dir);

        const host = {
          channels: {
            store: {
              list: () => [],
              ids: () => [],
              archivedIds: () => new Set<string>(),
            },
          },
          listAgents: () => [{ id: "bot-1", name: "Planner" }],
          listRoutines: (agentId: string) =>
            agentId === "bot-1"
              ? [
                  {
                    id: "r-1",
                    name: "Morning standup",
                    instruction: "Secret instruction",
                    active: true,
                    timezone: "UTC",
                    schedule: { kind: "daily" as const, time: "09:00" },
                    trigger: {
                      kind: "schedule" as const,
                      schedule: { kind: "daily" as const, time: "09:00" },
                    },
                    createdAt: "2026-01-01T00:00:00.000Z",
                    updatedAt: "2026-01-01T00:00:00.000Z",
                  },
                ]
              : [],
          listRoutineRuns: () => [],
          listChannelRoutines: () => [],
          listChannelRoutineRuns: () => [],
        };

        const routineFeed = yield* makeBotRoutineFeed(
          path.join(dir, "openbot-routine-feed-v1.json"),
          host as never,
        ).pipe(Effect.provide(secretLayer));

        const fakeChannels = Layer.succeed(OpenBotChannels, {
          routineFeed,
          safeMode: { isActive: () => false },
        } as never);

        const { handler, dispose } = HttpRouter.toWebHandler(
          layerBotWebhookRoute.pipe(Layer.provide(fakeChannels)),
        );
        try {
          const created = yield* routineFeed.change("create");
          expect(created.url).not.toBeNull();
          expect(created.url!).not.toContain("127.0.0.1");
          expect(created.url!.startsWith(`${OPENBOT_ROUTINE_FEED_PATH_PREFIX}/`)).toBe(true);
          expect(created.url!.endsWith(".ics")).toBe(true);
          expect(extractRoutineFeedToken(created.url)).not.toBeNull();

          const okRes = yield* Effect.promise(() =>
            handler(new Request(`https://remote.example.test${created.url!}`, { method: "GET" })),
          );
          expect(okRes.status).toBe(200);
          expect(okRes.headers.get("content-type")).toContain("text/calendar");
          const ics = yield* Effect.promise(() => okRes.text());
          expect(ics).toContain("BEGIN:VCALENDAR");
          expect(ics).toContain("SUMMARY:Morning standup");
          expect(ics).not.toContain("Secret instruction");

          const headRes = yield* Effect.promise(() =>
            handler(new Request(`https://remote.example.test${created.url!}`, { method: "HEAD" })),
          );
          expect(headRes.status).toBe(200);

          const forbiddenCrossOrigin = yield* Effect.promise(() =>
            handler(
              new Request(`https://remote.example.test${created.url!}`, {
                method: "GET",
                headers: { origin: "https://evil.example" },
              }),
            ),
          );
          expect(forbiddenCrossOrigin.status).toBe(403);

          const badTokenRes = yield* Effect.promise(() =>
            handler(
              new Request(
                `https://remote.example.test${OPENBOT_ROUTINE_FEED_PATH_PREFIX}/wrongtoken.ics`,
                { method: "GET" },
              ),
            ),
          );
          expect(badTokenRes.status).toBe(404);

          const badAgentRes = yield* Effect.promise(() =>
            handler(
              new Request(`https://remote.example.test${created.url!}?agent=missing`, {
                method: "GET",
              }),
            ),
          );
          expect(badAgentRes.status).toBe(404);

          yield* routineFeed.change("remove");
          const afterRemove = yield* Effect.promise(() =>
            handler(new Request(`https://remote.example.test${created.url!}`, { method: "GET" })),
          );
          expect(afterRemove.status).toBe(404);
        } finally {
          yield* Effect.promise(() => dispose());
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "mounts Remote Desktop Moonlight viewer/authorize/config proxy on webhookRoute (P1-23)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-rd-proxy-" });
        const secretLayer = makeSecretLayer(dir);

        const extensions = yield* makeBotExtensions(dir, () => {}, {
          remoteDesktopDisplays: () => [
            { id: "disp-1", label: "Main", width: 1920, height: 1080, primary: true },
          ],
          remoteDesktopRuntimeState: () => ({
            baseUrl: "http://127.0.0.1:47989",
            authHeader: "X-OpenBot-Slot",
            hostId: 1,
            hostIds: [1, 2, 3, 4],
            desktopAppId: 100,
            displays: [{ id: "disp-1", label: "Main", width: 1920, height: 1080, primary: true }],
            selectedDisplayId: "disp-1",
          }),
        }).pipe(Effect.provide(secretLayer));

        const fakeChannels = Layer.succeed(OpenBotChannels, {
          extensions,
          safeMode: { isActive: () => false },
        } as never);

        const { handler, dispose } = HttpRouter.toWebHandler(
          layerBotWebhookRoute.pipe(Layer.provide(fakeChannels)),
        );
        try {
          yield* extensions.configureRemoteDesktop({ enabled: true, provider: "screen-gateway" });
          const created = yield* extensions.createRemoteSession("srv-1");
          const session = created.createdSession;
          expect(session).toBeDefined();
          if (!session) return;
          expect(session.viewerUrl).toBe(
            `${OPENBOT_REMOTE_DESKTOP_SESSIONS_PREFIX}/${session.id}/viewer`,
          );

          const viewerRes = yield* Effect.promise(() =>
            handler(
              new Request(`https://remote.example.test${session.viewerUrl}`, { method: "GET" }),
            ),
          );
          expect(viewerRes.status).toBe(200);
          const viewerHtml = yield* Effect.promise(() => viewerRes.text());
          expect(viewerHtml).toContain(
            `${OPENBOT_REMOTE_DESKTOP_SESSIONS_PREFIX}/${session.id}/authorize`,
          );

          // Unauthenticated config.js is rejected with 401.
          const unauthConfig = yield* Effect.promise(() =>
            handler(
              new Request(
                `https://remote.example.test${OPENBOT_REMOTE_DESKTOP_SESSIONS_PREFIX}/${session.id}/moonlight/config.js`,
                { method: "GET" },
              ),
            ),
          );
          expect(unauthConfig.status).toBe(401);

          // Redeem one-time grant -> receive HttpOnly viewer cookie.
          const authRes = yield* Effect.promise(() =>
            handler(
              new Request(
                `https://remote.example.test${OPENBOT_REMOTE_DESKTOP_SESSIONS_PREFIX}/${session.id}/authorize`,
                {
                  method: "POST",
                  headers: {
                    "content-type": "application/json",
                    "x-forwarded-proto": "https",
                  },
                  body: JSON.stringify({ grant: session.viewerGrant }),
                },
              ),
            ),
          );
          expect(authRes.status).toBe(204);
          const setCookie = authRes.headers.get("set-cookie") ?? "";
          expect(setCookie).toContain(
            `Path=${OPENBOT_REMOTE_DESKTOP_SESSIONS_PREFIX}/${session.id}/`,
          );
          const cookiePair = setCookie.split(";")[0] ?? "";

          // Authorized config.js points Moonlight at the single-origin path prefix.
          const configRes = yield* Effect.promise(() =>
            handler(
              new Request(
                `https://remote.example.test${OPENBOT_REMOTE_DESKTOP_SESSIONS_PREFIX}/${session.id}/moonlight/config.js`,
                {
                  method: "GET",
                  headers: { cookie: cookiePair },
                },
              ),
            ),
          );
          expect(configRes.status).toBe(200);
          const configJs = yield* Effect.promise(() => configRes.text());
          expect(configJs).toContain(
            `${OPENBOT_REMOTE_DESKTOP_SESSIONS_PREFIX}/${session.id}/moonlight`,
          );

          yield* extensions.closeRemoteSession(session.id);
        } finally {
          yield* Effect.promise(() => dispose());
        }
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );
});

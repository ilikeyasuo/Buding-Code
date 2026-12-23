// oxlint-disable-next-line effecttsgo/node-builtin-import -- constant-time feed token verification requires node:crypto timingSafeEqual.
import * as NodeCrypto from "node:crypto";
import { routineCipher } from "./routineCipher.ts";
import {
  RoutineFeedServer,
  buildRoutineCalendar,
  localRoutineCalendarSource,
  localRoutineFeedDocument,
  routineFeedTranslation,
  type RoutineCalendarHost,
} from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Result from "effect/Result";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";

export const OPENBOT_ROUTINE_FEED_PATH_PREFIX = "/api/openbot/routines";
const ROUTINE_FEED_TOKEN_PATTERN = /\/routines\/([A-Za-z0-9_-]+)\.ics$/u;

export function extractRoutineFeedToken(url: string | null): string | null {
  if (!url) return null;
  const match = ROUTINE_FEED_TOKEN_PATTERN.exec(url);
  return match?.[1] ?? null;
}

export type RoutineFeedHttpOutcome =
  | { readonly status: 200; readonly body: string }
  | { readonly status: 404 }
  | { readonly status: 500 };

export const makeBotRoutineFeed = Effect.fn("OpenBot.routineFeed")(function* (
  path: string,
  host: RoutineCalendarHost,
) {
  const secrets = yield* ServerSecretStore;
  const fs = yield* FileSystem.FileSystem;
  const buildDocument = localRoutineFeedDocument(host, routineFeedTranslation());
  let server: RoutineFeedServer | undefined;
  let boundOriginResolver: (() => string | null) | null = null;

  const open = yield* Effect.cached(
    Effect.gen(function* () {
      const key = yield* secrets.getOrCreateRandom("openbot-routine-feed-key", 32);
      server = new RoutineFeedServer({
        path,
        cipher: routineCipher(key),
        document: buildDocument,
      });
      return server;
    }),
  );
  yield* Effect.addFinalizer(() => (server ? server.stop() : Effect.void));
  yield* fs.exists(path).pipe(
    Effect.flatMap((stored) =>
      stored ? Effect.flatMap(open, (feed) => feed.start()) : Effect.void,
    ),
    Effect.catch(() => Effect.logWarning("Could not restore the local OpenBot routine feed.")),
  );

  const formatFeedStatus = (raw: {
    readonly url: string | null;
  }): { readonly url: string | null } => {
    if (!raw.url) return { url: null };
    if (!boundOriginResolver) return raw;
    const token = extractRoutineFeedToken(raw.url);
    if (!token) return raw;
    const base = boundOriginResolver()?.trim().replace(/\/+$/u, "") ?? "";
    return {
      url: base
        ? `${base}${OPENBOT_ROUTINE_FEED_PATH_PREFIX}/${token}.ics`
        : `${OPENBOT_ROUTINE_FEED_PATH_PREFIX}/${token}.ics`,
    };
  };

  const handleFeedRequest = Effect.fn("OpenBot.routineFeed.handleHttp")(function* (
    candidateToken: string,
    agentId: string | null,
  ): Effect.fn.Return<RoutineFeedHttpOutcome> {
    if (!server) return { status: 404 as const };
    const current = yield* server.status().pipe(Effect.orElseSucceed(() => ({ url: null })));
    const activeToken = extractRoutineFeedToken(current.url);
    if (!activeToken) return { status: 404 as const };
    const candidateBuf = Buffer.from(candidateToken);
    const activeBuf = Buffer.from(activeToken);
    if (
      activeBuf.length === 0 ||
      candidateBuf.length !== activeBuf.length ||
      !NodeCrypto.timingSafeEqual(candidateBuf, activeBuf)
    ) {
      return { status: 404 as const };
    }
    const rendered = yield* Effect.result(buildDocument(agentId));
    if (Result.isFailure(rendered)) {
      if (rendered.failure._tag === "RoutineFeedAgentNotFound") {
        return { status: 404 as const };
      }
      return { status: 500 as const };
    }
    return { status: 200 as const, body: rendered.success };
  });

  return {
    calendar: Effect.fn("OpenBot.routineCalendar")(function* (from: Date, to: Date) {
      const now = DateTime.toDateUtc(yield* DateTime.now);
      return yield* buildRoutineCalendar({ from, to }, now, localRoutineCalendarSource(host));
    }),
    status: Effect.suspend(() =>
      server ? server.status().pipe(Effect.map(formatFeedStatus)) : Effect.succeed({ url: null }),
    ),
    change: Effect.fn("OpenBot.routineFeed.change")(function* (action: "create" | "remove") {
      const feed = yield* open;
      const result = yield* action == "create" ? feed.create() : feed.remove();
      return formatFeedStatus(result);
    }),
    bindPublicOrigin(resolveOrigin: () => string | null): void {
      boundOriginResolver = resolveOrigin;
    },
    handleFeedRequest,
  };
});

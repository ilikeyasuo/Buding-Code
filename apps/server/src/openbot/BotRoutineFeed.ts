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
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";

export const makeBotRoutineFeed = Effect.fn("OpenBot.routineFeed")(function* (
  path: string,
  host: RoutineCalendarHost,
) {
  const secrets = yield* ServerSecretStore;
  const fs = yield* FileSystem.FileSystem;
  let server: RoutineFeedServer | undefined;
  const open = yield* Effect.cached(
    Effect.gen(function* () {
      const key = yield* secrets.getOrCreateRandom("openbot-routine-feed-key", 32);
      server = new RoutineFeedServer({
        path,
        cipher: routineCipher(key),
        document: localRoutineFeedDocument(host, routineFeedTranslation()),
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
  return {
    calendar: Effect.fn("OpenBot.routineCalendar")(function* (from: Date, to: Date) {
      const now = DateTime.toDateUtc(yield* DateTime.now);
      return yield* buildRoutineCalendar({ from, to }, now, localRoutineCalendarSource(host));
    }),
    status: Effect.suspend(() => (server ? server.status() : Effect.succeed({ url: null }))),
    change: Effect.fn("OpenBot.routineFeed.change")(function* (action: "create" | "remove") {
      const feed = yield* open;
      return yield* action == "create" ? feed.create() : feed.remove();
    }),
  };
});

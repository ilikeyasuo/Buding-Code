import {
  PreviewSessionLookupError,
  type PreviewTakeover,
  type PreviewTakeoverResponse,
} from "@t3tools/contracts/preview";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

type Target = Pick<PreviewTakeover, "threadId" | "tabId">;
type Scope = Pick<Target, "threadId"> & { readonly tabId?: string };
type Decision = PreviewTakeoverResponse["decision"];
type Pending = {
  readonly card: PreviewTakeover;
  readonly answer: Deferred.Deferred<Decision>;
  readonly release: () => Promise<void>;
};

/** The browser owns these requests. They expire with the tool call or the tab, never on a viewer disconnect. */
export const makeBrowserTakeovers = Effect.fn("BrowserTakeovers.make")(function* (
  resolveTab: (input: Target & { owner: string }) => {
    origin: string | null;
    release: () => Promise<void>;
  } | null,
) {
  const random = yield* SecureRandom.SecureRandom;
  const pending = yield* SubscriptionRef.make<readonly Pending[]>([]);
  const find = (target: Scope) =>
    SubscriptionRef.getUnsafe(pending).find(
      ({ card }) =>
        card.threadId == target.threadId && (target.tabId == null || card.tabId == target.tabId),
    );

  const request = Effect.fn("BrowserTakeovers.request")(function* (
    input: Target & { owner: string; reason?: "sign-in-blocked" | undefined },
  ) {
    const requestId = yield* random.uuidV4();
    const answer = yield* Deferred.make<Decision>();
    const { threadId, tabId, reason } = input;
    return yield* Effect.acquireUseRelease(
      SubscriptionRef.modifyEffect(pending, (current) => {
        const tab = resolveTab(input);
        if (!tab || current.some(({ card }) => card.threadId == threadId)) {
          return Effect.fail(new PreviewSessionLookupError({ threadId, tabId }));
        }
        const card = {
          threadId,
          tabId,
          requestId,
          origin: tab.origin,
          ...(reason ? { reason } : {}),
        };
        const entry: Pending = { card, answer, release: tab.release };
        return Effect.succeed([entry, [...current, entry]] as const);
      }),
      () =>
        Deferred.await(answer).pipe(
          Effect.timeoutOption("10 minutes"),
          Effect.map(Option.getOrElse((): Decision => "cancel")),
        ),
      (entry) =>
        Effect.tryPromise({
          try: entry.release,
          catch: (cause) => ({ _tag: "BrowserViewerReleaseError" as const, cause }),
        }).pipe(
          Effect.catch((error) => Effect.logWarning("Browser viewer release failed", { error })),
          Effect.ensuring(
            SubscriptionRef.update(pending, (current) => current.filter((item) => item !== entry)),
          ),
        ),
    );
  });

  const respond = Effect.fn("BrowserTakeovers.respond")(function* (input: PreviewTakeoverResponse) {
    const entry = find(input);
    if (
      entry?.card.requestId != input.requestId ||
      !(yield* Deferred.succeed(entry.answer, input.decision))
    ) {
      return yield* new PreviewSessionLookupError({ threadId: input.threadId, tabId: input.tabId });
    }
  });

  return {
    request,
    respond,
    requests: SubscriptionRef.changes(pending).pipe(
      Stream.map((entries) => entries.map(({ card }) => card)),
    ),
    blocks: (threadId: string) =>
      SubscriptionRef.getUnsafe(pending).some(({ card }) => card.threadId == threadId),
    close: (target: Scope) => {
      const entry = find(target);
      return entry ? Deferred.succeed(entry.answer, "cancel").pipe(Effect.asVoid) : Effect.void;
    },
  };
});

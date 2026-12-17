import { OpenBotChannelError } from "@t3tools/contracts";
import {
  DASHBOARD_PAGE_TOOL_DESCRIPTION,
  DASHBOARD_PAGES_FILE,
  DashboardPageChangeRefused,
  DashboardPagePublishUnavailable,
  DashboardPagesService,
  DashboardPagesStore,
  dashboardPageToolSchema,
  runDashboardPageTool,
  type DashboardPageListOptions,
  type DashboardPagePublishing,
  type DashboardPageRoutines,
  type DashboardPageSaved,
  type DashboardPageToolAccess,
} from "@t3tools/openbot-vendor/dashboard-pages";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as SecureRandom from "effect/crypto/SecureRandom";

import type {
  OpenBotDashboardPage,
  OpenBotDashboardPageAction,
  OpenBotDashboardPageList,
  OpenBotDashboardPageResult,
} from "@t3tools/contracts";

export type DashboardPageToolResponse = Effect.Success<ReturnType<typeof runDashboardPageTool>>;

export const DASHBOARD_PAGE_TOOL_NAME = "dashboard_page" as const;

export interface BotDashboardPagesOptions {
  readonly stateDir: string;
  readonly knownAgentIds?: () => ReadonlySet<string>;
  readonly routines?: DashboardPageRoutines;
  readonly publishing?: DashboardPagePublishing;
  readonly changed?: () => void;
  readonly onSaved?: (saved: DashboardPageSaved) => boolean;
  readonly mayPublish?: () => boolean;
  readonly visible?: (agentId: string) => boolean;
  readonly redact?: (text: string) => string;
}

const unwrapCause = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "cause" in error
    ? (error as { readonly cause: unknown }).cause
    : error;

const dashboardPageFailure = (error: unknown): OpenBotChannelError => {
  const cause = unwrapCause(error);
  if (cause instanceof DashboardPageChangeRefused) {
    return new OpenBotChannelError({
      reason: cause.reason === "unknown-page" ? "not-found" : "refused",
      message: cause.message,
    });
  }
  if (cause instanceof DashboardPagePublishUnavailable) {
    return new OpenBotChannelError({ reason: "refused", message: cause.message });
  }
  return new OpenBotChannelError({
    reason: "failed",
    message:
      cause instanceof Error && cause.message.length > 0
        ? cause.message
        : "Dashboard page operation failed.",
  });
};

const invalidToolArgsResponse = (message: string): DashboardPageToolResponse => ({
  success: false,
  contentItems: [{ type: "inputText", text: message }],
});

export const makeBotDashboardPages = Effect.fn("OpenBot.dashboardPages")(function* (
  options: BotDashboardPagesOptions,
) {
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;

  const store = new DashboardPagesStore(path.join(options.stateDir, DASHBOARD_PAGES_FILE));
  yield* store.initialize().pipe(Effect.mapError(dashboardPageFailure));

  if (options.knownAgentIds) {
    yield* store
      .reconcileAgents(options.knownAgentIds())
      .pipe(Effect.mapError(dashboardPageFailure));
  }

  let routinesProvider: DashboardPageRoutines = options.routines ?? (() => []);
  const service = new DashboardPagesService(store);
  service.bindRoutines((agentId) => routinesProvider(agentId));
  if (options.publishing) {
    service.bindPublishing(options.publishing);
  }

  if (options.changed) {
    store.onChanged(options.changed);
  }

  const list = (listOptions?: DashboardPageListOptions): OpenBotDashboardPageList =>
    service.list(listOptions);

  const read = (pageId: string, keep?: (agentId: string) => boolean): OpenBotDashboardPage | null =>
    service.read(pageId, keep);

  const action = Effect.fn("OpenBot.dashboardPagesAction")(function* (
    input: OpenBotDashboardPageAction,
    listOptions?: DashboardPageListOptions,
  ): Effect.fn.Return<OpenBotDashboardPageResult, OpenBotChannelError> {
    switch (input._tag) {
      case "read": {
        return { _tag: "page", page: read(input.pageId, listOptions?.keep) };
      }
      case "create": {
        if (input.markdown !== undefined && input.html !== undefined) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message: "Give markdown or html, not both.",
          });
        }
        if (input.markdown === undefined && input.html === undefined) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message: "A new dashboard page needs markdown or html content.",
          });
        }
        const pageId = input.pageId ?? (yield* random.uuidV4());
        yield* store
          .mutate({
            type: "write",
            page: {
              id: pageId,
              agentId: input.agentId,
              title: input.title,
              ...(input.markdown === undefined ? {} : { markdown: input.markdown }),
              ...(input.html === undefined ? {} : { html: input.html }),
              ...(input.icon === undefined ? {} : { icon: input.icon }),
              ...(input.sources === undefined ? {} : { sources: [...input.sources] }),
              ...(input.routineId === undefined ? {} : { routineId: input.routineId }),
            },
          })
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "saved", pageId, list: list(listOptions) };
      }
      case "update": {
        if (input.markdown !== undefined && input.html !== undefined) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message: "Give markdown or html, not both.",
          });
        }
        const existing = store.getSnapshot().pages.find((page) => page.id === input.pageId);
        if (!existing) {
          return yield* new OpenBotChannelError({
            reason: "not-found",
            message: `Unknown dashboard page: ${input.pageId}.`,
          });
        }
        const agentId = input.agentId ?? existing.agentId;
        const hasContentUpdate = input.markdown !== undefined || input.html !== undefined;
        const content =
          input.html !== undefined
            ? { html: input.html }
            : input.markdown !== undefined
              ? { markdown: input.markdown }
              : existing.html !== undefined
                ? { html: existing.html }
                : { markdown: existing.markdown ?? "" };
        yield* store
          .mutate({
            type: "write",
            edit: {
              title: input.title !== undefined,
              content: hasContentUpdate,
            },
            page: {
              id: input.pageId,
              agentId,
              title: input.title ?? existing.title,
              ...content,
              ...(input.icon === undefined ? {} : { icon: input.icon }),
              ...(input.sources === undefined ? {} : { sources: [...input.sources] }),
              ...(input.routineId === undefined ? {} : { routineId: input.routineId }),
            },
          })
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "saved", pageId: input.pageId, list: list(listOptions) };
      }
      case "delete": {
        const next = yield* service
          .change({ type: "remove", pageId: input.pageId }, undefined, listOptions)
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "list", list: next };
      }
      case "setMain": {
        const next = yield* service
          .change({ type: "set-main", pageId: input.pageId }, undefined, listOptions)
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "list", list: next };
      }
      case "setIcon": {
        const next = yield* service
          .change(
            { type: "set-icon", pageId: input.pageId, icon: input.icon },
            undefined,
            listOptions,
          )
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "list", list: next };
      }
      case "publish": {
        const next = yield* service
          .change(
            {
              type: "publish",
              pageId: input.pageId,
              ...(input.password === undefined ? {} : { password: input.password }),
              ...(input.expectedUpdatedAt === undefined
                ? {}
                : { expectedUpdatedAt: input.expectedUpdatedAt }),
              ...(input.expectedPublishedAt === undefined
                ? {}
                : { expectedPublishedAt: input.expectedPublishedAt }),
            },
            undefined,
            listOptions,
          )
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "list", list: next };
      }
      case "unpublish": {
        const next = yield* service
          .change({ type: "unpublish", pageId: input.pageId }, undefined, listOptions)
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "list", list: next };
      }
      case "setProtection": {
        const next = yield* service
          .change(
            {
              type: "publish",
              pageId: input.pageId,
              password: input.password,
              ...(input.expectedUpdatedAt === undefined
                ? {}
                : { expectedUpdatedAt: input.expectedUpdatedAt }),
              ...(input.expectedPublishedAt === undefined
                ? {}
                : { expectedPublishedAt: input.expectedPublishedAt }),
            },
            undefined,
            listOptions,
          )
          .pipe(Effect.mapError(dashboardPageFailure));
        return { _tag: "list", list: next };
      }
    }
  });

  const removeAgent = Effect.fn("OpenBot.dashboardPagesRemoveAgent")(function* (
    agentId: string,
  ): Effect.fn.Return<OpenBotDashboardPageList, OpenBotChannelError> {
    return yield* service.removeAgent(agentId).pipe(Effect.mapError(dashboardPageFailure));
  });

  const reconcileAgents = Effect.fn("OpenBot.dashboardPagesReconcileAgents")(function* (
    agentIds: Pick<ReadonlySet<string>, "has">,
  ): Effect.fn.Return<OpenBotDashboardPageList, OpenBotChannelError> {
    yield* store.reconcileAgents(agentIds).pipe(Effect.mapError(dashboardPageFailure));
    return list();
  });

  const runTool = Effect.fn("OpenBot.dashboardPagesRunTool")(function* (
    agentId: string,
    rawArgs: unknown,
    access?: DashboardPageToolAccess,
  ): Effect.fn.Return<DashboardPageToolResponse, OpenBotChannelError> {
    const parsed = dashboardPageToolSchema.safeParse(rawArgs);
    if (!parsed.success) {
      const detail = parsed.error.issues.map((issue) => issue.message).join("; ");
      return invalidToolArgsResponse(detail || "Invalid dashboard_page arguments.");
    }
    const freshId = yield* random.uuidV4();
    const mergedAccess: DashboardPageToolAccess = {
      ...(options.onSaved === undefined ? {} : { onSaved: options.onSaved }),
      ...(options.mayPublish === undefined ? {} : { mayPublish: options.mayPublish }),
      ...(options.visible === undefined ? {} : { visible: options.visible }),
      ...(options.redact === undefined ? {} : { redact: options.redact }),
      ...access,
    };
    return yield* runDashboardPageTool(
      service.forAgents(),
      agentId,
      parsed.data,
      routinesProvider(agentId),
      () => freshId,
      mergedAccess,
    ).pipe(Effect.mapError(dashboardPageFailure));
  });

  return {
    store,
    service,
    toolName: DASHBOARD_PAGE_TOOL_NAME,
    toolSchema: dashboardPageToolSchema,
    toolDescription: DASHBOARD_PAGE_TOOL_DESCRIPTION,
    bindRoutines: (routines: DashboardPageRoutines) => {
      routinesProvider = routines;
    },
    bindPublishing: (publishing: DashboardPagePublishing) => {
      service.bindPublishing(publishing);
    },
    list,
    read,
    action,
    removeAgent,
    reconcileAgents,
    runTool,
  };
});

export type BotDashboardPages = Effect.Success<ReturnType<typeof makeBotDashboardPages>>;

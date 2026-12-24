import * as NodeModule from "node:module";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import { dashboardCommandEnvironment } from "@t3tools/openbot-vendor";
import {
  CUSTOM_WIDGET_GUIDANCE,
  CUSTOM_WIDGET_TOOL,
  CUSTOM_WIDGET_TOOL_DESCRIPTION,
  CUSTOM_WIDGETS_FILE,
  CustomWidgetChangeRefused,
  CustomWidgetInputFailed,
  CustomWidgetRefresher,
  CustomWidgetStore,
  customWidgetPictureHash,
  customWidgetToolSchema,
  runCustomWidgetTool,
  type CustomWidget,
  type CustomWidgetPictureFile,
  type CustomWidgetRefreshResult,
  type CustomWidgetRefresherSources,
  type CustomWidgetSavedAction,
  type CustomWidgetToolContext,
  type StoredCustomWidget,
} from "@t3tools/openbot-vendor/widgets";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as Playwright from "playwright-core";

import type {
  OpenBotCustomWidget,
  OpenBotCustomWidgetAction,
  OpenBotCustomWidgetPictureUpload,
  OpenBotCustomWidgetRefreshStatus,
  OpenBotCustomWidgetResult,
  OpenBotCustomWidgetsSnapshot,
} from "@t3tools/contracts/openbotWidgets";
import { sandboxDisabled } from "../preview/PreviewBrowserHost.ts";

export type CustomWidgetToolResponse = Effect.Success<ReturnType<typeof runCustomWidgetTool>>;
export type BotWidgetPreviewCapture = NonNullable<CustomWidgetToolContext["capture"]>;

const requirePlaywright = NodeModule.createRequire(import.meta.url);
const loadPlaywright = (): typeof Playwright =>
  requirePlaywright("playwright-core") as typeof Playwright;

const MIN_WIDGET_PREVIEW_WIDTH = 240;
const MAX_WIDGET_PREVIEW_WIDTH = 1600;
const WIDGET_PREVIEW_VIEWPORT_HEIGHT = 800;
const WIDGET_PREVIEW_CAPTURE_TIMEOUT_MS = 15_000;

export interface PlaywrightWidgetPreviewCaptureOptions {
  readonly resolveExecutablePath?: () => Effect.Effect<string | undefined>;
  readonly environment?: NodeJS.ProcessEnv;
  readonly loadPlaywrightModule?: () => Pick<typeof Playwright, "chromium">;
}

/**
 * Renders widget preview HTML in headless Chromium via `playwright-core` and returns a PNG data URL.
 * Blocks all external network traffic and disables scripts since widget previews are static HTML/CSS/SVG.
 */
export function makePlaywrightWidgetPreviewCapture(
  options?: PlaywrightWidgetPreviewCaptureOptions,
): BotWidgetPreviewCapture {
  const noSandbox = sandboxDisabled(options?.environment ?? process.env);
  const loader = options?.loadPlaywrightModule ?? loadPlaywright;
  return (html, width, appearance) =>
    Effect.gen(function* () {
      const executablePath = options?.resolveExecutablePath
        ? yield* options.resolveExecutablePath().pipe(Effect.orElseSucceed(() => undefined))
        : undefined;
      const safeWidth = Math.min(
        MAX_WIDGET_PREVIEW_WIDTH,
        Math.max(MIN_WIDGET_PREVIEW_WIDTH, Math.round(width)),
      );
      return yield* Effect.tryPromise({
        try: async () => {
          const { chromium } = loader();
          const browser = await chromium.launch({
            headless: true,
            ...(executablePath ? { executablePath } : {}),
            args: [
              "--disable-gpu",
              "--hide-scrollbars",
              "--mute-audio",
              ...(noSandbox ? ["--no-sandbox"] : []),
            ],
            timeout: WIDGET_PREVIEW_CAPTURE_TIMEOUT_MS,
          });
          try {
            const context = await browser.newContext({
              viewport: { width: safeWidth, height: WIDGET_PREVIEW_VIEWPORT_HEIGHT },
              deviceScaleFactor: 2,
              colorScheme: appearance,
              javaScriptEnabled: false,
            });
            try {
              const page = await context.newPage();
              await page.route("**/*", (route) => {
                const url = route.request().url();
                if (url.startsWith("data:") || url === "about:blank") {
                  return route.continue();
                }
                return route.abort("blockedbyclient");
              });
              await page.setContent(html, {
                waitUntil: "load",
                timeout: WIDGET_PREVIEW_CAPTURE_TIMEOUT_MS,
              });
              const buffer = await page.screenshot({
                type: "png",
                fullPage: true,
                timeout: WIDGET_PREVIEW_CAPTURE_TIMEOUT_MS,
              });
              return `data:image/png;base64,${buffer.toString("base64")}`;
            } finally {
              await context.close();
            }
          } finally {
            await browser.close();
          }
        },
        catch: (cause) =>
          new CustomWidgetInputFailed({
            reason: `Could not capture widget preview: ${cause instanceof Error ? cause.message : String(cause)}`,
          }),
      });
    });
}

export interface BotWidgetsOptions {
  readonly stateDir: string;
  readonly knownAgentIds?: () => ReadonlySet<string>;
  readonly workspaceForAgent?: (agentId: string) => string | undefined;
  readonly fullAccessAllowed?: () => boolean;
  readonly safeModeActive?: () => boolean;
  readonly runCommand?: CustomWidgetRefresherSources["runCommand"];
  readonly capture?: CustomWidgetToolContext["capture"];
  readonly changed?: () => void;
}

export interface BotWidgetToolRunContext {
  readonly agentId: string;
  readonly threadId: string;
  readonly ownerIds?: readonly string[];
  readonly createRefusal?: string | null;
  readonly routineTurn?: boolean;
  readonly mayUse?: (widget: StoredCustomWidget) => boolean;
  readonly onSaved?: (action: CustomWidgetSavedAction, widget: CustomWidget) => void;
  readonly readPicture?: (filePath: string) => Effect.Effect<Uint8Array, CustomWidgetInputFailed>;
  readonly capture?: CustomWidgetToolContext["capture"];
}

const unwrapCause = (error: unknown): unknown =>
  typeof error === "object" && error !== null && "cause" in error
    ? (error as { readonly cause: unknown }).cause
    : error;

const widgetFailure = (error: unknown): OpenBotChannelError => {
  const cause = unwrapCause(error);
  if (cause instanceof CustomWidgetChangeRefused) {
    return new OpenBotChannelError({
      reason: cause.reason === "unknown-widget" ? "not-found" : "refused",
      message: cause.message,
    });
  }
  return new OpenBotChannelError({
    reason: "failed",
    message:
      cause instanceof Error && cause.message.length > 0
        ? cause.message
        : "Custom widget operation failed.",
  });
};

const toPictureFiles = (
  pictures: readonly OpenBotCustomWidgetPictureUpload[],
): CustomWidgetPictureFile[] =>
  pictures.map((picture) => ({
    key: picture.key,
    type: picture.type,
    bytes: Buffer.from(picture.dataBase64, "base64"),
  }));

const withDesignPictures = (
  body: CustomWidget["body"],
  pictures: readonly CustomWidgetPictureFile[] | undefined,
): CustomWidget["body"] => {
  if (body.layout !== "design" || !pictures || pictures.length === 0) return body;
  const info = pictures.map((picture) => ({
    key: picture.key,
    type: picture.type,
    bytes: picture.bytes.byteLength,
    hash: customWidgetPictureHash(picture.bytes),
  }));
  return {
    layout: "design",
    design: {
      ...body.design,
      pictures: info,
    },
  };
};

const toContractWidget = (widget: CustomWidget): OpenBotCustomWidget =>
  widget as unknown as OpenBotCustomWidget;

const toContractSnapshot = (
  snap: ReturnType<CustomWidgetStore["snapshot"]>,
): OpenBotCustomWidgetsSnapshot => ({
  revision: snap.revision,
  widgets: snap.widgets.map(toContractWidget),
});

const toContractRefreshStatus = (
  result: CustomWidgetRefreshResult,
): OpenBotCustomWidgetRefreshStatus => {
  switch (result.status) {
    case "refreshed":
      return { _tag: "refreshed", widget: toContractWidget(result.widget) };
    case "failed":
      return { _tag: "failed", failure: result.failure, detail: result.detail };
    case "gone":
      return { _tag: "gone" };
    case "stopped":
      return { _tag: "stopped" };
    case "unsupported":
      return { _tag: "unsupported" };
  }
};

const invalidToolArgsResponse = (message: string): CustomWidgetToolResponse => ({
  success: false,
  contentItems: [{ type: "inputText", text: message }],
});

export const makeBotWidgets = Effect.fn("OpenBot.widgets")(function* (options: BotWidgetsOptions) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;

  const store = new CustomWidgetStore(path.join(options.stateDir, CUSTOM_WIDGETS_FILE));
  yield* store.initialize().pipe(Effect.mapError(widgetFailure));

  if (options.knownAgentIds) {
    yield* store.reconcileAgents(options.knownAgentIds()).pipe(Effect.mapError(widgetFailure));
  }

  const unsubscribe = options.changed ? store.onChanged(options.changed) : null;
  let boundCapture: CustomWidgetToolContext["capture"] = options.capture ?? null;

  const isSafeModeActive = options.safeModeActive ?? (() => false);
  const canRefreshAgent = (agentId: string): boolean => {
    if (isSafeModeActive()) return false;
    if (options.fullAccessAllowed && !options.fullAccessAllowed()) return false;
    if (options.workspaceForAgent) return options.workspaceForAgent(agentId) !== undefined;
    return true;
  };

  const envOpt = yield* Effect.serviceOption(HostProcess.Environment);
  const launchPath = envOpt._tag === "Some" ? (envOpt.value.PATH ?? null) : null;
  let syncRefresher: (() => void) | undefined;
  const refresher = new CustomWidgetRefresher({
    store: {
      all: () => store.all().filter((widget) => canRefreshAgent(widget.agentId)),
      find: (widgetId) => store.find(widgetId),
      onChanged: (listener) => {
        syncRefresher = listener;
        return store.onChanged(listener);
      },
      recordRefresh: (widgetId, record) => store.recordRefresh(widgetId, record),
    },
    context: (agentId) =>
      Effect.sync(() => {
        if (isSafeModeActive()) {
          throw new Error("Custom widget refresh is disabled while server safe mode is active.");
        }
        if (!canRefreshAgent(agentId)) {
          throw new Error("Custom widget refresh permission was revoked.");
        }
        const cwd = options.workspaceForAgent?.(agentId);
        return { cwd, env: dashboardCommandEnvironment(launchPath) };
      }),
    ...(options.runCommand === undefined ? {} : { runCommand: options.runCommand }),
  });

  store.bindRefresher((widgetId) => refresher.runNow(widgetId));
  refresher.start();

  const snapshot = (
    shown: (widget: StoredCustomWidget) => boolean = () => true,
  ): OpenBotCustomWidgetsSnapshot => toContractSnapshot(store.snapshot(shown));

  const action = Effect.fn("OpenBot.widgetsAction")(function* (
    input: OpenBotCustomWidgetAction,
    shown: (widget: StoredCustomWidget) => boolean = () => true,
  ): Effect.fn.Return<OpenBotCustomWidgetResult, OpenBotChannelError> {
    switch (input._tag) {
      case "create": {
        const pictureFiles =
          input.pictures === undefined ? undefined : toPictureFiles(input.pictures);
        const body = withDesignPictures(
          input.body as unknown as CustomWidget["body"],
          pictureFiles,
        );
        const widget = yield* store
          .create({
            agentId: input.agentId,
            ...(input.threadId === undefined ? {} : { threadId: input.threadId }),
            ownerIds: input.ownerIds && input.ownerIds.length > 0 ? input.ownerIds : ["local"],
            name: input.name,
            accent: input.accent,
            body,
            ...(pictureFiles === undefined ? {} : { pictures: pictureFiles }),
            ...(input.refresh === undefined ? {} : { refresh: input.refresh }),
          })
          .pipe(Effect.mapError(widgetFailure));
        return {
          _tag: "widget",
          widget: toContractWidget(widget),
          snapshot: snapshot(shown),
        };
      }
      case "update": {
        const pictureFiles =
          input.pictures === undefined ? undefined : toPictureFiles(input.pictures);
        const body =
          input.body === undefined
            ? undefined
            : withDesignPictures(input.body as unknown as CustomWidget["body"], pictureFiles);
        const widget = yield* store
          .update(input.widgetId, {
            ...(input.name === undefined ? {} : { name: input.name }),
            ...(input.accent === undefined ? {} : { accent: input.accent }),
            ...(body === undefined ? {} : { body }),
            ...(pictureFiles === undefined ? {} : { pictures: pictureFiles }),
            ...(input.refresh === undefined ? {} : { refresh: input.refresh }),
          })
          .pipe(Effect.mapError(widgetFailure));
        return {
          _tag: "widget",
          widget: toContractWidget(widget),
          snapshot: snapshot(shown),
        };
      }
      case "rename": {
        yield* store
          .apply({ type: "rename", widgetId: input.widgetId, name: input.name })
          .pipe(Effect.mapError(widgetFailure));
        return { _tag: "snapshot", snapshot: snapshot(shown) };
      }
      case "autoRefresh": {
        yield* store
          .apply({
            type: "autoRefresh",
            widgetId: input.widgetId,
            on: input.on,
            ...(input.everyMinutes === undefined ? {} : { everyMinutes: input.everyMinutes }),
          })
          .pipe(Effect.mapError(widgetFailure));
        return { _tag: "snapshot", snapshot: snapshot(shown) };
      }
      case "remove": {
        yield* store.remove(input.widgetId).pipe(Effect.mapError(widgetFailure));
        return { _tag: "snapshot", snapshot: snapshot(shown) };
      }
      case "refresh": {
        const result = yield* store.refreshNow(input.widgetId);
        return {
          _tag: "refreshed",
          result: toContractRefreshStatus(result),
          snapshot: snapshot(shown),
        };
      }
      case "readPicture": {
        const picture = yield* store
          .readPicture(input.widgetId, input.key)
          .pipe(Effect.mapError(widgetFailure));
        if (!picture) {
          return { _tag: "picture", picture: null };
        }
        return {
          _tag: "picture",
          picture: {
            key: picture.key,
            type: picture.type,
            hash: picture.hash,
            data: Buffer.from(picture.bytes).toString("base64"),
          },
        };
      }
    }
  });

  const isPathWithin = (pathApi: Path.Path, root: string, target: string): boolean => {
    const rel = pathApi.relative(root, target);
    if (rel === "") return true;
    if (
      rel === ".." ||
      rel.startsWith(`..${pathApi.sep}`) ||
      rel.startsWith("../") ||
      rel.startsWith("..\\")
    ) {
      return false;
    }
    return !pathApi.isAbsolute(rel);
  };

  const MAX_WIDGET_PICTURE_BYTES = 20 * 1024 * 1024;
  const makeDefaultReadPicture = (agentId: string) =>
    Effect.fn("OpenBot.widgetsReadPictureFile")(function* (
      filePath: string,
    ): Effect.fn.Return<Uint8Array, CustomWidgetInputFailed> {
      const trimmed = filePath.trim();
      if (!trimmed) {
        return yield* new CustomWidgetInputFailed({
          reason: "Widget picture path is empty.",
        });
      }
      const workspaceRoot = options.workspaceForAgent?.(agentId)?.trim() ?? "";
      const confinementRoot = workspaceRoot || (options.workspaceForAgent ? "" : options.stateDir);
      if (!confinementRoot) {
        return yield* new CustomWidgetInputFailed({
          reason: `Widget picture path cannot be verified without a workspace: ${trimmed}.`,
        });
      }
      const resolvedRoot = yield* fs
        .realPath(confinementRoot)
        .pipe(Effect.orElseSucceed(() => path.resolve(confinementRoot)));
      const candidate = path.isAbsolute(trimmed)
        ? path.resolve(trimmed)
        : path.resolve(confinementRoot, trimmed);
      const resolvedTarget = yield* fs.realPath(candidate).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("openbot.widgets.resolve-picture-failed", { filePath: trimmed, cause }),
        ),
        Effect.mapError(
          () =>
            new CustomWidgetInputFailed({
              reason: `Could not read widget picture file: ${trimmed}.`,
            }),
        ),
      );
      if (!isPathWithin(path, resolvedRoot, resolvedTarget)) {
        return yield* new CustomWidgetInputFailed({
          reason: `${trimmed} is outside allowed widget picture folders.`,
        });
      }
      const baseName = path.basename(resolvedTarget).toLowerCase();
      if (
        baseName.endsWith(".sqlite") ||
        baseName.endsWith(".db") ||
        baseName.startsWith("openbot-vault") ||
        baseName.endsWith("-secrets.json")
      ) {
        return yield* new CustomWidgetInputFailed({
          reason: `${trimmed} is not an allowed widget picture file.`,
        });
      }
      const stat = yield* fs.stat(resolvedTarget).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("openbot.widgets.stat-picture-failed", { filePath: trimmed, cause }),
        ),
        Effect.mapError(
          () =>
            new CustomWidgetInputFailed({
              reason: `Could not read widget picture file: ${trimmed}.`,
            }),
        ),
      );
      if (stat.type !== "File") {
        return yield* new CustomWidgetInputFailed({
          reason: `Widget picture path must be a regular file: ${trimmed}.`,
        });
      }
      const size = Number(stat.size);
      if (size <= 0) {
        return yield* new CustomWidgetInputFailed({
          reason: `Widget picture file is empty: ${trimmed}.`,
        });
      }
      if (size > MAX_WIDGET_PICTURE_BYTES) {
        return yield* new CustomWidgetInputFailed({
          reason: `Widget picture file is too large: ${trimmed}. Make a smaller copy first.`,
        });
      }
      return yield* fs.readFile(resolvedTarget).pipe(
        Effect.tapError((cause) =>
          Effect.logWarning("openbot.widgets.read-picture-failed", { filePath: trimmed, cause }),
        ),
        Effect.mapError(
          () =>
            new CustomWidgetInputFailed({
              reason: `Could not read widget picture file: ${trimmed}.`,
            }),
        ),
      );
    });

  const runTool = Effect.fn("OpenBot.widgetsRunTool")(function* (
    rawArgs: unknown,
    context: BotWidgetToolRunContext,
  ): Effect.fn.Return<CustomWidgetToolResponse, OpenBotChannelError> {
    const parsed = customWidgetToolSchema.safeParse(rawArgs);
    if (!parsed.success) {
      const detail = parsed.error.issues.map((issue) => issue.message).join("; ");
      return invalidToolArgsResponse(detail || "Invalid home_screen_widget arguments.");
    }
    const effectiveOwnerIds = context.ownerIds !== undefined ? [...context.ownerIds] : ["local"];
    const routineTurn = context.routineTurn ?? false;
    const toolContext: CustomWidgetToolContext = {
      agentId: context.agentId,
      threadId: context.threadId,
      ownerIds: effectiveOwnerIds,
      createRefusal: context.createRefusal ?? null,
      routineTurn,
      mayUse:
        context.mayUse ??
        ((widget) => routineTurn || effectiveOwnerIds.some((id) => widget.ownerIds.includes(id))),
      onSaved: context.onSaved ?? (() => {}),
      readPicture: context.readPicture ?? makeDefaultReadPicture(context.agentId),
      capture: context.capture !== undefined ? context.capture : boundCapture,
    };
    return yield* runCustomWidgetTool(store, parsed.data, toolContext).pipe(
      Effect.mapError(widgetFailure),
    );
  });

  const removeAgent = Effect.fn("OpenBot.widgetsRemoveAgent")(function* (
    agentId: string,
  ): Effect.fn.Return<OpenBotCustomWidgetsSnapshot, OpenBotChannelError> {
    yield* store.removeAgent(agentId).pipe(Effect.mapError(widgetFailure));
    return snapshot();
  });

  const reconcileAgents = Effect.fn("OpenBot.widgetsReconcileAgents")(function* (
    agentIds: Pick<ReadonlySet<string>, "has">,
  ): Effect.fn.Return<OpenBotCustomWidgetsSnapshot, OpenBotChannelError> {
    yield* store.reconcileAgents(agentIds).pipe(Effect.mapError(widgetFailure));
    return snapshot();
  });

  const close = Effect.fn("OpenBot.widgetsClose")(function* () {
    unsubscribe?.();
    yield* refresher.dispose();
  });

  return {
    store,
    refresher,
    toolName: CUSTOM_WIDGET_TOOL,
    toolSchema: customWidgetToolSchema,
    toolDescription: CUSTOM_WIDGET_TOOL_DESCRIPTION,
    toolGuidance: CUSTOM_WIDGET_GUIDANCE,
    snapshot,
    action,
    runTool,
    bindCapture: (capture: CustomWidgetToolContext["capture"]) => {
      boundCapture = capture;
    },
    bindHtmlPreviewCapture: (
      preview: (input: {
        readonly html: string;
        readonly width: number;
        readonly appearance: "light" | "dark";
        readonly localImages: false;
      }) => Effect.Effect<{ readonly png: string }, { readonly message: string }>,
    ) => {
      boundCapture = (html, width, appearance) =>
        preview({ html, width, appearance, localImages: false }).pipe(
          Effect.map((shot) => `data:image/png;base64,${shot.png}`),
          Effect.mapError(
            (error) =>
              new CustomWidgetInputFailed({
                reason: `Could not capture widget preview: ${error.message}`,
              }),
          ),
        );
    },
    removeAgent,
    reconcileAgents,
    canRefresh: canRefreshAgent,
    permissionsChanged: () => syncRefresher?.(),
    close,
  };
});

export type BotWidgets = Effect.Success<ReturnType<typeof makeBotWidgets>>;

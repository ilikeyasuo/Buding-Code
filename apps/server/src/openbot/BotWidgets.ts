import * as NodeZlib from "node:zlib";
import { OpenBotChannelError } from "@t3tools/contracts";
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
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import type {
  OpenBotCustomWidget,
  OpenBotCustomWidgetAction,
  OpenBotCustomWidgetPictureUpload,
  OpenBotCustomWidgetRefreshStatus,
  OpenBotCustomWidgetResult,
  OpenBotCustomWidgetsSnapshot,
} from "@t3tools/contracts";

export type CustomWidgetToolResponse = Effect.Success<ReturnType<typeof runCustomWidgetTool>>;
export type BotWidgetPreviewCapture = NonNullable<CustomWidgetToolContext["capture"]>;

const crc32Table = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

const pngCrc32 = (data: Uint8Array): number => {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i += 1) {
    c = (crc32Table[(c ^ (data[i] ?? 0)) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
};

const pngChunk = (type: string, payload: Uint8Array): Buffer => {
  const typeBytes = Buffer.from(type, "ascii");
  const len = Buffer.alloc(4);
  len.writeUInt32BE(payload.length, 0);
  const crcInput = Buffer.concat([typeBytes, payload]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(pngCrc32(crcInput), 0);
  return Buffer.concat([len, typeBytes, payload, crc]);
};

const renderStructuredFallbackPng = (
  html: string,
  width: number,
  height: number,
  appearance: "light" | "dark",
): string => {
  const isDark = appearance === "dark";
  const canvasBg = isDark ? [18, 18, 22] : [245, 246, 250];
  const cardBg = isDark ? [30, 31, 38] : [255, 255, 255];
  const border = isDark ? [56, 58, 68] : [214, 218, 226];
  const hexMatch = html.match(/#([0-9a-f]{6})/iu);
  const accent = hexMatch
    ? [
        Number.parseInt(hexMatch[1]!.slice(0, 2), 16),
        Number.parseInt(hexMatch[1]!.slice(2, 4), 16),
        Number.parseInt(hexMatch[1]!.slice(4, 6), 16),
      ]
    : isDark
      ? [96, 165, 250]
      : [37, 99, 235];
  const textTone = isDark ? [226, 232, 240] : [30, 41, 59];
  const mutedTone = isDark ? [148, 163, 184] : [100, 116, 139];
  const raw = Buffer.alloc((width * 3 + 1) * height);
  const pad = Math.max(8, Math.round(width * 0.05));
  const cardRight = width - pad;
  const cardBottom = height - pad;
  const headerBottom = pad + Math.max(14, Math.round(height * 0.14));
  const bar1Top = headerBottom + 12;
  const bar1Bottom = bar1Top + 10;
  const bar2Top = bar1Bottom + 8;
  const bar2Bottom = bar2Top + 8;
  const bar3Top = bar2Bottom + 10;
  const bar3Bottom = Math.min(cardBottom - 10, bar3Top + Math.max(16, Math.round(height * 0.2)));
  const strippedLen = html
    .replace(/<[^>]+>/gu, " ")
    .replace(/\s+/gu, " ")
    .trim().length;
  const bar1Width = Math.max(32, Math.min(cardRight - pad - 24, 48 + (strippedLen % 120)));
  const bar2Width = Math.max(24, Math.round(bar1Width * 0.68));

  for (let y = 0; y < height; y += 1) {
    const rowStart = y * (width * 3 + 1);
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      let pixel = canvasBg;
      const inCard = x >= pad && x < cardRight && y >= pad && y < cardBottom;
      if (inCard) {
        const onCardBorder = x === pad || x === cardRight - 1 || y === pad || y === cardBottom - 1;
        if (onCardBorder) {
          pixel = border;
        } else if (y < headerBottom) {
          pixel = accent;
        } else if (y >= bar1Top && y < bar1Bottom && x >= pad + 12 && x < pad + 12 + bar1Width) {
          pixel = textTone;
        } else if (y >= bar2Top && y < bar2Bottom && x >= pad + 12 && x < pad + 12 + bar2Width) {
          pixel = mutedTone;
        } else if (y >= bar3Top && y < bar3Bottom && x >= pad + 12 && x < cardRight - 12) {
          pixel = (x - pad) % 16 < 10 ? accent : border;
        } else {
          pixel = cardBg;
        }
      }
      const offset = rowStart + 1 + x * 3;
      raw[offset] = pixel[0] ?? 255;
      raw[offset + 1] = pixel[1] ?? 255;
      raw[offset + 2] = pixel[2] ?? 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const png = Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", NodeZlib.deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
  return `data:image/png;base64,${png.toString("base64")}`;
};

const captureWidgetPreviewSvg: BotWidgetPreviewCapture = (html, width, appearance) =>
  Effect.sync(() => {
    const safeWidth = Math.max(64, Math.min(320, Math.round(width / 2)));
    const safeHeight = Math.max(64, Math.min(360, Math.round(safeWidth * 1.15)));
    return renderStructuredFallbackPng(html, safeWidth, safeHeight, appearance);
  });

export interface BotWidgetsOptions {
  readonly stateDir: string;
  readonly knownAgentIds?: () => ReadonlySet<string>;
  readonly workspaceForAgent?: (agentId: string) => string | undefined;
  readonly fullAccessAllowed?: () => boolean;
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
  let boundCapture: CustomWidgetToolContext["capture"] =
    options.capture !== undefined ? options.capture : captureWidgetPreviewSvg;

  const canRefreshAgent = (agentId: string): boolean => {
    if (options.fullAccessAllowed && !options.fullAccessAllowed()) return false;
    if (options.workspaceForAgent) return options.workspaceForAgent(agentId) !== undefined;
    return true;
  };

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
        if (!canRefreshAgent(agentId)) {
          throw new Error("Custom widget refresh permission was revoked.");
        }
        const cwd = options.workspaceForAgent?.(agentId);
        return { cwd, env: dashboardCommandEnvironment(null) };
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

  const defaultReadPicture = Effect.fn("OpenBot.widgetsReadPictureFile")(function* (
    filePath: string,
  ): Effect.fn.Return<Uint8Array, CustomWidgetInputFailed> {
    return yield* fs.readFile(filePath).pipe(
      Effect.tapError((cause) =>
        Effect.logWarning("openbot.widgets.read-picture-failed", { filePath, cause }),
      ),
      Effect.mapError(
        () =>
          new CustomWidgetInputFailed({
            reason: `Could not read widget picture file: ${filePath}.`,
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
    const toolContext: CustomWidgetToolContext = {
      agentId: context.agentId,
      threadId: context.threadId,
      ownerIds: context.ownerIds && context.ownerIds.length > 0 ? context.ownerIds : ["local"],
      createRefusal: context.createRefusal ?? null,
      routineTurn: context.routineTurn ?? false,
      mayUse: context.mayUse ?? (() => true),
      onSaved: context.onSaved ?? (() => {}),
      readPicture: context.readPicture ?? defaultReadPicture,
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
          Effect.catch(() => captureWidgetPreviewSvg(html, width, appearance)),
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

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

const PREVIEW_BG: Readonly<Record<"light" | "dark", string>> = {
  light: "#E5E5EA",
  dark: "#000000",
};

const extractHtmlBodyAndStyles = (
  html: string,
): { readonly styles: string; readonly body: string } => {
  const styles: string[] = [];
  for (const match of html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/giu)) {
    if (match[1]) styles.push(match[1]);
  }
  const bodyMatch = /<body[^>]*>([\s\S]*?)<\/body>/iu.exec(html);
  const rawBody = bodyMatch?.[1] ?? html;
  // Close common HTML void elements so embedded XHTML inside SVG foreignObject stays well-formed XML.
  const xhtmlBody = rawBody
    .replace(/<(img|br|hr|input|meta|link)(\b[^>]*?)(?<!\/)>/giu, "<$1$2 />")
    .replace(/&(?!(?:[a-zA-Z]+|#\d+|#x[\da-fA-F]+);)/gu, "&amp;");
  return { styles: styles.join("\n"), body: xhtmlBody };
};

const captureWidgetPreviewSvg: BotWidgetPreviewCapture = (html, width, appearance) =>
  Effect.sync(() => {
    const safeWidth = Math.max(120, Math.min(2048, Math.round(width)));
    const safeHeight = Math.round(safeWidth * 1.15);
    const { styles, body } = extractHtmlBodyAndStyles(html);
    const safeCss = styles.replaceAll("]]>", "]]&gt;");
    const svg = [
      `<svg xmlns="http://www.w3.org/2000/svg" width="${safeWidth}" height="${safeHeight}" viewBox="0 0 ${safeWidth} ${safeHeight}">`,
      `<rect width="100%" height="100%" fill="${PREVIEW_BG[appearance]}" />`,
      `<foreignObject x="0" y="0" width="${safeWidth}" height="${safeHeight}">`,
      `<div xmlns="http://www.w3.org/1999/xhtml" style="width:${safeWidth}px;height:${safeHeight}px;overflow:hidden;background:${PREVIEW_BG[appearance]};">`,
      ...(safeCss ? [`<style><![CDATA[${safeCss}]]></style>`] : []),
      body,
      "</div>",
      "</foreignObject>",
      "</svg>",
    ].join("");
    return `data:image/svg+xml;base64,${Buffer.from(svg, "utf8").toString("base64")}`;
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
    removeAgent,
    reconcileAgents,
    permissionsChanged: () => syncRefresher?.(),
    close,
  };
});

export type BotWidgets = Effect.Success<ReturnType<typeof makeBotWidgets>>;

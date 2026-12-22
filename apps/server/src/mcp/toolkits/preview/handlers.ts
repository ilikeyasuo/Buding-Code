import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
  PROVIDER_SEND_TURN_MAX_FILE_BYTES,
  PREVIEW_RECORDING_STOP_TIMEOUT_MS,
  PreviewAutomationRecordingTransferError,
  PreviewAutomationRecordingDesktopUpdateRequiredError,
  PreviewAutomationRecordingArtifact,
  PreviewAutomationActInputs,
  PreviewAutomationWaitForInput,
  OrchestratorMcpFailure,
  type ToolActivityIcon,
  type ThreadId,
  type PreviewAutomationOperation,
  type PreviewAutomationOpenInput,
  type PreviewAutomationRecordingStatus,
  type PreviewAutomationResizeResult,
  type PreviewAutomationSelectResult,
  type PreviewAutomationSetColorSchemeResult,
  type PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotMetadata,
  type PreviewAutomationStatus,
  type PreviewTabId,
} from "@t3tools/contracts";

import {
  parseAttachmentUuid,
  parseAttachmentFileExtension,
  PENDING_ATTACHMENT_THREAD_SEGMENT,
  toSafeThreadAttachmentSegment,
} from "../../../attachmentStore.ts";
import { resolveAttachmentRelativePath } from "../../../attachmentPaths.ts";
import * as ServerConfig from "../../../config.ts";
import { browsingPlaceFromUrl, browsingStepText } from "../../../openbot/BotMemoryReviews.ts";
import { OpenBotChannels } from "../../../openbot/OpenBotChannels.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";
import {
  PREVIEW_FILL_FIELDS_MAX_TEXT_BYTES,
  PreviewSnapshotToolkit,
  PreviewStandardToolkit,
  PreviewToolkit,
} from "./tools.ts";

/** Whether a preview the agent
 * said nothing about surfaces is the user's `browserAutoShowFloatingPreview`
 * preference, which is desktop-local and unreadable from here — filling in
 * `true` would silently override it for every `preview_open`.
 */
function normalizePreviewOpenInput(input: PreviewAutomationOpenInput): PreviewAutomationOpenInput {
  const open = input.open ?? input.show;
  return {
    ...input,
    ...(open === undefined ? {} : { open, show: open }),
    reuseExistingTab: input.reuseExistingTab ?? true,
  };
}

const invoke = Effect.fn("PreviewToolkit.invoke")(function* <A>(
  operation: PreviewAutomationOperation,
  input: unknown,
  timeoutMs?: number,
  tabId?: PreviewTabId,
): Effect.fn.Return<
  { result: A; toolIcon?: ToolActivityIcon },
  import("@t3tools/contracts").PreviewAutomationError,
  McpInvocationContext.McpInvocationContext | PreviewAutomationBroker.PreviewAutomationBroker
> {
  const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  let targetTabId = tabId;
  const result = yield* broker.invoke<A>({
    onTargetTab: (resolvedTabId) => {
      targetTabId = resolvedTabId;
    },
    scope,
    operation,
    input,
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(tabId === undefined ? {} : { tabId }),
  });
  if (["status", "open", "navigate", "snapshot"].includes(operation)) return { result };
  const statusTabId =
    (operation !== "evaluate" && typeof result === "object" && result !== null
      ? (result as { tabId?: PreviewTabId }).tabId
      : undefined) ?? targetTabId;
  const page = yield* broker
    .invoke<PreviewAutomationStatus>({
      scope,
      operation: "status",
      input: {},
      timeoutMs: 500,
      updateCurrentTab: false,
      ...(statusTabId === undefined ? {} : { tabId: statusTabId }),
    })
    .pipe(Effect.orElseSucceed(() => null));
  return {
    result,
    ...(page?.url && /^https?:\/\//i.test(page.url) && page.url.length <= 4096
      ? { toolIcon: { _tag: "website" as const, pageUrl: page.url } }
      : {}),
  };
});

const invokeTargeted = <A extends object>(
  operation: PreviewAutomationOperation,
  input: {
    readonly tabId?: PreviewTabId | undefined;
    readonly [key: string]: unknown;
  },
  timeoutMs?: number,
) => {
  const { tabId, ...operationInput } = input;
  return invoke<A>(operation, operationInput, timeoutMs, tabId).pipe(
    Effect.map(({ result, toolIcon }) => ({
      ...result,
      ...(toolIcon ? { toolIcon } : {}),
    })),
  );
};

const decodeActInput = Record.map(PreviewAutomationActInputs, (schema) =>
  Schema.decodeUnknownEffect(schema),
);
const decodeWaitForInput = Schema.decodeUnknownEffect(PreviewAutomationWaitForInput);

const PASSWORD_FIELD_HINT_PATTERN =
  /(?:^|[^a-z0-9])(pass(?:word|wd|code)?|pwd|otp|one[-_]?time[-_]?code|2fa|totp|mfa|pin[-_]?code|secret|auth[-_]?code)(?:$|[^a-z0-9])|type\s*=\s*["']?password/iu;

const CARD_FIELD_HINT_PATTERN =
  /(?:^|[^a-z0-9])(card[-_]?num(?:ber)?|credit[-_]?card|debit[-_]?card|cc[-_]?(?:num|number|exp|csc|cvv|cvc|name)|cvv|cvc|csc|security[-_]?code|card[-_]?(?:exp|expiry|cvv|cvc|code)|pan)(?:$|[^a-z0-9])/iu;

function classifySensitiveTarget(
  locator: string | undefined,
  selector: string | undefined,
): "password" | "card" | null {
  const target = `${locator ?? ""} ${selector ?? ""}`;
  if (PASSWORD_FIELD_HINT_PATTERN.test(target)) return "password";
  if (CARD_FIELD_HINT_PATTERN.test(target)) return "card";
  return null;
}

function sensitiveFieldRefusalMessage(kind: "password" | "card", index?: number): string {
  const prefix = index === undefined ? "Refused" : `Refused field[${index}]:`;
  return kind === "password"
    ? `${prefix} password or one-time code fields are not allowed in preview_fill_fields. Use \`submit_secret\` instead.`
    : `${prefix} payment or credit-card fields are not allowed in preview_fill_fields. Use \`fill_card\` instead.`;
}

const fetchToolIcon = (
  broker: PreviewAutomationBroker.PreviewAutomationBroker["Service"],
  scope: McpInvocationContext.McpThreadInvocationScope,
  tabId: PreviewTabId | undefined,
) =>
  broker
    .invoke<PreviewAutomationStatus>({
      scope,
      operation: "status",
      input: {},
      timeoutMs: 500,
      updateCurrentTab: false,
      ...(tabId === undefined ? {} : { tabId }),
    })
    .pipe(
      Effect.map((page) =>
        page.url && /^https?:\/\//i.test(page.url) && page.url.length <= 4096
          ? ({ _tag: "website", pageUrl: page.url } as const)
          : undefined,
      ),
      Effect.orElseSucceed(() => undefined),
    );

const inspectSelectorSensitivity = (
  broker: PreviewAutomationBroker.PreviewAutomationBroker["Service"],
  scope: McpInvocationContext.McpThreadInvocationScope,
  selector: string,
  tabId: PreviewTabId | undefined,
) =>
  broker
    .invoke<unknown>({
      scope,
      operation: "evaluate",
      input: {
        expression: `(() => {
          const el = document.querySelector(${JSON.stringify(selector)});
          if (!el) return null;
          const type = String(el.getAttribute("type") || "").toLowerCase();
          const ac = String(el.getAttribute("autocomplete") || "").toLowerCase();
          if (type === "password" || /password|one-time-code/.test(ac)) return "password";
          if (/(?:^|\\s)cc-/.test(ac)) return "card";
          return "ok";
        })()`,
        awaitPromise: false,
      },
      timeoutMs: 1_000,
      updateCurrentTab: false,
      ...(tabId === undefined ? {} : { tabId }),
    })
    .pipe(
      Effect.map((value) => (value === "password" || value === "card" ? value : null)),
      Effect.orElseSucceed(() => null),
    );

const UploadedRecordingArtifact = Schema.Struct({
  ...PreviewAutomationRecordingArtifact.fields,
  uploadedAttachmentId: Schema.optional(Schema.String),
});
const decodeUploadedRecordingArtifact = Schema.decodeUnknownEffect(UploadedRecordingArtifact);

export const claimPreviewRecording = Effect.fn("PreviewToolkit.claimRecording")(function* (
  threadId: ThreadId,
  response: unknown,
) {
  const artifact = yield* decodeUploadedRecordingArtifact(response).pipe(
    Effect.mapError(
      (cause) =>
        new PreviewAutomationRecordingTransferError({
          threadId,
          cause,
        }),
    ),
  );
  if (!artifact.uploadedAttachmentId) {
    return yield* new PreviewAutomationRecordingDesktopUpdateRequiredError({ threadId });
  }
  const config = yield* ServerConfig.ServerConfig;
  const uuid = parseAttachmentUuid(artifact.uploadedAttachmentId);
  const extension = parseAttachmentFileExtension(artifact.uploadedAttachmentId);
  const threadSegment = toSafeThreadAttachmentSegment(threadId);
  const pendingId = `${PENDING_ATTACHMENT_THREAD_SEGMENT}-${uuid}-${extension}`;
  if (!uuid || !extension || !threadSegment || artifact.uploadedAttachmentId !== pendingId) {
    return yield* new PreviewAutomationRecordingTransferError({
      threadId,
    });
  }
  const finalId = `${threadSegment}-${uuid}-${extension}`;
  const currentPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${pendingId}.${extension}`,
  });
  const finalPath = resolveAttachmentRelativePath({
    attachmentsDir: config.attachmentsDir,
    relativePath: `${finalId}.${extension}`,
  });
  if (!currentPath || !finalPath) {
    return yield* new PreviewAutomationRecordingTransferError({ threadId });
  }
  const fileSystem = yield* FileSystem.FileSystem;
  const validateFile = (filePath: string) =>
    fileSystem.stat(filePath).pipe(
      Effect.filterOrFail(
        (stat) =>
          stat.type === "File" &&
          Number(stat.size) === artifact.sizeBytes &&
          artifact.sizeBytes > 0 &&
          artifact.sizeBytes <= PROVIDER_SEND_TURN_MAX_FILE_BYTES,
        () => new PreviewAutomationRecordingTransferError({ threadId }),
      ),
    );
  yield* Effect.gen(function* () {
    yield* validateFile(currentPath);
    yield* fileSystem.rename(currentPath, finalPath);
  }).pipe(
    Effect.catchIf(
      (cause) =>
        cause._tag !== "PreviewAutomationRecordingTransferError" &&
        cause.reason._tag === "NotFound",
      () => validateFile(finalPath),
    ),
    Effect.mapError((cause) => new PreviewAutomationRecordingTransferError({ threadId, cause })),
  );
  const { uploadedAttachmentId: _uploadedAttachmentId, ...recording } = artifact;
  return { ...recording, id: finalId, path: finalPath };
});

const OPENBOT_BROWSER_PROFILES_FILE = "openbot-browser-profiles.json";
const OpenBotBrowserProfilesFileSchema = Schema.fromJsonString(
  Schema.Struct({
    activeProfile: Schema.String,
    activeByBot: Schema.Record(Schema.String, Schema.String),
  }),
);
const decodeOpenBotBrowserProfiles = Schema.decodeUnknownOption(OpenBotBrowserProfilesFileSchema);

const resolveConfiguredBrowserProfileId = (name: string): string => {
  const lower = name.trim().toLowerCase();
  if (lower === DEFAULT_BROWSER_PROFILE_ID) return DEFAULT_BROWSER_PROFILE_ID;
  if (lower === INCOGNITO_BROWSER_PROFILE_ID) return INCOGNITO_BROWSER_PROFILE_ID;
  const cleaned = name
    .trim()
    .replace(/[\p{Cc}]+/gu, "")
    .slice(0, 64);
  return cleaned || DEFAULT_BROWSER_PROFILE_ID;
};

const readOpenBotActiveBrowserProfile = Effect.fn(
  "PreviewHandlers.readOpenBotActiveBrowserProfile",
)(function* (agentId: string) {
  const [configOpt, fsOpt, pathOpt] = yield* Effect.all([
    Effect.serviceOption(ServerConfig.ServerConfig),
    Effect.serviceOption(FileSystem.FileSystem),
    Effect.serviceOption(Path.Path),
  ]);
  if (Option.isNone(configOpt) || Option.isNone(fsOpt) || Option.isNone(pathOpt)) {
    return undefined;
  }
  const filePath = pathOpt.value.join(configOpt.value.stateDir, OPENBOT_BROWSER_PROFILES_FILE);
  const raw = yield* fsOpt.value.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
  if (!raw) return undefined;
  const decoded = decodeOpenBotBrowserProfiles(raw);
  if (Option.isNone(decoded)) return undefined;
  const selected = decoded.value.activeByBot[agentId] ?? decoded.value.activeProfile;
  const trimmed = selected?.trim();
  if (!trimmed) return undefined;
  return resolveConfiguredBrowserProfileId(trimmed);
});

const recordOpenBotBrowsingStep = Effect.fn("PreviewHandlers.recordOpenBotBrowsingStep")(
  function* (input: {
    readonly kind: "page" | "click";
    readonly url?: string | null | undefined;
    readonly title?: string | null | undefined;
    readonly name?: string | null | undefined;
    readonly role?: string | null | undefined;
  }) {
    if (!input.url) return;
    const place = browsingPlaceFromUrl(input.url);
    if (!place) return;
    const [openbotOpt, threadsOpt, invocationOpt] = yield* Effect.all([
      Effect.serviceOption(OpenBotChannels),
      Effect.serviceOption(ThreadManagementService.ThreadManagementService),
      Effect.serviceOption(McpInvocationContext.McpInvocationContext),
    ]);
    if (
      Option.isNone(openbotOpt) ||
      Option.isNone(threadsOpt) ||
      Option.isNone(invocationOpt) ||
      invocationOpt.value.thread === undefined
    ) {
      return;
    }
    if (!openbotOpt.value.adminPolicies.policies().browsingMemoryEnabled) return;
    const shell = yield* threadsOpt.value
      .getThreadShell(invocationOpt.value.thread.threadId)
      .pipe(Effect.orElseSucceed(() => null));
    if (!shell) return;
    const bot = openbotOpt.value.bots.forProject(shell.projectId);
    if (!bot) return;
    const at = yield* Clock.currentTimeMillis;
    const title = input.title ? browsingStepText(input.title) : undefined;
    const name = input.name ? browsingStepText(input.name) : undefined;
    const role = input.role ? browsingStepText(input.role) : undefined;
    openbotOpt.value.browsingSteps.record(bot.id, {
      at,
      kind: input.kind,
      host: place.host,
      path: place.path,
      ...(title ? { title } : {}),
      ...(name ? { name } : {}),
      ...(role ? { role } : {}),
    });
  },
);

const handlers = {
  preview_dialog: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationStatus>("dialog", input),
  ),
  preview_status: McpToolAccess.readsAsCaller((input) =>
    invokeTargeted<PreviewAutomationStatus>("status", input ?? {}),
  ),
  // Models often pass a dev server as both `url` and `target`; the target knows the environment.
  preview_open: McpToolAccess.actsAsCaller(({ target, url, ...input }) =>
    Effect.gen(function* () {
      const [openbotOpt, threadsOpt, invocationOpt] = yield* Effect.all([
        Effect.serviceOption(OpenBotChannels),
        Effect.serviceOption(ThreadManagementService.ThreadManagementService),
        Effect.serviceOption(McpInvocationContext.McpInvocationContext),
      ]);
      let policyProfileId: string | undefined;
      if (input.profileId !== undefined && Option.isSome(openbotOpt)) {
        const matched = openbotOpt.value.browserProfiles.findProfileByNameOrId(input.profileId);
        if (matched) {
          policyProfileId = resolveConfiguredBrowserProfileId(matched.id);
        }
      } else if (
        input.profileId === undefined &&
        Option.isSome(openbotOpt) &&
        Option.isSome(threadsOpt) &&
        Option.isSome(invocationOpt) &&
        invocationOpt.value.thread !== undefined
      ) {
        const shell = yield* threadsOpt.value
          .getThreadShell(invocationOpt.value.thread.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        const bot = shell ? openbotOpt.value.bots.forProject(shell.projectId) : undefined;
        if (bot) {
          const agentId = bot.id;
          const sqliteProfile = openbotOpt.value.browserProfiles.resolveForAgent(agentId);
          if (sqliteProfile.kind === "profile" && sqliteProfile.profileId) {
            policyProfileId = resolveConfiguredBrowserProfileId(sqliteProfile.profileId);
          } else if (sqliteProfile.kind === "agent" && sqliteProfile.profileId) {
            policyProfileId = resolveConfiguredBrowserProfileId(sqliteProfile.profileId);
          } else {
            const override = openbotOpt.value.adminPolicies
              .agentOverrides(agentId)
              .browserProfileId?.trim();
            if (override) {
              const matched = openbotOpt.value.browserProfiles.findProfileByNameOrId(override);
              policyProfileId = resolveConfiguredBrowserProfileId(matched?.id ?? override);
            } else {
              const configured = yield* readOpenBotActiveBrowserProfile(agentId);
              if (configured && configured !== DEFAULT_BROWSER_PROFILE_ID) {
                const matched = openbotOpt.value.browserProfiles.findProfileByNameOrId(configured);
                policyProfileId = resolveConfiguredBrowserProfileId(matched?.id ?? configured);
              }
            }
          }
        }
      }
      const openInput = normalizePreviewOpenInput({
        ...input,
        ...(policyProfileId !== undefined ? { profileId: policyProfileId } : {}),
        ...(target === undefined && url !== undefined ? { url } : {}),
      });
      const opened = yield* invokeTargeted<PreviewAutomationStatus>("open", openInput);
      const finalStatus =
        target === undefined || opened.tabId === null
          ? opened
          : yield* invokeTargeted<PreviewAutomationStatus>("navigate", {
              target,
              tabId: opened.tabId,
            });
      yield* recordOpenBotBrowsingStep({
        kind: "page",
        url: finalStatus.url ?? url,
        title: finalStatus.title,
      });
      return finalStatus;
    }),
  ),
  preview_navigate: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const status = yield* invokeTargeted<PreviewAutomationStatus>(
        "navigate",
        input,
        input.timeoutMs,
      );
      yield* recordOpenBotBrowsingStep({
        kind: "page",
        url:
          status.url ?? ("url" in input && typeof input.url === "string" ? input.url : undefined),
        title: status.title,
      });
      return status;
    }),
  ),
  preview_resize: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationResizeResult>("resize", input, input.timeoutMs),
  ),
  preview_set_appearance: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      if (input.colorScheme === undefined && input.reducedMotion === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Provide at least one of colorScheme or reducedMotion.",
        });
      }
      return yield* invokeTargeted<PreviewAutomationSetColorSchemeResult>("setColorScheme", input);
    }),
  ),
  preview_set_environment: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const ENV_PRESET_SIZES = {
        desktop: { width: 1280, height: 800 },
        tablet: { width: 768, height: 1024 },
        mobile: { width: 390, height: 844 },
      } as const;
      if (
        input.preset === undefined &&
        input.width === undefined &&
        input.height === undefined &&
        input.colorScheme === undefined &&
        input.reducedMotion === undefined
      ) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Provide at least one of preset, width/height, colorScheme, or reducedMotion.",
        });
      }
      let targetTabId = input.tabId;
      let viewport: PreviewAutomationResizeResult["viewport"];
      let toolIcon: ToolActivityIcon | undefined;
      if (input.preset !== undefined || input.width !== undefined || input.height !== undefined) {
        if (input.preset === "fill") {
          const resized = yield* invokeTargeted<PreviewAutomationResizeResult>("resize", {
            ...(targetTabId !== undefined ? { tabId: targetTabId } : {}),
            mode: "fill",
          });
          targetTabId = resized.tabId;
          viewport = resized.viewport;
          toolIcon = resized.toolIcon ?? toolIcon;
        } else {
          const presetSize =
            input.preset === "desktop" || input.preset === "tablet" || input.preset === "mobile"
              ? ENV_PRESET_SIZES[input.preset]
              : undefined;
          const width = input.width ?? presetSize?.width;
          const height = input.height ?? presetSize?.height;
          if (width === undefined || height === undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Custom viewport requires both width and height.",
            });
          }
          const resized = yield* invokeTargeted<PreviewAutomationResizeResult>("resize", {
            ...(targetTabId !== undefined ? { tabId: targetTabId } : {}),
            mode: "freeform",
            width,
            height,
          });
          targetTabId = resized.tabId;
          viewport = resized.viewport;
          toolIcon = resized.toolIcon ?? toolIcon;
        }
      }
      let appliedColorScheme = input.colorScheme;
      let appliedReducedMotion = input.reducedMotion;
      if (input.colorScheme !== undefined || input.reducedMotion !== undefined) {
        const appearance = yield* invokeTargeted<PreviewAutomationSetColorSchemeResult>(
          "setColorScheme",
          {
            ...(targetTabId !== undefined ? { tabId: targetTabId } : {}),
            ...(input.colorScheme !== undefined ? { colorScheme: input.colorScheme } : {}),
            ...(input.reducedMotion !== undefined ? { reducedMotion: input.reducedMotion } : {}),
          },
        );
        targetTabId = appearance.tabId;
        if (input.colorScheme !== undefined) {
          appliedColorScheme = appearance.colorScheme;
        }
        appliedReducedMotion = appearance.reducedMotion ?? input.reducedMotion;
        toolIcon = appearance.toolIcon ?? toolIcon;
      }
      return {
        ...(targetTabId !== undefined ? { tabId: targetTabId } : {}),
        ...(input.preset !== undefined ? { preset: input.preset } : {}),
        ...(viewport !== undefined ? { viewport } : {}),
        ...(appliedColorScheme !== undefined ? { colorScheme: appliedColorScheme } : {}),
        ...(appliedReducedMotion !== undefined ? { reducedMotion: appliedReducedMotion } : {}),
        ...(toolIcon !== undefined ? { toolIcon } : {}),
      };
    }),
  ),
  preview_snapshot: McpToolAccess.readsAsCaller((input) => {
    const { includeImage, save, ...operationInput } = input ?? {};
    // The saved file is for people, so it keeps the resolution the agent's image is capped below.
    return invokeTargeted<PreviewAutomationSnapshot | PreviewAutomationSnapshotMetadata>(
      "snapshot",
      {
        ...operationInput,
        ...(save === true ? { fullScreenshot: true } : {}),
        ...(includeImage === true || save === true ? {} : { pixelsRequired: false }),
      },
    );
  }),
  preview_act: McpToolAccess.actsAsCaller(({ action, ...input }) =>
    // The flat schema offers modifiers to every action; decoding would silently drop them.
    (input.modifiers !== undefined && !("modifiers" in PreviewAutomationActInputs[action].fields)
      ? Effect.fail(
          new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `${action} does not take modifiers; only press does.`,
          }),
        )
      : decodeActInput[action](input).pipe(
          Effect.mapError(
            (cause) =>
              new OrchestratorMcpFailure({ code: "invalid_request", message: cause.message }),
          ),
        )
    ).pipe(
      Effect.flatMap((decoded) =>
        Effect.gen(function* () {
          const operation: PreviewAutomationOperation =
            action === "set_checked" ? "setChecked" : action;
          const result = yield* invokeTargeted<object>(
            operation,
            decoded,
            "timeoutMs" in decoded ? decoded.timeoutMs : undefined,
          );
          if (action === "click") {
            const pageUrl =
              "toolIcon" in result &&
              typeof result.toolIcon === "object" &&
              result.toolIcon !== null &&
              "_tag" in result.toolIcon &&
              result.toolIcon._tag === "website" &&
              "pageUrl" in result.toolIcon &&
              typeof result.toolIcon.pageUrl === "string"
                ? result.toolIcon.pageUrl
                : undefined;
            const label =
              "locator" in decoded && typeof decoded.locator === "string"
                ? decoded.locator
                : "selector" in decoded && typeof decoded.selector === "string"
                  ? decoded.selector
                  : undefined;
            yield* recordOpenBotBrowsingStep({
              kind: "click",
              url: pageUrl,
              name: label,
            });
          }
          return result;
        }),
      ),
    ),
  ),
  preview_fill_fields: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const encoder = new TextEncoder();
      let totalBytes = 0;
      for (const [index, field] of input.fields.entries()) {
        const targetCount =
          Number(field.locator !== undefined) + Number(field.selector !== undefined);
        if (targetCount !== 1) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `field[${index}] must provide exactly one of locator or selector.`,
          });
        }
        const sensitiveKind = classifySensitiveTarget(field.locator, field.selector);
        if (sensitiveKind !== null) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: sensitiveFieldRefusalMessage(sensitiveKind, index),
          });
        }
        totalBytes += encoder.encode(field.value).byteLength;
        if (totalBytes > PREVIEW_FILL_FIELDS_MAX_TEXT_BYTES) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `Combined field text exceeds ${PREVIEW_FILL_FIELDS_MAX_TEXT_BYTES} bytes UTF-8.`,
          });
        }
      }

      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      let targetTabId = input.tabId;
      let filledCount = 0;
      const results: Array<{ index: number; ok: boolean; error?: string }> = [];

      for (const [index, field] of input.fields.entries()) {
        if (field.selector !== undefined) {
          const domSensitive = yield* inspectSelectorSensitivity(
            broker,
            scope,
            field.selector,
            targetTabId,
          );
          if (domSensitive !== null) {
            results.push({
              index,
              ok: false,
              error: sensitiveFieldRefusalMessage(domSensitive),
            });
            continue;
          }
        }

        const typeInput = {
          text: field.value,
          clear: field.clear ?? true,
          ...(field.locator !== undefined ? { locator: field.locator } : {}),
          ...(field.selector !== undefined ? { selector: field.selector } : {}),
          ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
        };

        const outcome = yield* broker
          .invoke<object>({
            onTargetTab: (resolvedTabId) => {
              targetTabId = resolvedTabId;
            },
            scope,
            operation: "type",
            input: typeInput,
            ...(input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs }),
            ...(targetTabId === undefined ? {} : { tabId: targetTabId }),
          })
          .pipe(Effect.result);

        if (outcome._tag === "Success") {
          filledCount += 1;
          results.push({ index, ok: true });
        } else {
          results.push({ index, ok: false, error: outcome.failure.message });
        }
      }

      const toolIcon = yield* fetchToolIcon(broker, scope, targetTabId);
      return {
        filledCount,
        results,
        ...(toolIcon ? { toolIcon } : {}),
      };
    }),
  ),
  preview_run_script: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const preparedSteps: Array<{
        readonly index: number;
        readonly action: (typeof input.steps)[number]["action"];
        readonly payload: object;
        readonly timeoutMs: number | undefined;
      }> = [];

      for (const [index, step] of input.steps.entries()) {
        if (step.action === "waitFor") {
          const waitText = step.waitText ?? step.text;
          const waitPayload = {
            ...(step.locator !== undefined ? { locator: step.locator } : {}),
            ...(step.selector !== undefined ? { selector: step.selector } : {}),
            ...(waitText !== undefined ? { text: waitText } : {}),
            ...(step.urlIncludes !== undefined ? { urlIncludes: step.urlIncludes } : {}),
            ...(step.timeoutMs !== undefined ? { timeoutMs: step.timeoutMs } : {}),
          };
          const decoded = yield* decodeWaitForInput(waitPayload).pipe(
            Effect.mapError(
              (cause) =>
                new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: `step[${index}] (waitFor): ${cause.message}`,
                }),
            ),
          );
          preparedSteps.push({
            index,
            action: "waitFor",
            payload: decoded,
            timeoutMs: decoded.timeoutMs,
          });
        } else {
          if (step.modifiers !== undefined && step.action !== "press") {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `step[${index}] (${step.action}): ${step.action} does not take modifiers; only press does.`,
            });
          }
          const { action, waitText: _waitText, urlIncludes: _urlIncludes, ...rest } = step;
          const decoded = yield* decodeActInput[action](rest).pipe(
            Effect.mapError(
              (cause) =>
                new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: `step[${index}] (${action}): ${cause.message}`,
                }),
            ),
          );
          preparedSteps.push({
            index,
            action,
            payload: decoded,
            timeoutMs: "timeoutMs" in decoded ? decoded.timeoutMs : undefined,
          });
        }
      }

      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      let targetTabId = input.tabId;
      const stopOnError = input.stopOnError ?? true;
      let completedSteps = 0;
      const results: Array<{
        index: number;
        action: (typeof input.steps)[number]["action"];
        ok: boolean;
        selected?: ReadonlyArray<string>;
        error?: string;
      }> = [];

      for (const step of preparedSteps) {
        const operation: PreviewAutomationOperation =
          step.action === "set_checked" ? "setChecked" : step.action;
        const outcome = yield* broker
          .invoke<object>({
            onTargetTab: (resolvedTabId) => {
              targetTabId = resolvedTabId;
            },
            scope,
            operation,
            input: step.payload,
            ...(step.timeoutMs === undefined ? {} : { timeoutMs: step.timeoutMs }),
            ...(targetTabId === undefined ? {} : { tabId: targetTabId }),
          })
          .pipe(Effect.result);

        if (outcome._tag === "Success") {
          completedSteps += 1;
          const selected =
            step.action === "select" &&
            typeof outcome.success === "object" &&
            outcome.success !== null &&
            "selected" in outcome.success &&
            Array.isArray((outcome.success as Partial<PreviewAutomationSelectResult>).selected)
              ? (outcome.success as PreviewAutomationSelectResult).selected
              : undefined;
          results.push({
            index: step.index,
            action: step.action,
            ok: true,
            ...(selected !== undefined ? { selected } : {}),
          });
        } else {
          results.push({
            index: step.index,
            action: step.action,
            ok: false,
            error: outcome.failure.message,
          });
          if (stopOnError) break;
        }
      }

      const toolIcon = yield* fetchToolIcon(broker, scope, targetTabId);
      return {
        ok: completedSteps === preparedSteps.length && results.every((entry) => entry.ok),
        completedSteps,
        totalSteps: preparedSteps.length,
        results,
        ...(toolIcon ? { toolIcon } : {}),
      };
    }),
  ),
  preview_evaluate: McpToolAccess.actsAsCaller(({ tabId, ...input }) =>
    invoke<unknown>("evaluate", input, undefined, tabId).pipe(
      Effect.map(({ result, toolIcon }) => ({
        value: result ?? null,
        ...(toolIcon ? { toolIcon } : {}),
      })),
    ),
  ),
  preview_wait_for: McpToolAccess.readsAsCaller((input) =>
    invokeTargeted<object>("waitFor", input, input.timeoutMs),
  ),
  preview_recording_start: McpToolAccess.actsAsCaller((input) =>
    invokeTargeted<PreviewAutomationRecordingStatus>("recordingStart", input ?? {}).pipe(
      Effect.map((status) => ({ ...status, maxSizeBytes: PROVIDER_SEND_TURN_MAX_FILE_BYTES })),
    ),
  ),
  preview_recording_stop: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
      const { tabId, ...operationInput } = input;
      const response = yield* invoke<unknown>(
        "recordingStop",
        { ...operationInput, transferToEnvironment: true },
        PREVIEW_RECORDING_STOP_TIMEOUT_MS,
        tabId,
      );
      const artifact = yield* claimPreviewRecording(scope.thread.threadId, response.result);
      return { ...artifact, ...(response.toolIcon ? { toolIcon: response.toolIcon } : {}) };
    }),
  ),
} satisfies McpToolAccess.Handlers<typeof PreviewToolkit.tools>;

const { preview_snapshot, ...standardHandlers } = handlers;

export const layerStandard = McpToolAccess.toLayer(PreviewStandardToolkit, standardHandlers);

export const layerSnapshot = McpToolAccess.toLayer(PreviewSnapshotToolkit, {
  preview_snapshot,
});

import * as NodeVM from "node:vm";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Record from "effect/Record";
import * as Schema from "effect/Schema";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  DEFAULT_BROWSER_PROFILE_ID,
  INCOGNITO_BROWSER_PROFILE_ID,
} from "@t3tools/contracts/browserProfile";
import { PROVIDER_SEND_TURN_MAX_FILE_BYTES } from "@t3tools/contracts/chatAttachment";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { PreviewTabId } from "@t3tools/contracts/preview";
import {
  PREVIEW_RECORDING_STOP_TIMEOUT_MS,
  PreviewAutomationRecordingTransferError,
  PreviewAutomationRecordingDesktopUpdateRequiredError,
  PreviewAutomationRecordingArtifact,
  PreviewAutomationActInputs,
  PreviewAutomationWaitForInput,
  type PreviewAutomationOperation,
  type PreviewAutomationOpenInput,
  type PreviewAutomationRecordingStatus,
  type PreviewAutomationResizeResult,
  type PreviewAutomationSelectResult,
  type PreviewAutomationSetColorSchemeResult,
  type PreviewAutomationSnapshot,
  type PreviewAutomationSnapshotMetadata,
  type PreviewAutomationStatus,
} from "@t3tools/contracts/previewAutomation";
import type { ToolActivityIcon } from "@t3tools/contracts/providerRuntime";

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
import * as ServerBrowser from "../../../preview/ServerBrowser.ts";
import {
  PREVIEW_FILL_FIELDS_MAX_TEXT_BYTES,
  PREVIEW_RUN_SCRIPT_MAX_TIMEOUT_MS,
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
  import("@t3tools/contracts/previewAutomation").PreviewAutomationError,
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

const BROWSER_SCRIPT_DEFAULT_TIMEOUT_MS = 60_000;
const BROWSER_SCRIPT_MAX_STEPS = 200;
const BROWSER_SCRIPT_MAX_SLEEP_MS = 10_000;
const BROWSER_SCRIPT_RESULT_LIMIT_CHARS = 64_000;
const BROWSER_SCRIPT_ERROR_LIMIT_CHARS = 2_000;
const BROWSER_SCRIPT_LOG_LIMIT_ENTRIES = 100;
const BROWSER_SCRIPT_LOG_LIMIT_CHARS = 8_000;

export interface SandboxedBrowserScriptStep {
  readonly action: string;
  readonly [key: string]: unknown;
}

export interface SandboxedBrowserScriptResult {
  readonly ok: boolean;
  readonly status: "completed" | "failed" | "timeout" | "step_limit";
  readonly completedSteps: number;
  readonly value?: unknown;
  readonly error?: string;
  readonly log?: ReadonlyArray<string>;
}

const SANDBOX_PRELUDE = `
(() => {
  const dispatch = globalThis.__dispatch;
  const emitLog = globalThis.__log;
  const finish = globalThis.__finish;
  delete globalThis.__dispatch;
  delete globalThis.__log;
  delete globalThis.__finish;

  const __with = (base, options) => {
    const { timeout, ...rest } =
      typeof options === "number"
        ? { timeoutMs: options }
        : options !== null && typeof options === "object"
          ? options
          : {};
    return {
      ...base,
      ...(timeout === undefined || rest.timeoutMs !== undefined ? {} : { timeoutMs: timeout }),
      ...rest,
    };
  };

  const __target = (target) => {
    if (target.nth !== undefined) return target;
    Object.defineProperty(target, "nth", {
      value: (index) => ({ ...target, nth: index }),
      configurable: true,
    });
    Object.defineProperty(target, "first", {
      value: () => ({ ...target, nth: 0 }),
      configurable: true,
    });
    return target;
  };

  globalThis.css = (selector, options) =>
    __target({
      kind: "css",
      selector,
      ...(typeof options === "number"
        ? { nth: options }
        : options && typeof options === "object" && options.nth !== undefined
          ? { nth: options.nth }
          : {}),
    });

  globalThis.role = (roleName, name, exact) => {
    let resolvedName = name;
    let resolvedExact = exact;
    let nth;
    if (name !== null && typeof name === "object") {
      resolvedExact = name.exact ?? exact;
      nth = name.nth;
      resolvedName = name.name;
    }
    if (exact !== null && typeof exact === "object") {
      nth = exact.nth ?? nth;
      resolvedExact = exact.exact;
    }
    return __target({
      kind: "role",
      role: roleName,
      ...(resolvedName === undefined ? {} : { name: resolvedName }),
      ...(resolvedExact === undefined ? {} : { exact: resolvedExact }),
      ...(nth === undefined ? {} : { nth }),
    });
  };

  globalThis.text = (value, exact) => {
    let resolvedExact = exact;
    let nth;
    if (exact !== null && typeof exact === "object") {
      nth = exact.nth;
      resolvedExact = exact.exact;
    }
    return __target({
      kind: "text",
      text: value,
      ...(resolvedExact === undefined ? {} : { exact: resolvedExact }),
      ...(nth === undefined ? {} : { nth }),
    });
  };

  globalThis.step = (payload) =>
    new Promise((resolve, reject) => {
      dispatch(
        JSON.stringify(payload),
        (raw) => {
          if (raw === "") resolve(undefined);
          else {
            try {
              resolve(JSON.parse(raw));
            } catch {
              resolve(raw);
            }
          }
        },
        (msg) => reject(new Error(msg)),
      );
    });

  globalThis.navigate = (url, options) =>
    step(__with(typeof url === "string" ? { action: "navigate", url } : { action: "navigate", ...url }, options));
  globalThis.click = (target, options) => step(__with({ action: "click", target }, options));
  globalThis.type = (target, textValue, options) =>
    step(__with({ action: "type", ...(target == null ? {} : { target }), text: textValue }, options));
  globalThis.press = (key, target, options) =>
    step(__with({ action: "press", key, ...(target == null ? {} : { target }) }, options));
  globalThis.hover = (target, options) => step(__with({ action: "hover", target }, options));
  globalThis.scroll = (deltaY, target, options) =>
    step(__with({ action: "scroll", deltaY, ...(target == null ? {} : { target }) }, options));
  globalThis.selectOption = (target, values, options) =>
    step(__with({ action: "select_option", target, values: [].concat(values) }, options));
  globalThis.setChecked = (target, checked = true, options) =>
    step(__with({ action: "set_checked", target, checked }, options));
  globalThis.sleep = (ms) =>
    step({ action: "sleep", ms: Math.max(0, Math.min(Math.round(Number(ms) || 0), ${BROWSER_SCRIPT_MAX_SLEEP_MS})) });
  globalThis.waitFor = (condition, options) => {
    if (typeof condition === "number") return sleep(condition);
    if (typeof condition === "string") return step(__with({ action: "wait_for", text: condition }, options));
    if (condition && typeof condition === "object") return step(__with({ action: "wait_for", ...condition }, options));
    throw new TypeError("waitFor expects a string, milliseconds, or condition object.");
  };
  globalThis.evaluate = (expression, options) =>
    step(
      __with(
        {
          action: "evaluate",
          expression: typeof expression === "function" ? "(" + String(expression) + ")()" : String(expression),
        },
        options,
      ),
    );
  globalThis.snapshot = () => step({ action: "snapshot" });
  globalThis.log = (...values) =>
    emitLog(
      values
        .map((v) => {
          if (typeof v === "string") return v;
          try {
            return JSON.stringify(v);
          } catch {
            return String(v);
          }
        })
        .join(" "),
    );
  globalThis.console = { log: globalThis.log, info: globalThis.log, warn: globalThis.log, error: globalThis.log };
  globalThis.__runUserScript = (fn) => {
    let promise;
    try {
      promise = Promise.resolve(fn());
    } catch (error) {
      const text =
        error && typeof error === "object" && typeof error.message === "string"
          ? error.message
          : String(error);
      finish(false, text);
      return;
    }
    promise.then(
      (value) => {
        let serialized = "";
        if (value !== undefined) {
          try {
            serialized = JSON.stringify(value) ?? "";
          } catch {
            finish(false, "Script return value must be JSON-serializable.");
            return;
          }
        }
        finish(true, serialized);
      },
      (error) => {
        const text =
          error && typeof error === "object" && typeof error.message === "string"
            ? error.message
            : String(error);
        finish(false, text);
      },
    );
  };
})();
`;

const normalizeScriptTarget = (
  target: unknown,
): { readonly locator?: string; readonly selector?: string } => {
  if (typeof target === "string") {
    const trimmed = target.trim();
    if (/^\s*aria-ref\s*=/u.test(trimmed)) return { locator: trimmed };
    return { selector: trimmed };
  }
  if (target && typeof target === "object" && !Array.isArray(target)) {
    const obj = target as Record<string, unknown>;
    if (typeof obj.locator === "string" && obj.locator.trim()) {
      return { locator: obj.locator.trim() };
    }
    if (typeof obj.selector === "string" && obj.selector.trim()) {
      return { selector: obj.selector.trim() };
    }
    if (obj.kind === "css" && typeof obj.selector === "string" && obj.selector.trim()) {
      return { selector: obj.selector.trim() };
    }
    if (obj.kind === "text" && typeof obj.text === "string" && obj.text.trim()) {
      return { locator: `text=${obj.text}` };
    }
    if (obj.kind === "role" && typeof obj.role === "string" && obj.role.trim()) {
      const namePart = typeof obj.name === "string" ? `[name=${JSON.stringify(obj.name)}]` : "";
      return { locator: `role=${obj.role}${namePart}` };
    }
  }
  return {};
};

export async function runSandboxedBrowserScript(options: {
  readonly script: string;
  readonly timeoutMs?: number;
  readonly maxSteps?: number;
  readonly executeStep: (step: SandboxedBrowserScriptStep) => Promise<unknown>;
  readonly sleepMs?: (ms: number) => Promise<void>;
}): Promise<SandboxedBrowserScriptResult> {
  const timeoutMs = Math.max(
    1_000,
    Math.min(
      options.timeoutMs ?? BROWSER_SCRIPT_DEFAULT_TIMEOUT_MS,
      PREVIEW_RUN_SCRIPT_MAX_TIMEOUT_MS,
    ),
  );
  const maxSteps = options.maxSteps ?? BROWSER_SCRIPT_MAX_STEPS;
  const deadline = performance.now() + timeoutMs;
  const log: string[] = [];
  let logChars = 0;
  let completedSteps = 0;
  let settled = false;
  let stepLimitHit = false;
  let timedOut = false;

  const timeoutAbort = new AbortController();
  const sleep =
    options.sleepMs ??
    ((ms: number) =>
      Effect.runPromise(Effect.sleep(Duration.millis(Math.max(0, ms))), {
        signal: timeoutAbort.signal,
      }).catch(() => undefined));

  const sandbox = Object.create(null) as Record<string, unknown>;
  let resolveRun!: (result: SandboxedBrowserScriptResult) => void;
  const completion = new Promise<SandboxedBrowserScriptResult>((resolve) => {
    resolveRun = resolve;
  });

  const finishOnce = (result: SandboxedBrowserScriptResult) => {
    if (settled) return;
    settled = true;
    timeoutAbort.abort();
    resolveRun({
      ...result,
      ...(log.length > 0 ? { log } : {}),
    });
  };

  void sleep(timeoutMs).then(() => {
    if (settled) return;
    timedOut = true;
    finishOnce({
      ok: false,
      status: "timeout",
      completedSteps,
      error: `Browser script timed out after ${timeoutMs} ms.`,
    });
  });

  const emitLog = (line: unknown) => {
    if (typeof line !== "string") return;
    if (
      log.length >= BROWSER_SCRIPT_LOG_LIMIT_ENTRIES ||
      logChars >= BROWSER_SCRIPT_LOG_LIMIT_CHARS
    ) {
      return;
    }
    const kept = line.slice(0, BROWSER_SCRIPT_LOG_LIMIT_CHARS - logChars);
    logChars += kept.length;
    log.push(kept);
  };
  Object.setPrototypeOf(emitLog, null);

  const finishBridge = (ok: unknown, payload: unknown) => {
    const text = typeof payload === "string" ? payload : "";
    if (ok === true) {
      if (text.length > BROWSER_SCRIPT_RESULT_LIMIT_CHARS) {
        finishOnce({
          ok: false,
          status: "failed",
          completedSteps,
          error: `Browser script return value exceeds ${BROWSER_SCRIPT_RESULT_LIMIT_CHARS} characters.`,
        });
        return;
      }
      let parsed: unknown;
      if (text.length > 0) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = text;
        }
      }
      finishOnce({
        ok: true,
        status: "completed",
        completedSteps,
        ...(parsed !== undefined ? { value: parsed } : {}),
      });
      return;
    }
    finishOnce({
      ok: false,
      status: stepLimitHit ? "step_limit" : timedOut ? "timeout" : "failed",
      completedSteps,
      error: text.slice(0, BROWSER_SCRIPT_ERROR_LIMIT_CHARS) || "Browser script failed.",
    });
  };
  Object.setPrototypeOf(finishBridge, null);

  const dispatchBridge = (
    rawStep: unknown,
    onResolve: (raw: string) => void,
    onReject: (message: string) => void,
  ) => {
    if (settled || timedOut) {
      onReject("Browser script already ended.");
      return;
    }
    if (completedSteps >= maxSteps) {
      stepLimitHit = true;
      const msg = `Browser script exceeded the ${maxSteps}-step limit.`;
      finishOnce({
        ok: false,
        status: "step_limit",
        completedSteps,
        error: msg,
      });
      onReject(msg);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(typeof rawStep === "string" ? rawStep : "");
    } catch {
      onReject("Invalid browser script step payload.");
      return;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      onReject("Browser script step must be an object.");
      return;
    }
    const stepObj = parsed as Record<string, unknown>;
    if (typeof stepObj.action !== "string" || stepObj.action.length === 0) {
      onReject("Browser script step requires an action string.");
      return;
    }
    completedSteps += 1;
    const remaining = Math.max(1, Math.ceil(deadline - performance.now()));
    if (stepObj.action === "sleep") {
      const requested =
        typeof stepObj.ms === "number" && Number.isFinite(stepObj.ms) ? stepObj.ms : 0;
      const clamped = Math.max(0, Math.min(requested, BROWSER_SCRIPT_MAX_SLEEP_MS, remaining));
      void sleep(clamped).then(() => {
        if (!settled) onResolve("");
      });
      return;
    }
    void options.executeStep(stepObj as SandboxedBrowserScriptStep).then(
      (result) => {
        if (settled) return;
        let encoded = "";
        if (result !== undefined) {
          try {
            encoded = JSON.stringify(result) ?? "";
          } catch {
            encoded = "";
          }
        }
        onResolve(encoded);
      },
      (error: unknown) => {
        if (settled) return;
        const message = error instanceof Error ? error.message : String(error);
        onReject(message.slice(0, BROWSER_SCRIPT_ERROR_LIMIT_CHARS));
      },
    );
  };
  Object.setPrototypeOf(dispatchBridge, null);

  sandbox.__dispatch = dispatchBridge;
  sandbox.__log = emitLog;
  sandbox.__finish = finishBridge;

  const context = NodeVM.createContext(sandbox, {
    codeGeneration: { strings: false, wasm: false },
  });

  try {
    const preludeScript = new NodeVM.Script(SANDBOX_PRELUDE, { filename: "preview-prelude.js" });
    preludeScript.runInContext(context, {
      timeout: Math.max(1, Math.ceil(Math.min(timeoutMs, 5_000))),
    });

    const remainingBeforeRun = Math.max(1, Math.ceil(deadline - performance.now()));
    const userScript = new NodeVM.Script(`__runUserScript(async () => {\n${options.script}\n});`, {
      filename: "preview-script.js",
    });
    userScript.runInContext(context, { timeout: remainingBeforeRun });
  } catch (error) {
    const rawMsg = error instanceof Error ? error.message : String(error);
    const isSyncTimeout = /Script execution timed out/iu.test(rawMsg);
    finishOnce({
      ok: false,
      status: isSyncTimeout ? "timeout" : "failed",
      completedSteps,
      error: rawMsg.slice(0, BROWSER_SCRIPT_ERROR_LIMIT_CHARS),
    });
  }

  return completion;
}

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
              ...((input.open ?? input.show) === true
                ? { [PreviewAutomationBroker.explicitReveal]: true }
                : {}),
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
      const hasSteps = input.steps !== undefined;
      const hasScript = input.script !== undefined;
      if (hasSteps === hasScript) {
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Provide either steps or script, not both.",
        });
      }

      const scope = yield* McpInvocationContext.requireThreadMcpCapability("preview");
      const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
      const serverBrowserOpt = yield* Effect.serviceOption(ServerBrowser.ServerBrowser);

      if (hasScript && input.script !== undefined) {
        let targetTabId = input.tabId;
        const checkSecretLocked = Effect.gen(function* () {
          if (Option.isNone(serverBrowserOpt) || !serverBrowserOpt.value.isTabSecretLocked) {
            return false;
          }
          let tabIdToCheck = targetTabId;
          if (tabIdToCheck === undefined) {
            const status = yield* broker
              .invoke<PreviewAutomationStatus>({
                scope,
                operation: "status",
                input: {},
                timeoutMs: 1_000,
                updateCurrentTab: false,
              })
              .pipe(Effect.orElseSucceed(() => null));
            tabIdToCheck = status?.tabId ?? undefined;
          }
          if (tabIdToCheck === undefined) return false;
          return yield* serverBrowserOpt.value.isTabSecretLocked({
            threadId: scope.thread.threadId,
            tabId: tabIdToCheck,
          });
        });

        if (yield* checkSecretLocked) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "preview_run_script JS mode is unavailable while a page that received a secret is open. Use snapshots and actions until it navigates.",
          });
        }

        const runStepOnBroker = Effect.fn("PreviewToolkit.runScriptStep")(function* (
          step: SandboxedBrowserScriptStep,
        ): Effect.fn.Return<unknown, OrchestratorMcpFailure> {
          const action = step.action;
          const timeoutMs =
            typeof step.timeoutMs === "number" && Number.isFinite(step.timeoutMs)
              ? Math.max(1, Math.min(60_000, Math.round(step.timeoutMs)))
              : undefined;

          if (action === "evaluate" || action === "snapshot") {
            if (yield* checkSecretLocked) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `${action} is unavailable while a page that received a secret is open.`,
              });
            }
          }

          let operation: PreviewAutomationOperation;
          let payload: Record<string, unknown>;
          const targetFields = normalizeScriptTarget(step.target ?? step.locator ?? step.selector);

          switch (action) {
            case "navigate": {
              if (typeof step.url !== "string" || !step.url.trim()) {
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "navigate requires a url string.",
                });
              }
              operation = "navigate";
              payload = {
                url: step.url.trim(),
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              };
              break;
            }
            case "click": {
              operation = "click";
              payload = {
                ...targetFields,
                ...(typeof step.button === "string" ? { button: step.button } : {}),
                ...(typeof step.clickCount === "number" ? { clickCount: step.clickCount } : {}),
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              };
              break;
            }
            case "type": {
              if (typeof step.text !== "string") {
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "type requires a text string.",
                });
              }
              operation = "type";
              payload = {
                ...targetFields,
                text: step.text,
                ...(typeof step.clear === "boolean" ? { clear: step.clear } : {}),
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              };
              break;
            }
            case "press": {
              if (typeof step.key !== "string" || !step.key) {
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "press requires a key string.",
                });
              }
              operation = "press";
              payload = {
                ...targetFields,
                key: step.key,
                ...(Array.isArray(step.modifiers) ? { modifiers: step.modifiers } : {}),
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              };
              break;
            }
            case "hover": {
              operation = "hover";
              payload = { ...targetFields, ...(timeoutMs !== undefined ? { timeoutMs } : {}) };
              break;
            }
            case "scroll": {
              operation = "scroll";
              payload = {
                ...targetFields,
                ...(typeof step.deltaX === "number" ? { deltaX: step.deltaX } : {}),
                ...(typeof step.deltaY === "number" ? { deltaY: step.deltaY } : {}),
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              };
              break;
            }
            case "select":
            case "select_option": {
              const values = Array.isArray(step.values)
                ? step.values.map((v) => String(v))
                : typeof step.value === "string"
                  ? [step.value]
                  : [];
              operation = "select";
              payload = {
                ...targetFields,
                values,
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              };
              break;
            }
            case "set_checked": {
              operation = "setChecked";
              payload = {
                ...targetFields,
                checked: step.checked !== false,
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              };
              break;
            }
            case "wait_for":
            case "waitFor": {
              operation = "waitFor";
              payload = {
                ...targetFields,
                ...(typeof step.text === "string" ? { text: step.text } : {}),
                ...(typeof step.urlIncludes === "string"
                  ? { urlIncludes: step.urlIncludes }
                  : typeof step.url === "string"
                    ? { urlIncludes: step.url }
                    : {}),
                ...(timeoutMs !== undefined ? { timeoutMs } : {}),
              };
              break;
            }
            case "evaluate": {
              if (typeof step.expression !== "string" || !step.expression.trim()) {
                return yield* new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "evaluate requires an expression string.",
                });
              }
              operation = "evaluate";
              payload = {
                expression: step.expression,
                awaitPromise: step.awaitPromise !== false,
              };
              break;
            }
            case "snapshot": {
              operation = "snapshot";
              payload = { pixelsRequired: false };
              break;
            }
            default:
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: `Unsupported browser script action: ${action}`,
              });
          }

          return yield* broker
            .invoke<unknown>({
              onTargetTab: (resolvedTabId) => {
                targetTabId = resolvedTabId;
              },
              scope,
              operation,
              input: payload,
              ...(timeoutMs === undefined ? {} : { timeoutMs }),
              ...(targetTabId === undefined ? {} : { tabId: targetTabId }),
            })
            .pipe(
              Effect.mapError(
                (err) =>
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: err.message,
                  }),
              ),
            );
        });

        const runWithServices = Effect.runPromiseWith(yield* Effect.context<never>());
        const scriptOutcome = yield* Effect.promise(() =>
          runSandboxedBrowserScript({
            script: input.script!,
            ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
            executeStep: (step) => runWithServices(runStepOnBroker(step)),
            sleepMs: (ms) => runWithServices(Effect.sleep(Duration.millis(Math.max(0, ms)))),
          }),
        );

        let finalValue = scriptOutcome.value;
        if (input.finalSnapshot === true && scriptOutcome.ok && !(yield* checkSecretLocked)) {
          const snap = yield* broker
            .invoke<PreviewAutomationSnapshotMetadata>({
              scope,
              operation: "snapshot",
              input: { pixelsRequired: false },
              timeoutMs: 5_000,
              ...(targetTabId === undefined ? {} : { tabId: targetTabId }),
            })
            .pipe(Effect.orElseSucceed(() => undefined));
          if (snap !== undefined && finalValue === undefined) {
            finalValue = snap;
          }
        }

        const toolIcon = yield* fetchToolIcon(broker, scope, targetTabId);
        return {
          ok: scriptOutcome.ok,
          completedSteps: scriptOutcome.completedSteps,
          totalSteps: scriptOutcome.completedSteps,
          results: [],
          status: scriptOutcome.status,
          ...(finalValue !== undefined ? { value: finalValue } : {}),
          ...(scriptOutcome.error !== undefined ? { error: scriptOutcome.error } : {}),
          ...(scriptOutcome.log !== undefined ? { log: [...scriptOutcome.log] } : {}),
          ...(toolIcon ? { toolIcon } : {}),
        };
      }

      const steps = input.steps!;
      const preparedSteps: Array<{
        readonly index: number;
        readonly action: (typeof steps)[number]["action"];
        readonly payload: object;
        readonly timeoutMs: number | undefined;
      }> = [];

      for (const [index, step] of steps.entries()) {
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

      let targetTabId = input.tabId;
      const stopOnError = input.stopOnError ?? true;
      let completedSteps = 0;
      const results: Array<{
        index: number;
        action: (typeof steps)[number]["action"];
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

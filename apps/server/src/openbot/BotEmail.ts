// oxlint-disable effecttsgo/node-builtin-import -- SHA-256 content deduplication for saved email attachments uses node:crypto.
import * as NodeCrypto from "node:crypto";
import { OpenBotChannelError } from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotEmailAction,
  OpenBotEmailAttachmentUpload,
  OpenBotEmailMessageRef,
  OpenBotEmailPendingConfirmation,
  OpenBotEmailResult,
  OpenBotEmailSendConfirmationDecision,
  OpenBotEmailSendMode,
  OpenBotEmailSnapshot,
} from "@t3tools/contracts/openbotEmail";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import {
  type EmailAccountPatch,
  EmailError,
  type EmailListInput,
  type EmailSendInput,
  type EmailService,
  type EmailServiceOptions,
  createEmailService,
} from "@t3tools/openbot-vendor";
import { isEmailChange } from "@t3tools/openbot-vendor/email";
import { registerSecretValue } from "@t3tools/openbot-vendor/mcp-access";
import {
  AgentEmailTools,
  EMAIL_TOOL_DEFINITIONS,
  emailSendCardSpec,
  type AgentEmail,
  type AgentEmailFailure,
  type EmailSendCard,
  type EmailToolContext,
} from "@t3tools/openbot-vendor/agent-extras";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SecureRandom from "effect/crypto/SecureRandom";

export {
  AgentEmailTools,
  EMAIL_TOOL_DEFINITIONS,
  emailSendCardSpec,
  type AgentEmail,
  type AgentEmailFailure,
  type EmailSendCard,
  type EmailToolContext,
};

export function createEmailTools(
  email: () => AgentEmail | null,
  links?: () => { readonly serverId: string; readonly webOrigin: string } | null,
): AgentEmailTools {
  return new AgentEmailTools(email, links);
}

const EMAIL_AUTO_SEND_AFTER_MS = 10_000;

const READ_ONLY_EMAIL_ACTIONS: ReadonlySet<OpenBotEmailAction["_tag"]> = new Set([
  "list",
  "thread",
  "detect",
  "picture",
  "attachment",
  "messageLink",
  "resolveDeepLink",
]);

const CHAT_EMAIL_ACTIONS: ReadonlySet<OpenBotEmailAction["_tag"]> = new Set([
  "send",
  "saveDraft",
  "deleteDraft",
  "enhance",
  "suggest",
  "respondSendConfirmation",
  "saveAttachmentToWorkspace",
]);

export function isReadOnlyEmailAction(input: OpenBotEmailAction): boolean {
  return READ_ONLY_EMAIL_ACTIONS.has(input._tag);
}

export function emailActionRequiredAccess(input: OpenBotEmailAction): "view" | "chat" | "manage" {
  if (READ_ONLY_EMAIL_ACTIONS.has(input._tag)) return "view";
  if (CHAT_EMAIL_ACTIONS.has(input._tag)) return "chat";
  if (input._tag === "apply") {
    const kind =
      typeof input.change === "object" && input.change !== null && "kind" in input.change
        ? (input.change as { readonly kind?: unknown }).kind
        : undefined;
    return kind === "default-account" ? "manage" : "chat";
  }
  return "manage";
}

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import { ANSWER_FRAME } from "./channelHooks.ts";
import { routineCipher } from "./routineCipher.ts";

const isEmailError = Schema.is(EmailError);

const EmailPreferencesFile = Schema.Struct({
  agentsSendWithoutAsking: Schema.optionalKey(Schema.Array(Schema.String)),
});
const decodeEmailPreferencesFile = Schema.decodeUnknownOption(
  Schema.fromJsonString(EmailPreferencesFile),
);

const emailFailure = (error: unknown): OpenBotChannelError => {
  if (isEmailError(error)) {
    const reason = error.code === "missing" ? "not-found" : "refused";
    return new OpenBotChannelError({ reason, message: error.message });
  }
  return new OpenBotChannelError({
    reason: "refused",
    message: error instanceof Error ? error.message : String(error),
  });
};

interface StagedDraftFile {
  readonly path: string;
  readonly name: string;
  readonly mimeType: string;
  readonly size: number;
}

const DEFAULT_SEND_CONFIRMATION_TIMEOUT_MS = 300_000;

export type BotEmailArrival = Parameters<EmailService["readArrival"]>[0];
export type BotEmailArrivalMail = NonNullable<
  Effect.Success<ReturnType<EmailService["readArrival"]>>
>;
export type BotEmailArrivalHandler = (
  arrival: BotEmailArrival,
  mail: BotEmailArrivalMail | null,
) =>
  | Effect.Effect<void, OpenBotChannelError | EmailError | Error | { readonly cause: unknown }>
  | Promise<void>
  | void;

export interface BotEmailArrivalBinding {
  readonly wants?: (accountId: string) => boolean;
  readonly matches?: (arrival: BotEmailArrival) => boolean;
  readonly onArrival: BotEmailArrivalHandler;
}

export type BotEmailArrivalCallback = BotEmailArrivalHandler | BotEmailArrivalBinding;

export interface RequestEmailSendConfirmationInput {
  readonly agentId: string;
  readonly accountId: string;
  readonly to: readonly string[];
  readonly cc?: readonly string[];
  readonly bcc?: readonly string[];
  readonly subject: string;
  readonly body: string;
  readonly html?: string | null;
  readonly replyTo?: OpenBotEmailMessageRef | null;
  readonly threadId?: string | null;
  readonly mode?: OpenBotEmailSendMode;
  readonly autoSendAfterMs?: number;
  readonly timeoutMs?: number;
}

export interface EmailSendConfirmationDecisionResult {
  readonly confirmationId: string;
  readonly decision: OpenBotEmailSendConfirmationDecision;
  readonly subject: string;
  readonly body: string;
  readonly automatic?: boolean;
}

export interface RespondEmailSendConfirmationInput {
  readonly confirmationId: string;
  readonly decision: OpenBotEmailSendConfirmationDecision;
  readonly editedSubject?: string;
  readonly editedBody?: string;
}

interface PendingEmailConfirmationEntry {
  readonly confirmation: OpenBotEmailPendingConfirmation;
  readonly deferred: Deferred.Deferred<EmailSendConfirmationDecisionResult, OpenBotChannelError>;
}

const normalizeArrivalBinding = (
  callback: BotEmailArrivalCallback | null | undefined,
): BotEmailArrivalBinding | null => {
  if (!callback) return null;
  if (typeof callback === "function") {
    return { onArrival: callback };
  }
  return callback;
};

const runArrivalCallback = (
  handler: BotEmailArrivalHandler,
  arrival: BotEmailArrival,
  mail: BotEmailArrivalMail | null,
): Effect.Effect<void> =>
  Effect.suspend(() => {
    const result = handler(arrival, mail);
    if (Effect.isEffect(result)) {
      return result.pipe(Effect.asVoid, Effect.ignore);
    }
    if (result && typeof (result as PromiseLike<void>).then === "function") {
      return Effect.tryPromise({
        try: () => Promise.resolve(result),
        catch: emailFailure,
      }).pipe(Effect.asVoid, Effect.ignore);
    }
    return Effect.void;
  });

export interface BotEmailLink {
  readonly serverId: string;
  readonly accountId: string;
  readonly messageId: string;
}

const EMAIL_LINK_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/u;
const EMAIL_BARE_MSG_ID_RE = /^[^<>\s]{1,998}$/u;
const DEFAULT_EMAIL_SERVER_ID = "local";
const DEFAULT_EMAIL_WEB_ORIGIN = "https://app.openbot.run";
const MAX_SAVED_ATTACHMENT_FILES = 10;
const MAX_SAVED_ATTACHMENT_BYTES = 50 * 1024 * 1024;
const GMAIL_MESSAGES_BODY_LIMIT = 16 * 1024 * 1024;
const GMAIL_ATTACHMENT_JSON_SLACK = 4096;
const GMAIL_REQUEST_TIMEOUT_MS = 20_000;
const GMAIL_NOT_FOUND_STATUSES: ReadonlySet<number> = new Set([400, 401, 403, 404]);
const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";

const readResponseBytesWithin = async (
  response: Response,
  limitBytes: number,
): Promise<
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly reason: "too-large" | "read-error" }
> => {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > limitBytes) {
    return { ok: false, reason: "too-large" };
  }
  if (!response.body) {
    try {
      const buf = new Uint8Array(await response.arrayBuffer());
      if (buf.byteLength > limitBytes) return { ok: false, reason: "too-large" };
      return { ok: true, bytes: buf };
    } catch {
      return { ok: false, reason: "read-error" };
    }
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      total += next.value.byteLength;
      if (total > limitBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: "too-large" };
      }
      chunks.push(next.value);
    }
  } catch {
    return { ok: false, reason: "read-error" };
  } finally {
    reader.releaseLock();
  }
  return { ok: true, bytes: new Uint8Array(Buffer.concat(chunks)) };
};

const bareMessageIdOf = (messageId: string): string | null => {
  const trimmed = messageId.trim();
  const bare = trimmed.startsWith("<") && trimmed.endsWith(">") ? trimmed.slice(1, -1) : trimmed;
  return EMAIL_BARE_MSG_ID_RE.test(bare) ? bare : null;
};

export function createOpenBotEmailDeepLink(link: BotEmailLink): string | null {
  const bare = bareMessageIdOf(link.messageId);
  if (!EMAIL_LINK_ID_RE.test(link.serverId) || !EMAIL_LINK_ID_RE.test(link.accountId) || !bare) {
    return null;
  }
  const params = new URLSearchParams({ message: bare });
  return `openbot://email/${link.serverId}/${link.accountId}?${params.toString()}`;
}

export function createWebEmailDeepLink(
  link: BotEmailLink,
  origin: string = DEFAULT_EMAIL_WEB_ORIGIN,
): string | null {
  const bare = bareMessageIdOf(link.messageId);
  if (!EMAIL_LINK_ID_RE.test(link.serverId) || !EMAIL_LINK_ID_RE.test(link.accountId) || !bare) {
    return null;
  }
  const params = new URLSearchParams({
    email: link.serverId,
    emailAccount: link.accountId,
    emailMessage: bare,
  });
  return `${origin.replace(/\/+$/u, "")}/app?${params.toString()}`;
}

const isAllowedWebEmailOrigin = (url: URL, allowedOrigin: string): boolean => {
  if (url.protocol === "https:") return url.origin === allowedOrigin.replace(/\/+$/u, "");
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
};

export function parseEmailDeepLink(
  value: string,
  allowedWebOrigin: string = DEFAULT_EMAIL_WEB_ORIGIN,
): BotEmailLink | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (
    url.protocol === "openbot:" &&
    url.hostname === "email" &&
    url.hash === "" &&
    url.username === "" &&
    url.password === ""
  ) {
    const [serverId, accountId, ...extra] = url.pathname.replace(/^\//u, "").split("/");
    const bare = url.searchParams.get("message");
    if (
      !serverId ||
      !accountId ||
      extra.length > 0 ||
      !bare ||
      !EMAIL_LINK_ID_RE.test(serverId) ||
      !EMAIL_LINK_ID_RE.test(accountId) ||
      !EMAIL_BARE_MSG_ID_RE.test(bare)
    ) {
      return null;
    }
    return { serverId, accountId, messageId: `<${bare}>` };
  }
  if (
    isAllowedWebEmailOrigin(url, allowedWebOrigin) &&
    url.pathname === "/app" &&
    url.username === "" &&
    url.password === ""
  ) {
    const serverId = url.searchParams.get("email");
    const accountId = url.searchParams.get("emailAccount");
    const bare = url.searchParams.get("emailMessage");
    if (
      !serverId ||
      !accountId ||
      !bare ||
      !EMAIL_LINK_ID_RE.test(serverId) ||
      !EMAIL_LINK_ID_RE.test(accountId) ||
      !EMAIL_BARE_MSG_ID_RE.test(bare)
    ) {
      return null;
    }
    return { serverId, accountId, messageId: `<${bare}>` };
  }
  return null;
}

const sanitizeAttachmentFileName = (raw: string): string => {
  const base = raw.split(/[/\\]/u).pop() ?? "attachment";
  const cleaned = base.replace(/[^A-Za-z0-9._ -]/gu, "_").trim();
  if (!cleaned || cleaned === "." || cleaned === "..") return "attachment";
  return cleaned.slice(0, 180);
};

interface GmailPartPayload {
  mimeType?: string | undefined;
  filename?: string | undefined;
  body?:
    | { attachmentId?: string | undefined; size?: number | undefined; data?: string | undefined }
    | undefined;
  parts?: GmailPartPayload[] | undefined;
}

const collectGmailParts = (
  part: GmailPartPayload,
  messageId: string,
  found: Array<{
    messageId: string;
    name: string;
    size: number;
    attachmentId?: string | undefined;
    data?: string | undefined;
  }>,
) => {
  const body = part.body;
  if (part.filename && body && (body.attachmentId !== undefined || body.data !== undefined)) {
    found.push({
      messageId,
      name: part.filename,
      size: body.size ?? 0,
      attachmentId: body.attachmentId,
      data: body.data,
    });
  }
  for (const child of part.parts ?? []) collectGmailParts(child, messageId, found);
};

export interface BotEmailOptions {
  readonly serverId?: string;
  readonly webOrigin?: string | (() => string);
  readonly autoSendAfterMs?: number;
  readonly agentIds?: () => readonly string[];
  readonly resolveAgentWorkspace?: (agentId: string) => string | null;
  readonly gmailTokens?: (agentId: string) => Effect.Effect<readonly { readonly token: string }[]>;
  readonly httpFetch?: typeof fetch;
  readonly onEmailArrival?: BotEmailArrivalCallback;
  readonly onMailboxRemoved?: (accountId: string | null) => void | Effect.Effect<void>;
  readonly onSendConfirmationCreated?: (
    confirmation: OpenBotEmailPendingConfirmation,
  ) => Effect.Effect<void>;
  readonly onSendConfirmationResolved?: (
    confirmation: OpenBotEmailPendingConfirmation,
    decision: EmailSendConfirmationDecisionResult["decision"],
  ) => Effect.Effect<void>;
}

export const makeBotEmail = Effect.fn("OpenBot.email")(function* (
  stateDir: string,
  changed: () => void,
  options?: BotEmailOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const runFork = Effect.runForkWith(yield* Effect.context<never>());
  const secrets = yield* ServerSecretStore;
  const textGenerationOpt = yield* Effect.serviceOption(TextGeneration);
  const serverSettingsOpt = yield* Effect.serviceOption(ServerSettingsService);
  const key = yield* secrets.getOrCreateRandom("openbot-email-key", 32);
  const baseCipher = routineCipher(key);
  const cipher = {
    canPersist: () => true,
    encrypt: baseCipher.encrypt,
    decrypt: baseCipher.decrypt,
  };
  const emailDir = path.join(stateDir, "openbot-email");
  const preferencesFilePath = path.join(emailDir, "email-preferences.json");
  const draftFilesDir = path.join(emailDir, "draft-files");
  yield* fs.makeDirectory(draftFilesDir, { recursive: true });

  const draftFiles = new Map<string, StagedDraftFile>();
  let nextDraftSeq = 0;

  const discardDraftFiles = (ids: readonly string[]): Effect.Effect<void> =>
    Effect.forEach(
      ids,
      (id) => {
        const entry = draftFiles.get(id);
        draftFiles.delete(id);
        return entry ? fs.remove(entry.path, { force: true }).pipe(Effect.ignore) : Effect.void;
      },
      { discard: true },
    );

  const stageAttachments = Effect.fn("OpenBot.emailStageAttachments")(function* (
    uploads: readonly OpenBotEmailAttachmentUpload[],
  ) {
    const ids: string[] = [];
    for (const upload of uploads) {
      nextDraftSeq += 1;
      const id = `draft-${nextDraftSeq}`;
      const filePath = path.join(draftFilesDir, id);
      const bytes = Buffer.from(upload.dataBase64, "base64");
      yield* fs.writeFile(filePath, bytes).pipe(Effect.mapError(emailFailure));
      draftFiles.set(id, {
        path: filePath,
        name: upload.name,
        mimeType: upload.type,
        size: bytes.byteLength,
      });
      ids.push(id);
    }
    return ids;
  });

  const resolveModelSelection = Effect.gen(function* () {
    if (Option.isSome(serverSettingsOpt)) {
      const settings = yield* serverSettingsOpt.value.getSettings.pipe(
        Effect.orElseSucceed(() => DEFAULT_SERVER_SETTINGS),
      );
      return settings.textGenerationModelSelection;
    }
    return DEFAULT_SERVER_SETTINGS.textGenerationModelSelection;
  });

  const runTextGeneration = Effect.fn("OpenBot.emailGenerateText")(function* (
    textGeneration: TextGeneration["Service"],
    prompt: string,
  ) {
    const modelSelection = yield* resolveModelSelection;
    const generated = yield* textGeneration
      .generateTranscriptionPostProcessing({
        cwd: emailDir,
        prompt: ANSWER_FRAME + prompt,
        modelSelection,
      })
      .pipe(Effect.mapError((error) => ({ message: error.message })));
    return generated.transcription;
  });

  const generateText: EmailServiceOptions["generateText"] = (request) =>
    Option.match(textGenerationOpt, {
      onNone: () =>
        Effect.fail(
          new EmailError({
            code: "server",
            message: "AI text generation is not configured for Email Center.",
          }),
        ),
      onSome: (textGeneration) => runTextGeneration(textGeneration, request.prompt),
    });

  const pendingConfirmations = new Map<string, PendingEmailConfirmationEntry>();
  const arrivalListeners = new Set<{ readonly binding: BotEmailArrivalBinding }>();
  const initialArrivalBinding = normalizeArrivalBinding(options?.onEmailArrival);
  if (initialArrivalBinding) {
    arrivalListeners.add({ binding: initialArrivalBinding });
  }
  let active = true;

  const service: EmailService = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const instance = createEmailService({
        directory: emailDir,
        cipher,
        onChanged: changed,
        onTemplatesChanged: changed,
        onSyncChanged: () => changed(),
        ...(options?.onMailboxRemoved
          ? {
              onMailboxRemoved: (accountId) => {
                const outcome = options.onMailboxRemoved!(accountId);
                if (Effect.isEffect(outcome)) {
                  runFork(outcome.pipe(Effect.asVoid, Effect.ignore));
                }
              },
            }
          : {}),
        generateText,
        drafts: {
          read: (id) => Effect.sync(() => draftFiles.get(id) ?? null),
          discard: discardDraftFiles,
        },
        ...(options?.agentIds ? { agentIds: options.agentIds } : {}),
      });
      instance.start();
      return instance;
    }),
    (instance) =>
      Effect.gen(function* () {
        active = false;
        instance.setArrivalListener(null);
        for (const entry of pendingConfirmations.values()) {
          yield* Deferred.fail(
            entry.deferred,
            new OpenBotChannelError({
              reason: "refused",
              message: "Email service is shutting down.",
            }),
          ).pipe(Effect.ignore);
        }
        pendingConfirmations.clear();
        yield* Effect.promise(() => instance.dispose()).pipe(
          Effect.andThen(discardDraftFiles([...draftFiles.keys()])),
          Effect.ignore,
        );
      }),
  );

  const dispatchSingleArrival = Effect.fn("OpenBot.emailDispatchArrival")(function* (
    arrival: BotEmailArrival,
  ) {
    if (!active || arrivalListeners.size === 0) return;
    const matching = [...arrivalListeners].filter(
      ({ binding }) => !binding.matches || binding.matches(arrival),
    );
    if (matching.length === 0) return;
    const mail = yield* service
      .readArrival(arrival)
      .pipe(Effect.orElseSucceed(() => null as BotEmailArrivalMail | null));
    if (!active) return;
    for (const entry of matching) {
      if (!active || !arrivalListeners.has(entry)) continue;
      yield* runArrivalCallback(entry.binding.onArrival, arrival, mail);
    }
  });

  const dispatchArrivals = Effect.fn("OpenBot.emailDispatchArrivals")(function* (
    arrivals: readonly BotEmailArrival[],
  ) {
    yield* Effect.forEach(arrivals, dispatchSingleArrival, { discard: true });
  });

  const syncArrivalListener = () => {
    if (arrivalListeners.size === 0) {
      service.setArrivalListener(null);
      return;
    }
    service.setArrivalListener({
      wants: (accountId) =>
        active &&
        [...arrivalListeners].some(({ binding }) =>
          binding.wants ? binding.wants(accountId) : true,
        ),
      arrived: (arrivals) => {
        runFork(dispatchArrivals(arrivals));
      },
    });
  };

  syncArrivalListener();

  const bindOnEmailArrival = (callback: BotEmailArrivalCallback | null): (() => void) => {
    if (callback === null) {
      arrivalListeners.clear();
      syncArrivalListener();
      return () => {};
    }
    const binding = normalizeArrivalBinding(callback);
    if (!binding) return () => {};
    const entry = { binding };
    arrivalListeners.add(entry);
    syncArrivalListener();
    return () => {
      if (arrivalListeners.delete(entry)) {
        syncArrivalListener();
      }
    };
  };

  const requestSendConfirmation = Effect.fn("OpenBot.emailRequestSendConfirmation")(function* (
    input: RequestEmailSendConfirmationInput,
  ): Effect.fn.Return<EmailSendConfirmationDecisionResult, OpenBotChannelError> {
    const id = yield* random.uuidV4();
    const now = yield* DateTime.now;
    const mode: OpenBotEmailSendMode = input.mode ?? "ask";
    const autoSendMs =
      mode === "auto"
        ? Math.max(0, input.autoSendAfterMs ?? options?.autoSendAfterMs ?? EMAIL_AUTO_SEND_AFTER_MS)
        : null;
    const autoSendAt =
      autoSendMs !== null
        ? DateTime.formatIso(DateTime.makeUnsafe(DateTime.toEpochMillis(now) + autoSendMs))
        : null;
    const confirmation: OpenBotEmailPendingConfirmation = {
      id,
      agentId: input.agentId,
      accountId: input.accountId,
      to: [...input.to],
      cc: [...(input.cc ?? [])],
      bcc: [...(input.bcc ?? [])],
      subject: input.subject,
      body: input.body,
      ...(input.html !== undefined ? { html: input.html } : {}),
      ...(input.replyTo !== undefined ? { replyTo: input.replyTo } : {}),
      ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
      mode,
      autoSendAt,
      createdAt: DateTime.formatIso(now),
    };
    const deferred = yield* Deferred.make<
      EmailSendConfirmationDecisionResult,
      OpenBotChannelError
    >();
    pendingConfirmations.set(id, { confirmation, deferred });
    changed();
    if (mode === "ask" && options?.onSendConfirmationCreated) {
      yield* options.onSendConfirmationCreated(confirmation).pipe(Effect.ignore);
    }

    const waitMs =
      mode === "auto" ? autoSendMs! : (input.timeoutMs ?? DEFAULT_SEND_CONFIRMATION_TIMEOUT_MS);
    return yield* Deferred.await(deferred).pipe(
      Effect.timeoutOption(Duration.millis(waitMs)),
      Effect.flatMap(
        Option.match({
          onNone: () =>
            mode === "auto"
              ? Effect.succeed<EmailSendConfirmationDecisionResult>({
                  confirmationId: id,
                  decision: "send",
                  subject: input.subject,
                  body: input.body,
                  automatic: true,
                })
              : Effect.fail(
                  new OpenBotChannelError({
                    reason: "refused",
                    message: "Email send confirmation timed out.",
                  }),
                ),
          onSome: Effect.succeed,
        }),
      ),
      Effect.ensuring(
        Effect.sync(() => {
          if (pendingConfirmations.delete(id)) {
            changed();
          }
        }),
      ),
    );
  });

  const respondSendConfirmation = Effect.fn("OpenBot.emailRespondSendConfirmation")(function* (
    input: RespondEmailSendConfirmationInput,
  ): Effect.fn.Return<EmailSendConfirmationDecisionResult, OpenBotChannelError> {
    const entry = pendingConfirmations.get(input.confirmationId);
    if (!entry) {
      return yield* new OpenBotChannelError({
        reason: "not-found",
        message: "Email send confirmation not found or already resolved.",
      });
    }
    if (input.decision === "always_send" && entry.confirmation.agentId) {
      yield* service
        .setSendsWithoutAsking(entry.confirmation.agentId, true)
        .pipe(Effect.mapError(emailFailure));
    }
    pendingConfirmations.delete(input.confirmationId);
    const outcome: EmailSendConfirmationDecisionResult = {
      confirmationId: input.confirmationId,
      decision: input.decision,
      subject: input.editedSubject ?? entry.confirmation.subject,
      body: input.editedBody ?? entry.confirmation.body,
      automatic: false,
    };
    yield* Deferred.succeed(entry.deferred, outcome).pipe(Effect.ignore);
    if (options?.onSendConfirmationResolved) {
      yield* options
        .onSendConfirmationResolved(entry.confirmation, outcome.decision)
        .pipe(Effect.ignore);
    }
    changed();
    return outcome;
  });

  const resolveConfiguredWebOrigin = (): string => {
    const raw = typeof options?.webOrigin === "function" ? options.webOrigin() : options?.webOrigin;
    return raw && raw.trim().length > 0
      ? raw.trim().replace(/\/+$/u, "")
      : DEFAULT_EMAIL_WEB_ORIGIN;
  };

  const emailTools = createEmailTools(
    () => service,
    () => ({
      serverId: options?.serverId ?? DEFAULT_EMAIL_SERVER_ID,
      webOrigin: resolveConfiguredWebOrigin(),
    }),
  );

  const readAgentSendModes = Effect.fn("OpenBot.emailReadAgentSendModes")(function* () {
    const raw = yield* fs.readFileString(preferencesFilePath).pipe(Effect.orElseSucceed(() => ""));
    const modes: Record<string, OpenBotEmailSendMode> = {};
    if (!raw) return modes;
    const decoded = decodeEmailPreferencesFile(raw);
    if (Option.isNone(decoded)) return modes;
    for (const agentId of decoded.value.agentsSendWithoutAsking ?? []) {
      if (agentId.length > 0) {
        modes[agentId] = "auto";
      }
    }
    return modes;
  });

  const agentSendMode = Effect.fn("OpenBot.emailAgentSendMode")(function* (
    agentId: string,
  ): Effect.fn.Return<OpenBotEmailSendMode, OpenBotChannelError> {
    const allowed = yield* service.sendsWithoutAsking(agentId).pipe(Effect.mapError(emailFailure));
    return allowed ? "auto" : "ask";
  });

  const setAgentSendMode = Effect.fn("OpenBot.emailSetAgentSendMode")(function* (
    agentId: string,
    mode: OpenBotEmailSendMode,
  ): Effect.fn.Return<void, OpenBotChannelError> {
    yield* service
      .setSendsWithoutAsking(agentId, mode === "auto")
      .pipe(Effect.mapError(emailFailure));
    changed();
  });

  const snapshot = Effect.fn("OpenBot.emailSnapshot")(function* (): Effect.fn.Return<
    OpenBotEmailSnapshot,
    EmailError
  > {
    const currentConfirmations = Array.from(
      pendingConfirmations.values(),
      (entry) => entry.confirmation,
    );
    const settings = yield* service.settings();
    const agentSendModes = yield* readAgentSendModes();
    if (!settings.enabled) {
      return {
        enabled: false,
        overview: {
          accounts: [],
          defaultAccountId: null,
          folders: [],
          tags: [],
          rules: [],
          domainRules: [],
          sync: [],
        },
        templates: { templates: [], signatures: [], defaults: [] },
        signatureCards: [],
        agentSendModes,
        pendingConfirmations: currentConfirmations,
      };
    }
    const overview = yield* service.overview();
    const templates = yield* service.templates();
    const cards = yield* service.signatureCards();
    return {
      enabled: true,
      overview,
      templates,
      signatureCards: cards.cards,
      agentSendModes,
      pendingConfirmations: currentConfirmations,
    };
  }, Effect.mapError(emailFailure));

  const action = Effect.fn("OpenBot.emailAction")(function* (
    input: OpenBotEmailAction,
  ): Effect.fn.Return<OpenBotEmailResult, OpenBotChannelError> {
    switch (input._tag) {
      case "setSettings": {
        yield* service.setSettings({ enabled: input.enabled }).pipe(Effect.mapError(emailFailure));
        changed();
        return { _tag: "snapshot" as const, snapshot: yield* snapshot() };
      }
      case "setAgentSendMode": {
        yield* setAgentSendMode(input.agentId, input.mode);
        return { _tag: "snapshot" as const, snapshot: yield* snapshot() };
      }
      case "detect": {
        const result = yield* service
          .detect({ address: input.address })
          .pipe(Effect.mapError(emailFailure));
        return { _tag: "detected" as const, ...result };
      }
      case "addAccount": {
        registerSecretValue(input.password, { allowShort: true });
        const result = yield* service
          .addAccount({
            address: input.address,
            name: input.name,
            username: input.username,
            password: input.password,
            imap: input.imap,
            smtp: input.smtp,
          })
          .pipe(Effect.mapError(emailFailure));
        changed();
        return result.ok
          ? { _tag: "account" as const, ok: true, account: result.account }
          : { _tag: "account" as const, ok: false, error: result.error };
      }
      case "updateAccount": {
        if (input.password !== undefined) {
          registerSecretValue(input.password, { allowShort: true });
        }
        const patch: EmailAccountPatch = {
          accountId: input.accountId,
          ...(input.name !== undefined ? { name: input.name } : {}),
          ...(input.hue !== undefined ? { hue: input.hue } : {}),
          ...(input.username !== undefined ? { username: input.username } : {}),
          ...(input.password !== undefined ? { password: input.password } : {}),
          ...(input.imap !== undefined ? { imap: input.imap } : {}),
          ...(input.smtp !== undefined ? { smtp: input.smtp } : {}),
          ...(input.aliases !== undefined ? { aliases: [...input.aliases] } : {}),
          ...(input.catchAll !== undefined ? { catchAll: input.catchAll } : {}),
        };
        const result = yield* service.updateAccount(patch).pipe(Effect.mapError(emailFailure));
        changed();
        return result.ok
          ? { _tag: "account" as const, ok: true, account: result.account }
          : { _tag: "account" as const, ok: false, error: result.error };
      }
      case "removeAccount": {
        const result = yield* service
          .removeAccount({ accountId: input.accountId })
          .pipe(Effect.mapError(emailFailure));
        changed();
        return result.ok
          ? { _tag: "applied" as const, ok: true, id: result.id, refs: result.refs }
          : { _tag: "applied" as const, ok: false, error: result.error };
      }
      case "list": {
        const query: EmailListInput = {
          accountId: input.accountId,
          folderPath: input.folderPath,
          ...(input.query !== undefined ? { query: input.query } : {}),
          ...(input.before !== undefined ? { before: input.before } : {}),
          ...(input.tagId !== undefined ? { tagId: input.tagId } : {}),
          ...(input.flag !== undefined ? { flag: input.flag } : {}),
        };
        const page = yield* service.list(query).pipe(Effect.mapError(emailFailure));
        return { _tag: "listed" as const, threads: page.threads, next: page.next };
      }
      case "thread": {
        const result = yield* service
          .thread({
            accountId: input.accountId,
            refs: [...input.refs],
            ...(input.drafts !== undefined ? { drafts: input.drafts } : {}),
          })
          .pipe(Effect.mapError(emailFailure));
        return { _tag: "thread" as const, messages: result.messages };
      }
      case "apply": {
        if (!isEmailChange(input.change)) {
          return yield* new OpenBotChannelError({
            reason: "refused",
            message: "Invalid email change.",
          });
        }
        const result = yield* service.apply(input.change).pipe(Effect.mapError(emailFailure));
        changed();
        return result.ok
          ? { _tag: "applied" as const, ok: true, id: result.id, refs: result.refs }
          : { _tag: "applied" as const, ok: false, error: result.error };
      }
      case "send": {
        const stagedIds = input.attachments?.length
          ? yield* stageAttachments(input.attachments)
          : [];
        const payload: EmailSendInput = {
          accountId: input.accountId,
          from: input.from,
          to: [...input.to],
          cc: [...input.cc],
          ...(input.bcc && input.bcc.length > 0 ? { bcc: [...input.bcc] } : {}),
          subject: input.subject,
          text: input.text,
          replyTo: input.replyTo,
          ...(input.template !== undefined ? { template: input.template } : {}),
          ...(input.signature !== undefined ? { signature: input.signature } : {}),
          ...(stagedIds.length > 0 ? { attachments: stagedIds } : {}),
          ...(input.draft !== undefined ? { draft: input.draft } : {}),
        };
        const result = yield* service
          .send(payload)
          .pipe(
            Effect.mapError(emailFailure),
            Effect.ensuring(stagedIds.length > 0 ? discardDraftFiles(stagedIds) : Effect.void),
          );
        changed();
        return result.ok
          ? { _tag: "sent" as const, ok: true }
          : { _tag: "sent" as const, ok: false, error: result.error };
      }
      case "saveDraft": {
        const result = yield* service
          .saveDraft({
            accountId: input.accountId,
            from: input.from,
            to: [...input.to],
            cc: [...input.cc],
            ...(input.bcc && input.bcc.length > 0 ? { bcc: [...input.bcc] } : {}),
            subject: input.subject,
            text: input.text,
            replyTo: input.replyTo,
            replaces: input.replaces,
          })
          .pipe(Effect.mapError(emailFailure));
        changed();
        return result.ok
          ? { _tag: "draft" as const, ok: true, ref: result.ref }
          : { _tag: "draft" as const, ok: false, error: result.error };
      }
      case "deleteDraft": {
        const result = yield* service
          .deleteDraft({ accountId: input.accountId, ref: input.ref })
          .pipe(Effect.mapError(emailFailure));
        changed();
        return result.ok
          ? { _tag: "sent" as const, ok: true }
          : { _tag: "sent" as const, ok: false, error: result.error };
      }
      case "saveTemplate": {
        const result = yield* service
          .saveTemplate({
            id: input.id,
            name: input.name,
            subject: input.subject,
            text: input.text,
            design: input.design,
            color: input.color,
            logo: input.logo ?? null,
            picture: input.picture ?? null,
          })
          .pipe(Effect.mapError(emailFailure));
        changed();
        return result.ok
          ? { _tag: "snapshot" as const, snapshot: yield* snapshot() }
          : { _tag: "applied" as const, ok: false, error: result.error };
      }
      case "removeTemplate": {
        const result = yield* service
          .removeTemplate({ id: input.id })
          .pipe(Effect.mapError(emailFailure));
        changed();
        return result.ok
          ? { _tag: "snapshot" as const, snapshot: yield* snapshot() }
          : { _tag: "applied" as const, ok: false, error: result.error };
      }
      case "saveSignature": {
        const result = yield* service
          .saveSignature({
            id: input.id,
            name: input.name,
            text: input.text,
          })
          .pipe(Effect.mapError(emailFailure));
        changed();
        return result.ok
          ? { _tag: "snapshot" as const, snapshot: yield* snapshot() }
          : { _tag: "applied" as const, ok: false, error: result.error };
      }
      case "saveSignatureCard": {
        const result = yield* service
          .saveSignatureCard({
            id: input.id,
            name: input.name,
            card: {
              color: input.card.color,
              logo: input.card.logo,
              fullName: input.card.fullName,
              jobTitle: input.card.jobTitle,
              lines: [...input.card.lines],
              links: input.card.links.map((link) => ({ label: link.label, url: link.url })),
            },
          })
          .pipe(Effect.mapError(emailFailure));
        changed();
        return result.ok
          ? { _tag: "snapshot" as const, snapshot: yield* snapshot() }
          : { _tag: "applied" as const, ok: false, error: result.error };
      }
      case "removeSignature": {
        const result = yield* service
          .removeSignature({ id: input.id })
          .pipe(Effect.mapError(emailFailure));
        changed();
        return result.ok
          ? { _tag: "snapshot" as const, snapshot: yield* snapshot() }
          : { _tag: "applied" as const, ok: false, error: result.error };
      }
      case "setDefaultSignature": {
        const result = yield* service
          .setDefaultSignature({
            accountId: input.accountId,
            signatureId: input.signatureId,
          })
          .pipe(Effect.mapError(emailFailure));
        changed();
        return result.ok
          ? { _tag: "snapshot" as const, snapshot: yield* snapshot() }
          : { _tag: "applied" as const, ok: false, error: result.error };
      }
      case "addPicture": {
        const result = yield* service
          .addPicture({ type: input.type, data: input.data })
          .pipe(Effect.mapError(emailFailure));
        return result.ok
          ? { _tag: "picture" as const, ok: true, picture: result.picture }
          : { _tag: "picture" as const, ok: false, error: result.error };
      }
      case "picture": {
        const result = yield* service.picture({ id: input.id }).pipe(Effect.mapError(emailFailure));
        return result.ok
          ? {
              _tag: "pictureData" as const,
              ok: true,
              type: result.type,
              dataBase64: result.data,
            }
          : { _tag: "pictureData" as const, ok: false, error: result.error };
      }
      case "enhance": {
        const result = yield* service
          .enhance({ text: input.text, provider: null, model: null })
          .pipe(Effect.mapError(emailFailure));
        return { _tag: "enhanced" as const, text: result.text };
      }
      case "suggest": {
        const result = yield* service
          .suggest({
            accountId: input.accountId,
            refs: [...input.refs],
            from: input.from,
            instruction: input.instruction,
            draft: input.draft,
            rewrite: input.rewrite,
            provider: null,
            model: null,
          })
          .pipe(Effect.mapError(emailFailure));
        return { _tag: "suggested" as const, replies: result.replies };
      }
      case "attachment": {
        const file = yield* service
          .attachment({
            accountId: input.accountId,
            ref: input.ref,
            part: input.part,
          })
          .pipe(Effect.mapError(emailFailure));
        return {
          _tag: "attachment" as const,
          name: file.name,
          type: file.type,
          dataBase64: Buffer.from(file.bytes).toString("base64"),
        };
      }
      case "respondSendConfirmation": {
        yield* respondSendConfirmation({
          confirmationId: input.confirmationId,
          decision: input.decision,
          ...(input.editedSubject !== undefined ? { editedSubject: input.editedSubject } : {}),
          ...(input.editedBody !== undefined ? { editedBody: input.editedBody } : {}),
        });
        return { _tag: "snapshot" as const, snapshot: yield* snapshot() };
      }
      case "messageLink": {
        const result = yield* service
          .messageLink({ accountId: input.accountId, ref: input.ref })
          .pipe(Effect.mapError(emailFailure));
        if (!result.messageId) {
          return {
            _tag: "messageLink" as const,
            ok: false,
            error: "missing",
          };
        }
        const serverId = options?.serverId ?? DEFAULT_EMAIL_SERVER_ID;
        const link: BotEmailLink = {
          serverId,
          accountId: input.accountId,
          messageId: result.messageId,
        };
        const openbotUrl = createOpenBotEmailDeepLink(link);
        const webUrl = createWebEmailDeepLink(
          link,
          input.webOrigin ?? resolveConfiguredWebOrigin(),
        );
        return {
          _tag: "messageLink" as const,
          ok: true,
          serverId,
          accountId: input.accountId,
          messageId: result.messageId,
          ...(openbotUrl ? { openbotUrl } : {}),
          ...(webUrl ? { webUrl } : {}),
        };
      }
      case "resolveDeepLink": {
        const parsed = input.url
          ? parseEmailDeepLink(input.url, resolveConfiguredWebOrigin())
          : null;
        const accountId = parsed?.accountId ?? input.accountId;
        const rawMessageId = parsed?.messageId ?? input.messageId;
        const serverId = parsed?.serverId ?? options?.serverId ?? DEFAULT_EMAIL_SERVER_ID;
        if (!accountId || !rawMessageId) {
          return {
            _tag: "deepLink" as const,
            ok: false,
            error: "Invalid email deep link or missing accountId/messageId.",
          };
        }
        const bare = bareMessageIdOf(rawMessageId);
        const messageId = bare ? `<${bare}>` : rawMessageId;
        const located = yield* service
          .locate({ accountId, messageId })
          .pipe(Effect.mapError(emailFailure));
        if (!located.thread) {
          return {
            _tag: "deepLink" as const,
            ok: false,
            serverId,
            accountId,
            messageId,
            error: "missing",
          };
        }
        const firstRef = located.thread.refs[0];
        return {
          _tag: "deepLink" as const,
          ok: true,
          serverId,
          accountId,
          messageId,
          ...(firstRef ? { ref: firstRef } : {}),
          threadRefs: located.thread.refs,
        };
      }
      case "saveAttachmentToWorkspace": {
        const workspace = options?.resolveAgentWorkspace?.(input.agentId) ?? null;
        if (!workspace) {
          return {
            _tag: "savedAttachments" as const,
            ok: false,
            saved: [],
            notSaved: [],
            error: `Workspace for agent "${input.agentId}" is not available.`,
          };
        }
        const root = yield* fs
          .realPath(workspace)
          .pipe(Effect.orElseSucceed(() => path.resolve(workspace)));
        const rawSubdir = (input.subdir?.trim() || "email-files").replace(/^\/+/u, "");
        if (rawSubdir.includes("\u0000") || path.isAbsolute(rawSubdir)) {
          return {
            _tag: "savedAttachments" as const,
            ok: false,
            saved: [],
            notSaved: [],
            error: "Invalid destination subdirectory.",
          };
        }
        const rootWithSep = root.endsWith(path.sep) ? root : `${root}${path.sep}`;
        const isWithinRoot = (candidate: string) =>
          candidate === root || candidate.startsWith(rootWithSep);
        const targetDir = path.resolve(root, rawSubdir);
        if (!isWithinRoot(targetDir)) {
          return {
            _tag: "savedAttachments" as const,
            ok: false,
            saved: [],
            notSaved: [],
            error: "Destination directory escapes agent workspace.",
          };
        }
        let existingAncestor = targetDir;
        while (
          existingAncestor !== root &&
          !(yield* fs.exists(existingAncestor).pipe(Effect.orElseSucceed(() => false)))
        ) {
          const parentDir = path.dirname(existingAncestor);
          if (parentDir === existingAncestor) break;
          existingAncestor = parentDir;
        }
        const realAncestor = yield* fs
          .realPath(existingAncestor)
          .pipe(Effect.orElseSucceed(() => null));
        if (!realAncestor || !isWithinRoot(realAncestor)) {
          return {
            _tag: "savedAttachments" as const,
            ok: false,
            saved: [],
            notSaved: [],
            error: "Destination directory escapes agent workspace.",
          };
        }
        yield* fs.makeDirectory(targetDir, { recursive: true }).pipe(Effect.mapError(emailFailure));
        const realTargetDir = yield* fs.realPath(targetDir).pipe(Effect.orElseSucceed(() => null));
        if (!realTargetDir || !isWithinRoot(realTargetDir)) {
          return {
            _tag: "savedAttachments" as const,
            ok: false,
            saved: [],
            notSaved: [],
            error: "Destination directory escapes agent workspace.",
          };
        }

        const saveOneFile = Effect.fn("OpenBot.emailSaveOneAttachment")(function* (
          rawName: string,
          bytes: Uint8Array,
        ) {
          const safe = sanitizeAttachmentFileName(rawName);
          const ext = path.extname(safe);
          const stem = ext ? safe.slice(0, -ext.length) : safe;
          let candidate = path.join(realTargetDir, safe);
          let suffix = 1;
          while (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) {
            candidate = path.join(realTargetDir, `${stem}-${suffix}${ext}`);
            suffix += 1;
          }
          const tmpFile = path.join(
            realTargetDir,
            `.openbot-email-att-${(yield* random.uuidV4()).slice(0, 12)}.tmp`,
          );
          yield* fs.writeFile(tmpFile, bytes).pipe(
            Effect.andThen(fs.rename(tmpFile, candidate)),
            Effect.tapError(() => fs.remove(tmpFile, { force: true }).pipe(Effect.ignore)),
            Effect.mapError(emailFailure),
          );
          return path.relative(root, candidate);
        });

        // Mode A: IMAP attachment save
        if (input.accountId && input.ref && input.part) {
          const file = yield* service
            .attachment({
              accountId: input.accountId,
              ref: input.ref,
              part: input.part,
            })
            .pipe(Effect.mapError(emailFailure));
          if (file.bytes.byteLength > MAX_SAVED_ATTACHMENT_BYTES) {
            return {
              _tag: "savedAttachments" as const,
              ok: false,
              saved: [],
              notSaved: [file.name],
              error: "Attachment exceeds the 50 MB workspace save limit.",
            };
          }
          const relativePath = yield* saveOneFile(file.name, file.bytes);
          return {
            _tag: "savedAttachments" as const,
            ok: true,
            saved: [relativePath],
            notSaved: [],
          };
        }

        // Gmail thread/message attachments save via connected Google account tokens.
        if (input.gmailId) {
          const tokens = options?.gmailTokens ? yield* options.gmailTokens(input.agentId) : [];
          if (tokens.length === 0) {
            return {
              _tag: "savedAttachments" as const,
              ok: false,
              saved: [],
              notSaved: [],
              error: "No connected Gmail account is available for this agent.",
            };
          }
          const httpFetch = options?.httpFetch ?? fetch;
          const fetchGmailJson = Effect.fn("OpenBot.emailFetchGmailJson")(function* (
            url: string,
            headers: Record<string, string>,
            bodyLimit: number,
          ): Effect.fn.Return<
            | { readonly ok: true; readonly status: number; readonly body: unknown }
            | { readonly ok: false; readonly reason: string }
          > {
            const response = yield* Effect.tryPromise({
              try: (signal) =>
                httpFetch(url, {
                  headers,
                  redirect: "error",
                  signal: AbortSignal.any([signal, AbortSignal.timeout(GMAIL_REQUEST_TIMEOUT_MS)]),
                }),
              catch: (cause) =>
                cause instanceof Error && cause.name === "TimeoutError"
                  ? "Gmail request timed out."
                  : "Could not reach Gmail.",
            }).pipe(Effect.result);
            if (Result.isFailure(response)) {
              return { ok: false as const, reason: response.failure };
            }
            const read = yield* Effect.promise(() =>
              readResponseBytesWithin(response.success, bodyLimit),
            );
            if (!read.ok) {
              return {
                ok: false as const,
                reason:
                  read.reason === "too-large"
                    ? "Gmail response exceeded the size limit."
                    : "Could not read Gmail response.",
              };
            }
            const decodeGmailJson = Schema.decodeUnknownOption(
              Schema.fromJsonString(Schema.Unknown),
            );
            const parsed =
              read.bytes.byteLength > 0
                ? Option.getOrNull(decodeGmailJson(Buffer.from(read.bytes).toString("utf8")))
                : null;
            return { ok: true as const, status: response.success.status, body: parsed };
          });

          const encodedId = encodeURIComponent(input.gmailId.trim());
          for (const { token } of tokens) {
            const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
            const threadRes = yield* fetchGmailJson(
              `${GMAIL_API_BASE}/threads/${encodedId}?format=full`,
              headers,
              GMAIL_MESSAGES_BODY_LIMIT,
            );
            if (!threadRes.ok) {
              return {
                _tag: "savedAttachments" as const,
                ok: false,
                saved: [],
                notSaved: [],
                error: threadRes.reason,
              };
            }
            let messages: Array<{ id?: string; payload?: GmailPartPayload }> | null = null;
            if (threadRes.status === 200) {
              const parsed = threadRes.body as {
                messages?: Array<{ id?: string; payload?: GmailPartPayload }>;
              } | null;
              if (!Array.isArray(parsed?.messages)) {
                return {
                  _tag: "savedAttachments" as const,
                  ok: false,
                  saved: [],
                  notSaved: [],
                  error: "Gmail returned an unreadable thread payload.",
                };
              }
              messages = parsed.messages;
            } else if (!GMAIL_NOT_FOUND_STATUSES.has(threadRes.status)) {
              return {
                _tag: "savedAttachments" as const,
                ok: false,
                saved: [],
                notSaved: [],
                error: `Gmail returned HTTP ${threadRes.status}.`,
              };
            } else {
              const msgRes = yield* fetchGmailJson(
                `${GMAIL_API_BASE}/messages/${encodedId}?format=full`,
                headers,
                GMAIL_MESSAGES_BODY_LIMIT,
              );
              if (!msgRes.ok) {
                return {
                  _tag: "savedAttachments" as const,
                  ok: false,
                  saved: [],
                  notSaved: [],
                  error: msgRes.reason,
                };
              }
              if (msgRes.status === 200) {
                const parsed = msgRes.body as {
                  id?: string;
                  payload?: GmailPartPayload;
                } | null;
                if (!parsed || typeof parsed.id !== "string") {
                  return {
                    _tag: "savedAttachments" as const,
                    ok: false,
                    saved: [],
                    notSaved: [],
                    error: "Gmail returned an unreadable message payload.",
                  };
                }
                messages = [parsed];
              } else if (!GMAIL_NOT_FOUND_STATUSES.has(msgRes.status)) {
                return {
                  _tag: "savedAttachments" as const,
                  ok: false,
                  saved: [],
                  notSaved: [],
                  error: `Gmail returned HTTP ${msgRes.status}.`,
                };
              }
            }
            if (!messages) continue;
            const found: Array<{
              messageId: string;
              name: string;
              size: number;
              attachmentId?: string | undefined;
              data?: string | undefined;
            }> = [];
            for (const msg of [...messages].reverse()) {
              if (msg.payload && msg.id) collectGmailParts(msg.payload, msg.id, found);
            }
            if (found.length === 0) {
              return {
                _tag: "savedAttachments" as const,
                ok: true,
                saved: [],
                notSaved: [],
              };
            }
            const saved: string[] = [];
            const notSaved: string[] = [];
            const seenHashes = new Set<string>();
            let bytesLeft = MAX_SAVED_ATTACHMENT_BYTES;
            let downloadBytesLeft = MAX_SAVED_ATTACHMENT_BYTES;
            let requestsLeft = MAX_SAVED_ATTACHMENT_FILES;
            for (const item of found) {
              const needsDownload = item.attachmentId !== undefined;
              const limit = needsDownload ? Math.min(bytesLeft, downloadBytesLeft) : bytesLeft;
              if (
                saved.length >= MAX_SAVED_ATTACHMENT_FILES ||
                item.size > limit ||
                (needsDownload && (requestsLeft <= 0 || limit <= 0))
              ) {
                notSaved.push(item.name);
                continue;
              }
              let bytes: Uint8Array | null = null;
              if (needsDownload) {
                requestsLeft -= 1;
                const requestLimit = item.size > 0 ? Math.min(item.size, limit) : limit;
                const bodyLimit = Math.ceil((requestLimit * 4) / 3) + GMAIL_ATTACHMENT_JSON_SLACK;
                const attRes = yield* fetchGmailJson(
                  `${GMAIL_API_BASE}/messages/${encodeURIComponent(item.messageId)}/attachments/${encodeURIComponent(item.attachmentId!)}`,
                  headers,
                  bodyLimit,
                );
                if (attRes.ok && attRes.status === 200) {
                  const attJson = attRes.body as { data?: string } | null;
                  if (typeof attJson?.data === "string") {
                    bytes = Buffer.from(attJson.data, "base64url");
                  }
                }
                downloadBytesLeft -= Math.min(limit, bytes?.byteLength ?? requestLimit);
              } else if (item.data !== undefined) {
                bytes = Buffer.from(item.data, "base64url");
              }
              if (!bytes || bytes.byteLength > limit) {
                notSaved.push(item.name);
                continue;
              }
              const hashKey = `${item.name}\u0000${NodeCrypto.createHash("sha256").update(bytes).digest("hex")}`;
              if (seenHashes.has(hashKey)) continue;
              const relPath = yield* saveOneFile(item.name, bytes);
              seenHashes.add(hashKey);
              bytesLeft -= bytes.byteLength;
              saved.push(relPath);
            }
            return {
              _tag: "savedAttachments" as const,
              ok: true,
              saved,
              notSaved,
            };
          }
          return {
            _tag: "savedAttachments" as const,
            ok: false,
            saved: [],
            notSaved: [],
            error: "Gmail message or thread not found.",
          };
        }

        return {
          _tag: "savedAttachments" as const,
          ok: false,
          saved: [],
          notSaved: [],
          error: "Specify either (accountId, ref, part) or gmailId.",
        };
      }
    }
  });

  return {
    service,
    emailTools,
    snapshot,
    listPendingConfirmations: () =>
      Array.from(pendingConfirmations.values(), (entry) => entry.confirmation),
    action,
    agentSendMode,
    setAgentSendMode,
    bindOnEmailArrival,
    dispatchArrivals,
    requestSendConfirmation,
    respondSendConfirmation,
  };
});

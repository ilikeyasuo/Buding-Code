import {
  DEFAULT_SERVER_SETTINGS,
  OpenBotChannelError,
  type OpenBotEmailAction,
  type OpenBotEmailAttachmentUpload,
  type OpenBotEmailResult,
  type OpenBotEmailSendMode,
  type OpenBotEmailSnapshot,
} from "@t3tools/contracts";
import {
  type EmailAccountPatch,
  type EmailChange,
  EmailError,
  type EmailListInput,
  type EmailSendInput,
  type EmailService,
  type EmailServiceOptions,
  createEmailService,
} from "@t3tools/openbot-vendor";
import {
  AgentEmailTools,
  EMAIL_TOOL_DEFINITIONS,
  emailSendCardSpec,
  type AgentEmail,
  type AgentEmailFailure,
  type EmailSendCard,
  type EmailToolContext,
} from "@t3tools/openbot-vendor/agent-extras";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

export {
  AgentEmailTools,
  EMAIL_TOOL_DEFINITIONS,
  emailSendCardSpec,
  type AgentEmail,
  type AgentEmailFailure,
  type EmailSendCard,
  type EmailToolContext,
};

export function createEmailTools(email: () => AgentEmail | null): AgentEmailTools {
  return new AgentEmailTools(email);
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

export interface BotEmailOptions {
  readonly agentIds?: () => readonly string[];
}

export const makeBotEmail = Effect.fn("OpenBot.email")(function* (
  stateDir: string,
  changed: () => void,
  options?: BotEmailOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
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

  const service: EmailService = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const instance = createEmailService({
        directory: emailDir,
        cipher,
        onChanged: changed,
        onTemplatesChanged: changed,
        onSyncChanged: () => changed(),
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
      Effect.promise(() => instance.dispose()).pipe(
        Effect.andThen(discardDraftFiles([...draftFiles.keys()])),
        Effect.ignore,
      ),
  );

  const emailTools = createEmailTools(() => service);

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
    const settings = yield* service.settings();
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
        agentSendModes: {},
      };
    }
    const overview = yield* service.overview();
    const templates = yield* service.templates();
    const cards = yield* service.signatureCards();
    const agentSendModes = yield* readAgentSendModes();
    return { enabled: true, overview, templates, signatureCards: cards.cards, agentSendModes };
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
        const result = yield* service
          .apply(input.change as EmailChange)
          .pipe(Effect.mapError(emailFailure));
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
    }
  });

  return {
    service,
    emailTools,
    snapshot,
    action,
    agentSendMode,
    setAgentSendMode,
  };
});

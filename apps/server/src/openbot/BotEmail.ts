import {
  OpenBotChannelError,
  type OpenBotEmailAction,
  type OpenBotEmailResult,
  type OpenBotEmailSnapshot,
} from "@t3tools/contracts";
import {
  type EmailAccountPatch,
  type EmailChange,
  EmailError,
  type EmailListInput,
  type EmailSendInput,
  type EmailService,
  createEmailService,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { routineCipher } from "./routineCipher.ts";

const isEmailError = Schema.is(EmailError);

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

export const makeBotEmail = Effect.fn("OpenBot.email")(function* (
  stateDir: string,
  changed: () => void,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const secrets = yield* ServerSecretStore;
  const key = yield* secrets.getOrCreateRandom("openbot-email-key", 32);
  const baseCipher = routineCipher(key);
  const cipher = {
    canPersist: () => true,
    encrypt: baseCipher.encrypt,
    decrypt: baseCipher.decrypt,
  };
  const emailDir = path.join(stateDir, "openbot-email");
  yield* fs.makeDirectory(emailDir, { recursive: true });

  const service: EmailService = yield* Effect.acquireRelease(
    Effect.sync(() => {
      const instance = createEmailService({
        directory: emailDir,
        cipher,
        onChanged: changed,
        onTemplatesChanged: changed,
        onSyncChanged: () => changed(),
        generateText: () =>
          Effect.fail(
            new EmailError({
              code: "server",
              message: "AI text generation is not configured for Email Center.",
            }),
          ),
        drafts: {
          read: () => Effect.succeed(null),
          discard: () => Effect.void,
        },
      });
      instance.start();
      return instance;
    }),
    (instance) => Effect.promise(() => instance.dispose()).pipe(Effect.ignore),
  );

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
      };
    }
    const overview = yield* service.overview();
    const templates = yield* service.templates();
    return { enabled: true, overview, templates };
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
        const payload: EmailSendInput = {
          accountId: input.accountId,
          from: input.from,
          to: [...input.to],
          cc: [...input.cc],
          subject: input.subject,
          text: input.text,
          replyTo: input.replyTo,
          ...(input.signature !== undefined ? { signature: input.signature } : {}),
          ...(input.draft !== undefined ? { draft: input.draft } : {}),
        };
        const result = yield* service.send(payload).pipe(Effect.mapError(emailFailure));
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
            logo: null,
            picture: null,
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
    snapshot,
    action,
  };
});

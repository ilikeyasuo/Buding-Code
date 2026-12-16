import {
  OpenBotChannelError,
  type OpenBotCrmAction,
  type OpenBotCrmResult,
  type OpenBotCrmSnapshot,
} from "@t3tools/contracts";
import {
  CrmError,
  createCrm,
  createCrmPreferenceStore,
  crmSettingsStore,
  stripeSource,
  type OpenBotDatabase,
} from "@t3tools/openbot-vendor";
import {
  isCrmActivityPageInput,
  isCrmChange,
  isCrmCustomerPageInput,
  isCrmPaymentPageInput,
  isCrmSourceConnectInput,
  isCrmSourceInput,
  type CrmActor,
  type CrmSourceKind,
} from "@t3tools/openbot-vendor/crm";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const parseJsonUnknown = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeJsonUnknown = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { routineCipher } from "./routineCipher.ts";

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const crmFailure = (error: CrmError) =>
  new OpenBotChannelError({
    reason: error.code === "missing" ? "not-found" : "refused",
    message: error.message,
  });

const makeSourceKeys = Effect.fn("OpenBot.crmSourceKeys")(function* (
  filePath: string,
  cipher: ReturnType<typeof routineCipher>,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const queue = Semaphore.makeUnsafe(1);
  let keys: Partial<Record<CrmSourceKind, string>> = {};

  if (yield* fs.exists(filePath)) {
    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) {
      const parsed = yield* Effect.try({
        try: () => {
          const envelope = parseJsonUnknown(raw) as { version?: number; record?: string };
          if (envelope.version !== 1 || typeof envelope.record !== "string") return {};
          const text = cipher.decrypt(Buffer.from(envelope.record, "base64"));
          const decoded = parseJsonUnknown(text) as Record<string, unknown>;
          const next: Partial<Record<CrmSourceKind, string>> = {};
          if (typeof decoded.stripe === "string" && decoded.stripe.length > 0) {
            next.stripe = decoded.stripe;
          }
          return next;
        },
        catch: () => ({}),
      }).pipe(Effect.orElseSucceed(() => ({})));
      keys = parsed;
    }
  }

  return {
    get: (kind: CrmSourceKind) => keys[kind] ?? null,
    set: (kind: CrmSourceKind, value: string | null) =>
      queue.withPermit(
        Effect.gen(function* () {
          const next = { ...keys };
          if (value === null) delete next[kind];
          else next[kind] = value;
          const encrypted = cipher.encrypt(encodeJsonUnknown(next)).toString("base64");
          yield* fs.makeDirectory(path.dirname(filePath), { recursive: true });
          yield* fs.writeFileString(filePath, encodeJsonUnknown({ version: 1, record: encrypted }));
          keys = next;
        }).pipe(
          Effect.tapError((cause) =>
            Effect.logWarning("openbot.crm.save-source-credential-failed", { kind, cause }),
          ),
          Effect.mapError(
            () =>
              new CrmError({
                code: "refused",
                message: "Could not save the CRM source credential.",
              }),
          ),
        ),
      ),
  };
});

export const makeBotCrm = Effect.fn("OpenBot.crm")(function* (
  database: OpenBotDatabase,
  stateDir: string,
  changed: () => void,
) {
  const path = yield* Path.Path;
  const secrets = yield* ServerSecretStore;
  const key = yield* secrets.getOrCreateRandom("openbot-crm-key", 32);
  const cipher = routineCipher(key);

  const preferences = createCrmPreferenceStore(path.join(stateDir, "openbot-crm-settings.json"));
  yield* preferences.load();
  const sourceKeys = yield* makeSourceKeys(path.join(stateDir, "openbot-crm-keys.json"), cipher);

  const handle = yield* Effect.acquireRelease(
    createCrm({
      database,
      changed,
      settings: crmSettingsStore(preferences),
      sources: {
        keys: sourceKeys,
        adapters: [stripeSource({ fetch })],
      },
    }),
    (crm) => crm.close().pipe(Effect.ignore),
  );

  const snapshot = Effect.fn("OpenBot.crmSnapshot")(function* (): Effect.fn.Return<
    OpenBotCrmSnapshot,
    CrmError
  > {
    const settings = yield* handle.settings();
    const overview = yield* handle.overview();
    return { enabled: settings.enabled, overview };
  }, Effect.mapError(crmFailure));

  const action = Effect.fn("OpenBot.crmAction")(function* (
    input: OpenBotCrmAction,
    actor: CrmActor,
  ): Effect.fn.Return<OpenBotCrmResult, OpenBotChannelError> {
    switch (input._tag) {
      case "customers": {
        const query = input.after === undefined ? {} : { after: input.after };
        if (!isCrmCustomerPageInput(query)) return yield* refused("Invalid customer page input.");
        const page = yield* handle.customers(query).pipe(Effect.mapError(crmFailure));
        return { _tag: "customers", customers: page.customers, next: page.next };
      }
      case "payments": {
        const query = {
          state: input.state,
          ...(input.customerId === undefined ? {} : { customerId: input.customerId }),
          ...(input.after === undefined ? {} : { after: input.after }),
        };
        if (!isCrmPaymentPageInput(query)) return yield* refused("Invalid payment page input.");
        const page = yield* handle.payments(query).pipe(Effect.mapError(crmFailure));
        return { _tag: "payments", payments: page.payments, next: page.next };
      }
      case "activity": {
        const query = {
          customerId: input.customerId,
          ...(input.after === undefined ? {} : { after: input.after }),
        };
        if (!isCrmActivityPageInput(query)) return yield* refused("Invalid activity page input.");
        const page = yield* handle.activity(query).pipe(Effect.mapError(crmFailure));
        return { _tag: "activity", activity: page.activity, next: page.next };
      }
      case "setSettings": {
        const next = yield* handle
          .setSettings({ enabled: input.enabled })
          .pipe(Effect.mapError(crmFailure));
        return { _tag: "settings", enabled: next.enabled };
      }
      case "apply": {
        if (!isCrmChange(input.change)) return yield* refused("Invalid CRM change.");
        const result = yield* handle.apply(input.change, actor).pipe(Effect.mapError(crmFailure));
        return result.ok
          ? { _tag: "applied", ok: true, id: result.id }
          : { _tag: "applied", ok: false, conflict: result.conflict };
      }
      case "sourceConnect": {
        const payload = { kind: input.kind, key: input.key };
        if (!isCrmSourceConnectInput(payload)) {
          return yield* refused("Invalid CRM source credentials.");
        }
        const result = yield* handle.sourceConnect(payload).pipe(Effect.mapError(crmFailure));
        return result.ok
          ? { _tag: "applied", ok: true, id: result.id }
          : { _tag: "applied", ok: false, conflict: result.conflict };
      }
      case "sourceDisconnect": {
        const payload = { sourceId: input.sourceId };
        if (!isCrmSourceInput(payload)) return yield* refused("Invalid CRM source id.");
        const result = yield* handle.sourceDisconnect(payload).pipe(Effect.mapError(crmFailure));
        return result.ok
          ? { _tag: "applied", ok: true, id: result.id }
          : { _tag: "applied", ok: false, conflict: result.conflict };
      }
      case "sourceSync": {
        const payload = { sourceId: input.sourceId };
        if (!isCrmSourceInput(payload)) return yield* refused("Invalid CRM source id.");
        const result = yield* handle.sourceSync(payload).pipe(Effect.mapError(crmFailure));
        return result.ok
          ? { _tag: "applied", ok: true, id: result.id }
          : { _tag: "applied", ok: false, conflict: result.conflict };
      }
    }
  });

  return {
    handle,
    snapshot,
    action,
  };
});

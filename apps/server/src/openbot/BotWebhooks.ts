import {
  AgentApiKeys,
  HostEventsService,
  hostEventsFailureMessage,
  HostEventsFailure,
  isEventFilter,
  RoutineRecords,
  WEBHOOK_DOMAIN_PREFERENCE_FILE,
  WEBHOOK_EVENT_FILES_DIRECTORY,
  WebhookProtocol,
  hostAgentWebhookKeys,
  hostWebhookDomain,
  removeWebhookSecretKey,
  webhookDomainUrl,
  webhookEventFiles,
  type WorkflowsHandle,
  type EventRoutineOwner,
  type OpenBotDatabase,
  type RoutineSchedule,
  type VaultItems,
} from "@t3tools/openbot-vendor";
import {
  OpenBotChannelError,
  type OpenBotRoutineTarget,
  type OpenBotWebhookInput,
  type OpenBotWebhookResult,
  type OpenBotWebhooks,
} from "@t3tools/contracts/openbotChannels";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import type { BotRegistry } from "./BotRegistry.ts";
import type { BotRoutines } from "./BotRoutines.ts";
import type { ChannelRoutines } from "./ChannelRoutines.ts";
import { routineCipher } from "./routineCipher.ts";

const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

export interface BotWebhookRelayAccount {
  registerWebhookRoute(
    hostId: string,
    routeId: string,
  ): Effect.Effect<void, { readonly cause: Error }>;
  revokeWebhookRoute(
    hostId: string,
    routeId: string,
  ): Effect.Effect<void, { readonly cause: Error }>;
  issueRemoteHostTicket(
    hostId: string,
  ): Effect.Effect<{ readonly signalUrl: string }, { readonly cause: Error }>;
}

export type WebhookHostRegistration = "registered" | "removed" | "unchanged";

export interface BotWebhookRelayOptions {
  readonly account?: BotWebhookRelayAccount;
  readonly relayOrigin?: string | null;
  readonly hostId?: () => string | null;
  readonly machineToken?: () => string | null;
  readonly ensureHost?: (replaceCredential: boolean) => Effect.Effect<WebhookHostRegistration>;
  readonly connectAgain?: () => Effect.Effect<void, { readonly cause: Error }>;
  readonly httpFetch?: typeof fetch;
}

const WEBHOOK_RELAY_TIMEOUT_MS = 20_000;

function hasRelayAuthCode(failure: { readonly cause: unknown }, code: string): boolean {
  const { cause } = failure;
  return cause instanceof Error && "code" in cause && (cause as { code?: unknown }).code === code;
}

function relayErrorWithCode(message: string, code?: string): { readonly cause: Error } {
  const error = new Error(message) as Error & { code?: string };
  if (code) error.code = code;
  return { cause: error };
}

function normalizeHttpOrigin(raw: string | null | undefined): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  const parsed = URL.parse(trimmed);
  if (!parsed || (parsed.protocol !== "http:" && parsed.protocol !== "https:")) return null;
  return parsed.origin;
}

function createHttpWebhookRelayAccount(options: {
  readonly relayOrigin: string;
  readonly machineToken: () => string | null;
  readonly httpFetch: typeof fetch;
}): BotWebhookRelayAccount {
  const origin = options.relayOrigin.replace(/\/+$/u, "");
  const send = Effect.fn("BotWebhooks.relayRequest")(function* (
    hostId: string,
    pathname: string,
    method: "POST" | "DELETE",
    body: Record<string, unknown>,
  ): Effect.fn.Return<Response, { readonly cause: Error }> {
    const token = options.machineToken();
    if (!token) {
      return yield* Effect.fail(
        relayErrorWithCode("Host relay credential is unavailable.", "host_unauthorized"),
      );
    }
    const response = yield* Effect.tryPromise({
      try: (signal) =>
        options.httpFetch(`${origin}${pathname}`, {
          method,
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json",
            "OpenBot-Host-Id": hostId,
            "OpenBot-Host-Token": token,
          },
          body: encodeUnknownJson({ machineToken: token, ...body }),
          redirect: "error",
          signal: AbortSignal.any([signal, AbortSignal.timeout(WEBHOOK_RELAY_TIMEOUT_MS)]),
        }),
      catch: (cause) => ({
        cause: cause instanceof Error ? cause : new Error(String(cause)),
      }),
    });
    if (!response.ok) {
      const payload = (yield* Effect.tryPromise({
        try: () => response.json(),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null))) as Record<string, unknown> | null;
      const bodyCode = typeof payload?.code === "string" ? payload.code : undefined;
      const code =
        bodyCode ??
        (response.status === 401
          ? "host_unauthorized"
          : response.status === 409
            ? "webhook_route_conflict"
            : response.status === 404
              ? "host_removed"
              : undefined);
      return yield* Effect.fail(
        relayErrorWithCode(`Webhook relay request failed (HTTP ${response.status}).`, code),
      );
    }
    return response;
  });

  return {
    registerWebhookRoute: (hostId, routeId) =>
      send(hostId, `/v2/remote/hosts/${encodeURIComponent(hostId)}/webhook-routes`, "POST", {
        routeId,
      }).pipe(Effect.asVoid),
    revokeWebhookRoute: (hostId, routeId) =>
      send(
        hostId,
        `/v2/remote/hosts/${encodeURIComponent(hostId)}/webhook-routes/${encodeURIComponent(routeId)}`,
        "DELETE",
        {},
      ).pipe(Effect.asVoid),
    issueRemoteHostTicket: Effect.fn("BotWebhooks.relayTicket")(function* (hostId: string) {
      const response = yield* send(
        hostId,
        `/v2/remote/hosts/${encodeURIComponent(hostId)}/ticket`,
        "POST",
        { signalHome: false },
      );
      const payload = (yield* Effect.tryPromise({
        try: () => response.json(),
        catch: () => null,
      }).pipe(Effect.orElseSucceed(() => null))) as Record<string, unknown> | null;
      const signalUrl =
        typeof payload?.signalUrl === "string" && payload.signalUrl.trim().length > 0
          ? payload.signalUrl.trim()
          : origin;
      return { signalUrl };
    }),
  };
}

const ownerOf = (target: OpenBotRoutineTarget): EventRoutineOwner =>
  "botId" in target
    ? { kind: "agent", id: target.botId }
    : { kind: "channel", id: target.channelId };

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });

export const makeBotWebhooks = Effect.fn("OpenBot.webhooks")(function* (
  database: OpenBotDatabase,
  stateDir: string,
  bots: BotRegistry,
  agents: BotRoutines,
  channels: ChannelRoutines,
  channelExists: (id: string) => boolean,
  changed: (owner: EventRoutineOwner) => void,
  enabled: boolean,
  domainChanged: () => void,
  workflows: { receive: WorkflowsHandle["receiveWebhook"]; changed: (workflowId: string) => void },
  vaultItems: VaultItems | null = null,
  relayOptions: BotWebhookRelayOptions = {},
) {
  const path = yield* Path.Path;
  const secrets = yield* ServerSecretStore;
  const envOpt = yield* Effect.serviceOption(HostProcess.Environment);
  const envRecord = Option.isSome(envOpt) ? envOpt.value : {};
  const httpFetch = relayOptions.httpFetch ?? globalThis.fetch;
  const keys = new AgentApiKeys(path.join(stateDir, "openbot-keys"), vaultItems);
  const agentKeys = hostAgentWebhookKeys(keys, (id) => bots.get(id)?.name);
  const files = webhookEventFiles(path.join(stateDir, WEBHOOK_EVENT_FILES_DIRECTORY));
  const domains = hostWebhookDomain(path.join(stateDir, WEBHOOK_DOMAIN_PREFERENCE_FILE), httpFetch);
  yield* domains.load();
  yield* files.sweep();
  yield* files
    .sweep()
    .pipe(Effect.ignoreCause, Effect.repeat(Schedule.spaced(Duration.hours(1))), Effect.forkScoped);
  const store = channels.records;
  const routines = new RoutineRecords({
    database,
    agentExists: (id) => bots.get(id) != null,
    channelExists,
    channelRoutinesChanged: (id) => changed({ kind: "channel", id }),
    routinesHeld: () => !enabled,
    agentRoutines: {
      listRecords: (id) => agents.listRecords(id),
      getRecord: (id, routineId) => agents.getRecord(id, routineId),
      saveRecord: (id, routineId, input) => {
        const record = agents.saveRecord(id, routineId, input);
        changed({ kind: "agent", id });
        return record;
      },
      listRuns: ({ agentId, routineId, limit }, skipped) =>
        agents.listRuns(agentId, routineId, limit, skipped),
      stateChanged: (id) => changed({ kind: "agent", id }),
      delete: ({ agentId, routineId }) =>
        agents.deleteRoutine(agentId, routineId).pipe(
          Effect.tap(() => Effect.sync(() => changed({ kind: "agent", id: agentId }))),
          Effect.andThen(removeWebhookSecretKey(agentKeys, agentId, routineId)),
        ),
      test: ({ agentId, routineId }) => agents.test(agentId, routineId),
      receiveWebhook: (id, routineId, event) => agents.deliverWebhook(id, routineId, event),
    },
    channelRoutines: {
      listRecords: (id) => store.listRecords(id),
      getRecord: (id, routineId) => store.getRecord(id, routineId),
      saveRecord: (id, routineId, input) => {
        const record = store.saveRecord(id, routineId, input);
        changed({ kind: "channel", id });
        return record;
      },
      listRuns: ({ channelId, routineId, limit }, skipped) =>
        store.listRuns(channelId, routineId, limit, skipped),
      delete: ({ channelId, routineId }) => channels.delete(channelId, routineId, true),
      test: ({ channelId, routineId }) => channels.test(channelId, routineId, true),
      receiveWebhook: (id, routineId, event) => channels.deliverWebhook(id, routineId, event),
    },
  });

  // Support OpenBot managed public relay when host credentials & relay origin are configured,
  // custom domain override, and local direct-ingress fallback.
  let origin: string | null = null;
  let relayEnabled = enabled;
  let relayAccountActive = true;
  let relayConnected = false;
  let relayRemoved = false;
  let relayCredentialReplaced = false;
  let relayPublicOrigin: { readonly hostId: string; readonly url: string } | null = null;

  const configuredRelayOrigin = normalizeHttpOrigin(
    relayOptions.relayOrigin !== undefined
      ? relayOptions.relayOrigin
      : (envRecord.OPENBOT_WEBHOOK_RELAY_URL ?? envRecord.T3CODE_RELAY_URL),
  );
  const resolveHostId = (): string | null =>
    relayOptions.hostId
      ? relayOptions.hostId()
      : envRecord.OPENBOT_HOST_ID?.trim() || envRecord.T3CODE_HOST_ID?.trim() || null;
  const resolveMachineToken = (): string | null =>
    relayOptions.machineToken
      ? relayOptions.machineToken()
      : envRecord.OPENBOT_HOST_TOKEN?.trim() || envRecord.T3CODE_HOST_TOKEN?.trim() || null;
  const configuredPublicOrigin = normalizeHttpOrigin(
    envRecord.OPENBOT_PUBLIC_ORIGIN ?? envRecord.T3CODE_PUBLIC_URL,
  );
  const relayAccount: BotWebhookRelayAccount | null =
    relayOptions.account ??
    (configuredRelayOrigin !== null
      ? createHttpWebhookRelayAccount({
          relayOrigin: configuredRelayOrigin,
          machineToken: resolveMachineToken,
          httpFetch,
        })
      : null);

  const isRelayConfigured = (): boolean =>
    relayAccount !== null &&
    resolveHostId() !== null &&
    (relayOptions.account !== undefined || resolveMachineToken() !== null);

  const ensureRelayHost = Effect.fn("OpenBot.webhooks.ensureHost")(function* (
    replaceCredential: boolean,
  ): Effect.fn.Return<void> {
    if (!isRelayConfigured() || !relayAccount) return;
    if (relayOptions.ensureHost) {
      const registration = yield* relayOptions.ensureHost(replaceCredential);
      if (registration !== "unchanged") {
        relayRemoved = registration === "removed";
        relayConnected = registration === "registered";
      }
      return;
    }
    const hostId = resolveHostId();
    if (!hostId) return;
    const ticket = yield* relayAccount.issueRemoteHostTicket(hostId).pipe(Effect.result);
    if (Result.isSuccess(ticket)) {
      relayRemoved = false;
      relayConnected = true;
      const url = new URL(ticket.success.signalUrl);
      url.protocol = url.protocol === "ws:" ? "http:" : "https:";
      url.pathname = WebhookProtocol.WEBHOOK_EVENTS_PATH;
      url.search = "";
      url.hash = "";
      relayPublicOrigin = { hostId, url: url.toString() };
      return;
    }
    if (hasRelayAuthCode(ticket.failure, "host_removed")) {
      relayRemoved = true;
      relayConnected = false;
    }
  });

  const registerRelayRoute = Effect.fn("OpenBot.webhooks.registerRelayRoute")(function* (
    routeId: string,
  ): Effect.fn.Return<string, { readonly cause: Error }> {
    const domain = domains.domain.get();
    if (!isRelayConfigured() || !relayAccount) {
      if (domain) return webhookDomainUrl(domain, routeId);
      const effectiveOrigin = configuredPublicOrigin ?? origin;
      if (!effectiveOrigin) {
        return yield* Effect.fail({ cause: new Error("The HTTP listener is not ready.") });
      }
      return `${effectiveOrigin}${WebhookProtocol.WEBHOOK_EVENTS_PATH}/${encodeURIComponent(routeId)}`;
    }
    const hostId = resolveHostId();
    if (!hostId) {
      return yield* Effect.fail({
        cause: new Error("The public webhook route is unavailable on this host."),
      });
    }
    const register = relayAccount.registerWebhookRoute(hostId, routeId);
    yield* register.pipe(
      Effect.catch((failure) => {
        if (
          !hasRelayAuthCode(failure, "host_unauthorized") ||
          relayRemoved ||
          relayCredentialReplaced
        ) {
          return Effect.fail(failure);
        }
        relayCredentialReplaced = true;
        return ensureRelayHost(true).pipe(Effect.andThen(register));
      }),
    );
    relayRemoved = false;
    relayCredentialReplaced = false;
    relayConnected = true;
    if (domain !== null) return webhookDomainUrl(domain, routeId);
    if (relayPublicOrigin?.hostId !== hostId) {
      const ticket = yield* relayAccount.issueRemoteHostTicket(hostId);
      const url = new URL(ticket.signalUrl);
      url.protocol = url.protocol === "ws:" ? "http:" : "https:";
      url.pathname = WebhookProtocol.WEBHOOK_EVENTS_PATH;
      url.search = "";
      url.hash = "";
      relayPublicOrigin = { hostId, url: url.toString() };
    }
    return `${relayPublicOrigin.url}/${encodeURIComponent(routeId)}`;
  });

  const revokeRelayRoute = Effect.fn("OpenBot.webhooks.revokeRelayRoute")(function* (
    routeId: string,
  ): Effect.fn.Return<void, { readonly cause: Error }> {
    if (!isRelayConfigured() || !relayAccount) return;
    const hostId = resolveHostId();
    if (!hostId) return;
    yield* relayAccount.revokeWebhookRoute(hostId, routeId);
  });

  const open = yield* Effect.cached(
    Effect.gen(function* () {
      const key = yield* secrets.getOrCreateRandom("openbot-webhook-key", 32);
      return new HostEventsService({
        routines,
        workflows,
        agentKeys,
        cipher: routineCipher(key),
        eventFiles: files,
        domain: domains.domain,
        accountPrincipal: () => resolveHostId() ?? "t3-host",
        relay: {
          connected: () =>
            enabled &&
            relayEnabled &&
            (isRelayConfigured()
              ? relayConnected || domains.domain.get() !== null
              : domains.domain.get() !== null ||
                configuredPublicOrigin !== null ||
                origin !== null),
          removed: () => isRelayConfigured() && relayRemoved && !relayConnected,
          setEnabled(nextEnabled: boolean) {
            relayEnabled = nextEnabled;
            if (!nextEnabled) relayConnected = false;
          },
          setAccountActive(active: boolean) {
            relayAccountActive = active;
            relayRemoved = false;
            relayCredentialReplaced = false;
            if (!active) {
              relayEnabled = false;
              relayConnected = false;
            }
          },
          refresh() {
            if (!relayEnabled || !relayAccountActive) return;
          },
          ensureHost: () => ensureRelayHost(false),
          connectAgain: () =>
            (relayOptions.connectAgain ? relayOptions.connectAgain() : ensureRelayHost(true)).pipe(
              Effect.tap(() =>
                Effect.sync(() => {
                  relayCredentialReplaced = false;
                  relayPublicOrigin = null;
                }),
              ),
            ),
          revokeRoute: revokeRelayRoute,
          registerRoute: registerRelayRoute,
        },
      });
    }),
  );
  const getStatus = () => {
    const domain = domains.domain.get();
    const relayMode = isRelayConfigured();
    const effectiveOrigin = configuredPublicOrigin ?? origin;
    const url = domain
      ? webhookDomainUrl(domain, "").replace(/\/+$/u, "")
      : relayMode && relayPublicOrigin
        ? relayPublicOrigin.url.replace(/\/+$/u, "")
        : relayMode && configuredRelayOrigin
          ? `${configuredRelayOrigin}${WebhookProtocol.WEBHOOK_EVENTS_PATH}`
          : effectiveOrigin
            ? `${effectiveOrigin}${WebhookProtocol.WEBHOOK_EVENTS_PATH}`
            : null;
    const connected =
      enabled &&
      (relayMode ? relayConnected || domain !== null : domain !== null || effectiveOrigin !== null);
    return {
      enabled,
      connected,
      domain,
      url,
      mode: (relayMode ? "relay" : "local") as "local" | "relay",
    };
  };
  const connectAgain = Effect.fn("OpenBot.webhooks.connectAgain")(function* () {
    if (!enabled) return getStatus();
    if (isRelayConfigured()) {
      yield* (relayOptions.connectAgain ? relayOptions.connectAgain() : ensureRelayHost(true)).pipe(
        Effect.mapError(
          (error) =>
            new OpenBotChannelError({
              reason: "failed",
              message:
                error.cause instanceof Error
                  ? error.cause.message
                  : "Could not reconnect webhook relay.",
            }),
        ),
      );
      relayCredentialReplaced = false;
      relayPublicOrigin = null;
    }
    const events = yield* open.pipe(
      Effect.mapError(() => refused("The signing key store is unavailable.")),
    );
    const synced = yield* events.syncRoutes({ all: true }).pipe(
      Effect.mapError(
        (error) =>
          new OpenBotChannelError({
            reason: "failed",
            message: hostEventsFailureMessage(error) ?? "Could not reconnect webhook routes.",
          }),
      ),
    );
    if (!synced) {
      return yield* new OpenBotChannelError({
        reason: "failed",
        message: "The public webhook route is not ready. Check the host connection and try again.",
      });
    }
    return getStatus();
  });
  return {
    enabled,
    keys,
    routines,
    open,
    getStatus,
    connectAgain,
    list(target: OpenBotRoutineTarget): OpenBotWebhooks {
      const records = routines.list(ownerOf(target));
      return {
        enabled,
        domain: domains.domain.get(),
        routines: records.flatMap(
          ({
            id,
            name,
            instruction,
            active,
            timezone,
            limitPolicy,
            missedPolicy,
            runIn,
            trigger,
          }) =>
            trigger.kind == "webhook"
              ? [
                  {
                    id,
                    name,
                    instruction,
                    active,
                    timezone,
                    limitPolicy,
                    missedPolicy,
                    runIn,
                    trigger: {
                      kind: "webhook" as const,
                      eventType: trigger.eventType,
                      filters: trigger.filters,
                    },
                    url: trigger.url,
                  },
                ]
              : [],
        ),
      };
    },
    change: Effect.fn("OpenBot.webhooks.change")(function* ({
      target,
      change,
    }: OpenBotWebhookInput): Effect.fn.Return<OpenBotWebhookResult, OpenBotChannelError> {
      if (change._tag === "status") {
        return { _tag: "status", ...getStatus() };
      }
      if (change._tag === "connectAgain") {
        const status = yield* connectAgain();
        return { _tag: "status", ...status };
      }
      if (!enabled) return yield* refused("Webhook tasks are disabled by host policy.");
      const owner = ownerOf(target);
      if (!routines.ownerExists(owner)) return yield* refused("The webhook owner is unavailable.");
      const events = yield* open.pipe(
        Effect.mapError(() => refused("The signing key store is unavailable.")),
      );
      const apply = <A>(action: Effect.Effect<A, HostEventsFailure>) =>
        Effect.mapError(
          action,
          (error) =>
            new OpenBotChannelError({
              reason: "failed",
              message:
                hostEventsFailureMessage(error) ?? "The webhook change could not be applied.",
            }),
        );
      if (change._tag == "domain") {
        yield* apply(events.setWebhookDomain({ domain: change.domain }));
        domainChanged();
        return { _tag: "done" };
      }
      if (change._tag == "save") {
        const { _tag, routineId, trigger, limitPolicy, missedPolicy, runIn, ...fields } = change;
        if (owner.kind == "channel" && runIn != null)
          return yield* refused("Run location belongs to a bot routine.");
        if (trigger.kind == "webhook" && !trigger.filters.every(isEventFilter))
          return yield* refused("Invalid webhook filter.");
        if (
          trigger.kind == "schedule" &&
          (!routineId || routines.get(owner, routineId)?.trigger.kind != "webhook")
        )
          return yield* refused("Select a webhook to change to a schedule.");
        const { routine, secret, urlToken } = yield* apply(
          events.saveRoutine({
            ...fields,
            owner,
            ...(limitPolicy != null ? { limitPolicy } : {}),
            ...(missedPolicy != null ? { missedPolicy } : {}),
            ...(runIn != null ? { runIn } : {}),
            ...(routineId == null ? {} : { id: routineId }),
            trigger:
              trigger.kind == "webhook"
                ? { ...trigger, filters: [...trigger.filters] }
                : { kind: "schedule", schedule: trigger.schedule as RoutineSchedule },
          }),
        );
        const routineUrl = routine.trigger.kind == "webhook" ? routine.trigger.url : null;
        const urlWithSecret =
          routineUrl && urlToken
            ? WebhookProtocol.webhookUrlWithToken(routineUrl, urlToken)
            : undefined;
        const credentials = {
          secret,
          ...(urlToken === undefined ? {} : { urlToken }),
          ...(urlWithSecret === undefined ? {} : { urlWithSecret }),
        };
        return { _tag: "saved", routineId: routine.id, ...credentials };
      }
      const ref = { owner, id: change.routineId };
      if (routines.get(owner, ref.id)?.trigger.kind != "webhook")
        return yield* refused("Unknown webhook routine.");
      switch (change._tag) {
        case "activity":
          return {
            _tag: "activity",
            receipts: yield* apply(events.listActivity({ owner, routineId: ref.id })),
          };
        case "rotate": {
          const rotated = yield* apply(events.rotateSecret(ref));
          const current = routines.get(owner, ref.id);
          const routineUrl = current?.trigger.kind == "webhook" ? current.trigger.url : null;
          const urlWithSecret =
            routineUrl && rotated.urlToken
              ? WebhookProtocol.webhookUrlWithToken(routineUrl, rotated.urlToken)
              : undefined;
          const credentials = {
            ...rotated,
            ...(urlWithSecret === undefined ? {} : { urlWithSecret }),
          };
          return { _tag: "saved", routineId: ref.id, ...credentials };
        }
        case "give":
          return { _tag: "given", ...(yield* apply(events.giveSecretToAgent(ref))) };
        case "setSecret":
          yield* apply(events.setSecret({ ...ref, secret: change.secret }));
          break;
        case "sendTest":
          return { _tag: "tested", ...(yield* apply(events.sendTestEvent(ref))) };
        case "test":
          yield* apply(events.testRoutine(ref));
          break;
        case "delete":
          yield* apply(events.deleteRoutine(ref));
          yield* events.syncRoutes({ all: false });
          break;
      }
      return { _tag: "done" };
    }),
    bind: Effect.fn("OpenBot.webhooks.bind")(function* (address: string) {
      origin = address;
      if (routines.routes.list().length || routines.routes.pendingRevocations().length)
        yield* open.pipe(
          Effect.flatMap((events) => events.syncRoutes({ all: true })),
          Effect.catch(() => Effect.logWarning("Could not restore OpenBot webhook routes.")),
        );
    }),
    forget: Effect.fn("OpenBot.webhooks.forget")(function* (id: string) {
      for (const record of agents.listRecords(id)) {
        if (record.trigger.kind == "webhook") {
          yield* agents.deleteRoutine(id, record.id);
        }
      }
      yield* keys
        .removeAgent(id)
        .pipe(
          Effect.catch(() => Effect.logWarning("Could not remove the deleted bot's saved keys.")),
        );
    }),
  };
});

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
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import type { BotRegistry } from "./BotRegistry.ts";
import type { BotRoutines } from "./BotRoutines.ts";
import type { ChannelRoutines } from "./ChannelRoutines.ts";
import { routineCipher } from "./routineCipher.ts";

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
) {
  const path = yield* Path.Path;
  const secrets = yield* ServerSecretStore;
  const keys = new AgentApiKeys(path.join(stateDir, "openbot-keys"), vaultItems);
  const agentKeys = hostAgentWebhookKeys(keys, (id) => bots.get(id)?.name);
  const files = webhookEventFiles(path.join(stateDir, WEBHOOK_EVENT_FILES_DIRECTORY));
  const domains = hostWebhookDomain(path.join(stateDir, WEBHOOK_DOMAIN_PREFERENCE_FILE), fetch);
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

  // The host receives POSTs directly. Registration follows the bound port, including port 0.
  let origin: string | null = null;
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
        accountPrincipal: () => "t3-host",
        relay: {
          connected: () => enabled && origin != null,
          removed: () => false,
          setEnabled() {},
          setAccountActive() {},
          refresh() {},
          ensureHost: () => Effect.void,
          connectAgain: () => Effect.void,
          revokeRoute: () => Effect.void,
          registerRoute: (id) => {
            const domain = domains.domain.get();
            if (domain) return Effect.succeed(webhookDomainUrl(domain, id));
            if (!origin)
              return Effect.fail({ cause: new Error("The HTTP listener is not ready.") });
            return Effect.succeed(`${origin}${WebhookProtocol.WEBHOOK_EVENTS_PATH}/${id}`);
          },
        },
      });
    }),
  );
  const getStatus = () => {
    const domain = domains.domain.get();
    const url = domain
      ? webhookDomainUrl(domain, "").replace(/\/+$/u, "")
      : origin
        ? `${origin}${WebhookProtocol.WEBHOOK_EVENTS_PATH}`
        : null;
    return {
      enabled,
      connected: enabled && (domain !== null || origin !== null),
      domain,
      url,
      mode: "local" as const,
    };
  };
  const connectAgain = Effect.fn("OpenBot.webhooks.connectAgain")(function* () {
    if (!enabled) return getStatus();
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

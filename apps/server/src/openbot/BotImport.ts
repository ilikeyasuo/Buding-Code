import { OpenBotBotError } from "@t3tools/contracts/openbot";
import { OPENBOT_LOCAL_MEMBER_ID } from "@t3tools/contracts/openbotChannels";
import type { OpenBotImportInput, OpenBotImportResult } from "@t3tools/contracts/openbotImport";
import {
  AgentImportService,
  HOST_AGENT_LIMIT_DEFAULT,
  parseApplyAgentImportInput,
  type AgentImportAgents,
  type HermesImportAgents,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import type * as Semaphore from "effect/Semaphore";
import * as ServerConfig from "../config.ts";
import { makeHermesImport } from "./BotHermesImport.ts";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

const failure = (cause: unknown) =>
  new OpenBotBotError({
    reason: "failed",
    message:
      cause instanceof Error && !("code" in cause)
        ? cause.message
        : "Could not import this OpenBot archive.",
  });

export const makeBotImport = Effect.fn("OpenBot.makeBotImport")(function* (
  channels: OpenBotChannels["Service"],
  profiles: Pick<
    AgentImportAgents,
    "listAgents" | "createAgentProfile" | "setAvatar" | "createRoutine" | "deleteAgent"
  > &
    Pick<HermesImportAgents, "updateAgent" | "listRoutines">,
  gate: Semaphore.Semaphore,
) {
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const path = yield* Path.Path;
  const { botMemories, service, routines, skills } = channels;
  const effectiveTimezone = () =>
    channels.adminPolicies?.effectiveTimezone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const agents = {
    ...profiles,
    agentLimit: () => channels.adminPolicies?.effectiveMaxAgents() ?? HOST_AGENT_LIMIT_DEFAULT,
    memoryLimit: () => botMemories.actions.limit(),
    createMemory: (input) => botMemories.actions.create(input),
    initializeMemorySelection: (id) => botMemories.actions.initializeSelection(id),
    listMemories: (id) => botMemories.list(id),
  } satisfies Omit<HermesImportAgents, "listMcpServers" | "saveMcpServer"> &
    Pick<AgentImportAgents, "setAvatar">;
  const library: ConstructorParameters<typeof AgentImportService>[1] = {
    library: () => skills.library,
    installLocal: (input) => skills.market.installLocal(input),
  };
  const importer = new AgentImportService(
    {
      ...agents,
      channels: service,
      createChannelMemory: (input) => service.createMemory(input),
      createChannelRoutine: (input) => routines.create(input),
      deleteChannel: (id) => service.deleteChannel(id),
    },
    library,
    () => ({ id: OPENBOT_LOCAL_MEMBER_ID, name: "You" }),
    effectiveTimezone,
    path.join(stateDir, "openbot-import-uploads"),
  );
  const hermes = yield* makeHermesImport(
    agents,
    library,
    channels,
    path.join(stateDir, "openbot-hermes-imports-v1.json"),
    effectiveTimezone,
  );
  return Effect.fn("OpenBot.importArchive")(function* (
    input: OpenBotImportInput,
    owner: string,
    viewer: { readonly id: string; readonly name: string; readonly admin: boolean },
  ): Effect.fn.Return<OpenBotImportResult, OpenBotBotError> {
    const fromArchive = <T>(task: Effect.Effect<T, { cause: unknown }>) =>
      task.pipe(Effect.mapError((error) => failure(error.cause)));
    switch (input._tag) {
      case "readHermes":
      case "discardHermes":
      case "applyHermes":
        return yield* hermes(input, owner, viewer).pipe(gate.withPermits(1));
      case "open":
        return {
          _tag: "opened",
          uploadId: yield* fromArchive(importer.openUpload(input.size, owner)),
        };
      case "part": {
        const received = yield* fromArchive(
          importer.writeUpload(
            input.uploadId,
            input.offset,
            () => Promise.resolve(input.bytes),
            owner,
          ),
        );
        return { _tag: "received", received };
      }
      case "preview": {
        const preview = yield* fromArchive(importer.stageParts(input.uploadId, owner));
        // Like OpenBot's remote preview, leave full-size avatar bytes on the host.
        return {
          _tag: "preview",
          ...preview,
          agents: preview.agents.map(({ avatarUrl: _, ...agent }) => agent),
        };
      }
      case "discard":
        yield* fromArchive(importer.discard(input.token, owner));
        return { _tag: "discarded" };
      case "apply": {
        const selection = yield* Effect.try({
          try: () => parseApplyAgentImportInput(input),
          catch: failure,
        });
        const result = yield* fromArchive(
          importer.apply(selection, {
            owner,
            actor: { id: viewer.id, name: viewer.name },
            timezone: input.timezone.trim() || effectiveTimezone(),
            reviseSkills: viewer.admin,
          }),
        ).pipe(gate.withPermits(1));
        yield* skills.refresh;
        yield* PubSub.publish(channels.events, { type: "bots" });
        return {
          _tag: "imported",
          ...result,
          agents: result.agents.map(({ id, name }) => ({ id, name })),
        };
      }
    }
  });
});

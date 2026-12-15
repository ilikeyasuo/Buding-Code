import {
  OPENBOT_LOCAL_MEMBER_ID,
  OpenBotBotError,
  type OpenBotImportInput,
  type OpenBotImportResult,
} from "@t3tools/contracts";
import {
  AgentImportService,
  HOST_AGENT_LIMIT_DEFAULT,
  parseApplyAgentImportInput,
  type AgentImportAgents,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import type * as Semaphore from "effect/Semaphore";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

const failure = (cause: unknown) =>
  new OpenBotBotError({
    reason: "failed",
    message:
      cause instanceof Error && !("code" in cause)
        ? cause.message
        : "Could not import this OpenBot archive.",
  });

export function makeBotImport(
  channels: OpenBotChannels["Service"],
  profiles: Pick<
    AgentImportAgents,
    "listAgents" | "createAgentProfile" | "setAvatar" | "createRoutine" | "deleteAgent"
  >,
  directory: string,
  gate: Semaphore.Semaphore,
) {
  const { botMemories, service, routines, skills } = channels;
  const importer = new AgentImportService(
    {
      ...profiles,
      agentLimit: () => HOST_AGENT_LIMIT_DEFAULT,
      memoryLimit: () => botMemories.actions.limit(),
      createMemory: (input) => botMemories.actions.create(input),
      initializeMemorySelection: (id) => botMemories.actions.initializeSelection(id),
      channels: service,
      createChannelMemory: (input) => service.createMemory(input),
      createChannelRoutine: (input) => routines.create(input),
      deleteChannel: (id) => service.deleteChannel(id),
    },
    {
      library: () => skills.library,
      installLocal: (input) => skills.market.installLocal(input),
    },
    () => ({ id: OPENBOT_LOCAL_MEMBER_ID, name: "You" }),
    undefined,
    directory,
  );
  return Effect.fn("OpenBot.importArchive")(function* (
    input: OpenBotImportInput,
    owner: string,
    viewer: { readonly id: string; readonly name: string; readonly admin: boolean },
  ): Effect.fn.Return<OpenBotImportResult, OpenBotBotError> {
    const fromArchive = <T>(task: Effect.Effect<T, { cause: unknown }>) =>
      task.pipe(Effect.mapError((error) => failure(error.cause)));
    switch (input._tag) {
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
            timezone: input.timezone,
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
}

import { suggestMcpServerName, type McpServerTransport } from "@t3tools/contracts/agentTools";
import { OpenBotBotError } from "@t3tools/contracts/openbot";
import { OPENBOT_LOCAL_MEMBER_ID } from "@t3tools/contracts/openbotChannels";
import type { OpenBotImportInput, OpenBotImportResult } from "@t3tools/contracts/openbotImport";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  HermesImportService,
  INPUT_LIMITS,
  hermesRoot,
  isMcpServerConfig,
  profileRoot,
  mcpConfigErrors,
  normalizeMcpConfig,
  parseApplyHermesImportInput,
  type HermesImportAgents,
} from "@t3tools/openbot-vendor";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { hermesDuties } from "@t3tools/shared/openbotProfile";
import * as Cache from "effect/Cache";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import { ServerSettingsService } from "../serverSettings.ts";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

type HermesInput = Extract<
  OpenBotImportInput,
  { _tag: "readHermes" | "applyHermes" | "discardHermes" }
>;
type Preview = Extract<OpenBotImportResult, { _tag: "hermesPreview" }>;
type Staged = {
  readonly viewerId: string;
  readonly service: HermesImportService;
  readonly preview: Preview;
  readonly projects: ReadonlyMap<string, string | undefined>;
  readonly warnings: string[];
};

const failure = (message: string) => new OpenBotBotError({ reason: "failed", message });
const closed = () => failure("The Hermes profiles are no longer open. Read them again.");

// Use the same T3 name on every import, including when Hermes names contain spaces.
const mcpName = (name: string) => suggestMcpServerName(name, new Set());

// A project can turn on an inherited server by name, including one added after the override.
function existingNames(settings: ServerSettings) {
  const names = new Set(Object.keys(settings.mcpServers));
  for (const project of Object.values(settings.projectSettingsOverrides))
    for (const name of Object.keys(project.mcpServers ?? {})) names.add(name);
  return names;
}

// Only names participate in OpenBot's collision checks. Never stage another server's credentials.
const mcpNames = (names: ReadonlySet<string>): ReturnType<HermesImportAgents["listMcpServers"]> =>
  [...names].map((name) => ({
    name,
    id: name,
    enabled: false,
    transport: "stdio",
    command: "",
    args: [],
    env: [],
    envPassthrough: [],
    workingDirectory: "",
    url: "",
    headers: [],
  }));

export const makeHermesImport = Effect.fn("OpenBot.makeHermesImport")(function* (
  agents: Omit<HermesImportAgents, "listMcpServers" | "saveMcpServer">,
  skills: ConstructorParameters<typeof HermesImportService>[1],
  channels: OpenBotChannels["Service"],
  linksPath: string,
  effectiveTimezone: () => string = () =>
    channels.adminPolicies?.effectiveTimezone() ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
) {
  const settings = yield* ServerSettingsService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = yield* HostProcess.HomeDirectory;
  const platform = yield* HostProcess.Platform;
  // The native importer holds just one preview. Give each authenticated session its own instance.
  const staged = yield* Cache.make<string, Staged, OpenBotBotError>({
    capacity: 4,
    timeToLive: "30 minutes",
    lookup: () => Effect.fail(closed()),
  });
  const saveMcpServer = Effect.fn("OpenBot.importHermesMcp")(
    function* (input: Parameters<HermesImportAgents["saveMcpServer"]>[0], warnings: string[]) {
      const config = normalizeMcpConfig(input);
      const [problem] = Object.values(mcpConfigErrors(config));
      if (problem) return yield* failure(problem);
      if (!isMcpServerConfig(config)) return yield* failure("Invalid MCP server settings.");
      const current = yield* settings.getSettings;
      if (Object.keys(current.mcpServers).length >= INPUT_LIMITS.mcpServers)
        return yield* failure("The MCP server limit has been reached.");
      const name = mcpName(config.name);
      if (existingNames(current).has(name))
        return yield* failure("An MCP server with this name already exists.");
      const placeholder = ({ key }: { key: string }) => ({ name: key, value: "", sensitive: true });
      const directory = config.workingDirectory;
      const cwd =
        directory == "~" ||
        directory.startsWith("~/") ||
        (platform == "win32" && directory.startsWith("~\\"))
          ? path.join(home, directory.slice(2))
          : directory;
      const transport: McpServerTransport =
        config.transport == "stdio"
          ? {
              type: "stdio",
              command: config.command,
              ...(cwd ? { cwd } : {}),
              args: config.args,
              env: config.env.map(placeholder),
            }
          : { type: "http", url: config.url, headers: config.headers.map(placeholder) };
      yield* settings.updateSettings({ mcpServers: { [name]: { enabled: false, transport } } });
      if (name != config.name)
        warnings.push(`The MCP server "${config.name}" was saved as "${name}".`);
      if (cwd)
        warnings.push(
          `The MCP server "${name}" uses a custom working directory. Some providers ignore it.`,
        );
    },
    Effect.mapError((cause) => ({ cause })),
  );

  // A previous import's workspace can now contain links written by the bot.
  const checkTarget = Effect.fn("OpenBot.checkHermesTarget")(function* (
    id: string,
    projectId: string | undefined,
  ) {
    const bot = channels.bots.get(id);
    if (!bot || bot.projectId != projectId || !bot.workspacePath) return yield* closed();
    for (const relative of [
      "",
      "imported",
      "imported/hermes",
      "imported/hermes/SOUL.md",
      ".openbot",
      ".openbot/import-skills",
    ]) {
      const info = yield* fs.lstat(path.join(bot.workspacePath, relative)).pipe(
        Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed(null)),
        Effect.mapError(() => failure("Could not check the bot's workspace.")),
      );
      if (info?.type == "SymbolicLink")
        return yield* failure("The Hermes import points outside the bot's workspace.");
    }
  });

  return Effect.fn("OpenBot.importHermes")(function* (
    input: HermesInput,
    owner: string,
    viewer: { readonly id: string; readonly admin: boolean },
  ): Effect.fn.Return<OpenBotImportResult, OpenBotBotError> {
    if (!viewer.admin) return yield* failure("Hermes import requires administrator access.");
    if (input._tag == "readHermes") {
      if (
        input.directory != null &&
        (viewer.id != OPENBOT_LOCAL_MEMBER_ID || !path.isAbsolute(input.directory))
      )
        return yield* failure("Choose a Hermes folder on the local desktop.");
      const root =
        input.directory == null
          ? hermesRoot(yield* HostProcess.Environment, home, platform)
          : profileRoot(input.directory);
      const names = existingNames(
        yield* settings.getSettings.pipe(
          Effect.mapError(() => failure("Could not read MCP server settings.")),
        ),
      );
      const warnings: string[] = [];
      const service = new HermesImportService(
        {
          ...agents,
          createAgentProfile: (profile) =>
            agents.createAgentProfile({
              ...profile,
              description: hermesDuties(profile.description),
            }),
          updateAgent: (profile) =>
            agents.updateAgent(
              profile.description == null
                ? profile
                : {
                    ...profile,
                    description: hermesDuties(profile.description),
                  },
            ),
          listMcpServers: () => mcpNames(names),
          saveMcpServer: (server) => saveMcpServer(server, warnings),
        },
        skills,
        linksPath,
        effectiveTimezone,
      );
      const read = yield* service
        .stage(root)
        .pipe(Effect.mapError(() => failure("The Hermes folder could not be read.")));
      if (!read) {
        if (input.directory != null)
          return yield* failure(
            "This folder has no Hermes profiles. Choose the folder containing config.yaml or SOUL.md.",
          );
        yield* Cache.invalidate(staged, owner);
        return { _tag: "hermesMissing", home: viewer.id == OPENBOT_LOCAL_MEMBER_ID ? root : null };
      }
      for (const profile of read.profiles)
        for (const item of profile.items)
          if (
            item.kind == "mcpServer" &&
            item.status == "approve" &&
            item.names.some((name) => names.has(mcpName(name)))
          ) {
            item.status = "skipped";
            item.reason = "mcpNameTaken";
          }
      const preview: Preview = { _tag: "hermesPreview", ...read };
      const projects = new Map<string, string | undefined>();
      for (const { agent } of preview.profiles)
        if (agent) projects.set(agent.id, channels.bots.get(agent.id)?.projectId);
      yield* Cache.set(staged, owner, {
        viewerId: viewer.id,
        service,
        preview,
        projects,
        warnings,
      });
      return preview;
    }

    const slot = Option.getOrUndefined(yield* Cache.getSuccess(staged, owner));
    if (!slot || slot.viewerId != viewer.id || slot.preview.token != input.token)
      return yield* closed();
    if (input._tag == "discardHermes") {
      yield* Cache.invalidate(staged, owner);
      yield* slot.service.discard(input.token);
      return { _tag: "discarded" };
    }
    const selection = yield* Effect.try({
      try: () => parseApplyHermesImportInput(input),
      catch: () => failure("Invalid Hermes profile selection."),
    });
    const creates = new Set<string>();
    for (const { key, allow } of selection.profiles) {
      const profile = slot.preview.profiles.find((entry) => entry.key == key);
      if (
        !profile ||
        allow.some((id) => !profile.items.some((item) => item.id == id && item.status == "approve"))
      )
        return yield* failure("Only reviewed Hermes profiles and approvals can be imported.");
      if (profile.agent) yield* checkTarget(profile.agent.id, slot.projects.get(profile.agent.id));
      else creates.add(profile.path);
    }
    const result = yield* slot.service
      .apply(selection)
      .pipe(
        Effect.mapError(({ cause }) =>
          failure(
            cause instanceof Error && !("code" in cause)
              ? cause.message
              : "Could not import Hermes profiles.",
          ),
        ),
      );
    yield* Cache.invalidate(staged, owner);
    // A second device must review the new target before it can update an existing bot.
    if (creates.size)
      for (const [session, other] of yield* Cache.entries(staged))
        if (other.preview.profiles.some((profile) => creates.has(profile.path)))
          yield* Cache.invalidate(staged, session);
    yield* channels.skills.refresh;
    yield* PubSub.publish(channels.events, { type: "bots" });
    return {
      _tag: "imported",
      ...result,
      warnings: [...result.warnings, ...slot.warnings],
      agents: result.agents.map(({ id, name }) => ({ id, name })),
    };
  });
});

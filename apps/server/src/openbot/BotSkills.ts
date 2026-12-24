import { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  OpenBotBotError,
  type OpenBotSkillChange,
  type OpenBotSkillRef,
  type OpenBotSkills,
} from "@t3tools/contracts/openbot";
import type { ServerSettings } from "@t3tools/contracts/settings";
import {
  type ChannelHooks,
  type ConversationMessage,
  type OpenBotDatabase,
  type SkillReviewInput,
  type SkillReviewSuggestion,
  INPUT_LIMITS,
  LocalSkillLibrary,
  githubSkillSource,
  parseGithubSkillId,
  SkillMarketplaceService,
  SkillWriterResult,
  extractJsonObject,
  isLocalSkillId,
  localSkillLearner,
  localSkillTools,
  runLocalSkillTool,
  redactSecrets,
  revisionKeepsSkill,
  skillWriterPrompt,
  writerCanRevise,
} from "@t3tools/openbot-vendor";
import { decodePluginCatalog, type PluginCatalog } from "@t3tools/openbot-vendor/plugins";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { makeBotMarketplaceAccount } from "./BotMarketplaceAccount.ts";
import type { BotRegistry } from "./BotRegistry.ts";
import type { ChannelThreads } from "./ChannelThreads.ts";

const ALLOWED_GITHUB_REDIRECT_HOSTS: ReadonlySet<string> = new Set([
  "api.github.com",
  "raw.githubusercontent.com",
  "github.com",
  "codeload.github.com",
  "objects.githubusercontent.com",
]);
const MAX_GITHUB_REDIRECTS = 5;

const isRedirectStatus = (status: number): boolean =>
  status === 301 || status === 302 || status === 303 || status === 307 || status === 308;

/**
 * Follows GitHub redirects (e.g. renamed repositories returning 301) while validating every
 * redirect hop stays on HTTPS and an allowlisted GitHub host.
 */
export async function fetchGithubWithSafeRedirects(
  fetchImpl: typeof globalThis.fetch,
  url: string,
  init?: RequestInit,
): Promise<Response> {
  let currentUrl = url;
  for (let hop = 0; hop <= MAX_GITHUB_REDIRECTS; hop += 1) {
    const parsedCurrent = URL.parse(currentUrl);
    if (
      !parsedCurrent ||
      parsedCurrent.protocol !== "https:" ||
      !ALLOWED_GITHUB_REDIRECT_HOSTS.has(parsedCurrent.hostname.toLowerCase())
    ) {
      throw new Error(`Blocked GitHub skill request to disallowed host: ${currentUrl}`);
    }
    const response = await fetchImpl(currentUrl, {
      ...init,
      redirect: "manual",
      credentials: "omit",
    });
    if (!isRedirectStatus(response.status)) {
      return response;
    }
    const location = response.headers.get("location");
    if (!location) {
      throw new Error("GitHub redirect response was missing a Location header.");
    }
    const nextUrl = URL.parse(location, currentUrl);
    if (
      !nextUrl ||
      nextUrl.protocol !== "https:" ||
      !ALLOWED_GITHUB_REDIRECT_HOSTS.has(nextUrl.hostname.toLowerCase())
    ) {
      throw new Error(`Blocked GitHub redirect to disallowed host: ${nextUrl?.host ?? location}`);
    }
    currentUrl = nextUrl.href;
  }
  throw new Error("Too many GitHub redirects.");
}

export function formatPendingSkillSuggestionNote(
  target: { readonly action: "create" } | { readonly action: "update"; readonly skillId: string },
  question: string,
  clearedChatBlocks: readonly string[] = [],
): string {
  const save =
    target.action === "create"
      ? "make the skill with create_skill."
      : `read skill ${target.skillId} with read_local_skill, change it with revise_skill. revise_skill installs the new revision for you.`;
  return [
    "After your last answer, a review of this chat asked the user this question in your name:",
    "--- suggestion ---",
    question,
    "--- end suggestion ---",
    ...clearedChatBlocks,
    `If the user's message below agrees, ${save} Write it from this chat and follow openbot-skill-creator:`,
    "- Write the procedure first: the steps in their order, with the commands, tools and decision points that worked. Attach each pitfall to its step, as a rule with one clause of why.",
    "- Keep the rules general: no dates, PR or issue numbers, or quotes of the user, and no failed attempts as a method.",
    "- Do not repeat what the workspace instructions or the tool descriptions already say.",
    "- When the skill says something wrong, change that sentence; state each lesson once.",
    "If the user declines, or writes about something else, do not save it and do not ask again.",
  ].join("\n");
}

export interface BotSkillsViewer {
  readonly id?: string | undefined;
  readonly admin: boolean;
  readonly hiddenAgentIds?: ReadonlySet<string> | undefined;
}

export interface BotSkillsOptions {
  readonly refreshAgentRuntime?: ((botId: string) => Effect.Effect<void>) | undefined;
  readonly pluginCatalog?: (() => Effect.Effect<PluginCatalog | null>) | undefined;
}

const decodeWritten = Schema.decodeUnknownEffect(SkillWriterResult);
const failure = (message: string) => new OpenBotBotError({ reason: "failed", message });
const isBotError = Schema.is(OpenBotBotError);
function skillError(error: unknown) {
  if (isBotError(error)) return error;
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  return failure(cause instanceof Error ? cause.message : "Could not change this skill.");
}

export const makeBotSkills = Effect.fn("BotSkills.make")(function* (
  root: string,
  database: OpenBotDatabase,
  bots: BotRegistry,
  mode: () => ServerSettings["openbotSkillLearning"],
  hooks: ChannelHooks,
  reviewChat: ChannelThreads["Service"]["reviewChat"],
  notifyChat: (botId: string) => Effect.Effect<void>,
  options?: BotSkillsOptions,
) {
  const db = database.connection;
  db.exec(`CREATE TABLE IF NOT EXISTS t3_bot_skill_suggestions(
 id TEXT PRIMARY KEY,bot_id TEXT NOT NULL,thread_id TEXT NOT NULL, first_message TEXT NOT NULL,
 last_message TEXT NOT NULL, name TEXT NOT NULL,message TEXT NOT NULL,skill_id TEXT,revision INTEGER,
 pending INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS t3_bot_skill_history ON t3_bot_skill_suggestions(bot_id,pending)`);
  const pending = db.prepare(
    "SELECT * FROM t3_bot_skill_suggestions WHERE bot_id=? AND pending=1 ORDER BY rowid DESC",
  );
  const latest = db.prepare(
    "SELECT id,name,message,skill_id FROM t3_bot_skill_suggestions WHERE bot_id=? AND thread_id=? AND pending=1 ORDER BY rowid DESC LIMIT 1",
  );
  const suggestion = (botId: string, threadId: ThreadId) => {
    const row = latest.get(botId, threadId);
    return row
      ? { id: String(row.id), name: String(row.name), message: String(row.message) }
      : undefined;
  };
  const clearThreadPending = db.prepare(
    "UPDATE t3_bot_skill_suggestions SET pending=0 WHERE bot_id=? AND thread_id=? AND pending=1",
  );
  const pendingSuggestionNote = (botId: string, threadId: ThreadId): string | null => {
    const row = latest.get(botId, threadId);
    if (!row) return null;
    clearThreadPending.run(botId, threadId);
    const target =
      row.skill_id == null
        ? ({ action: "create" } as const)
        : ({ action: "update", skillId: String(row.skill_id) } as const);
    return formatPendingSkillSuggestionNote(target, String(row.message));
  };
  const clearPendingSuggestion = (botId: string, threadId: ThreadId): void => {
    clearThreadPending.run(botId, threadId);
  };
  const find = db.prepare(
    "SELECT * FROM t3_bot_skill_suggestions WHERE bot_id=? AND id=? AND pending=1",
  );
  const prune = db.prepare(`DELETE FROM t3_bot_skill_suggestions
    WHERE bot_id=? AND thread_id=? AND pending=0 AND rowid NOT IN (
      SELECT rowid FROM t3_bot_skill_suggestions WHERE bot_id=? AND thread_id=? ORDER BY rowid DESC LIMIT 5
    )`);
  const finish = db.prepare(
    "UPDATE t3_bot_skill_suggestions SET pending=0 WHERE bot_id=? AND id=?",
  );
  const previous = db.prepare(
    "SELECT message FROM t3_bot_skill_suggestions WHERE bot_id=? AND thread_id=? ORDER BY rowid DESC LIMIT 5",
  );
  const insert = db.prepare(
    "INSERT INTO t3_bot_skill_suggestions(id,bot_id,thread_id,first_message,last_message,name,message,skill_id,revision,pending) VALUES(?,?,?,?,?,?,?,?,?,?)",
  );
  const events = yield* PubSub.unbounded<void>();
  const random = yield* SecureRandom.SecureRandom;
  const writes = Semaphore.makeUnsafe(1);
  // Legacy projects without a workspace must never resolve managed skill paths against the server cwd.
  const agents = () => bots.list().filter((agent) => agent.workspacePath.length > 0);
  const library = new LocalSkillLibrary(root, agents);
  const fetch = yield* FetchHttpClient.Fetch;
  const marketplace = yield* makeBotMarketplaceAccount();
  const refreshRuntime = (agentId: string) =>
    (options?.refreshAgentRuntime?.(agentId) ?? Effect.void).pipe(
      Effect.ensuring(PubSub.publish(events, undefined)),
    );
  const market = new SkillMarketplaceService(
    marketplace.api,
    agents,
    refreshRuntime,
    library,
    githubSkillSource((url, init) => fetchGithubWithSafeRedirects(fetch, url, init)),
  );
  const github = Effect.fn("BotSkills.github")((link: string) =>
    market.readGithub(link).pipe(Effect.mapError(skillError)),
  );
  const pluginCatalog = Effect.fn("BotSkills.pluginCatalog")(function* (): Effect.fn.Return<
    PluginCatalog | null,
    OpenBotBotError
  > {
    if (options?.pluginCatalog) {
      return yield* options.pluginCatalog().pipe(Effect.orElseSucceed(() => null));
    }
    return yield* marketplace.api
      .requestAuthorized("/v1/plugins/catalog", { method: "GET" }, decodePluginCatalog)
      .pipe(Effect.orElseSucceed(() => null));
  });
  const learner = localSkillLearner(market);
  const readSkill = Effect.fn("BotSkills.readSkill")(learner.read, Effect.mapError(skillError));
  const saveSkill = Effect.fn("BotSkills.saveSkill")(learner.save, Effect.mapError(skillError));
  const requireBot = Effect.fn("BotSkills.requireBot")(function* (botId: string) {
    const bot = bots.get(botId);
    if (!bot?.workspacePath) return yield* failure("This bot needs a workspace for skills.");
    return bot;
  });
  const requireAdminViewer = Effect.fn("BotSkills.requireAdminViewer")(function* (
    viewer: BotSkillsViewer | undefined,
  ) {
    if (viewer && !viewer.admin) {
      return yield* failure("Administrator access is required to manage skills.");
    }
  });
  const listLibrary = Effect.fn("BotSkills.listLibrary")(function* (viewer?: BotSkillsViewer) {
    yield* requireAdminViewer(viewer);
    const hiddenAgentIds = viewer?.hiddenAgentIds;
    const items = yield* market.listLibrary().pipe(Effect.mapError(skillError));
    if (!hiddenAgentIds || hiddenAgentIds.size === 0) return items;
    return items.filter((skill) => !skill.agentIds.some((agentId) => hiddenAgentIds.has(agentId)));
  });
  const deleteLibrary = Effect.fn("BotSkills.deleteLibrary")(
    function* (skillIds: readonly string[], viewer?: BotSkillsViewer) {
      yield* requireAdminViewer(viewer);
      const visible = yield* listLibrary(viewer);
      const visibleIds = new Set(visible.map((skill) => skill.id));
      if (!skillIds.every((skillId) => visibleIds.has(skillId))) {
        return yield* failure("Local skill not found.");
      }
      yield* market
        .deleteLibrarySkills(skillIds)
        .pipe(Effect.mapError(skillError), writes.withPermits(1));
    },
    Effect.tap(() => PubSub.publish(events, undefined)),
  );
  const read = Effect.fn("BotSkills.read")(function* (botId: string) {
    yield* requireBot(botId);
    const installed = new Map(
      (yield* market.listInstalled(botId)).map((skill) => [skill.skillId, skill]),
    );
    const skills: Array<OpenBotSkills["skills"][number]> = (yield* library.list()).map(
      ({ id, name, description, version }) => {
        const item = installed.get(id);
        return {
          id,
          name,
          description,
          version,
          installed: item
            ? { version: item.installedVersion, enabled: item.enabled != false, state: item.state }
            : null,
        };
      },
    );
    for (const item of installed.values()) {
      if (item.origin === "marketplace") {
        skills.push({
          id: item.skillId,
          ...(parseGithubSkillId(item.skillId)
            ? { github: true as const }
            : { marketplace: true as const }),
          name: item.name,
          description: item.description ?? "",
          version: item.availableVersion,
          installed: {
            version: item.installedVersion,
            enabled: item.enabled != false,
            state: item.state,
          },
        });
      } else if (item.origin === "workspace") {
        skills.push({
          id: item.skillId,
          workspace: true as const,
          ...(item.location ? { location: item.location } : {}),
          ...(item.problem ? { problem: item.problem } : {}),
          name: item.name,
          description: item.description ?? "",
          version: item.availableVersion,
          installed: {
            version: item.installedVersion,
            enabled: item.enabled != false,
            state: item.state,
          },
        });
      }
    }
    const suggestions = pending
      .all(botId)
      .map((row) => ({ id: String(row.id), name: String(row.name), message: String(row.message) }));
    return { skills, suggestions } satisfies OpenBotSkills;
  }, Effect.mapError(skillError));
  const text = Effect.fn("BotSkills.text")(function* ({ skillId, version }: OpenBotSkillRef) {
    if (!isLocalSkillId(skillId)) return yield* failure("Invalid local skill ID.");
    const { description, instructions } = yield* library.get(skillId, version);
    return { description, instructions };
  }, Effect.mapError(skillError));
  const live = (botId: string) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(events);
        return Stream.concat(
          Stream.fromEffect(read(botId)),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => read(botId))),
        );
      }),
    );
  const enabled = (botId: string) => mode() != "off" && Boolean(bots.get(botId)?.workspacePath);
  const input = Effect.fn("BotSkills.input")(function* (botId: string, threadId: ThreadId) {
    if (!enabled(botId)) return;
    const skills = yield* market.listInstalledForChatTags(botId);
    return {
      skills: skills.map(({ skillId, name, description }) => ({
        skillId,
        name: redactSecrets(name),
        description: description == null ? undefined : redactSecrets(description),
      })),
      earlierSuggestions: previous.all(botId, threadId).map((row) => String(row.message)),
      automatic: mode() == "automatic",
      canCreate: (yield* market.lockedSkillIds(botId)).length < INPUT_LIMITS.agentSkills,
    } satisfies SkillReviewInput;
  });
  const write = Effect.fn("BotSkills.write")(function* (
    botId: string,
    suggestion: SkillReviewSuggestion,
    revision: number | null,
    messages: readonly ConversationMessage[],
    decision?: string,
  ) {
    const bot = yield* requireBot(botId);
    const agent = agents().find((agent) => agent.id == botId);
    if (!agent || !enabled(botId)) return yield* failure("Skill learning is unavailable.");
    const skillId = suggestion.action == "update" ? suggestion.skillId : undefined;
    const current = skillId ? yield* readSkill(skillId) : undefined;
    if (
      current &&
      (current.revision != revision ||
        !writerCanRevise(current) ||
        redactSecrets(current.description) != current.description ||
        redactSecrets(current.instructions) != current.instructions)
    )
      return yield* failure("This skill has changed or cannot be safely revised.");
    const prompt = skillWriterPrompt(agent, suggestion, messages, current);
    const answer = yield* hooks
      .generate(agent, prompt, [], true)
      .pipe(Effect.timeout("120 seconds"));
    const written = yield* Effect.try({
      try: () => extractJsonObject(answer),
      catch: skillError,
    }).pipe(Effect.flatMap(decodeWritten));
    if (current && !revisionKeepsSkill(current, written.instructions))
      return yield* failure("The revision would drop part of the skill.");
    const content = {
      description: redactSecrets(written.description),
      instructions: redactSecrets(written.instructions),
    };
    return yield* Effect.gen(function* () {
      if (
        bots.get(botId)?.workspacePath != bot.workspacePath ||
        !enabled(botId) ||
        (decision ? !find.get(botId, decision) : mode() != "automatic")
      )
        return yield* failure("This suggestion is no longer available.");
      if (
        skillId &&
        current &&
        (yield* market.installedRevision(botId, skillId)) != current.revision
      )
        return yield* failure("The installed skill has changed.");
      yield* saveSkill(
        botId,
        skillId && current
          ? { action: "update", skillId, expectedRevision: current.revision, ...content }
          : { action: "create", name: suggestion.name, ...content },
      );
      if (decision) finish.run(botId, decision);
    }).pipe(writes.withPermits(1));
  });
  const learn = Effect.fn("BotSkills.learn")(function* (
    botId: string,
    threadId: ThreadId,
    lesson: SkillReviewSuggestion,
    automatic: boolean,
    messages: readonly ConversationMessage[],
  ) {
    const first = messages.at(0),
      last = messages.at(-1);
    if (!first || !last || !enabled(botId) || automatic != (mode() == "automatic")) return;
    const skillId = lesson.action == "update" ? lesson.skillId : undefined;
    const revision = skillId ? yield* market.installedRevision(botId, skillId) : null;
    if (skillId && revision == null) return;
    const suggestion = {
      ...lesson,
      name: redactSecrets(lesson.name),
      message: redactSecrets(lesson.message),
    };
    const id = yield* random.uuidV4();
    if (automatic) {
      if (hooks.spareGeneration?.() == false) return;
      yield* write(botId, suggestion, revision, messages);
    }
    insert.run(
      id,
      botId,
      threadId,
      first.id,
      last.id,
      suggestion.name,
      suggestion.message,
      skillId ?? null,
      revision,
      automatic ? 0 : 1,
    );
    prune.run(botId, threadId, botId, threadId);
    if (!automatic) yield* notifyChat(botId);
    yield* PubSub.publish(events, undefined);
  });
  const change = Effect.fn("BotSkills.change")(
    function* ({ botId, change }: OpenBotSkillChange, viewer?: BotSkillsViewer) {
      yield* requireAdminViewer(viewer);
      if (change._tag == "deleteLibrary") {
        yield* deleteLibrary(change.skillIds, viewer);
        return;
      }
      const bot = yield* requireBot(botId);
      if (change._tag == "decide") {
        const id = change.suggestionId;
        const row = find.get(botId, id);
        if (!row) return yield* failure("This suggestion is no longer available.");
        if (!change.accept) {
          finish.run(botId, id);
          return;
        }
        const messages = yield* reviewChat(ThreadId.make(String(row.thread_id)), bot.projectId);
        const start = messages?.findIndex((message) => message.id == row.first_message);
        const end = messages?.findIndex((message) => message.id == row.last_message);
        if (!messages || start == null || end == null || start < 0 || end < start)
          return yield* failure("The original conversation is unavailable.");
        const suggestion: SkillReviewSuggestion = {
          name: String(row.name),
          message: String(row.message),
          ...(row.skill_id == null
            ? { action: "create" }
            : { action: "update", skillId: String(row.skill_id) }),
        };
        yield* write(
          botId,
          suggestion,
          row.revision == null ? null : Number(row.revision),
          messages
            .slice(start, end + 1)
            .map((message) => ({ ...message, text: redactSecrets(message.text) })),
          id,
        );
        return;
      }
      yield* Effect.gen(function* () {
        if (change._tag == "create") {
          yield* saveSkill(botId, {
            action: "create",
            name: change.name,
            description: change.description,
            instructions: change.instructions,
          });
          return;
        }
        const { skillId } = change;
        if (change._tag == "github") {
          if (!parseGithubSkillId(skillId)) return yield* failure("Invalid GitHub skill ID.");
          yield* market.install({
            agentId: botId,
            skillId,
            ...(change.replaceModified ? { replaceModified: true } : {}),
          });
          return;
        }
        if (
          !isLocalSkillId(skillId) &&
          !(
            (change._tag == "enable" || change._tag == "uninstall") &&
            (yield* market.installedRevision(botId, skillId)) != null
          )
        )
          return yield* failure("Invalid skill ID.");
        switch (change._tag) {
          case "revise":
            yield* saveSkill(botId, {
              action: "update",
              skillId,
              expectedRevision: change.version,
              description: change.description,
              instructions: change.instructions,
            });
            break;
          case "install":
            if (change.replaceModified) {
              // Validate the requested revision exists before removing a locally modified copy.
              yield* library.get(skillId, change.version);
              const latestRev = yield* library.revision(skillId);
              if (latestRev === change.version) {
                yield* market.install({ agentId: botId, skillId, replaceModified: true });
              } else {
                yield* market.uninstall({ agentId: botId, skillId, removeModified: true });
                yield* market.installLocal({ agentId: botId, skillId, revision: change.version });
              }
            } else {
              yield* market.installLocal({ agentId: botId, skillId, revision: change.version });
            }
            break;
          case "enable":
            yield* market.setEnabled({ agentId: botId, skillId, enabled: change.enabled });
            break;
          case "uninstall":
            yield* market.uninstall({
              agentId: botId,
              skillId,
              ...(change.removeModified ? { removeModified: true } : {}),
            });
            break;
        }
      }).pipe(writes.withPermits(1));
    },
    Effect.mapError(skillError),
    (effect, input, _viewer?: BotSkillsViewer) =>
      input.change._tag == "decide"
        ? effect.pipe(Effect.tap(() => notifyChat(input.botId)))
        : effect,
    Effect.tap(() => PubSub.publish(events, undefined)),
  );
  const tools = localSkillTools(market);
  const tool = Effect.fn("BotSkills.tool")(function* (botId: string, name: string, args: unknown) {
    yield* requireBot(botId);
    const call = runLocalSkillTool(tools, botId, name, args, (target) => {
      const id = target ?? botId;
      if (!bots.get(id)?.workspacePath) throw new Error("The target bot has no workspace.");
      return id;
    }).pipe(Effect.mapError((error) => skillError(error.cause)));
    if (name == "list_local_skills" || name == "read_local_skill") return yield* call;
    // OpenBot may save the library revision even when the install reports a conflict.
    return yield* call.pipe(
      writes.withPermits(1),
      Effect.ensuring(PubSub.publish(events, undefined)),
    );
  });
  return {
    marketplace,
    market,
    library,
    refresh: PubSub.publish(events, undefined),
    read,
    live,
    github,
    pluginCatalog,
    listLibrary,
    deleteLibrary,
    change,
    enabled,
    input,
    learn,
    text,
    tool,
    suggestion,
    pendingSuggestionNote,
    clearPendingSuggestion,
  };
});

import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { OpenBotBotError } from "@t3tools/contracts/openbot";
import type {
  OpenBotMarketplaceInput,
  OpenBotMarketplaceResult,
} from "@t3tools/contracts/openbotMarketplace";
import {
  AgentMarketplaceService,
  AgentTemplateService,
  CentralAuthOperationError,
  type HermesImportAgents,
  isAgentTemplateId,
  isLocalSkillId,
  parseAgentTemplateUrl,
  parseGithubSkillId,
  parseMarketplaceUrl,
  createMarketplaceShareUrl,
} from "@t3tools/openbot-vendor";
import * as Effect from "effect/Effect";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { profileDuties } from "@t3tools/shared/openbotProfile";
import type * as FileSystem from "effect/FileSystem";
import * as Hex from "effect/encoding/Hex";
import { makeBotImport } from "./BotImport.ts";
import { resolvePicture } from "./ChannelPictures.ts";
import type { OpenBotBots } from "./OpenBotBots.ts";
import type { OpenBotChannels } from "./OpenBotChannels.ts";

const failure = (message: string) => new OpenBotBotError({ reason: "failed", message });
const lifecycle = (cause: unknown) => ({ cause });
const isBotError = Schema.is(OpenBotBotError);
const marketplaceError = (error: unknown) => {
  let cause = error;
  while (cause instanceof Error && cause.cause instanceof Error) cause = cause.cause;
  if (isBotError(cause)) return cause;
  return failure(cause instanceof Error ? cause.message : "OpenBot marketplace request failed.");
};

const encode = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const previewKey = Effect.fn("BotMarketplace.previewKey")(function* (profile: unknown) {
  const digest = yield* Effect.promise(() =>
    crypto.subtle.digest("SHA-256", new TextEncoder().encode(encode(profile))),
  );
  return Hex.encode(new Uint8Array(digest));
});
export const makeBotInstallers = Effect.fn("OpenBot.makeBotInstallers")(function* (
  channels: OpenBotChannels["Service"],
  actions: Pick<OpenBotBots["Service"], "create" | "readInstructions" | "update">,
  attachmentsDir: string,
  discard: (id: string) => Effect.Effect<void, OpenBotBotError>,
  fs: FileSystem.FileSystem,
) {
  const {
    bots,
    agentRoutines: routines,
    skills: {
      marketplace: { api, account, receiptId },
      market,
      library,
      refresh,
    },
  } = channels;
  const gate = Semaphore.makeUnsafe(1);
  const summary = (id: string) => {
    const bot = bots.list().find((agent) => agent.id == id);
    if (!bot) throw failure("The bot no longer exists.");
    return bot;
  };
  const updateAgent: HermesImportAgents["updateAgent"] = Effect.fn("BotMarketplace.updateAgent")(
    function* ({ agentId, description, name, title, avatarSeed, avatarHue }) {
      if (description == null) return yield* failure("Missing bot instructions.");
      const current = yield* actions.readInstructions(agentId);
      yield* actions.update({
        botId: agentId,
        name,
        title,
        avatarSeed,
        avatarHue,
        reviewedRules: {
          text: profileDuties(current.text, true).replace(description),
          expected: current.text,
        },
      });
      return summary(agentId);
    },
    Effect.mapError(lifecycle),
  );
  const agents: ConstructorParameters<typeof AgentMarketplaceService>[1] = {
    listAgents: () => bots.list(),
    listRoutines: (id) => routines.list(id),
    resolveAvatar: (id) => resolvePicture(attachmentsDir, bots.get(id)?.avatarUrl),
    createAgentProfile: ({ description, ...identity }) =>
      actions.create({ ...identity, duties: description }).pipe(
        Effect.map((bot) => summary(bot.id)),
        Effect.mapError(lifecycle),
      ),
    updateAgent,
    setAvatar: (botId, image) =>
      actions
        .update({
          botId,
          avatarImage: image
            ? { base64: Buffer.from(image.bytes).toString("base64"), mimeType: image.mimeType }
            : null,
        })
        .pipe(
          Effect.map(() => summary(botId)),
          Effect.mapError(lifecycle),
        ),
    createRoutine: (input) => routines.create(input),
    deleteRoutine: ({ agentId, routineId }) =>
      Effect.try({ try: () => routines.delete(agentId, routineId), catch: lifecycle }),
    setMarketplaceSource: (id, marketplaceSource) => {
      const current = bots.get(id);
      if (!current) throw failure("The bot no longer exists.");
      bots.upsert({ ...current, marketplaceSource });
      return summary(id);
    },
    deleteAgent: (id) =>
      Effect.try({
        try: () => {
          for (const routine of routines.list(id)) routines.delete(id, routine.id);
        },
        catch: lifecycle,
      }).pipe(Effect.andThen(discard(id).pipe(Effect.mapError(lifecycle)))),
  };
  const catalog = new AgentMarketplaceService(api, agents, market);
  const forInstall = (modelSelection: ModelSelection | undefined): typeof agents => ({
    ...agents,
    createAgentProfile: ({ description, ...identity }) =>
      actions.create({ ...identity, modelSelection, duties: description }).pipe(
        Effect.map((bot) => summary(bot.id)),
        Effect.mapError(lifecycle),
      ),
  });
  const templateService = (profiles: typeof agents) =>
    new AgentTemplateService(api, profiles, {
      listTemplateSkills: (id) => market.listTemplateSkills(id),
      installVersion: (input) => market.installVersion(input),
      library: () => library,
      installLocal: (input) => market.installLocal(input),
    });
  const templates = templateService(agents);
  const forPublication = Effect.fn("BotMarketplace.forPublication")(function* (botId: string) {
    const rules = yield* actions.readInstructions(botId);
    const { description } = profileDuties(rules.text, true);
    const profile = { ...summary(botId), description };
    const profiles = { ...agents, listAgents: () => [profile] };
    return {
      templates: templateService(profiles),
      catalog: new AgentMarketplaceService(api, profiles, market),
    };
  });
  const installed = Effect.fn("BotMarketplace.installed")(function* (botId: string) {
    yield* refresh;
    yield* PubSub.publish(channels.events, { type: "bots" });
    yield* PubSub.publish(channels.events, { type: "botRoutines", botId });
    return { _tag: "installed", botId } as const;
  });
  type AgentListingDetail = Effect.Success<ReturnType<typeof catalog.getListing>>;
  // Validate the listing returned to the actual installer, including changes after preview.
  const pinned = (
    listingId: string,
    versionId: string,
    onListing?: (detail: AgentListingDetail) => void,
  ): typeof api => ({
    ...api,
    requestAuthorized: (path, init, decode, timeout) =>
      api.requestAuthorized(path, init, decode, timeout).pipe(
        Effect.filterOrFail(
          (detail) =>
            !path.endsWith("/listing") ||
            (typeof detail == "object" &&
              detail != null &&
              "id" in detail &&
              detail.id == listingId &&
              "versionId" in detail &&
              detail.versionId == versionId),
          () =>
            new CentralAuthOperationError({
              cause: new Error("The listing changed. Preview it again before installing."),
            }),
        ),
        Effect.tap((detail) =>
          Effect.sync(() => {
            if (path.endsWith("/listing") && onListing) {
              onListing(detail as AgentListingDetail);
            }
          }),
        ),
      ),
  });
  const agentDetail = Effect.fn("BotMarketplace.agentDetail")(function* (listingId: string) {
    const detail = yield* catalog.getListing(listingId);
    const existing = bots.list().find((bot) => bot.marketplaceSource?.listingId == detail.id);
    return {
      _tag: "agent" as const,
      shareUrl: createMarketplaceShareUrl({ kind: "agent", id: detail.id }),
      ...detail,
      installedBotId: existing?.id ?? null,
      installedVersionId: existing?.marketplaceSource?.versionId ?? null,
    };
  });
  const skillDetail = (detail: Effect.Success<ReturnType<typeof market.get>>) => ({
    _tag: "skill" as const,
    ...detail,
    shareUrl: createMarketplaceShareUrl({ kind: "skill", id: detail.slug }),
  });
  const marketplace = Effect.fn("BotMarketplace.command")(
    function* (
      input: OpenBotMarketplaceInput,
    ): Effect.fn.Return<OpenBotMarketplaceResult, unknown> {
      switch (input._tag) {
        case "account":
        case "start":
        case "verify":
        case "logout":
          return yield* account(input);
        case "skills": {
          const page = yield* market.list(input);
          return { _tag: "skills", items: page.skills, nextCursor: page.nextCursor };
        }
        case "skill": {
          if (isLocalSkillId(input.skillId) || parseGithubSkillId(input.skillId))
            return yield* failure("Choose a marketplace skill.");
          const detail = yield* market.get(input.skillId);
          return skillDetail(detail);
        }
        case "installSkill": {
          if (isLocalSkillId(input.skillId) || parseGithubSkillId(input.skillId))
            return yield* failure("Choose a marketplace skill.");
          yield* market.installVersion({
            agentId: input.botId,
            skillId: input.skillId,
            versionId: input.versionId,
            ...(input.replaceModified ? { replaceModified: true } : {}),
          });
          return yield* installed(input.botId);
        }
        case "agents": {
          const page = yield* catalog.list(input);
          return { _tag: "agents", items: page.agents, nextCursor: page.nextCursor };
        }
        case "agent":
          return yield* agentDetail(input.listingId);
        case "listingLink": {
          const link = yield* Effect.try({
            try: () => parseMarketplaceUrl(input.link),
            catch: marketplaceError,
          });
          if (link.kind != input.kind)
            return yield* failure("Choose a matching marketplace listing.");
          if (link.kind == "agent") return yield* agentDetail(link.id);
          return skillDetail(yield* market.getBySlug(link.id));
        }
        case "installAgent": {
          const previousVersionId = input.botId
            ? (bots.get(input.botId)?.marketplaceSource?.versionId ?? null)
            : null;
          const replaceSet = new Set(input.replaceSkillIds ?? []);
          let listingDetail: AgentListingDetail | null = null;
          let modifiedSkillIds = new Set<string>();
          let replacedSkillCount = 0;
          const installSkills: ConstructorParameters<typeof AgentMarketplaceService>[2] = {
            listInstalled: (agentId) =>
              market.listInstalled(agentId).pipe(
                Effect.map((items) => {
                  modifiedSkillIds = new Set(
                    items.filter((item) => item.state === "modified").map((item) => item.skillId),
                  );
                  return replaceSet.size === 0
                    ? items
                    : items.map((item) =>
                        item.state === "modified" && replaceSet.has(item.skillId)
                          ? { ...item, state: "installed" as const }
                          : item,
                      );
                }),
              ),
            listPublishable: (agentId) => market.listPublishable(agentId),
            installVersion: (args) =>
              market
                .installVersion({
                  ...args,
                  ...(input.botId || replaceSet.has(args.skillId) ? { replaceModified: true } : {}),
                })
                .pipe(
                  Effect.tap(() =>
                    Effect.sync(() => {
                      if (modifiedSkillIds.has(args.skillId) && replaceSet.has(args.skillId)) {
                        replacedSkillCount += 1;
                      }
                    }),
                  ),
                ),
            uninstall: (args) => market.uninstall(args),
          };
          const installer = new AgentMarketplaceService(
            pinned(input.listingId, input.versionId, (detail) => {
              listingDetail = detail;
            }),
            forInstall(input.modelSelection),
            installSkills,
          );
          const { agent } = yield* installer.install({
            listingId: input.listingId,
            timezone: input.timezone,
            receiptId: yield* receiptId,
            ...(input.botId ? { agentId: input.botId } : {}),
          });
          if (input.botId) {
            const versionChanged = previousVersionId !== input.versionId;
            if (!versionChanged && replaceSet.size > 0 && listingDetail !== null) {
              const currentInstalled = yield* market.listInstalled(agent.id);
              const currentModified = new Set(
                currentInstalled
                  .filter((item) => item.state === "modified")
                  .map((item) => item.skillId),
              );
              const detailSkills: AgentListingDetail["skills"] = (
                listingDetail as AgentListingDetail
              ).skills;
              for (const skill of detailSkills) {
                if (!currentModified.has(skill.skillId) || !replaceSet.has(skill.skillId)) continue;
                yield* market.installVersion({
                  agentId: agent.id,
                  skillId: skill.skillId,
                  versionId: skill.versionId,
                  replaceModified: true,
                });
                replacedSkillCount += 1;
              }
            }
            const updated = versionChanged || replacedSkillCount > 0;
            if (!updated) {
              return {
                _tag: "installed" as const,
                botId: agent.id,
                updated: false,
                replacedSkillCount: 0,
              };
            }
            const base = yield* installed(agent.id);
            return { ...base, updated: true, replacedSkillCount };
          }
          return yield* installed(agent.id);
        }
        case "template": {
          const id = yield* Effect.try({
            try: () =>
              isAgentTemplateId(input.link) ? input.link : parseAgentTemplateUrl(input.link),
            catch: marketplaceError,
          });
          const detail = yield* templates.get(id);
          return { _tag: "template", ...detail };
        }
        case "prepareTemplate":
        case "publishTemplate": {
          const publisher = (yield* forPublication(input.botId)).templates;
          const detail = yield* publisher.preview(input.botId);
          if (detail.skillsError) return yield* failure(detail.skillsError);
          const { name, title, description, skills, routines, publication } = detail;
          const preview = yield* previewKey({
            name,
            title,
            description,
            skills,
            routines,
            avatarUrl: detail.avatarUrl,
            avatarSeed: detail.avatarSeed,
            avatarHue: detail.avatarHue,
          });
          if (input._tag == "prepareTemplate")
            return {
              _tag: "preparedTemplate",
              name,
              title,
              description,
              skills,
              routines,
              preview,
              shareUrl: publication?.shareUrl ?? null,
            };
          if (preview != input.expectedPreview)
            return yield* failure("The bot changed. Preview the template again.");
          const published = yield* publisher.publish({ agentId: input.botId, card: null });
          return { _tag: "published", shareUrl: published.shareUrl };
        }
        case "unpublishTemplate": {
          yield* templates.unpublish(input.botId);
          return { _tag: "unpublished" };
        }
        case "prepareAgent":
        case "submitAgent": {
          const publisher = (yield* forPublication(input.botId)).catalog;
          const detail = yield* publisher.preview(input.botId);
          const preview = yield* previewKey(detail);
          if (input._tag == "prepareAgent") return { _tag: "preparedAgent", ...detail, preview };
          if (preview != input.expectedPreview)
            return yield* failure("The bot changed. Preview the listing again.");
          const submission = yield* publisher.submit({
            agentId: input.botId,
            category: input.category,
            showCreatorAvatar: input.showCreatorAvatar,
            ...(input.listingId ? { listingId: input.listingId } : {}),
          });
          return { _tag: "submitted", ...submission };
        }
        case "localSkills":
          return { _tag: "localSkills", items: yield* library.list() };
        case "prepareSkill": {
          if (!isLocalSkillId(input.skillId)) return yield* failure("Choose a local skill.");
          const detail = yield* library.get(input.skillId, input.version);
          const bundle = yield* library.bundle(input.skillId, input.version);
          const draft = yield* Effect.scoped(
            Effect.gen(function* () {
              const file = yield* fs.makeTempFileScoped({ suffix: ".zip" });
              yield* fs.writeFile(file, bundle);
              return yield* market.stage(file);
            }),
          );
          return { _tag: "preparedSkill", ...draft, instructions: detail.instructions };
        }
        case "submitSkill": {
          const submission = yield* market.submit({
            draftId: input.draftId,
            category: input.category,
            showCreatorAvatar: input.showCreatorAvatar,
            icon: null,
            ...(input.skillId ? { skillId: input.skillId } : {}),
          });
          return { _tag: "submitted", ...submission };
        }
        case "mine": {
          const agents = yield* catalog.listMine();
          const skills = yield* market.listMine();
          return { _tag: "mine", agents, skills };
        }
        case "installTemplate": {
          const { agent } = yield* templateService(forInstall(input.modelSelection)).install(input);
          return yield* installed(agent.id);
        }
      }
    },
    Effect.mapError(marketplaceError),
    gate.withPermits(1),
  );
  const importArchive = yield* makeBotImport(channels, { ...agents, updateAgent }, gate);
  return { marketplace, importArchive };
});

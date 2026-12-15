import type { McpServers, ResolvedMcpServer } from "@t3tools/contracts";
import type { MailboxStore, WorkflowsDependencies } from "@t3tools/openbot-vendor";
import {
  WORKFLOW_MEDIA_MODELS,
  WORKFLOW_MEDIA_SERVICE_ACCOUNT_MAX,
  type WorkflowCatalogProvider,
  type WorkflowFields,
  type WorkflowMediaModel,
  workflowCatalogMediaModel,
  workflowCatalogProvider,
  workflowMediaKind,
  workflowMediaModel,
  workflowMediaSpecs,
} from "@t3tools/openbot-vendor/workflow";
import type { McpMediaDependencies, McpMediaSignIn } from "@t3tools/openbot-vendor/workflow-media";
import * as Effect from "effect/Effect";
import { McpClientOAuth } from "../mcp/McpClientOAuth.ts";
import { makeWorkflowMedia } from "./WorkflowMedia.ts";

type OAuth = McpClientOAuth["Service"];
const services = { sunra: "mcp.sunra.ai", higgsfield: "mcp.higgsfield.ai" } as const;

function accounts(servers: McpServers, oauth: OAuth) {
  const result: {
    provider: WorkflowCatalogProvider;
    id: string;
    name: string;
    signIn: McpMediaSignIn;
  }[] = [];
  for (const [name, server] of Object.entries(servers)) {
    const { transport } = server;
    if (!server.enabled || transport.type != "http" || !URL.canParse(transport.url)) continue;
    const url = new URL(transport.url);
    if (url.protocol != "https:" || url.username || url.password || url.port) continue;
    const provider =
      url.hostname == services.sunra
        ? "sunra"
        : url.hostname == services.higgsfield
          ? "higgsfield"
          : null;
    if (
      !provider ||
      result.filter((it) => it.provider == provider).length >=
        WORKFLOW_MEDIA_SERVICE_ACCOUNT_MAX / 2
    )
      continue;
    const header = transport.headers.find((h) => h.name.toLowerCase() == "authorization");
    const configured = header?.value.match(/^Bearer\s+(\S+)$/iu)?.[1];
    const target: ResolvedMcpServer = { name, transport };
    const token = (refused?: string) => {
      if (header) return Effect.succeed(configured && !refused ? configured : null);
      return oauth.accessToken(target, refused).pipe(Effect.map((value) => value ?? null));
    };
    result.push({
      provider,
      id: name,
      name,
      signIn: { url: url.href, token: () => token(), refresh: token },
    });
  }
  return result;
}

export const makeWorkflowServices = Effect.fn("OpenBot.workflowServices")(function* (
  mailbox: MailboxStore,
  servers: () => McpServers,
) {
  const oauth = yield* McpClientOAuth;
  const native = yield* makeWorkflowMedia(mailbox);
  const current = () => accounts(servers(), oauth);
  const signIn = (provider: WorkflowCatalogProvider, account: string | null = null) =>
    current().find((it) => it.provider == provider && (account == null || it.id == account))
      ?.signIn ?? null;

  // Only load the external MCP transport for environments that use service-backed media.
  const load = yield* Effect.cached(
    Effect.promise(async () => {
      const api = await import("@t3tools/openbot-vendor/workflow-media");
      return { api, cache: new api.WorkflowMediaCatalogCache({ signIn, warn: () => {} }) };
    }),
  );
  const mediaProviders: NonNullable<WorkflowsDependencies["mediaProviders"]> = () => {
    const accounts = current().map(({ provider, id, name }) => ({ provider, id, name }));
    return {
      accounts,
      sunra: accounts.some((a) => a.provider == "sunra"),
      higgsfield: accounts.some((a) => a.provider == "higgsfield"),
    };
  };
  const mediaCatalog: NonNullable<WorkflowsDependencies["mediaCatalog"]> = Effect.fn(
    "OpenBot.mediaCatalog",
  )(function* (only) {
    if (only == "openbot" || !current().length) return { models: [] };
    const { cache } = yield* load;
    return yield* cache.catalog(only);
  });
  const mediaPrice: NonNullable<WorkflowsDependencies["mediaPrice"]> = Effect.fn(
    "OpenBot.mediaPrice",
  )(function* (request) {
    if (!workflowCatalogProvider(request.model)) return { credits: null };
    const { cache } = yield* load;
    return yield* cache.price(request);
  });
  const balance = Effect.fn("OpenBot.mediaBalance")(function* (
    account: ReturnType<typeof current>[number],
  ) {
    const { api } = yield* load;
    const read = account.provider == "sunra" ? api.readSunraCredits : api.readHiggsfieldCredits;
    return yield* read(account.signIn).pipe(Effect.orElseSucceed(() => null));
  });
  const mediaCredits: NonNullable<WorkflowsDependencies["mediaCredits"]> = Effect.fn(
    "OpenBot.mediaCredits",
  )(function* (only) {
    const visible = only
      ? current()
          .filter((a) => a.provider == only)
          .slice(0, 1)
      : current();
    const accounts = yield* Effect.forEach(
      visible,
      (entry) =>
        balance(entry).pipe(
          Effect.map((credits) => ({
            id: entry.id,
            name: entry.name,
            provider: entry.provider,
            credits,
          })),
        ),
      { concurrency: 4 },
    );
    return {
      accounts: only ? null : accounts,
      sunra: accounts.find((a) => a.provider == "sunra")?.credits ?? null,
      higgsfield: accounts.find((a) => a.provider == "higgsfield")?.credits ?? null,
    };
  });

  const generateMedia: NonNullable<WorkflowsDependencies["generateMedia"]> = Effect.fn(
    "OpenBot.generateMedia",
  )(function* (request) {
    const { provider, account, model, kind, catalogId } = request;
    if (provider == "codex" || provider == "grok") return yield* native.generateMedia(request);
    if (provider == "openbot")
      return yield* Effect.fail({ message: "OpenBot credits require an OpenBot account." });
    const auth = signIn(provider, account);
    if (!auth)
      return yield* Effect.fail({
        message: "Connect the selected media account in Settings → Tools.",
      });
    const { api, cache } = yield* load;
    const deps: McpMediaDependencies = {
      signIn: () => signIn(provider, account),
      resolveAttachment: (id) => mailbox.resolveAttachment(id),
      store: native.store,
    };
    if (provider == "sunra")
      return yield* api.generateSunraMedia(deps, {
        ...request,
        images: request.images.filter((i) => i.role != "file"),
        plan: yield* cache.sunraPlan(catalogId, kind),
      });
    return yield* api.generateHiggsfieldMedia(deps, {
      ...request,
      plan: yield* cache.higgsfieldPlan(catalogId, model, kind),
    });
  });
  const models = Effect.fn("OpenBot.mediaModels")(function* (provider?: WorkflowCatalogProvider) {
    const live = yield* mediaCatalog(provider);
    const choices = new Map<string, WorkflowMediaModel>();
    for (const entry of WORKFLOW_MEDIA_MODELS) choices.set(entry.id, entry);
    for (const entry of live.models) {
      const model = workflowCatalogMediaModel(entry);
      if (model) choices.set(model.id, model);
    }
    return [...choices.values()];
  });
  const quote = Effect.fn("OpenBot.workflowQuote")(function* (fields: WorkflowFields) {
    const none = { credits: null, available: null };
    if (typeof fields.model != "string") return none;
    const provider = workflowCatalogProvider(fields.model);
    if (!provider) return none;
    const account = current().find(
      (a) => a.provider == provider && (!fields.account || a.id == fields.account),
    );
    if (!account) return none;
    const model = workflowMediaModel(fields, yield* models(provider));
    if (!model) return none;
    const kind = workflowMediaKind(fields);
    const specs = workflowMediaSpecs(fields, kind, model);
    const [price, credits] = yield* Effect.all(
      [mediaPrice({ ...specs, model: model.id, kind }), balance(account)],
      { concurrency: 2 },
    );
    return { credits: price.credits, available: credits?.available ?? null };
  });
  return {
    ports: {
      mediaProviders,
      mediaCredits,
      mediaCatalog,
      mediaPrice,
      generateMedia,
      sizePicture: native.sizePicture,
    },
    models,
    quote,
    mediaProviders,
  };
});

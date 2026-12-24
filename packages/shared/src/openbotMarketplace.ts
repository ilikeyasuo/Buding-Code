import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import {
  OPENBOT_MARKET_CATEGORIES,
  type OpenBotMarketplaceInput as Command,
  type OpenBotMarketplaceResult as Result,
} from "@t3tools/contracts/openbotMarketplace";
import { msg, type M } from "gt-i18n";
import { openBotMarketLink, type OpenBotMarketLink } from "./openbotLinks.ts";
import { routineScheduleSummary } from "./openbotRoutineSchedule.ts";

type Listing = Extract<Result, { _tag: "skills" | "agents" }>;
type Query = Extract<Command, { _tag: "skills" | "agents" }>;
type Category = (typeof OPENBOT_MARKET_CATEGORIES)[number];
type Submission = Extract<Result, { _tag: "submitted" }>;
export type MarketplaceState = {
  readonly page: Result;
  readonly value: string;
  readonly query?: Query;
  readonly pickingCategory?: boolean;
  readonly results?: Listing;
  readonly category?: Category;
  readonly showCreatorAvatar?: boolean;
  readonly listingId?: string;
  readonly skillId?: string;
  readonly showSignIn?: boolean;
};
export type MarketplaceAction = Command | { _tag: "display"; state: MarketplaceState };
export type MarketplaceProps = {
  readonly botId: string | null;
  readonly modelSelection: ModelSelection | null;
  readonly bots?: readonly Pick<OpenBotBot, "id" | "name">[];
  /** An external link can only preview a listing. Installing still requires a separate choice. */
  readonly incoming?: {
    readonly preview: OpenBotMarketLink;
    readonly bots: readonly Pick<OpenBotBot, "id" | "name">[];
    readonly autoOpen: boolean;
  };
};

export async function requestMarketplace<
  T extends { _tag: "Success"; value: Result } | { _tag: "Failure" },
>(
  input: Command,
  preview: OpenBotMarketLink | undefined,
  request: (command: Command) => Promise<T>,
) {
  const result = await request(input);
  if (
    preview &&
    (input._tag == "account" || input._tag == "verify") &&
    result._tag == "Success" &&
    result.value._tag == "account" &&
    (result.value.email || preview._tag == "listingLink")
  ) {
    return request(preview);
  }
  return result;
}

type Item =
  | { kind: "field"; label: string; type: "email" | "code" | "link" | "search"; maxLength: number }
  | { kind: "text"; text: string; strong: boolean }
  | {
      kind: "button";
      label: string;
      action: MarketplaceAction;
      primary: boolean;
      disabled: boolean;
    };

export function marketplaceResult(
  previous: MarketplaceState | null,
  input: Command,
  page: Result,
): MarketplaceState {
  if (
    (input._tag == "skills" || input._tag == "agents") &&
    (page._tag == "skills" || page._tag == "agents")
  ) {
    const items =
      input.cursor && previous?.results
        ? [
            ...new Map(
              [...previous.results.items, ...page.items].map((item) => [item.id, item]),
            ).values(),
          ]
        : page.items;
    const listing = { ...page, items };
    return { page: listing, value: input.query ?? "", query: input, results: listing };
  }
  if (
    previous &&
    (page._tag == "agent" ||
      page._tag == "skill" ||
      page._tag == "preparedAgent" ||
      page._tag == "preparedSkill" ||
      page._tag == "localSkills")
  ) {
    return { ...previous, page, value: "" };
  }
  return { page, value: "" };
}

const categoryNames = {
  productivity: msg("Productivity"),
  documents: msg("Documents"),
  design: msg("Design"),
  research: msg("Research"),
  "data-analytics": msg("Data analytics"),
  automation: msg("Automation"),
  coding: msg("Coding"),
  other: msg("Other"),
};
const reviewNames = {
  pending: msg("Pending review"),
  approved: msg("Approved"),
  rejected: msg("Rejected"),
};
export function marketplaceItems(state: MarketplaceState, props: MarketplaceProps, m: M) {
  const { page, value, query, results } = state;
  const { botId, modelSelection } = props;
  const items: (Item & { key: string })[] = [];
  const occurrences = new Map<string, number>();
  const add = (item: Item) => {
    const label = item.kind == "text" ? item.text.slice(0, 64) : item.label;
    const key = item.kind + "-" + label;
    const n = occurrences.get(key) ?? 0;
    occurrences.set(key, n + 1);
    items.push({ ...item, key: key + "-" + n });
  };
  const button = (label: string, action: MarketplaceAction, primary = false, disabled = false) => {
    add({ kind: "button", label, action, primary, disabled });
  };
  const display = (changes: Partial<MarketplaceState>): MarketplaceAction => ({
    _tag: "display",
    state: { ...state, ...changes },
  });
  const text = (text: string, strong = false) => {
    if (text) add({ kind: "text", text, strong });
  };
  const field = (
    label: string,
    type: Extract<Item, { kind: "field" }>["type"],
    maxLength: number,
  ) => add({ kind: "field", label, type, maxLength });
  const home = { _tag: "account" } as const;
  const input = value.trim();
  const review = (item: Pick<Submission, "name" | "version" | "status" | "rejectionNote">) => {
    text(item.name + " · v" + item.version, true);
    text(m(reviewNames[item.status]));
    if (item.rejectionNote) text(item.rejectionNote);
  };
  const forInstall = () => ({
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    ...(modelSelection ? { modelSelection } : {}),
  });
  const normalizePastedLink = (raw: string): string => {
    const trimmed = raw.trim();
    const parsedUrl = URL.parse(trimmed);
    if (
      parsedUrl &&
      parsedUrl.protocol === "https:" &&
      parsedUrl.hostname === "openbot.run" &&
      (parsedUrl.pathname.startsWith("/marketplace/") || parsedUrl.pathname.startsWith("/agents/"))
    ) {
      return `${parsedUrl.origin}${parsedUrl.pathname.replace(/\/+$/u, "")}`;
    }
    return trimmed;
  };
  const resolveLinkAction = (linkText: string): MarketplaceAction => {
    const normalized = normalizePastedLink(linkText);
    const parsed = openBotMarketLink(normalized);
    if (parsed?._tag === "listingLink") return parsed;
    return { _tag: "template", link: normalized };
  };
  if (page._tag == "account") {
    if (!page.email) {
      if (state.showSignIn) {
        field(m(msg("OpenBot account email")), "email", 320);
        button(m(msg("Send verification code")), { _tag: "start", email: input }, true, !input);
        button(m(msg("Back")), display({ showSignIn: false, value: "" }));
      } else {
        if (botId) {
          button(m(msg("Browse skills")), { _tag: "skills" }, true);
        } else {
          button(m(msg("Browse bots")), { _tag: "agents" }, true);
          button(m(msg("Browse skills")), { _tag: "skills" });
        }
        field(m(msg("OpenBot template link")), "link", 2048);
        button(m(msg("Preview")), resolveLinkAction(input), false, !input);
        button(m(msg("Sign in to publish")), display({ showSignIn: true, value: "" }));
      }
    } else {
      text(page.email);
      if (botId) {
        button(m(msg("Browse skills")), { _tag: "skills" }, true);
        button(m(msg("Share bot template")), { _tag: "prepareTemplate", botId });
        button(m(msg("Publish bot")), { _tag: "prepareAgent", botId });
        button(m(msg("Publish skill")), { _tag: "localSkills" });
      } else {
        button(m(msg("Browse bots")), { _tag: "agents" }, true);
        button(m(msg("Browse skills")), { _tag: "skills" });
        field(m(msg("OpenBot template link")), "link", 2048);
        button(m(msg("Preview")), resolveLinkAction(input), false, !input);
      }
      button(m(msg("My submissions")), { _tag: "mine" });
      button(m(msg("Sign out")), { _tag: "logout" });
    }
    return items;
  }
  if (page._tag == "challenge") {
    text(page.email);
    field(m(msg("Verification code")), "code", 64);
    button(
      m(msg("Sign in")),
      { _tag: "verify", challengeId: page.challengeId, code: input },
      true,
      !input,
    );
    button(m(msg("Resend code")), { _tag: "start", email: page.email });
    button(m(msg("Cancel")), { _tag: "logout" });
    return items;
  }
  if (page._tag == "agents" || page._tag == "skills") {
    const search: Query = {
      _tag: page._tag,
      ...(input ? { query: input } : {}),
      ...(query?.category ? { category: query.category } : {}),
    };
    field(m(msg("Search")), "search", 500);
    if (/^(https|openbot):\/\//iu.test(input)) {
      button(
        m(msg("Preview")),
        { _tag: "listingLink", kind: page._tag == "skills" ? "skill" : "agent", link: input },
        true,
      );
    } else button(m(msg("Search")), search, true);
    button(
      query?.category ? m(categoryNames[query.category]) : m(msg("Category")),
      display({ pickingCategory: !state.pickingCategory }),
      !!query?.category,
    );
    if (state.pickingCategory) {
      for (const key of OPENBOT_MARKET_CATEGORIES) {
        const choice: Query = {
          _tag: page._tag,
          query: input,
          ...(query?.category == key ? {} : { category: key }),
        };
        button(m(categoryNames[key]), choice, query?.category == key);
      }
    }
    button(m(msg("Featured")), { ...search, featured: true }, query?.featured);
    button(m(msg("Verified")), { ...search, verified: true }, query?.verified);
    button(m(msg("Most installed")), { ...search, sort: "installs" }, query?.sort == "installs");
    if (search._tag == "skills") {
      button(m(msg("Recently updated")), { ...search, sort: "updated" });
      button(m(msg("Name")), { ...search, sort: "name" });
    }
    if (!page.items.length) text(m(msg("No results")));
    for (const item of page.items) {
      text(item.name + " · v" + item.version, true);
      text(
        [
          item.creatorName,
          item.verified ? m(msg("Verified")) : "",
          item.featured ? m(msg("Featured")) : "",
          m(msg`${{ count: item.installs }} installs`),
        ]
          .filter(Boolean)
          .join(" · "),
      );
      text(item.description);
      button(
        m(msg("Preview")),
        page._tag == "agents"
          ? { _tag: "agent", listingId: item.id }
          : { _tag: "skill", skillId: item.id },
      );
    }
    if (page.nextCursor && query)
      button(m(msg("Load more")), { ...query, cursor: page.nextCursor });
  }
  if (
    page._tag == "agent" ||
    page._tag == "template" ||
    page._tag == "preparedTemplate" ||
    page._tag == "preparedAgent"
  ) {
    text(page.name, true);
    text(page.title);
    if ("creatorName" in page) text(page.creatorName);
    text(page.description);
    if (page.skills.length) text(m(msg("Skills")), true);
    for (const skill of page.skills) {
      text(skill.name);
      if (skill.markdown) text(skill.markdown);
    }
    if (page.routines.length) text(m(msg("Routines")), true);
    for (const routine of page.routines) {
      text(
        [
          routine.name,
          routineScheduleSummary(routine.schedule, m),
          routine.active ? m(msg("Active")) : m(msg("Paused")),
        ].join(" · "),
      );
      text(routine.instruction);
    }
    if (page._tag == "template")
      button(
        m(msg("Install")),
        {
          _tag: "installTemplate",
          ...forInstall(),
          templateId: page.id,
          expectedUpdatedAt: page.updatedAt,
        },
        true,
      );
    if (page._tag == "agent") {
      text(page.shareUrl);
      const install = {
        _tag: "installAgent",
        ...forInstall(),
        listingId: page.id,
        versionId: page.versionId,
      } as const;
      if (page.installedBotId && page.installedVersionId != page.versionId)
        button(m(msg("Update")), { ...install, botId: page.installedBotId }, true);
      if (page.installedVersionId == page.versionId) text(m(msg("Installed")));
      button(
        page.installedBotId ? m(msg("Install another copy")) : m(msg("Install")),
        install,
        true,
      );
    }
    if (page._tag == "preparedTemplate" && botId) {
      if (page.shareUrl) text(page.shareUrl);
      text(m(msg("Anyone with the link can import this profile, its skills and routines.")));
      button(
        page.shareUrl ? m(msg("Update link")) : m(msg("Create link")),
        { _tag: "publishTemplate", botId, expectedPreview: page.preview },
        true,
      );
      if (page.shareUrl) button(m(msg("Disable link")), { _tag: "unpublishTemplate", botId });
    }
  }
  if (page._tag == "published") text(page.shareUrl);
  if (page._tag == "unpublished") text(m(msg("Link disabled")));
  if (page._tag == "skill" || page._tag == "preparedSkill") {
    text(page.name, true);
    if (page._tag == "skill") {
      text(page.creatorName + " · v" + page.version);
      text(page.shareUrl);
    }
    text(page.description);
    text(page.files.join("\n"));
    text(page.instructions);
    if (page._tag == "skill") {
      const install = (target: string): Command => ({
        _tag: "installSkill",
        botId: target,
        skillId: page.id,
        versionId: page.versionId,
      });
      if (botId) button(m(msg("Install")), install(botId), true);
      else if (props.incoming) {
        if (!props.incoming.bots.length) text(m(msg("No bots yet.")));
        for (const bot of props.incoming.bots)
          button(m(msg("Install")) + " · " + bot.name, install(bot.id), true);
      }
    }
  }
  if (page._tag == "localSkills") {
    if (!page.items.length) text(m(msg("No results")));
    for (const entry of page.items)
      button(entry.name + " · v" + entry.version, {
        _tag: "prepareSkill",
        skillId: entry.id,
        version: entry.version,
      });
  }
  if (page._tag == "preparedSkill" || page._tag == "preparedAgent") {
    const category = state.category ?? "other";
    const showCreatorAvatar = state.showCreatorAvatar == true;
    text(m(msg("Category")), true);
    for (const key of OPENBOT_MARKET_CATEGORIES)
      button(m(categoryNames[key]), display({ category: key }), category == key);
    button(
      m(msg("Show creator avatar")),
      display({ showCreatorAvatar: !showCreatorAvatar }),
      showCreatorAvatar,
    );
    if (page._tag == "preparedSkill")
      button(
        m(msg("Submit for review")),
        {
          _tag: "submitSkill",
          draftId: page.draftId,
          category,
          showCreatorAvatar,
          ...(state.skillId ? { skillId: state.skillId } : {}),
        },
        true,
      );
    else if (botId)
      button(
        m(msg("Submit for review")),
        {
          _tag: "submitAgent",
          botId,
          expectedPreview: page.preview,
          category,
          showCreatorAvatar,
          ...(state.listingId ? { listingId: state.listingId } : {}),
        },
        true,
      );
  }
  if (page._tag == "mine") {
    if (!page.agents.length && !page.skills.length) text(m(msg("No results")));
    for (const item of page.agents) {
      review(item);
      if (botId)
        button(
          m(msg("Update listing")),
          display({ listingId: item.listingId }),
          state.listingId == item.listingId,
        );
    }
    for (const item of page.skills) {
      review(item);
      if (botId)
        button(
          m(msg("Update listing")),
          display({ skillId: item.skillId }),
          state.skillId == item.skillId,
        );
    }
    if (botId && state.listingId) button(m(msg("Preview")), { _tag: "prepareAgent", botId }, true);
    if (botId && state.skillId) button(m(msg("Choose skill")), { _tag: "localSkills" }, true);
  }
  if (page._tag == "submitted") review(page);
  if (page._tag == "installed") text(m(msg("Installed")), true);
  if ((page._tag == "skill" || page._tag == "agent") && results)
    button(m(msg("Back")), display({ page: results, value: query?.query ?? "" }));
  button(m(msg("OpenBot marketplace")), home);
  return items;
}

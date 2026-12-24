import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type {
  OpenBotCatalogPlugin,
  OpenBotPluginEntry,
} from "@t3tools/contracts/openbotExtensions";
import { OPENBOT_MARKET_CATEGORIES } from "@t3tools/contracts/openbotMarketplace";
import { msg, T, useGT, useMessages } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowLeftIcon,
  BlocksIcon,
  BookOpenIcon,
  BotIcon,
  ChevronRightIcon,
  CodeIcon,
  KeyRoundIcon,
  MailIcon,
  MessageSquareIcon,
  PlugIcon,
  PuzzleIcon,
} from "lucide-react";

import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

export type MarketplaceTab = "apps" | "agents" | "skills";
export type MarketplaceCategory = (typeof OPENBOT_MARKET_CATEGORIES)[number];

export type MarketplaceConnectorId =
  | "slack"
  | "discord"
  | "telegram"
  | "whatsapp"
  | "github"
  | "google-apps"
  | "outlook"
  | "onepassword"
  | "bitwarden"
  | "protonpass"
  | "t3-code";

export type MarketplaceAppStatus = "connected" | "attention" | "connecting" | "idle";

export type MarketplaceApp =
  | {
      readonly kind: "plugin";
      readonly id: string;
      readonly name: string;
      readonly tagline: string;
      readonly status: MarketplaceAppStatus;
      readonly category: MarketplaceCategory;
      readonly slug: string;
      readonly version: string;
      readonly installed: OpenBotPluginEntry | null;
      readonly catalog: OpenBotCatalogPlugin | null;
    }
  | {
      readonly kind: "connector";
      readonly id: string;
      readonly name: string;
      readonly tagline: string;
      readonly status: MarketplaceAppStatus;
      readonly category: MarketplaceCategory;
      readonly connector: MarketplaceConnectorId;
    }
  | {
      readonly kind: "x";
      readonly id: "x";
      readonly name: string;
      readonly tagline: string;
      readonly status: MarketplaceAppStatus;
      readonly category: MarketplaceCategory;
    }
  | {
      readonly kind: "custom";
      readonly id: string;
      readonly name: string;
      readonly tagline: string;
      readonly status: MarketplaceAppStatus;
      readonly category: MarketplaceCategory;
      readonly serverName: string;
      readonly server: McpServerConfig;
    };

export type MarketplaceView =
  | { readonly kind: "browse" }
  | { readonly kind: "app"; readonly id: string; readonly setup?: boolean }
  | { readonly kind: "appGroup"; readonly category: MarketplaceCategory }
  | { readonly kind: "server"; readonly id: string | null }
  | { readonly kind: "localSkill"; readonly botId: string | null };

const MARKETPLACE_TABS: readonly MarketplaceTab[] = ["apps", "agents", "skills"];

export const MARKETPLACE_TAB_LABELS: Readonly<Record<MarketplaceTab, string>> = {
  apps: msg("Apps"),
  agents: msg("Bots"),
  skills: msg("Skills"),
};

export const MARKETPLACE_CATEGORY_LABELS: Readonly<Record<MarketplaceCategory, string>> = {
  productivity: msg("Productivity"),
  documents: msg("Documents"),
  design: msg("Design"),
  research: msg("Research"),
  "data-analytics": msg("Data analytics"),
  automation: msg("Automation"),
  coding: msg("Coding"),
  other: msg("Other"),
};

export function normalizeMarketplaceCategory(raw: string | undefined | null): MarketplaceCategory {
  if (!raw) return "other";
  const lower = raw.trim().toLowerCase();
  if ((OPENBOT_MARKET_CATEGORIES as readonly string[]).includes(lower)) {
    return lower as MarketplaceCategory;
  }
  return "other";
}

export function customServerOff(app: MarketplaceApp): boolean {
  return app.kind === "custom" && !app.server.enabled;
}

function ownedApps(apps: readonly MarketplaceApp[]): readonly MarketplaceApp[] {
  return apps.filter((app) => app.status === "connected" || app.status === "attention");
}

export function matchesMarketplaceApp(app: MarketplaceApp, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    app.name.toLowerCase().includes(needle) ||
    app.tagline.toLowerCase().includes(needle) ||
    app.category.toLowerCase().includes(needle)
  );
}

export function groupAppsByCategory(apps: readonly MarketplaceApp[]): ReadonlyArray<{
  readonly category: MarketplaceCategory;
  readonly apps: readonly MarketplaceApp[];
}> {
  return OPENBOT_MARKET_CATEGORIES.map((category) => ({
    category,
    apps: apps.filter((app) => (app.kind === "custom" ? "other" : app.category) === category),
  })).filter((group) => group.apps.length > 0);
}

export function AppMark({ app }: { readonly app: MarketplaceApp }) {
  if (app.kind === "x") {
    return (
      <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border bg-background text-xs font-bold text-foreground">
        X
      </span>
    );
  }
  if (app.kind === "custom") {
    return (
      <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border bg-muted/40 text-muted-foreground">
        <PlugIcon className="size-3.5" aria-hidden />
      </span>
    );
  }
  if (app.kind === "plugin") {
    return (
      <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border bg-muted/40 text-muted-foreground">
        <PuzzleIcon className="size-3.5" aria-hidden />
      </span>
    );
  }
  switch (app.connector) {
    case "slack":
    case "discord":
    case "telegram":
    case "whatsapp":
      return (
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border bg-muted/40 text-muted-foreground">
          <MessageSquareIcon className="size-3.5" aria-hidden />
        </span>
      );
    case "onepassword":
    case "bitwarden":
    case "protonpass":
      return (
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border bg-muted/40 text-muted-foreground">
          <KeyRoundIcon className="size-3.5" aria-hidden />
        </span>
      );
    case "github":
    case "t3-code":
      return (
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border bg-muted/40 text-muted-foreground">
          <CodeIcon className="size-3.5" aria-hidden />
        </span>
      );
    case "google-apps":
    case "outlook":
      return (
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md border bg-muted/40 text-muted-foreground">
          <MailIcon className="size-3.5" aria-hidden />
        </span>
      );
  }
}

function TabIcon({ tab }: { readonly tab: MarketplaceTab }) {
  switch (tab) {
    case "apps":
      return <BlocksIcon className="size-3.5 shrink-0" aria-hidden />;
    case "agents":
      return <BotIcon className="size-3.5 shrink-0" aria-hidden />;
    case "skills":
      return <BookOpenIcon className="size-3.5 shrink-0" aria-hidden />;
  }
}

export function MarketplaceNav({
  tab,
  topView,
  apps,
  searching,
  tabCounts,
  onSelectTab,
  onOpenApp,
}: {
  readonly tab: MarketplaceTab;
  readonly topView: MarketplaceView;
  readonly apps: readonly MarketplaceApp[];
  readonly searching: boolean;
  readonly tabCounts: Readonly<Record<MarketplaceTab, string | null>>;
  readonly onSelectTab: (tab: MarketplaceTab) => void;
  readonly onOpenApp: (id: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const yours = ownedApps(apps);

  const isTabCurrent = (candidate: MarketplaceTab) => {
    if (tab !== candidate) return undefined;
    if (topView.kind === "browse") return "page" as const;
    if (topView.kind === "app" && yours.some((app) => app.id === topView.id)) return undefined;
    return "location" as const;
  };

  return (
    <aside
      className="flex flex-col gap-3 border-b border-border/70 pb-3 sm:w-44 sm:shrink-0 sm:border-e sm:border-b-0 sm:pe-3 sm:pb-0"
      aria-label={gt`Marketplace sections`}
    >
      <nav aria-label={gt`Marketplace tabs`}>
        <ul className="flex flex-wrap gap-1 sm:flex-col">
          {MARKETPLACE_TABS.map((candidate) => {
            const current = isTabCurrent(candidate);
            const active = current !== undefined;
            const count = searching ? tabCounts[candidate] : null;
            return (
              <li key={candidate} className="sm:w-full">
                <Button
                  type="button"
                  size="xs"
                  variant={active ? "secondary" : "ghost"}
                  className="w-full justify-between"
                  aria-current={current}
                  onClick={() => onSelectTab(candidate)}
                >
                  <span className="inline-flex items-center gap-1.5">
                    <TabIcon tab={candidate} />
                    <span>{m(MARKETPLACE_TAB_LABELS[candidate])}</span>
                  </span>
                  {count !== null ? (
                    <Badge variant="outline" size="sm">
                      {count}
                    </Badge>
                  ) : null}
                </Button>
              </li>
            );
          })}
        </ul>
      </nav>

      {yours.length > 0 ? (
        <section className="hidden space-y-1.5 border-t border-border/60 pt-2.5 sm:block">
          <h4 className="px-2 text-2xs font-medium text-muted-foreground">
            <T>Your apps</T>
          </h4>
          <ul className="space-y-0.5">
            {yours.map((app) => {
              const isCurrent = topView.kind === "app" && topView.id === app.id;
              return (
                <li key={app.id}>
                  <Button
                    type="button"
                    size="xs"
                    variant={isCurrent ? "secondary" : "ghost"}
                    className="w-full justify-between"
                    aria-current={isCurrent ? "page" : undefined}
                    onClick={() => onOpenApp(app.id)}
                  >
                    <span className="flex min-w-0 items-center gap-1.5">
                      <AppMark app={app} />
                      <span className="truncate">{app.name}</span>
                    </span>
                    {customServerOff(app) ? (
                      <Badge variant="outline" size="sm">
                        <T>Off</T>
                      </Badge>
                    ) : app.status === "attention" ? (
                      <AlertTriangleIcon className="size-3 shrink-0 text-warning" aria-hidden />
                    ) : null}
                  </Button>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </aside>
  );
}

export interface MarketplaceCrumb {
  readonly id: string;
  readonly label: string;
}

export function MarketplaceBreadcrumbs({
  crumbs,
  onBack,
  onSelectIndex,
}: {
  readonly crumbs: readonly MarketplaceCrumb[];
  readonly onBack: () => void;
  readonly onSelectIndex: (index: number) => void;
}) {
  const gt = useGT();
  if (crumbs.length <= 1) return null;
  const parents = crumbs.slice(0, -1);
  const current = crumbs.at(-1)?.label ?? "";
  return (
    <nav
      aria-label={gt`Marketplace breadcrumbs`}
      className="flex flex-wrap items-center gap-1 border-b border-border/60 pb-2 text-xs"
    >
      <Button type="button" size="xs" variant="ghost" onClick={onBack}>
        <ArrowLeftIcon className="size-3" aria-hidden />
        <T>Back</T>
      </Button>
      <span className="text-muted-foreground/50" aria-hidden>
        |
      </span>
      {parents.map((crumb, index) => (
        <span key={crumb.id} className="inline-flex items-center gap-1">
          <Button type="button" size="xs" variant="ghost" onClick={() => onSelectIndex(index)}>
            {crumb.label}
          </Button>
          <ChevronRightIcon className="size-3 text-muted-foreground" aria-hidden />
        </span>
      ))}
      <span className="font-medium text-foreground">{current}</span>
    </nav>
  );
}

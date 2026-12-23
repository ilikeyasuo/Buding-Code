import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import {
  ChromeIcon,
  MessageSquareIcon,
  PlayIcon,
  SmartphoneIcon,
  TrophyIcon,
  XIcon,
} from "lucide-react";
import { useId, useState, type ReactNode } from "react";

import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn } from "../../lib/utils";
import { readOpenBotDesktopBridge } from "../../openbotDesktopBridge";
import { SocialNetworkMark } from "../chat/openbot/SocialFollowToast";
import { Button } from "../ui/button";
import { SidebarGroup } from "../ui/sidebar";
import { openOpenBotWorkspaceModal } from "./OpenBotWorkspaceModalsHost";
import { SidebarAlertCards, useSidebarAlertCards } from "./SidebarAlertCards";

export interface SidebarPromoCard {
  readonly id: string;
  readonly label: string;
  readonly content: ReactNode;
}

export function SidebarPromoDeck({ cards }: { readonly cards: ReadonlyArray<SidebarPromoCard> }) {
  const [chosenId, setChosenId] = useState<string | null>(null);
  const active = cards.find((card) => card.id === chosenId) ?? cards[0];
  if (!active) return null;

  return (
    <div className="flex flex-col gap-1.5" data-sidebar-promo-deck="true">
      <div>{active.content}</div>
      {cards.length > 1 ? (
        <div className="flex items-center justify-center gap-1.5 py-0.5">
          {cards.map((entry) => {
            const current = entry.id === active.id;
            return (
              <button
                key={entry.id}
                type="button"
                aria-label={entry.label}
                aria-current={current ? "true" : undefined}
                onClick={() => setChosenId(entry.id)}
                className={cn(
                  "h-1.5 rounded-full transition-all",
                  current
                    ? "w-4 bg-sidebar-foreground/70"
                    : "w-1.5 bg-sidebar-muted-foreground/35 hover:bg-sidebar-muted-foreground/60",
                )}
              />
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

const WRAPPED_PROMO_DISMISSED_KEY = "t3code:openbot-wrapped-promo-dismissed:v1";
const CHROME_EXT_DISMISSED_KEY = "t3code:openbot-chrome-extension-card-dismissed:v1";
const MOBILE_APP_DISMISSED_KEY = "t3code:openbot-mobile-app-card-dismissed:v1";
const COMMUNITY_DISMISSED_KEY = "t3code:openbot-community-card-dismissed:v1";

const CHROME_EXTENSION_URL = "https://openbot.run/download";
const DISCORD_URL = "https://discord.openbot.run";
const X_URL = "https://x.com/OpenBot_";

function openExternalLink(url: string): void {
  const externalLinks = readOpenBotDesktopBridge()?.externalLinks;
  if (externalLinks) {
    void externalLinks.open(url).catch(() => undefined);
    return;
  }
  if (typeof window !== "undefined" && window.desktopBridge?.openExternal) {
    void window.desktopBridge.openExternal(url).catch(() => undefined);
    return;
  }
  if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function SidebarWrappedPromoItem({
  year,
  onOpen,
  onDismiss,
}: {
  readonly year: number;
  readonly onOpen: () => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-accent/35 p-2.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary/12 text-primary">
            <TrophyIcon className="size-3.5" aria-hidden />
          </span>
          <div className="min-w-0">
            <div id={titleId} className="truncate text-xs font-semibold text-sidebar-foreground">
              <T>Wrapped Recap</T>
            </div>
            <div className="text-2xs tabular-nums text-sidebar-muted-foreground">{year}</div>
          </div>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Dismiss Wrapped recap`}
          onClick={onDismiss}
        >
          <XIcon className="size-3" aria-hidden />
        </Button>
      </div>
      <Button type="button" size="xs" variant="outline" onClick={onOpen}>
        <PlayIcon className="size-3" aria-hidden />
        <T>View recap</T>
      </Button>
    </section>
  );
}

export function SidebarChromeExtensionPromoItem({
  onAdd,
  onDismiss,
}: {
  readonly onAdd: () => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-accent/35 p-2.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary/12 text-primary">
            <ChromeIcon className="size-3.5" aria-hidden />
          </span>
          <div
            id={titleId}
            className="min-w-0 truncate text-xs font-semibold text-sidebar-foreground"
          >
            <T>Your agents, in Chrome</T>
          </div>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Dismiss the Chrome extension announcement`}
          onClick={onDismiss}
        >
          <XIcon className="size-3" aria-hidden />
        </Button>
      </div>
      <Button type="button" size="xs" variant="outline" onClick={onAdd}>
        <T>Add to Chrome</T>
      </Button>
    </section>
  );
}

export function SidebarMobileAppPromoItem({
  onInstall,
  onDismiss,
}: {
  readonly onInstall: (platform: "ios" | "android") => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-accent/35 p-2.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="grid size-7 shrink-0 place-items-center rounded-md bg-primary/12 text-primary">
            <SmartphoneIcon className="size-3.5" aria-hidden />
          </span>
          <div
            id={titleId}
            className="min-w-0 truncate text-xs font-semibold text-sidebar-foreground"
          >
            <T>Your agents, in your pocket</T>
          </div>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Dismiss the mobile app announcement`}
          onClick={onDismiss}
        >
          <XIcon className="size-3" aria-hidden />
        </Button>
      </div>
      <div className="grid grid-cols-2 gap-1.5">
        <Button type="button" size="xs" variant="outline" onClick={() => onInstall("ios")}>
          iPhone
        </Button>
        <Button type="button" size="xs" variant="outline" onClick={() => onInstall("android")}>
          Android
        </Button>
      </div>
    </section>
  );
}

export function SidebarCommunityCard({
  onJoinDiscord,
  onFollowX,
  onDismiss,
}: {
  readonly onJoinDiscord: () => void;
  readonly onFollowX: () => void;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const titleId = useId();
  return (
    <section
      aria-labelledby={titleId}
      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-accent/25 p-2.5"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <MessageSquareIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
          <strong id={titleId} className="truncate text-xs font-semibold text-sidebar-foreground">
            <T>Pull up a chair.</T>
          </strong>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Dismiss the community invitation`}
          onClick={onDismiss}
        >
          <XIcon className="size-3" aria-hidden />
        </Button>
      </div>
      <p className="text-2xs text-sidebar-muted-foreground">
        <T>There’s a place for you in the AI future. Join the community on Discord and X.</T>
      </p>
      <div className="flex items-center gap-1.5">
        <Button type="button" variant="secondary" size="xs" onClick={onJoinDiscord}>
          <T>Join the Discord</T>
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="icon-xs"
          aria-label={gt`Follow OpenBot on X`}
          onClick={onFollowX}
        >
          <SocialNetworkMark network="x" className="size-3" />
        </Button>
      </div>
    </section>
  );
}

export function SidebarOpenBotFooterCards({
  environmentId,
  serverName,
  thisComputer = false,
}: {
  readonly environmentId: EnvironmentId | null | undefined;
  readonly serverName: string;
  readonly thisComputer?: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [year] = useState(() => new Date().getFullYear());
  const [dismissedWrappedYear, setDismissedWrappedYear] = useLocalStorage(
    WRAPPED_PROMO_DISMISSED_KEY,
    0,
    Schema.Number,
  );
  const [chromeDismissed, setChromeDismissed] = useLocalStorage(
    CHROME_EXT_DISMISSED_KEY,
    false,
    Schema.Boolean,
  );
  const [mobileDismissed, setMobileDismissed] = useLocalStorage(
    MOBILE_APP_DISMISSED_KEY,
    false,
    Schema.Boolean,
  );
  const [communityDismissed, setCommunityDismissed] = useLocalStorage(
    COMMUNITY_DISMISSED_KEY,
    false,
    Schema.Boolean,
  );

  const alertCards = useSidebarAlertCards({ environmentId, thisComputer });

  const promoCards: SidebarPromoCard[] = [];
  if (dismissedWrappedYear !== year) {
    promoCards.push({
      id: "wrapped",
      label: gt`Wrapped Recap`,
      content: (
        <SidebarWrappedPromoItem
          year={year}
          onOpen={() => openOpenBotWorkspaceModal("wrapped")}
          onDismiss={() => setDismissedWrappedYear(year)}
        />
      ),
    });
  }
  if (!chromeDismissed) {
    promoCards.push({
      id: "chrome-extension",
      label: gt`Your agents, in Chrome`,
      content: (
        <SidebarChromeExtensionPromoItem
          onAdd={() => openExternalLink(CHROME_EXTENSION_URL)}
          onDismiss={() => setChromeDismissed(true)}
        />
      ),
    });
  }
  if (!mobileDismissed) {
    promoCards.push({
      id: "mobile-app",
      label: gt`Your agents, in your pocket`,
      content: (
        <SidebarMobileAppPromoItem
          onInstall={() => {
            void navigate({ to: "/settings/remote-control" });
          }}
          onDismiss={() => setMobileDismissed(true)}
        />
      ),
    });
  }

  if (alertCards.shown) {
    return (
      <SidebarGroup>
        <div className="mx-1 my-1">
          <SidebarAlertCards
            environmentId={environmentId}
            serverName={serverName}
            thisComputer={thisComputer}
          />
        </div>
      </SidebarGroup>
    );
  }

  if (promoCards.length > 0) {
    return (
      <SidebarGroup>
        <div className="mx-1 my-1">
          <SidebarPromoDeck cards={promoCards} />
        </div>
      </SidebarGroup>
    );
  }

  if (!communityDismissed) {
    return (
      <SidebarGroup>
        <div className="mx-1 my-1">
          <SidebarCommunityCard
            onJoinDiscord={() => openExternalLink(DISCORD_URL)}
            onFollowX={() => openExternalLink(X_URL)}
            onDismiss={() => setCommunityDismissed(true)}
          />
        </div>
      </SidebarGroup>
    );
  }

  return null;
}

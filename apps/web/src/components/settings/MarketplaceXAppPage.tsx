import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { X_AGENT_LISTING_ID, X_EXTENSION_URL } from "@t3tools/contracts/openbotBrowserExtensionX";
import type { OpenBotMarketplaceResult } from "@t3tools/contracts/openbotMarketplace";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckIcon,
  ExternalLinkIcon,
  MessageCircleIcon,
  PuzzleIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { readOpenBotDesktopBridge } from "../../openbotDesktopBridge";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import type { MarketplaceSelectableBot } from "./MarketplaceAppAccess";

type AgentDetail = Extract<OpenBotMarketplaceResult, { readonly _tag: "agent" }>;
type SetupStep = 0 | 1 | 2;

const X_WEBSITE_URL = "https://x.com";

function openExternalUrl(url: string) {
  const externalLinks = readOpenBotDesktopBridge()?.externalLinks;
  if (externalLinks) {
    void externalLinks.open(url);
  } else if (window.desktopBridge?.openExternal) {
    void window.desktopBridge.openExternal(url);
  } else {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export function MarketplaceXAppPage({
  environmentId,
  bots,
  modelSelection,
  initialSetup = false,
  onOpenChat,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly MarketplaceSelectableBot[];
  readonly modelSelection: ModelSelection | null;
  readonly initialSetup?: boolean;
  readonly onOpenChat?: ((botId: string) => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const canUseMarketplace = useAtomValue(
    serverEnvironment.openBotMarketplace.permissionAtom(environmentId),
  );
  const runMarketplace = useAtomCommand(serverEnvironment.openBotMarketplace, {
    reportFailure: false,
  });

  const [listing, setListing] = useState<AgentDetail | null>(null);
  const [loadingListing, setLoadingListing] = useState(true);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [step, setStep] = useState<SetupStep>(0);
  const [busy, setBusy] = useState(false);

  const loadListing = async () => {
    setLoadingListing(true);
    setErrorText(null);
    const result = await runMarketplace({
      environmentId,
      input: { _tag: "agent", listingId: X_AGENT_LISTING_ID },
    });
    setLoadingListing(false);
    if (result._tag === "Failure") {
      setErrorText(formatEnvironmentQueryError(result.cause, m));
      return null;
    }
    if (result.value._tag === "agent") {
      setListing(result.value);
      return result.value;
    }
    return null;
  };

  const initLoad = useEffectEvent(() => {
    void runMarketplace({
      environmentId,
      input: { _tag: "agent", listingId: X_AGENT_LISTING_ID },
    }).then((result) => {
      setLoadingListing(false);
      if (result._tag === "Failure") {
        setErrorText(formatEnvironmentQueryError(result.cause, m));
        return;
      }
      if (result.value._tag === "agent") {
        setListing(result.value);
        if (initialSetup && !result.value.installedBotId) {
          setWizardOpen(true);
        }
      }
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch the curated X Desk agent listing state from the marketplace when opening the X app page.
  useEffect(() => {
    initLoad();
  }, []);

  const installedBot =
    (listing?.installedBotId ? bots.find((bot) => bot.id === listing.installedBotId) : undefined) ??
    bots.find((bot) => bot.name.toLowerCase() === "x desk") ??
    null;

  const canUpdate =
    listing !== null &&
    listing.installedBotId !== null &&
    listing.installedVersionId !== null &&
    listing.installedVersionId !== listing.versionId;

  const beginSetup = () => {
    setErrorText(null);
    setStep(0);
    setWizardOpen(true);
  };

  const showAgentStep = () => {
    setStep(1);
    if (!listing && !loadingListing) {
      void loadListing();
    }
  };

  const handleInstallOrUpdate = async (isUpdate: boolean) => {
    const target = listing ?? (await loadListing());
    if (!target || !canUseMarketplace || busy) return;
    if (!isUpdate && target.installedBotId) {
      setStep(2);
      return;
    }
    setBusy(true);
    setErrorText(null);
    const result = await runMarketplace({
      environmentId,
      input: {
        _tag: "installAgent",
        listingId: target.id,
        versionId: target.versionId,
        timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
        ...(isUpdate && target.installedBotId ? { botId: target.installedBotId } : {}),
        ...(modelSelection ? { modelSelection } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      setErrorText(formatEnvironmentQueryError(result.cause, m));
      return;
    }
    if (result.value._tag === "installed") {
      setListing({
        ...target,
        installedBotId: result.value.botId,
        installedVersionId: target.versionId,
      });
      toastManager.add({
        type: "success",
        title: isUpdate ? gt`Updated X bot` : gt`Added X bot`,
      });
      if (!isUpdate) setStep(2);
    }
  };

  const wizardStepTitle =
    step === 0 ? gt`Install the Chrome extension` : step === 1 ? gt`Add the X bot` : gt`X is ready`;

  const wizardStepDescription =
    step === 0
      ? gt`Add the OpenBot extension in Chrome and sign in so replies on X reach your server.`
      : step === 1
        ? gt`This bot receives posts you reply to on X and works on them in OpenBot.`
        : gt`Reply to any post on X with @openbot_ to send it straight to your bot.`;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-xl border bg-card p-4">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-lg border bg-background text-base font-bold text-foreground">
            X
          </div>
          <div className="min-w-0 space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">X</h3>
              <Badge variant={installedBot ? "success" : "outline"} size="sm">
                {installedBot ? <T>Connected</T> : <T>Not set up</T>}
              </Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              <T>Reply to posts on X to send them straight to your OpenBot assistant.</T>
            </p>
          </div>
        </div>
        {!installedBot ? (
          <Button
            type="button"
            size="sm"
            disabled={!canUseMarketplace || busy}
            onClick={beginSetup}
          >
            <T>Set up</T>
          </Button>
        ) : null}
      </div>

      {errorText && !wizardOpen ? (
        <Alert variant="error" size="compact">
          <AlertDescription>{errorText}</AlertDescription>
        </Alert>
      ) : null}

      {installedBot ? (
        <>
          <section className="space-y-2">
            <div className="space-y-0.5">
              <h4 className="text-xs font-medium text-muted-foreground">
                <T>Your X bot</T>
              </h4>
              <p className="text-xs text-muted-foreground">
                <T>Posts you send from X go to this bot.</T>
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <MemberAvatar
                  id={installedBot.id}
                  name={installedBot.name}
                  environmentId={environmentId}
                  avatarUrl={installedBot.avatarUrl ?? null}
                  {...(installedBot.avatarSeed ? { avatarSeed: installedBot.avatarSeed } : {})}
                  avatarHue={installedBot.avatarHue ?? null}
                  className="size-8 shrink-0"
                />
                <div className="min-w-0">
                  <div className="truncate text-sm font-medium text-foreground">
                    {installedBot.name}
                  </div>
                  {installedBot.title ? (
                    <div className="truncate text-xs text-muted-foreground">
                      {installedBot.title}
                    </div>
                  ) : null}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {canUpdate ? (
                  <Button
                    type="button"
                    size="xs"
                    disabled={!canUseMarketplace || busy}
                    onClick={() => void handleInstallOrUpdate(true)}
                  >
                    <RefreshCwIcon className="size-3" aria-hidden />
                    <T>Update</T>
                  </Button>
                ) : null}
                {onOpenChat ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    onClick={() => onOpenChat(installedBot.id)}
                  >
                    <MessageCircleIcon className="size-3" aria-hidden />
                    <T>Open chat</T>
                  </Button>
                ) : null}
              </div>
            </div>
          </section>

          <section className="space-y-2">
            <div className="space-y-0.5">
              <h4 className="text-xs font-medium text-muted-foreground">
                <T>Browser extension</T>
              </h4>
              <p className="text-xs text-muted-foreground">
                <T>Use the Chrome extension to capture posts and threads on X.</T>
              </p>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card px-3 py-2.5">
              <div className="flex min-w-0 items-center gap-2.5">
                <div className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-muted/40">
                  <PuzzleIcon className="size-4 text-muted-foreground" aria-hidden />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-medium text-foreground">
                    <T>OpenBot Chrome extension</T>
                  </div>
                  <div className="text-xs text-muted-foreground">
                    <T>Adds @openbot_ reply capture directly inside X.</T>
                  </div>
                </div>
              </div>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => openExternalUrl(X_EXTENSION_URL)}
              >
                <ExternalLinkIcon className="size-3" aria-hidden />
                <T>Get extension</T>
              </Button>
            </div>
          </section>
        </>
      ) : (
        <section className="space-y-2">
          <h4 className="text-xs font-medium text-muted-foreground">
            <T>How it works</T>
          </h4>
          <ol className="divide-y rounded-lg border bg-card text-xs">
            <li className="flex items-start gap-2.5 px-3 py-2.5">
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-foreground">
                1
              </span>
              <p className="text-muted-foreground">
                <strong className="font-medium text-foreground">
                  <T>Reply on X.</T>
                </strong>{" "}
                <T>
                  Mention <Var>@openbot_</Var> in a reply box with what you want researched,
                  summarized, or saved.
                </T>
              </p>
            </li>
            <li className="flex items-start gap-2.5 px-3 py-2.5">
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-foreground">
                2
              </span>
              <p className="text-muted-foreground">
                <strong className="font-medium text-foreground">
                  <T>Extension captures context.</T>
                </strong>{" "}
                <T>
                  The Chrome extension sends the thread, linked articles, and media privately to
                  your server without posting publicly.
                </T>
              </p>
            </li>
            <li className="flex items-start gap-2.5 px-3 py-2.5">
              <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-foreground">
                3
              </span>
              <p className="text-muted-foreground">
                <strong className="font-medium text-foreground">
                  <T>Your bot gets to work.</T>
                </strong>{" "}
                <T>Review the reply and follow up anytime inside OpenBot.</T>
              </p>
            </li>
          </ol>
        </section>
      )}

      <section className="space-y-2">
        <h4 className="text-xs font-medium text-muted-foreground">
          <T>Information</T>
        </h4>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 rounded-lg border bg-card px-3.5 py-3 text-xs">
          <dt className="text-muted-foreground">
            <T>Developer</T>
          </dt>
          <dd className="text-foreground">X</dd>
          <dt className="text-muted-foreground">
            <T>Category</T>
          </dt>
          <dd className="text-foreground">
            <T>Automation</T>
          </dd>
          <dt className="text-muted-foreground">
            <T>Website</T>
          </dt>
          <dd>
            <Button
              type="button"
              variant="link"
              size="xs"
              onClick={() => openExternalUrl(X_WEBSITE_URL)}
            >
              x.com
              <ExternalLinkIcon className="size-3" aria-hidden />
            </Button>
          </dd>
        </dl>
      </section>

      <Dialog
        open={wizardOpen}
        onOpenChange={(open) => {
          if (!open && !busy) setWizardOpen(false);
        }}
      >
        <DialogPopup className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{wizardStepTitle}</DialogTitle>
            <DialogDescription>{wizardStepDescription}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="space-y-3 text-xs">
              <div className="flex items-center gap-2 text-2xs text-muted-foreground">
                <Badge variant={step >= 0 ? "secondary" : "outline"} size="sm">
                  <T>1. Extension</T>
                </Badge>
                <span aria-hidden>/</span>
                <Badge variant={step >= 1 ? "secondary" : "outline"} size="sm">
                  <T>2. Bot</T>
                </Badge>
              </div>

              {errorText ? (
                <Alert variant="error" size="compact">
                  <AlertDescription>{errorText}</AlertDescription>
                </Alert>
              ) : null}

              {step === 0 ? (
                <ol className="space-y-2 rounded-lg border bg-muted/20 p-3 text-foreground">
                  <li className="flex items-start gap-2">
                    <span className="text-muted-foreground">1.</span>
                    <span>
                      <T>Open the OpenBot extension in the Chrome Web Store.</T>
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-muted-foreground">2.</span>
                    <span>
                      <T>Click Add to Chrome to install it.</T>
                    </span>
                  </li>
                  <li className="flex items-start gap-2">
                    <span className="text-muted-foreground">3.</span>
                    <span>
                      <T>Sign in to connect the extension to this server.</T>
                    </span>
                  </li>
                </ol>
              ) : null}

              {step === 1 ? (
                <div className="space-y-3">
                  {loadingListing && !listing ? (
                    <div className="flex items-center justify-center gap-2 py-4 text-muted-foreground">
                      <Spinner size="sm" />
                      <span>
                        <T>Loading X bot details…</T>
                      </span>
                    </div>
                  ) : listing ? (
                    <div className="rounded-lg border bg-card p-3">
                      <div className="text-sm font-medium text-foreground">{listing.name}</div>
                      {listing.title ? (
                        <div className="text-xs text-muted-foreground">{listing.title}</div>
                      ) : null}
                      {listing.description ? (
                        <p className="mt-1.5 text-xs text-muted-foreground">
                          {listing.description}
                        </p>
                      ) : null}
                    </div>
                  ) : null}
                  <ul className="space-y-1.5 rounded-lg border bg-muted/20 p-3 text-foreground">
                    <li className="flex items-center gap-2">
                      <CheckIcon className="size-3.5 shrink-0 text-success" aria-hidden />
                      <span>
                        <T>Receives posts you capture from X</T>
                      </span>
                    </li>
                    <li className="flex items-center gap-2">
                      <CheckIcon className="size-3.5 shrink-0 text-success" aria-hidden />
                      <span>
                        <T>Works on tasks and replies inside OpenBot</T>
                      </span>
                    </li>
                    <li className="flex items-center gap-2">
                      <CheckIcon className="size-3.5 shrink-0 text-success" aria-hidden />
                      <span>
                        <T>Never posts to X on your behalf</T>
                      </span>
                    </li>
                  </ul>
                </div>
              ) : null}

              {step === 2 ? (
                <div className="flex items-center gap-2 rounded-lg border border-success/40 bg-success/10 p-3 text-foreground">
                  <CheckIcon className="size-4 shrink-0 text-success" aria-hidden />
                  <span>
                    <T>Your X bot is installed and ready to receive posts.</T>
                  </span>
                </div>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            {step === 0 ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => openExternalUrl(X_EXTENSION_URL)}
                >
                  <ExternalLinkIcon className="size-3.5" aria-hidden />
                  <T>Get extension</T>
                </Button>
                <Button type="button" size="sm" onClick={showAgentStep}>
                  <T>Next</T>
                </Button>
              </>
            ) : null}
            {step === 1 ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setStep(0)}
                >
                  <T>Back</T>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  disabled={busy || !listing || !canUseMarketplace}
                  onClick={() => void handleInstallOrUpdate(false)}
                >
                  {busy ? <T>Adding…</T> : <T>Add bot</T>}
                </Button>
              </>
            ) : null}
            {step === 2 ? (
              <Button type="button" size="sm" onClick={() => setWizardOpen(false)}>
                <T>Done</T>
              </Button>
            ) : null}
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}

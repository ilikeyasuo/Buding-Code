import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { resolveRemotePairingTarget } from "@t3tools/shared/remote";
import { Link, useNavigate } from "@tanstack/react-router";
import { msg, T, useGT, useMessages } from "gt-react";
import { CopyIcon, Link2Icon, UsersIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { connectPairing } from "../../connection/onboarding";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { peekOpenBotDeepLink, subscribeOpenBotDeepLink } from "../../openBotDeepLinkStore";
import { useAtomCommand } from "../../state/use-atom-command";
import { DefaultServerRecovery } from "../servers/DefaultServerRecovery";
import { BotCrmPanel } from "../sidebar/BotCrm";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { BotExtensionsPanel } from "./BotExtensions";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import OpenBotAdminPoliciesSettingsContainer from "./OpenBotAdminPoliciesSettings";
import {
  ServerAppearanceAndUpdateSection,
  ServerMembersAndEnterpriseSection,
  ServerSignalHomeAndPrivacySection,
} from "./OpenBotServerEnterpriseSections";
import {
  ServerAgentDefaultsSection,
  ServerBrowserComputerSharingSection,
  ServerMediaApprovalSection,
  ServerMemoryLimitSection,
  ServerProviderPoliciesSection,
} from "./OpenBotServerPolicySections";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

interface PendingTeamInvite {
  readonly token: string;
  readonly url: string;
  readonly seq: number;
}

function canPairDirectly(candidate: string): boolean {
  try {
    resolveRemotePairingTarget({ pairingUrl: candidate });
    return true;
  } catch {
    return false;
  }
}

export function PlatformSettingsPanel() {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const setting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const connectPairingEnvironment = useAtomCommand(connectPairing, { reportFailure: false });
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const [nearDeepLinkSeq, setNearDeepLinkSeq] = useState(
    () => peekOpenBotDeepLink("near-signature")?.seq ?? 0,
  );
  const [teamInvite, setTeamInvite] = useState<PendingTeamInvite | null>(() => {
    const entry = peekOpenBotDeepLink("team-invite");
    return entry ? { token: entry.token, url: entry.url, seq: entry.seq } : null;
  });
  const [joiningInvite, setJoiningInvite] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expand workspace extensions when openbot://near-signature arrives and consume openbot://invite team server invites on /settings/platform.
  useEffect(() => {
    const unsubNear = subscribeOpenBotDeepLink(
      "near-signature",
      (entry) => {
        setNearDeepLinkSeq(entry.seq);
      },
      { consume: false },
    );
    const unsubTeamInvite = subscribeOpenBotDeepLink("team-invite", (entry) => {
      setTeamInvite({ token: entry.token, url: entry.url, seq: entry.seq });
    });
    return () => {
      unsubNear();
      unsubTeamInvite();
    };
  }, []);

  const { copyToClipboard } = useCopyToClipboard({
    target: {
      target: "team server invite",
      unavailableMessage: msg("Clipboard API is unavailable."),
      failureMessage: msg("Failed to copy invite to the clipboard."),
    },
    onCopy: () => {
      toastManager.add({ type: "success", title: gt`Team invite copied` });
    },
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: gt`Could not copy invite`,
        description: thrownErrorMessage(error, messages),
      });
    },
  });

  const pairingCandidate = teamInvite
    ? canPairDirectly(teamInvite.url)
      ? teamInvite.url
      : canPairDirectly(teamInvite.token)
        ? teamInvite.token
        : null
    : null;

  const handleJoinServer = async () => {
    if (!pairingCandidate || joiningInvite) return;
    setJoiningInvite(true);
    const result = await connectPairingEnvironment({ pairingUrl: pairingCandidate });
    setJoiningInvite(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        toastManager.add({
          type: "error",
          title: gt`Could not join team server`,
          description:
            thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
            gt`Check the invite link and try again.`,
        });
      }
      return;
    }
    setTeamInvite(null);
    toastManager.add({
      type: "success",
      title: gt`Joined team server`,
    });
  };

  const forceOpenSeq = Math.max(nearDeepLinkSeq, teamInvite?.seq ?? 0);

  return (
    <SettingsPageContainer>
      {teamInvite ? (
        <div
          role="region"
          aria-label={gt`Team server invite`}
          className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2.5"
        >
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <UsersIcon className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="text-xs font-medium text-foreground">
                <T>Team server invite received</T>
              </p>
              <p className="truncate font-mono text-xs text-muted-foreground">
                {teamInvite.token || teamInvite.url}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {pairingCandidate ? (
              <Button size="xs" disabled={joiningInvite} onClick={() => void handleJoinServer()}>
                <Link2Icon className="size-3.5" aria-hidden />
                {joiningInvite ? <T>Joining…</T> : <T>Join server</T>}
              </Button>
            ) : (
              <Button
                size="xs"
                variant="outline"
                onClick={() => void navigate({ to: "/settings/connections" })}
              >
                <Link2Icon className="size-3.5" aria-hidden />
                <T>Open connections</T>
              </Button>
            )}
            <Button
              size="xs"
              variant="outline"
              onClick={() => copyToClipboard(teamInvite.token || teamInvite.url)}
            >
              <CopyIcon className="size-3.5" aria-hidden />
              <T>Copy invite</T>
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Dismiss team invite banner`}
              onClick={() => setTeamInvite(null)}
            >
              <XIcon className="size-3.5" aria-hidden />
            </Button>
          </div>
        </div>
      ) : null}
      {connected ? (
        <>
          <section aria-label={gt`Server Policies & Audit`} className="space-y-4">
            <OpenBotAdminPoliciesSettingsContainer
              key={`admin-policies:${environment.environmentId}`}
              environmentId={environment.environmentId}
            />
            <ServerMemoryLimitSection
              key={`memory-limit:${environment.environmentId}`}
              environmentId={environment.environmentId}
            />
            <ServerMediaApprovalSection
              key={`media-approval:${environment.environmentId}`}
              environmentId={environment.environmentId}
            />
            <ServerAgentDefaultsSection
              key={`agent-defaults:${environment.environmentId}`}
              environmentId={environment.environmentId}
            />
            <ServerBrowserComputerSharingSection
              key={`browser-sharing:${environment.environmentId}`}
              environmentId={environment.environmentId}
            />
            <ServerProviderPoliciesSection
              key={`provider-policies:${environment.environmentId}`}
              environmentId={environment.environmentId}
            />
            <ServerSignalHomeAndPrivacySection
              key={`signal-home:${environment.environmentId}`}
              environmentId={environment.environmentId}
            />
            <ServerAppearanceAndUpdateSection
              key={`appearance-update:${environment.environmentId}`}
              environmentId={environment.environmentId}
              environmentLabel={environment.label}
            />
            <ServerMembersAndEnterpriseSection
              key={`members-enterprise:${environment.environmentId}`}
              environmentId={environment.environmentId}
              environmentLabel={environment.label}
            />
          </section>
          <DefaultServerRecovery />
          <FoldedSettingsSection
            id={setting("platform").id}
            title={gt`Workspace extensions`}
            summary={gt`Organizations, hosted sites, background processes, NEAR wallet, and CRM`}
            forceOpen={forceOpenSeq}
          >
            <div className="space-y-6 p-4">
              <BotExtensionsPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
                excludeTabs={["remoteDesktop", "plugins"]}
              />
              <div className="border-t border-border/50 pt-4">
                <h3 className="mb-2 text-sm font-medium text-foreground">
                  <T>CRM</T>
                </h3>
                <p className="mb-3 text-xs text-muted-foreground">
                  <T>Customers, plans, payments, Stripe sync, and proposals.</T>
                </p>
                <BotCrmPanel
                  key={environment.environmentId}
                  environmentId={environment.environmentId}
                />
              </div>
            </div>
          </FoldedSettingsSection>
        </>
      ) : (
        <>
          <SettingsSection
            {...setting("platform")}
            headerAction={
              <Button size="xs" variant="outline" render={<Link to="/server-setup" />}>
                <T>Headless server setup</T>
              </Button>
            }
          >
            <p className="px-4 py-3 text-sm text-muted-foreground">
              <T>
                Connect an environment to manage workspace policies, organizations, and extensions.
              </T>
            </p>
          </SettingsSection>
          <DefaultServerRecovery />
        </>
      )}
    </SettingsPageContainer>
  );
}

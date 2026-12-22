import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { peekOpenBotDeepLink, subscribeOpenBotDeepLink } from "../../openBotDeepLinkStore";
import { BotCrmPanel } from "../sidebar/BotCrm";
import { BotExtensionsPanel } from "./BotExtensions";
import { FoldedSettingsSection } from "./FoldedSettingsSection";
import OpenBotAdminPoliciesSettingsContainer from "./OpenBotAdminPoliciesSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function PlatformSettingsPanel() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;
  const [nearDeepLinkSeq, setNearDeepLinkSeq] = useState(
    () => peekOpenBotDeepLink("near-signature")?.seq ?? 0,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expand workspace extensions automatically when an openbot://near-signature deep link arrives so BotExtensionsPanel mounts and submits the signature.
  useEffect(() => {
    return subscribeOpenBotDeepLink(
      "near-signature",
      (entry) => {
        setNearDeepLinkSeq(entry.seq);
      },
      { consume: false },
    );
  }, []);

  return (
    <SettingsPageContainer>
      {connected ? (
        <>
          <section aria-label={gt`Server Policies & Audit`} className="space-y-4">
            <OpenBotAdminPoliciesSettingsContainer
              key={`admin-policies:${environment.environmentId}`}
              environmentId={environment.environmentId}
            />
          </section>
          <FoldedSettingsSection
            id={setting("platform").id}
            title={gt`Workspace extensions`}
            summary={gt`Organizations, hosted sites, background processes, NEAR wallet, and CRM`}
            forceOpen={nearDeepLinkSeq}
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
        <SettingsSection {...setting("platform")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>
              Connect an environment to manage workspace policies, organizations, and extensions.
            </T>
          </p>
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}

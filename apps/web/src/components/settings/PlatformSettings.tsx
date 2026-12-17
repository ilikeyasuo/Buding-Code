import { T, useGT } from "gt-react";

import { BotCrmPanel } from "../sidebar/BotCrm";
import { BotExtensionsPanel } from "./BotExtensions";
import OpenBotAdminPoliciesSettingsContainer from "./OpenBotAdminPoliciesSettings";
import { OpenBotAgentExtrasSettings } from "./OpenBotAgentExtrasSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function PlatformSettingsPanel() {
  const gt = useGT();
  const setting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;

  return (
    <SettingsPageContainer>
      {connected ? (
        <>
          <SettingsSection
            {...setting("platform")}
            description={
              <T>
                Manage organizations &amp; team permissions, hosted web sites, background processes,
                and NEAR wallet signing.
              </T>
            }
          >
            <div className="p-4">
              <BotExtensionsPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
                excludeTabs={["remoteDesktop", "plugins"]}
              />
            </div>
          </SettingsSection>
          <OpenBotAgentExtrasSettings
            key={`agent-extras:${environment.environmentId}`}
            environmentId={environment.environmentId}
          />
          <section aria-label={gt`Server Policies & Audit`} className="space-y-4">
            <OpenBotAdminPoliciesSettingsContainer
              key={`admin-policies:${environment.environmentId}`}
              environmentId={environment.environmentId}
            />
          </section>
          <SettingsSection
            title={gt`CRM`}
            description={<T>Customers, plans, payments, Stripe sync, and proposals.</T>}
          >
            <div className="p-4">
              <BotCrmPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
              />
            </div>
          </SettingsSection>
        </>
      ) : (
        <SettingsSection {...setting("platform")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>
              Connect an environment to manage organizations, hosted sites, background processes,
              and CRM.
            </T>
          </p>
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}

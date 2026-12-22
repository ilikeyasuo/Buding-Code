import { T } from "gt-react";

import { BotEmailPanel } from "../sidebar/BotEmail";
import { BotGoogleAppsPanel } from "../sidebar/BotGoogleAppsPanel";
import { BotIntegrationsPanel } from "../sidebar/BotIntegrations";
import { BotMeetPanel } from "../sidebar/BotMeetPanel";
import { BotMobileBridgePanel } from "../sidebar/BotMobileBridgePanel";
import { BotOutlookPanel } from "../sidebar/BotOutlookPanel";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function ExternalChannelsSettingsPanel() {
  const setting = useSearchableSetting();
  const { environment } = useSettingsScope();
  const connected =
    environment?.connection.phase === "connected" && environment.serverConfig !== null;

  return (
    <SettingsPageContainer>
      {connected ? (
        <>
          <SettingsSection
            {...setting("external-channels")}
            description={
              <T>
                Connect Telegram, Discord, Slack, WhatsApp, and GitHub workflows directly to this
                host.
              </T>
            }
          >
            <div className="p-4">
              <BotIntegrationsPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
                defaultTab="messaging"
              />
            </div>
          </SettingsSection>
          <SettingsSection
            {...setting("google-apps")}
            description={
              <T>
                Connect Google accounts, set per-bot Gmail, Calendar, and Drive permissions, and
                manage daily and monthly call allowances.
              </T>
            }
          >
            <div className="p-4">
              <BotGoogleAppsPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
              />
            </div>
          </SettingsSection>
          <SettingsSection
            {...setting("mobile-bridge")}
            description={
              <T>
                Review pending phone location and health bridge requests and manage paired mobile
                devices.
              </T>
            }
          >
            <div className="p-4">
              <BotMobileBridgePanel
                key={`mobile-bridge:${environment.environmentId}`}
                environmentId={environment.environmentId}
              />
            </div>
          </SettingsSection>
          <SettingsSection
            {...setting("outlook")}
            description={
              <T>
                Connect Microsoft 365 or Outlook.com accounts for built-in Outlook Mail and Calendar
                tools and approve pending draft sends.
              </T>
            }
          >
            <div className="p-4">
              <BotOutlookPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
              />
            </div>
          </SettingsSection>
          <SettingsSection
            {...setting("google-meet")}
            description={
              <T>
                Join Google Meet calls with your bots, inspect live transcripts, and configure Meet
                models.
              </T>
            }
          >
            <div className="p-4">
              <BotMeetPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
              />
            </div>
          </SettingsSection>
          <SettingsSection
            {...setting("email-center")}
            description={
              <T>
                Connect IMAP/SMTP mailboxes, sync folders, organize tags and rules, and manage
                templates.
              </T>
            }
          >
            <div className="p-4">
              <BotEmailPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
              />
            </div>
          </SettingsSection>
        </>
      ) : (
        <SettingsSection {...setting("external-channels")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>Connect an environment to configure external channels and email mailboxes.</T>
          </p>
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}

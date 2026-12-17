import { T, useGT } from "gt-react";

import { BotComputerUsePanel } from "./BotComputerUse";
import { BotRemoteDesktopPanel } from "./BotExtensions";
import { OpenBotClientComputerSettings } from "./OpenBotClientComputerSettings";
import { useSettingsScope } from "./SettingsScopeContext";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";

export function RemoteControlSettingsPanel() {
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
            {...setting("remote-control")}
            description={
              <T>
                Stream this host screen with Sunshine/Moonlight or Screen Gateway, manage remote
                sessions, and pair devices.
              </T>
            }
          >
            <div className="p-4">
              <BotRemoteDesktopPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
              />
            </div>
          </SettingsSection>
          <SettingsSection
            title={gt`Host Computer Use`}
            description={
              <T>
                Optionally allow agents and bots to inspect host windows, capture screenshots, or
                automate desktop applications.
              </T>
            }
          >
            <div className="p-4">
              <BotComputerUsePanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
              />
            </div>
          </SettingsSection>
          <OpenBotClientComputerSettings
            key={`client-computer:${environment.environmentId}`}
            environmentId={environment.environmentId}
          />
        </>
      ) : (
        <SettingsSection {...setting("remote-control")}>
          <p className="px-4 py-3 text-sm text-muted-foreground">
            <T>Connect an environment to configure remote desktop and host computer control.</T>
          </p>
        </SettingsSection>
      )}
    </SettingsPageContainer>
  );
}

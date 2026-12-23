import { useGT } from "gt-react";

import {
  DEFAULT_OPENBOT_PREFERENCES,
  setOpenBotPreference,
  useOpenBotPreferences,
} from "../../lib/openbotPreferencesStore";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow } from "./settingsLayout";

export function MotionSwitches() {
  const gt = useGT();
  const preferences = useOpenBotPreferences();

  return (
    <>
      <SettingsRow
        id="openbot-background-blur"
        title={gt`Background blur`}
        description={gt`Blur behind menus and dialogs. It starts off on a computer with no GPU.`}
        devicePreference
        resetAction={
          preferences.backgroundBlur !== DEFAULT_OPENBOT_PREFERENCES.backgroundBlur ? (
            <SettingResetButton
              ariaLabel={gt`Reset background blur to default`}
              onClick={() =>
                setOpenBotPreference("backgroundBlur", DEFAULT_OPENBOT_PREFERENCES.backgroundBlur)
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={preferences.backgroundBlur}
            onCheckedChange={(checked) => setOpenBotPreference("backgroundBlur", Boolean(checked))}
            aria-label={gt`Background blur`}
          />
        }
      />

      <SettingsRow
        id="openbot-moving-faces"
        title={gt`Moving agent faces`}
        description={gt`Agent faces blink and move. They start still on a computer with no GPU.`}
        devicePreference
        resetAction={
          preferences.movingFaces !== DEFAULT_OPENBOT_PREFERENCES.movingFaces ? (
            <SettingResetButton
              ariaLabel={gt`Reset moving agent faces to default`}
              onClick={() =>
                setOpenBotPreference("movingFaces", DEFAULT_OPENBOT_PREFERENCES.movingFaces)
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={preferences.movingFaces}
            onCheckedChange={(checked) => setOpenBotPreference("movingFaces", Boolean(checked))}
            aria-label={gt`Moving agent faces`}
          />
        }
      />

      <SettingsRow
        id="openbot-icon-animations"
        title={gt`Icon animations`}
        description={gt`Icons bounce when you point to a control.`}
        devicePreference
        resetAction={
          preferences.iconAnimations !== DEFAULT_OPENBOT_PREFERENCES.iconAnimations ? (
            <SettingResetButton
              ariaLabel={gt`Reset icon animations to default`}
              onClick={() =>
                setOpenBotPreference("iconAnimations", DEFAULT_OPENBOT_PREFERENCES.iconAnimations)
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={preferences.iconAnimations}
            onCheckedChange={(checked) => setOpenBotPreference("iconAnimations", Boolean(checked))}
            aria-label={gt`Icon animations`}
          />
        }
      />

      <SettingsRow
        id="openbot-startup-animation"
        title={gt`Startup animation`}
        description={gt`Show the agent animation while the app opens.`}
        devicePreference
        resetAction={
          preferences.startupAnimation !== DEFAULT_OPENBOT_PREFERENCES.startupAnimation ? (
            <SettingResetButton
              ariaLabel={gt`Reset startup animation to default`}
              onClick={() =>
                setOpenBotPreference(
                  "startupAnimation",
                  DEFAULT_OPENBOT_PREFERENCES.startupAnimation,
                )
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={preferences.startupAnimation}
            onCheckedChange={(checked) =>
              setOpenBotPreference("startupAnimation", Boolean(checked))
            }
            aria-label={gt`Startup animation`}
          />
        }
      />
    </>
  );
}

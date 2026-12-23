import * as Haptics from "expo-haptics";
import { msg, useMessages } from "gt-react-native";
import { useEffect } from "react";
import { Platform, View } from "react-native";

import { ListChoiceRow } from "../../components/ui/ListChoiceRow";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import {
  ensureOpenBotAndroidNotificationChannels,
  OPENBOT_NOTIFICATION_SOUNDS,
  openBotNotificationSoundLabel,
  previewOpenBotNotificationSound,
  setOpenBotNotificationSound,
  setOpenBotPlaySound,
  useOpenBotNotificationSound,
  type OpenBotNotificationSound,
} from "./openbotNotificationSounds";

export function OpenBotNotificationSoundSection() {
  const m = useMessages();
  const preference = useOpenBotNotificationSound();

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers Android notification channels with bundled OpenBot sounds when opening notification settings
  useEffect(() => {
    if (Platform.OS !== "android") return;
    void ensureOpenBotAndroidNotificationChannels(m).catch(() => undefined);
  }, [m]);

  const selectSound = (sound: OpenBotNotificationSound) => {
    void Haptics.selectionAsync().catch(() => undefined);
    if (preference.sound !== sound) {
      setOpenBotNotificationSound(sound);
    }
    void previewOpenBotNotificationSound(sound).catch(() => undefined);
  };

  return (
    <View className="gap-5">
      <SettingsSection title={m(msg("Sound"))}>
        <SettingsSwitchRow
          icon="speaker.wave.2"
          label={m(msg("Play sound"))}
          subtitle={m(msg("Play a notification sound for bot alerts and local reminders."))}
          value={preference.playSound}
          onValueChange={setOpenBotPlaySound}
        />
        {OPENBOT_NOTIFICATION_SOUNDS.map((sound) => {
          const checked = preference.sound === sound;
          const label = m(openBotNotificationSoundLabel(sound));
          return (
            <ListChoiceRow
              key={sound}
              label={label}
              selected={checked}
              separated
              disabled={!preference.playSound}
              onPress={() => selectSound(sound)}
            />
          );
        })}
      </SettingsSection>
    </View>
  );
}

import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-i18n";
import { useEffect } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { impactHaptic } from "../../ui/uikit.ts";
import { ChoiceRow, ToggleRow } from "../settings/controls.tsx";
import {
  OPENBOT_NOTIFICATION_SOUNDS,
  openbotNotificationSoundAtom,
  openBotNotificationSoundLabel,
  previewOpenBotNotificationSound,
  setOpenBotNotificationSound,
  setOpenBotPlaySound,
  syncNativeOpenBotNotificationSound,
  type OpenBotNotificationSound,
} from "./openbotNotificationSounds.ts";

export function OpenBotNotificationSoundSection() {
  const m = useMessages();
  const preference = useAtomValue(openbotNotificationSoundAtom);

  // Syncs native notification channels/preferences on open so Android sound channels are ready.
  useEffect(() => {
    syncNativeOpenBotNotificationSound(preference);
  }, [preference]);

  const selectSound = (sound: OpenBotNotificationSound) => {
    impactHaptic();
    if (preference.sound !== sound) {
      setOpenBotNotificationSound(appAtomRegistry, sound);
    }
    void previewOpenBotNotificationSound(sound).catch(() => undefined);
  };

  return (
    <GroupedSection title={m(msg("Sound"))}>
      <ToggleRow
        title={m(msg("Play sound"))}
        description={m(msg("Play a notification sound for bot alerts and local reminders."))}
        value={preference.playSound}
        onChange={(value) => setOpenBotPlaySound(appAtomRegistry, value)}
      />
      {OPENBOT_NOTIFICATION_SOUNDS.map((sound) => (
        <ChoiceRow
          key={sound}
          title={m(openBotNotificationSoundLabel(sound))}
          selected={preference.sound === sound}
          disabled={!preference.playSound}
          onPress={() => selectSound(sound)}
        />
      ))}
    </GroupedSection>
  );
}

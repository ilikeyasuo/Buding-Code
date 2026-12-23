import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-i18n";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import {
  preferencesAtom,
  preferencesLoadedAtom,
  savePreferences,
} from "../../state/preferences.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { impactHaptic } from "../../ui/uikit.ts";
import { ActionRow, Note, SettingsPage, ToggleRow } from "./controls.tsx";

type HapticsSetting = "hapticsEnabled" | "streamingHapticsEnabled";

export function HapticsScreen() {
  const m = useMessages();
  const preferences = useAtomValue(preferencesAtom);
  const loaded = useAtomValue(preferencesLoadedAtom);
  const [failed, setFailed] = useState<{
    readonly setting: HapticsSetting;
    readonly value: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  const busy = !loaded || saving;

  const save = async (setting: HapticsSetting, value: boolean) => {
    setFailed(null);
    setSaving(true);
    try {
      await savePreferences({ [setting]: value });
      if (value) impactHaptic();
    } catch {
      setFailed({ setting, value });
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsPage>
      <GroupedSection>
        <ToggleRow
          title={m(msg("Haptic feedback"))}
          value={preferences.hapticsEnabled}
          disabled={busy}
          onChange={(value) => void save("hapticsEnabled", value)}
        />
        {failed ? (
          <ActionRow
            icon="arrow.clockwise"
            title={m(msg("Could not save. Tap to retry."))}
            disabled={saving}
            onPress={() => void save(failed.setting, failed.value)}
          />
        ) : null}
      </GroupedSection>
      <Note>
        {m(msg("Subtle taps for button presses, selections, and confirmations across the app."))}
      </Note>
      <GroupedSection>
        <ToggleRow
          title={m(msg("Haptic feedback on replies"))}
          value={preferences.hapticsEnabled && preferences.streamingHapticsEnabled}
          disabled={busy || !preferences.hapticsEnabled}
          onChange={(value) => void save("streamingHapticsEnabled", value)}
        />
      </GroupedSection>
      <Note>{m(msg("Gentle haptic ticks while assistant replies stream in."))}</Note>
    </SettingsPage>
  );
}

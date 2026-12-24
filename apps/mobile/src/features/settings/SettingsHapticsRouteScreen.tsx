import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Haptics from "expo-haptics";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

type HapticsSetting = "hapticsEnabled" | "streamingHapticsEnabled";

export function SettingsHapticsRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const [failed, setFailed] = useState<{
    readonly setting: HapticsSetting;
    readonly value: boolean;
  } | null>(null);
  const [saving, setSaving] = useState(false);

  const ready = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const hapticsEnabled = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value.hapticsEnabled !== false
    : true;
  const repliesEnabled = AsyncResult.isSuccess(preferencesResult)
    ? preferencesResult.value.streamingHapticsEnabled === true
    : false;
  const busy = !ready || saving;

  const save = async (setting: HapticsSetting, value: boolean) => {
    setFailed(null);
    setSaving(true);
    const result = await savePreferences({ [setting]: value });
    setSaving(false);
    if (result._tag !== "Success") {
      setFailed({ setting, value });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
      return;
    }
    if (value) {
      void Haptics.selectionAsync().catch(() => undefined);
    }
  };

  return (
    <SettingsScreen title={gt`Haptics`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="gap-2">
          <SettingsSection>
            <SettingsSwitchRow
              label={gt`Haptic feedback`}
              value={hapticsEnabled}
              disabled={busy}
              onValueChange={(value) => void save("hapticsEnabled", value)}
            />
            {failed ? (
              <SettingsActionRow
                icon="arrow.clockwise"
                label={gt`Could not save. Tap to retry.`}
                disabled={saving}
                onPress={() => void save(failed.setting, failed.value)}
              />
            ) : null}
          </SettingsSection>
          <Text className="px-2 text-sm text-foreground-muted">
            {gt`Subtle taps for button presses, selections, and confirmations across the app.`}
          </Text>
        </View>

        <View className="gap-2">
          <SettingsSection>
            <SettingsSwitchRow
              label={gt`Haptic feedback on replies`}
              value={hapticsEnabled && repliesEnabled}
              disabled={busy || !hapticsEnabled}
              onValueChange={(value) => void save("streamingHapticsEnabled", value)}
            />
          </SettingsSection>
          <Text className="px-2 text-sm text-foreground-muted">
            {gt`Gentle haptic ticks while assistant replies stream in.`}
          </Text>
        </View>
      </ScrollView>
    </SettingsScreen>
  );
}

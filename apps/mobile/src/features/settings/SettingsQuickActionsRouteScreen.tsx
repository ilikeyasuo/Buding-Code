import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import type { QuickActionKind } from "../../persistence/mobile-preferences";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  DEFAULT_QUICK_ACTION_KINDS,
  QUICK_ACTION_KINDS,
  QUICK_ACTION_LIMIT,
  republishAppShortcuts,
} from "../shortcuts/appShortcutsRuntime";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const QUICK_ACTION_LABELS: Readonly<Record<QuickActionKind, string | Msg>> = {
  latestChat: msg("Latest chat"),
  secondChat: msg("Second latest chat"),
  schedule: msg("Schedule"),
  search: msg("Search"),
  share: msg("Share app"),
  support: msg("Support"),
};

export function SettingsQuickActionsRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences, { reportFailure: false });

  const ready = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const kinds: ReadonlyArray<QuickActionKind> =
    AsyncResult.isSuccess(preferencesResult) && preferencesResult.value.quickActionKinds
      ? preferencesResult.value.quickActionKinds
      : DEFAULT_QUICK_ACTION_KINDS;
  const full = kinds.length >= QUICK_ACTION_LIMIT;

  const toggleKind = async (kind: QuickActionKind, enabled: boolean) => {
    if (enabled && !kinds.includes(kind) && full) return;
    const next = QUICK_ACTION_KINDS.filter((item) =>
      item === kind ? enabled : kinds.includes(item),
    );
    const result = await savePreferences({ quickActionKinds: next });
    if (result._tag !== "Success") {
      Dialog.alert(m(msg("Quick Actions")), m(msg("Could not save quick actions. Try again.")));
      return;
    }
    republishAppShortcuts();
  };

  return (
    <SettingsScreen title={gt`Quick Actions`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="gap-2">
          <SettingsSection>
            {QUICK_ACTION_KINDS.map((kind) => {
              const on = kinds.includes(kind);
              return (
                <SettingsSwitchRow
                  key={kind}
                  label={m(QUICK_ACTION_LABELS[kind])}
                  value={on}
                  disabled={!ready || (!on && full)}
                  onValueChange={(enabled) => void toggleKind(kind, enabled)}
                />
              );
            })}
          </SettingsSection>
          <Text className="px-2 text-sm text-foreground-muted">
            {gt`Touch and hold the app icon on your home screen to see these actions. You can turn on up to ${{ count: QUICK_ACTION_LIMIT }}.`}
          </Text>
        </View>
      </ScrollView>
    </SettingsScreen>
  );
}

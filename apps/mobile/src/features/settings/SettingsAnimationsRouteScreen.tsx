import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useGT, useMessages, type Msg } from "gt-react-native";
import { useEffect, useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { ListChoiceRow as SettingsChoiceRow } from "../../components/ui/ListChoiceRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import type { MotionPreferences } from "../../persistence/mobile-preferences";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

const DEFAULT_MOTION_PREFERENCES: MotionPreferences = {
  allAnimations: true,
  agentFaces: true,
  composerResize: true,
  textReveal: true,
  searchTransitions: true,
};

const ANIMATION_TOGGLES: ReadonlyArray<{
  readonly key: Exclude<keyof MotionPreferences, "allAnimations" | "composerResize">;
  readonly label: string | Msg;
  readonly footer: string | Msg;
}> = [
  {
    key: "agentFaces",
    label: msg("Agent faces"),
    footer: msg("Subtle expressions and ambient movement on agent avatars."),
  },
  {
    key: "textReveal",
    label: msg("Text reveal"),
    footer: msg("Smoothly fade in streaming assistant text as tokens arrive."),
  },
  {
    key: "searchTransitions",
    label: msg("Search transitions"),
    footer: msg("Animate transitions when opening and filtering search."),
  },
];

export function SettingsAnimationsRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const [osReduceMotion, setOsReduceMotion] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes OS Reduce Motion accessibility setting
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((enabled) => {
      if (active) setOsReduceMotion(enabled);
    });
    const sub = AccessibilityInfo.addEventListener("reduceMotionChanged", setOsReduceMotion);
    return () => {
      active = false;
      sub.remove();
    };
  }, []);

  const ready = AsyncResult.isSuccess(preferencesResult) && !preferencesResult.waiting;
  const motion: MotionPreferences =
    AsyncResult.isSuccess(preferencesResult) && preferencesResult.value.motionPreferences
      ? preferencesResult.value.motionPreferences
      : DEFAULT_MOTION_PREFERENCES;

  const reduced = osReduceMotion || !motion.allAnimations;

  const updateMotion = (patch: Partial<MotionPreferences>) => {
    void savePreferences({ motionPreferences: { ...motion, ...patch } });
  };

  return (
    <SettingsScreen title={gt`Animations`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="gap-2">
          <SettingsSection title={gt`Motion`}>
            <SettingsChoiceRow
              label={gt`Full motion`}
              description={gt`Enable smooth transitions and interactive motion effects.`}
              selected={motion.allAnimations}
              disabled={!ready}
              onPress={() => updateMotion({ allAnimations: true })}
            />
            <SettingsChoiceRow
              label={gt`Reduced`}
              description={gt`Minimize movement and transitions throughout the app.`}
              selected={!motion.allAnimations}
              separated
              disabled={!ready}
              onPress={() => updateMotion({ allAnimations: false })}
            />
          </SettingsSection>
          <Text className="px-2 text-sm text-foreground-muted">
            {osReduceMotion
              ? gt`System Reduce Motion is enabled on this device and overrides individual animations.`
              : gt`Choose reduced motion to tone down transitions and decorative animations.`}
          </Text>
        </View>

        {ANIMATION_TOGGLES.map((item) => (
          <View key={item.key} className="gap-2">
            <SettingsSection>
              <SettingsSwitchRow
                label={m(item.label)}
                value={motion[item.key] && !reduced}
                disabled={!ready || reduced}
                onValueChange={(enabled) => updateMotion({ [item.key]: enabled })}
              />
            </SettingsSection>
            <Text className="px-2 text-sm text-foreground-muted">{m(item.footer)}</Text>
          </View>
        ))}
      </ScrollView>
    </SettingsScreen>
  );
}

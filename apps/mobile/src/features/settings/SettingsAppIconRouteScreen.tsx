import { useAtomValue } from "@effect/atom-react";
import { AsyncResult } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { msg, useGT, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  APP_ICON_LABELS,
  APP_LOGO_COLOR_HEX,
  APP_LOGO_COLORS,
  APP_LOGO_EYE_HEX,
  DEFAULT_APP_LOGO_COLOR,
  applyNativeAppIcon,
  isAppLogoColor,
  isNativeAppIconSupported,
  readNativeAppIcon,
  type AppLogoColor,
} from "./app-icon";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

function AppIconPreview({ color, size }: { readonly color: AppLogoColor; readonly size: number }) {
  const eyeWidth = Math.max(4, Math.round(size * 0.14));
  const eyeHeight = Math.max(6, Math.round(size * 0.22));
  const gap = Math.max(4, Math.round(size * 0.18));
  const radius = Math.round(size * 0.23);

  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: radius,
        backgroundColor: APP_LOGO_COLOR_HEX[color],
      }}
      className="items-center justify-center border border-black/10"
    >
      <View className="flex-row items-center" style={{ gap }}>
        <View
          style={{
            width: eyeWidth,
            height: eyeHeight,
            borderRadius: eyeWidth / 2,
            backgroundColor: APP_LOGO_EYE_HEX,
          }}
        />
        <View
          style={{
            width: eyeWidth,
            height: eyeHeight,
            borderRadius: eyeWidth / 2,
            backgroundColor: APP_LOGO_EYE_HEX,
          }}
        />
      </View>
    </View>
  );
}

export function SettingsAppIconRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const storedColor =
    AsyncResult.isSuccess(preferencesResult) && isAppLogoColor(preferencesResult.value.appIconColor)
      ? preferencesResult.value.appIconColor
      : DEFAULT_APP_LOGO_COLOR;

  const [currentColor, setCurrentColor] = useState<AppLogoColor>(storedColor);
  const [selectedColor, setSelectedColor] = useState<AppLogoColor>(storedColor);
  const [saving, setSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads active native alternate icon on mount
  useEffect(() => {
    let active = true;
    void readNativeAppIcon().then((nativeColor) => {
      if (!active || !nativeColor) return;
      setCurrentColor(nativeColor);
      setSelectedColor(nativeColor);
    });
    return () => {
      active = false;
    };
  }, []);

  const isCurrent = selectedColor === currentColor;
  const nativeSupported = isNativeAppIconSupported();
  const selectedLabel = m(APP_ICON_LABELS[selectedColor]);

  const applySelection = async () => {
    if (saving || isCurrent) return;
    setSaving(true);
    try {
      if (nativeSupported) {
        await applyNativeAppIcon(selectedColor);
      }
      await savePreferences({ appIconColor: selectedColor });
      setCurrentColor(selectedColor);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => undefined,
      );
    } catch {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
      Dialog.alert(
        m(msg("App Icon")),
        m(msg("Could not change the app icon on this build. Try again.")),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsScreen title={gt`App Icon`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <View className="items-center gap-3 py-4">
          <AppIconPreview color={selectedColor} size={112} />
          <Text className="font-t3-semibold text-xl text-foreground">{selectedLabel}</Text>
          <Text className="px-4 text-center text-sm text-foreground-muted">
            {Platform.OS === "android"
              ? gt`Choose a look for your home screen. The icon changes when you leave the app.`
              : gt`Choose a look for your home screen. You can switch back at any time.`}
          </Text>
        </View>

        <SettingsSection title={gt`Colors`}>
          <View className="flex-row flex-wrap justify-between gap-y-4 p-4">
            {APP_LOGO_COLORS.map((color, index) => {
              const selected = color === selectedColor;
              const label = m(APP_ICON_LABELS[color]);
              return (
                <Pressable
                  key={color}
                  accessibilityRole="radio"
                  accessibilityState={{ selected }}
                  accessibilityLabel={m(
                    msg`${{ name: label }}, ${{ current: index + 1 }} of ${{ total: APP_LOGO_COLORS.length }}`,
                  )}
                  onPress={() => {
                    void Haptics.selectionAsync().catch(() => undefined);
                    setSelectedColor(color);
                  }}
                  className="w-[18%] items-center gap-1.5"
                >
                  <View
                    className={`rounded-2xl p-1 ${
                      selected ? "border-2 border-primary" : "border-2 border-transparent"
                    }`}
                  >
                    <AppIconPreview color={color} size={46} />
                  </View>
                  <Text
                    numberOfLines={1}
                    className={
                      selected
                        ? "font-t3-semibold text-xs text-foreground"
                        : "text-xs text-foreground-muted"
                    }
                  >
                    {label}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </SettingsSection>

        <View className="gap-2">
          <Button
            tone="primary"
            disabled={saving || isCurrent}
            label={isCurrent ? gt`Current icon` : saving ? gt`Updating…` : gt`Use this icon`}
            onPress={() => void applySelection()}
          />
          {!nativeSupported ? (
            <Text className="px-2 text-center text-xs text-foreground-muted">
              {gt`Your selection is saved. Switching the home-screen launcher icon requires a native build with alternate icons bundled.`}
            </Text>
          ) : null}
        </View>
      </ScrollView>
    </SettingsScreen>
  );
}

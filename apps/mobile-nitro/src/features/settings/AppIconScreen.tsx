import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, impactHaptic } from "../../ui/uikit.ts";
import {
  APP_ICON_LABELS,
  APP_LOGO_COLOR_HEX,
  APP_LOGO_COLORS,
  APP_LOGO_EYE_HEX,
  DEFAULT_APP_LOGO_COLOR,
  applyNativeAppIcon,
  isAppLogoColor,
  readNativeAppIcon,
  type AppLogoColor,
} from "./appIcon.ts";
import { SettingsPage } from "./controls.tsx";

function AppIconTile(props: { readonly color: AppLogoColor; readonly size: number }) {
  const eyeWidth = Math.max(4, Math.round(props.size * 0.14));
  const eyeHeight = Math.max(6, Math.round(props.size * 0.22));
  const gap = Math.max(4, Math.round(props.size * 0.18));
  const radius = Math.round(props.size * 0.23);

  return (
    <View
      layout={{
        width: props.size,
        height: props.size,
        alignItems: "center",
        justifyContent: "center",
        borderWidth: 1,
      }}
      style={{
        background: APP_LOGO_COLOR_HEX[props.color],
        borderColor: "rgba(0, 0, 0, 0.12)",
        cornerRadius: radius,
      }}
    >
      <View layout={{ flexDirection: "row", alignItems: "center", gap }}>
        <View
          layout={{ width: eyeWidth, height: eyeHeight }}
          style={{ background: APP_LOGO_EYE_HEX, cornerRadius: eyeWidth / 2 }}
        />
        <View
          layout={{ width: eyeWidth, height: eyeHeight }}
          style={{ background: APP_LOGO_EYE_HEX, cornerRadius: eyeWidth / 2 }}
        />
      </View>
    </View>
  );
}

export function AppIconScreen() {
  const m = useMessages();
  const theme = useTheme();
  const preferences = useAtomValue(preferencesAtom);
  const storedColor: AppLogoColor = isAppLogoColor(preferences.appIconColor)
    ? preferences.appIconColor
    : DEFAULT_APP_LOGO_COLOR;

  const [currentColor, setCurrentColor] = useState<AppLogoColor>(storedColor);
  const [selectedColor, setSelectedColor] = useState<AppLogoColor>(storedColor);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    void readNativeAppIcon().then((nativeColor) => {
      if (!active || nativeColor === null) return;
      setCurrentColor(nativeColor);
      setSelectedColor(nativeColor);
    });
    return () => {
      active = false;
    };
  }, []);

  const isCurrent = selectedColor === currentColor;
  const rows = [APP_LOGO_COLORS.slice(0, 5), APP_LOGO_COLORS.slice(5, 10)];

  const applySelection = async () => {
    if (saving || isCurrent) return;
    setSaving(true);
    try {
      try {
        await applyNativeAppIcon(selectedColor);
      } catch {
        // Persist preference even when alternate icon assets are not bundled on this build.
      }
      await savePreferences({ appIconColor: selectedColor });
      setCurrentColor(selectedColor);
      impactHaptic();
    } catch {
      alert(m(msg("App Icon")), m(msg("Could not change the app icon on this build. Try again.")));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SettingsPage>
      <View layout={{ alignItems: "center", gap: 10, paddingTop: 12, paddingBottom: 8 }}>
        <AppIconTile color={selectedColor} size={112} />
        <Text fontSize={20} fontWeight="semibold" color={theme.foreground}>
          {m(APP_ICON_LABELS[selectedColor])}
        </Text>
        <Text fontSize={14} color={theme.secondary} textAlign="center" numberOfLines={0}>
          {Platform.OS === "android"
            ? m(msg("Choose a look for your home screen. The icon changes when you leave the app."))
            : m(msg("Choose a look for your home screen. You can switch back at any time."))}
        </Text>
      </View>

      <GroupedSection title={m(msg("Colors"))}>
        <View layout={{ padding: 14, gap: 14 }}>
          {rows.map((row) => (
            <View
              key={row[0]}
              layout={{ flexDirection: "row", justifyContent: "space-between", gap: 8 }}
            >
              {row.map((color) => {
                const selected = color === selectedColor;
                return (
                  <Pressable
                    key={color}
                    onPress={() => {
                      impactHaptic();
                      setSelectedColor(color);
                    }}
                    layout={{ flex: 1, alignItems: "center", gap: 6 }}
                  >
                    <View
                      layout={{ padding: 3, borderWidth: 2 }}
                      style={{
                        borderColor: selected ? theme.primary : "transparent",
                        cornerRadius: 15,
                      }}
                    >
                      <AppIconTile color={color} size={46} />
                    </View>
                    <Text
                      fontSize={11}
                      fontWeight={selected ? "semibold" : "regular"}
                      color={selected ? theme.foreground : theme.secondary}
                      numberOfLines={1}
                    >
                      {m(APP_ICON_LABELS[color])}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          ))}
        </View>
      </GroupedSection>

      <Button
        tone="primary"
        disabled={saving || isCurrent}
        label={
          isCurrent
            ? m(msg("Current icon"))
            : saving
              ? m(msg("Updating…"))
              : m(msg("Use this icon"))
        }
        onPress={() => void applySelection()}
      />
    </SettingsPage>
  );
}

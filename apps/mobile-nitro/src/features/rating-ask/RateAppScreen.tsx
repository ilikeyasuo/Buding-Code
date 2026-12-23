import { useAtomValue } from "@effect/atom-react";
import { msg, type Msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, impactHaptic } from "../../ui/uikit.ts";
import { SettingsPage } from "../settings/controls.tsx";
import { openFeedbackXPost, openStoreReviewPage } from "./ratingAsk.ts";

const STARS = [1, 2, 3, 4, 5] as const;
type StarRating = (typeof STARS)[number];

const STAR_HINTS: Readonly<Record<StarRating, string | Msg>> = {
  1: msg("Oh no. Tell us what went wrong."),
  2: msg("Sorry about that. What should we fix first?"),
  3: msg("Fair. Tell us on X what would make it a 5."),
  4: msg("Nice! The store is one tap away."),
  5: msg("You made our day!"),
};

export function RateAppScreen() {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation();
  const preferences = useAtomValue(preferencesAtom);
  const [rating, setRating] = useState<StarRating | null>(null);
  const [busy, setBusy] = useState(false);
  const [thanks, setThanks] = useState<"store" | "feedback" | null>(null);

  const close = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };

  const selectStar = (value: StarRating) => {
    impactHaptic();
    setRating(value);
  };

  const submit = async (destination: "store" | "x") => {
    if (busy) return;
    setBusy(true);
    try {
      if (destination === "store") {
        await openStoreReviewPage();
      } else {
        await openFeedbackXPost();
      }
      await savePreferences({
        ratingAsk: { ...preferences.ratingAsk, lastAsked: Date.now(), done: true },
      });
      setThanks(destination === "x" ? "feedback" : "store");
    } catch {
      alert(m(msg("Rate app")), m(msg("Could not open the page.")));
    } finally {
      setBusy(false);
    }
  };

  const dismissNotNow = async () => {
    await savePreferences({
      ratingAsk: { ...preferences.ratingAsk, lastAsked: Date.now() },
    });
    close();
  };

  const storeLabel =
    Platform.OS === "android" ? m(msg("Rate on Google Play")) : m(msg("Rate on the App Store"));

  return (
    <SettingsPage>
      <View layout={{ gap: 16, paddingTop: 8 }}>
        <Text fontSize={22} fontWeight="bold" color={theme.foreground} numberOfLines={0}>
          {thanks === "feedback"
            ? m(msg("Thanks, we read every message."))
            : thanks === "store"
              ? m(msg("Thanks, that helps a lot."))
              : m(msg("Enjoying Bud Code?"))}
        </Text>

        {thanks ? (
          <Button tone="primary" label={m(msg("Done"))} onPress={close} />
        ) : (
          <>
            <Text fontSize={15} color={theme.secondary} numberOfLines={0}>
              {m(msg("A rating helps other teams discover Bud Code."))}
            </Text>

            <View layout={{ flexDirection: "row", gap: 8, paddingTop: 4 }}>
              {STARS.map((value) => {
                const filled = rating !== null && value <= rating;
                return (
                  <Pressable
                    key={value}
                    onPress={() => selectStar(value)}
                    layout={{
                      width: 48,
                      height: 48,
                      alignItems: "center",
                      justifyContent: "center",
                      borderWidth: 1,
                    }}
                    style={{
                      background: filled ? theme.subtleStrong : theme.card,
                      borderColor: filled ? theme.primary : theme.border,
                      cornerRadius: 12,
                    }}
                  >
                    <Icon
                      name={filled ? "star.fill" : "star"}
                      size={22}
                      color={filled ? theme.primary : theme.icon}
                    />
                  </Pressable>
                );
              })}
            </View>

            <Text fontSize={14} color={theme.secondary} numberOfLines={0}>
              {rating ? m(STAR_HINTS[rating]) : m(msg("Tap a star."))}
            </Text>

            <View layout={{ gap: 10, paddingTop: 12 }}>
              <Button
                tone="primary"
                disabled={busy}
                label={storeLabel}
                onPress={() => void submit("store")}
              />
              <Button
                tone="secondary"
                disabled={busy}
                label={m(msg("Post on X"))}
                onPress={() => void submit("x")}
              />
              <Button
                tone="text"
                disabled={busy}
                label={m(msg("Not now"))}
                onPress={() => void dismissNotNow()}
              />
            </View>
          </>
        )}
      </View>
    </SettingsPage>
  );
}

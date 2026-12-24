import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Haptics from "expo-haptics";
import { msg, part, plural, useGT, useMessages, type Msg } from "gt-react-native";
import { useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { EMPTY_RATING_ASK_RECORD, openFeedbackXPost, openStoreReviewPage } from "./ratingAsk";

const STARS = [1, 2, 3, 4, 5] as const;
type StarRating = (typeof STARS)[number];

const STAR_HINTS: Readonly<Record<StarRating, string | Msg>> = {
  1: msg("Oh no. Tell us what went wrong."),
  2: msg("Sorry about that. What should we fix first?"),
  3: msg("Fair. Tell us on X what would make it a 5."),
  4: msg("Nice! The store is one tap away."),
  5: msg("You made our day!"),
};

export function RateAppRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const insets = useSafeAreaInsets();
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences, { reportFailure: false });
  const [rating, setRating] = useState<StarRating | null>(null);
  const [busy, setBusy] = useState(false);
  const [thanks, setThanks] = useState<"store" | "feedback" | null>(null);

  const currentRecord =
    AsyncResult.isSuccess(preferencesResult) && preferencesResult.value.ratingAsk
      ? preferencesResult.value.ratingAsk
      : EMPTY_RATING_ASK_RECORD;

  const close = () => {
    if (navigation.canGoBack()) navigation.goBack();
  };

  const selectStar = (value: StarRating) => {
    void Haptics.selectionAsync().catch(() => undefined);
    setRating(value);
  };

  const submit = async (destination: "store" | "x") => {
    if (busy) return;
    const openPage = destination === "store" ? openStoreReviewPage : openFeedbackXPost;
    const nextThanks = destination === "x" ? "feedback" : "store";
    setBusy(true);
    try {
      await openPage();
      await savePreferences({
        ratingAsk: { ...currentRecord, lastAsked: Date.now(), done: true },
      });
      setThanks(nextThanks);
    } catch {
      Dialog.alert(m(msg("Rate app")), m(msg("Could not open the page.")));
    }
    setBusy(false);
  };

  const dismissNotNow = async () => {
    await savePreferences({
      ratingAsk: { ...currentRecord, lastAsked: Date.now() },
    });
    close();
  };

  const storeLabel =
    Platform.OS === "android" ? gt`Rate on Google Play` : gt`Rate on the App Store`;

  return (
    <SettingsScreen title={gt`Rate app`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="flex-grow justify-between gap-6 px-6 pt-8"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 20) + 16 }}
      >
        <View className="gap-4">
          <Text className="font-t3-bold text-2xl text-foreground">
            {thanks === "feedback"
              ? gt`Thanks, we read every message.`
              : thanks === "store"
                ? gt`Thanks, that helps a lot.`
                : gt`Enjoying Bud Code?`}
          </Text>
          {thanks ? (
            <Button tone="primary" label={gt`Done`} onPress={close} />
          ) : (
            <>
              <Text className="text-base text-foreground-muted">
                {gt`A rating helps other teams discover Bud Code.`}
              </Text>
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel={gt`Rating`}
                className="mt-2 flex-row gap-2"
              >
                {STARS.map((value) => {
                  const filled = rating !== null && value <= rating;
                  return (
                    <Pressable
                      key={value}
                      accessibilityRole="radio"
                      accessibilityState={{ selected: rating === value }}
                      accessibilityLabel={m(
                        msg`${plural({ count: value }, { one: part`${{ count: value }} star`, other: part`${{ count: value }} stars` })}`,
                      )}
                      onPress={() => selectStar(value)}
                      className={`size-12 items-center justify-center rounded-xl border ${
                        filled ? "border-primary bg-primary/15" : "border-border bg-card"
                      }`}
                    >
                      <SymbolView
                        name={filled ? "star.fill" : "star"}
                        size={24}
                        tintColorClassName={filled ? "accent-primary" : "accent-icon"}
                      />
                    </Pressable>
                  );
                })}
              </View>
              <Text className="text-sm text-foreground-muted">
                {rating ? m(STAR_HINTS[rating]) : gt`Tap a star.`}
              </Text>
            </>
          )}
        </View>

        {thanks ? null : (
          <View className="gap-2.5">
            <Button
              tone="primary"
              disabled={busy}
              label={storeLabel}
              onPress={() => void submit("store")}
            />
            <Button
              tone="secondary"
              disabled={busy}
              label={gt`Post on X`}
              onPress={() => void submit("x")}
            />
            <Button
              tone="text"
              disabled={busy}
              label={gt`Not now`}
              onPress={() => void dismissNotNow()}
            />
          </View>
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

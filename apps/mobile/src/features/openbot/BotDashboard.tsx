import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotDashboardCard,
  OpenBotDashboardAction,
  OpenBotBot,
} from "@t3tools/contracts";
import {
  dashboardRows,
  dashboardActions,
  dashboardStatus,
  dashboardPrompt,
} from "@t3tools/shared/openbotDashboard";
import { dashboardChart } from "@t3tools/shared/openbotDashboardChart";
import { AsyncResult } from "effect/reactivity";
import { useState, type ReactNode } from "react";
import { StackActions, useNavigation } from "@react-navigation/native";
import { msg, useMessages, useLocale } from "gt-react-native";
import { View } from "react-native";
import { WebView } from "react-native-webview";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  createNewTaskDraft,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { SettingsSection } from "../settings/components/SettingsSection";

type Props = {
  environmentId: EnvironmentId;
  bots: readonly OpenBotBot[];
  menu: (
    title: string,
    items: { title: string; run: () => void; destructive?: boolean }[],
  ) => ReactNode;
};

export function BotDashboard(props: Props) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  return (
    <SettingsSection title={m(msg("Dashboard"))}>
      <View className="gap-3 px-4 py-3">
        <Button
          size="compact"
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <Cards {...props} /> : null}
      </View>
    </SettingsSection>
  );
}

function Cards({ environmentId, bots, menu }: Props) {
  const m = useMessages();
  const locale = useLocale();
  const snapshot = useAtomValue(serverEnvironment.openbotDashboard({ environmentId, input: {} }));
  const allowed = useAtomValue(
    serverEnvironment.changeOpenBotDashboard.permissionAtom(environmentId),
  );
  const navigation = useNavigation();
  const { themeAppearance } = useAppearancePreferences();
  const mutate = useAtomCommand(serverEnvironment.changeOpenBotDashboard);
  const change = (input: OpenBotDashboardAction, card: OpenBotDashboardCard) => {
    const apply = () => void mutate({ environmentId, input });
    if (input.type != "remove") return apply();
    Dialog.confirm({
      title: m(msg("Remove card?")),
      message: card.title,
      confirmText: m(msg("Remove")),
      destructive: true,
      onConfirm: apply,
    });
  };
  const ask = async (bot: OpenBotBot, card: OpenBotDashboardCard) => {
    await waitForComposerDraftsLoaded();
    const draftId = createNewTaskDraft({ environmentId, projectId: bot.projectId });
    setComposerDraftText(draftId, dashboardPrompt(card, m));
    navigation.dispatch(StackActions.push("Thread", { draft: { draftId, title: bot.name } }));
  };

  if (AsyncResult.isFailure(snapshot))
    return <Text>{m(msg("Could not load the dashboard."))}</Text>;
  if (!AsyncResult.isSuccess(snapshot)) return <Text>{m(msg("Loading…"))}</Text>;
  const cards = snapshot.value.cards;
  if (!cards.length)
    return <Text>{m(msg("Ask a bot to add a number, note or chart to your dashboard."))}</Text>;
  return dashboardRows(cards).map((row) => (
    <View key={row[0]!.id} className="flex-row gap-2">
      {row.map((card) => {
        const bot = bots.find((candidate) => candidate.id == card.agentId);
        const { body } = card;
        const height = card.rows >= 3 ? 280 : 200;
        const actions = () =>
          menu(card.title, [
            ...(bot
              ? [{ title: m(msg("Ask bot to update")), run: () => void ask(bot, card) }]
              : []),
            ...dashboardActions(cards, card, m).map(({ label, input }) => ({
              title: label,
              run: () => void change(input, card),
              destructive: input.type == "remove",
            })),
          ]);
        return (
          <View key={card.id} className="flex-1 gap-1.5 rounded-xl border border-border p-2.5">
            <View className="flex-row items-center">
              <Text className="flex-1 font-t3-medium text-sm text-foreground">{card.title}</Text>
              {allowed ? actions() : null}
            </View>
            {body.kind == "stat" ? (
              <View>
                <Text
                  selectable
                  className="font-t3-semibold text-2xl text-foreground"
                  numberOfLines={1}
                  adjustsFontSizeToFit
                >
                  {body.value}
                </Text>
                {body.caption ? (
                  <Text className="text-sm text-foreground-muted">{body.caption}</Text>
                ) : null}
              </View>
            ) : body.kind == "numbers" ? (
              <View className="flex-row flex-wrap gap-3">
                {body.items.map((item) => (
                  <View key={`${item.label}:${item.value}`} className="min-w-[44%]">
                    <Text selectable className="font-t3-semibold text-xl text-foreground">
                      {item.value}
                    </Text>
                    <Text className="text-xs text-foreground-muted">{item.label}</Text>
                  </View>
                ))}
              </View>
            ) : body.kind == "text" ? (
              <Text selectable className="text-base text-foreground">
                {body.text}
              </Text>
            ) : (
              <View
                accessible
                accessibilityRole="image"
                accessibilityLabel={card.title}
                style={{ height }}
              >
                <WebView
                  source={{
                    html: dashboardChart(
                      body.source,
                      card.title,
                      height,
                      locale,
                      themeAppearance == "dark",
                    ),
                  }}
                  originWhitelist={["*"]}
                  scrollEnabled={false}
                  domStorageEnabled={false}
                  onShouldStartLoadWithRequest={(request) => request.url == "about:blank"}
                />
              </View>
            )}
            <Text
              className={
                card.refresh?.failure ? "text-xs text-destructive" : "text-xs text-foreground-muted"
              }
            >
              {[bot?.name, dashboardStatus(card, m, locale)].filter(Boolean).join(" · ")}
            </Text>
          </View>
        );
      })}
    </View>
  ));
}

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
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useMessages, useLocale } from "../../i18n/messages.ts";
import { openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { WebView } from "../../ui/WebView.tsx";
import { waitForComposerDraftsLoaded } from "../../state/composerDrafts.ts";
import { beginNewChat, newChatDraftAtom, selectNewChatProject } from "../../state/newChat.ts";
import { queueComposerDraft } from "../thread/Composer.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
    <GroupedSection title={m(msg("Dashboard"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <Button
          compact
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <Cards {...props} /> : null}
      </View>
    </GroupedSection>
  );
}

function Cards({ environmentId, bots, menu }: Props) {
  const m = useMessages();
  const locale = useLocale();
  const snapshot = useAtomValue(serverEnvironment.openbotDashboard({ environmentId, input: {} }));
  const allowed = useAtomValue(
    serverEnvironment.changeOpenBotDashboard.permissionAtom(environmentId),
  );
  const theme = useTheme();
  const change = async (input: OpenBotDashboardAction, card: OpenBotDashboardCard) => {
    if (
      input.type == "remove" &&
      !(await confirmAlert({
        title: m(msg("Remove card?")),
        message: card.title,
        confirmTitle: m(msg("Remove")),
        destructive: true,
      }))
    )
      return;
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotDashboard, {
      environmentId,
      input,
    });
    reportOpenBotFailure(m(msg("Dashboard")), result, m);
  };
  const ask = async (bot: OpenBotBot, card: OpenBotDashboardCard) => {
    await waitForComposerDraftsLoaded();
    beginNewChat();
    selectNewChatProject(environmentId, bot.projectId);
    const draft = appAtomRegistry.get(newChatDraftAtom);
    if (!draft) return;
    queueComposerDraft({ environmentId, threadId: draft.threadId }, dashboardPrompt(card, m));
    openNewChatWithDraft();
  };

  if (AsyncResult.isFailure(snapshot))
    return <Text>{m(msg("Could not load the dashboard."))}</Text>;
  if (!AsyncResult.isSuccess(snapshot)) return <Text>{m(msg("Loading…"))}</Text>;
  const cards = snapshot.value.cards;
  if (!cards.length)
    return <Text>{m(msg("Ask a bot to add a number, note or chart to your dashboard."))}</Text>;
  return dashboardRows(cards).map((row) => (
    <View key={row[0]!.id} layout={{ flexDirection: "row", gap: 10 }}>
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
          <View
            key={card.id}
            layout={{ flex: 1, gap: 6, padding: 10 }}
            style={{ background: theme.screen, cornerRadius: 12 }}
          >
            <View layout={{ flexDirection: "row", alignItems: "center" }}>
              <View layout={{ flex: 1 }}>
                <Text fontWeight="medium" fontSize={14} color={theme.foreground}>
                  {card.title}
                </Text>
              </View>
              {allowed ? actions() : null}
            </View>
            {body.kind == "stat" ? (
              <View layout={{ gap: 2 }}>
                <Text fontSize={23} fontWeight="semibold" color={theme.foreground}>
                  {body.value}
                </Text>
                {body.caption ? (
                  <Text fontSize={13} color={theme.secondary}>
                    {body.caption}
                  </Text>
                ) : null}
              </View>
            ) : body.kind == "numbers" ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                {body.items.map((item) => (
                  <View key={`${item.label}:${item.value}`} layout={{ gap: 2 }}>
                    <Text fontSize={20} fontWeight="semibold" color={theme.foreground}>
                      {item.value}
                    </Text>
                    <Text fontSize={12} color={theme.secondary}>
                      {item.label}
                    </Text>
                  </View>
                ))}
              </View>
            ) : body.kind == "text" ? (
              <Text fontSize={15} color={theme.foreground}>
                {body.text}
              </Text>
            ) : (
              <WebView
                source={{
                  html: dashboardChart(
                    body.source,
                    card.title,
                    height,
                    locale,
                    theme.appearance == "dark",
                  ),
                }}
                layout={{ height }}
                ephemeral
                nested
                scrollEnabled={false}
              />
            )}
            <Text fontSize={12} color={card.refresh?.failure ? theme.danger : theme.secondary}>
              {[bot?.name, dashboardStatus(card, m, locale)].filter(Boolean).join(" · ")}
            </Text>
          </View>
        );
      })}
    </View>
  ));
}

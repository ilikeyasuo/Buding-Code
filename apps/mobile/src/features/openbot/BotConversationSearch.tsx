import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot, OpenBotConversationSearchHit } from "@t3tools/contracts/openbot";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

type HitKindFilter = "all" | OpenBotConversationSearchHit["kind"];

function hitKey(hit: OpenBotConversationSearchHit): string {
  return `${hit.kind}:${hit.conversationId}:${hit.messageId}`;
}

export function BotConversationSearch({
  environmentId,
  bots,
  openChannel,
  openDm,
  openTask,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
  readonly openChannel: (channelId: string) => void;
  readonly openDm: (hit: OpenBotConversationSearchHit) => void;
  readonly openTask: (taskId: string) => void;
}) {
  const m = useMessages();
  const runSearch = useAtomCommand(serverEnvironment.openbotConversationSearch, {
    label: "conversation search",
    reportFailure: false,
  });

  const activeBots = bots.filter((bot) => !bot.hiddenAt);
  const [query, setQuery] = useState("");
  const [kindFilter, setKindFilter] = useState<HitKindFilter>("all");
  const [selectedBotId, setSelectedBotId] = useState<string>("all");
  const [searching, setSearching] = useState(false);
  const [hits, setHits] = useState<readonly OpenBotConversationSearchHit[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [hasSearched, setHasSearched] = useState(false);

  const effectiveBotId =
    selectedBotId !== "all" && activeBots.some((bot) => bot.id === selectedBotId)
      ? selectedBotId
      : "all";

  const kindLabel = (kind: OpenBotConversationSearchHit["kind"]): string => {
    switch (kind) {
      case "channel":
        return m(msg("Channel"));
      case "dm":
        return m(msg("DM"));
      case "task":
        return m(msg("Task"));
    }
  };

  const search = async (cursor: string | null, append: boolean, botIdOverride?: string) => {
    const trimmed = query.trim();
    if (!trimmed || searching) return;
    const botId = botIdOverride ?? effectiveBotId;
    setSearching(true);
    const outcome = await runSearch({
      environmentId,
      input: {
        query: trimmed,
        ...(botId !== "all" ? { agentId: botId } : {}),
        ...(cursor !== null ? { cursor } : {}),
        limit: 15,
      },
    });
    setSearching(false);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not search conversations")), outcome);
      return;
    }
    const result = outcome.value;
    setHasSearched(true);
    setTotal(result.total);
    setNextCursor(result.nextCursor);
    setHits((current) => {
      if (!append) return result.results;
      const seen = new Set(current.map(hitKey));
      return [...current, ...result.results.filter((item) => !seen.has(hitKey(item)))];
    });
  };

  const visibleHits =
    kindFilter === "all" ? hits : hits.filter((entry) => entry.kind === kindFilter);

  return (
    <SettingsSection title={m(msg("Search conversations"))}>
      <View className="gap-2 px-4 py-3">
        <View className="flex-row items-center gap-2">
          <TextInput
            className="flex-1 rounded-md border border-border-subtle bg-background px-2.5 py-1.5 text-sm text-foreground"
            placeholder={m(msg("Search channels, DMs, and tasks…"))}
            returnKeyType="search"
            value={query}
            onChangeText={setQuery}
            onSubmitEditing={() => void search(null, false)}
          />
          <Button
            size="compact"
            tone="primary"
            disabled={searching || !query.trim()}
            label={m(msg("Search"))}
            onPress={() => void search(null, false)}
          />
        </View>

        <View className="flex-row flex-wrap gap-1.5">
          {(
            [
              { id: "all", label: m(msg("All")) },
              { id: "channel", label: m(msg("Channels")) },
              { id: "dm", label: m(msg("DMs")) },
              { id: "task", label: m(msg("Tasks")) },
            ] as const
          ).map((option) => (
            <Button
              key={option.id}
              size="compact"
              tone={kindFilter === option.id ? "primary" : "secondary"}
              label={option.label}
              onPress={() => setKindFilter(option.id)}
            />
          ))}
        </View>

        {activeBots.length > 0 ? (
          <View className="flex-row flex-wrap gap-1.5">
            <Button
              size="compact"
              tone={effectiveBotId === "all" ? "primary" : "secondary"}
              label={m(msg("All bots"))}
              onPress={() => {
                setSelectedBotId("all");
                if (query.trim()) void search(null, false, "all");
              }}
            />
            {activeBots.map((bot) => (
              <Button
                key={bot.id}
                size="compact"
                tone={effectiveBotId === bot.id ? "primary" : "secondary"}
                label={bot.name}
                onPress={() => {
                  setSelectedBotId(bot.id);
                  if (query.trim()) void search(null, false, bot.id);
                }}
              />
            ))}
          </View>
        ) : null}

        {hasSearched ? (
          <Text className="text-xs text-foreground-muted">{`${total} ${m(msg("results"))}`}</Text>
        ) : null}
      </View>

      {hasSearched && visibleHits.length === 0 ? (
        <View className="border-t border-border-subtle px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {m(msg("No matching conversations found."))}
          </Text>
        </View>
      ) : null}

      {visibleHits.map((hit) => (
        <Pressable
          key={hitKey(hit)}
          accessibilityRole="button"
          onPress={() => {
            if (hit.kind === "channel") {
              openChannel(hit.conversationId);
            } else if (hit.kind === "dm") {
              openDm(hit);
            } else {
              openTask(hit.conversationId);
            }
          }}
          className="gap-1 border-t border-border-subtle px-4 py-3 active:bg-subtle"
        >
          <View className="flex-row items-center justify-between gap-2">
            <Text className="flex-1 font-t3-medium text-sm text-foreground" numberOfLines={1}>
              {hit.conversationTitle}
            </Text>
            <Text className="text-xs text-foreground-muted">{kindLabel(hit.kind)}</Text>
          </View>
          <Text className="text-xs text-foreground-muted" numberOfLines={1}>
            {hit.authorName}
          </Text>
          <Text className="text-xs text-foreground-muted" numberOfLines={2}>
            {hit.snippet || hit.text}
          </Text>
        </Pressable>
      ))}

      {nextCursor !== null ? (
        <View className="border-t border-border-subtle px-4 py-3">
          <Button
            size="compact"
            tone="secondary"
            disabled={searching}
            label={m(msg("Load more"))}
            onPress={() => void search(nextCursor, true)}
          />
        </View>
      ) : null}
    </SettingsSection>
  );
}

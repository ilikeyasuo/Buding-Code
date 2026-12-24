import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot, OpenBotConversationSearchHit } from "@t3tools/contracts/openbot";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
  const theme = useTheme();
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
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotConversationSearch,
      {
        environmentId,
        input: {
          query: trimmed,
          ...(botId !== "all" ? { agentId: botId } : {}),
          ...(cursor !== null ? { cursor } : {}),
          limit: 15,
        },
      },
    );
    setSearching(false);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not search conversations")), outcome, m);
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
    <GroupedSection title={m(msg("Search conversations"))}>
      <View
        layout={{
          gap: 8,
          paddingLeft: 18,
          paddingRight: 18,
          paddingTop: 12,
          paddingBottom: 12,
        }}
      >
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <View layout={{ flex: 1 }}>
            <TextInput
              defaultValue={query}
              placeholder={m(msg("Search channels, DMs, and tasks…"))}
              layout={{ minHeight: 34 }}
              onTextChanged={(event) => setQuery(event.text)}
            />
          </View>
          <Button
            compact
            tone="primary"
            disabled={searching || !query.trim()}
            label={m(msg("Search"))}
            onPress={() => void search(null, false)}
          />
        </View>

        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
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
              compact
              tone={kindFilter === option.id ? "primary" : "secondary"}
              label={option.label}
              onPress={() => setKindFilter(option.id)}
            />
          ))}
        </View>

        {activeBots.length > 0 ? (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            <Button
              compact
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
                compact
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
          <Text fontSize={12} color={theme.secondary}>
            {`${total} ${m(msg("results"))}`}
          </Text>
        ) : null}
      </View>

      {hasSearched && visibleHits.length === 0 ? (
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}>
          <Text fontSize={13} color={theme.secondary}>
            {m(msg("No matching conversations found."))}
          </Text>
        </View>
      ) : null}

      {visibleHits.map((hit) => (
        <Pressable
          key={hitKey(hit)}
          onPress={() => {
            if (hit.kind === "channel") {
              openChannel(hit.conversationId);
            } else if (hit.kind === "dm") {
              openDm(hit);
            } else {
              openTask(hit.conversationId);
            }
          }}
        >
          <View
            layout={{
              gap: 4,
              paddingLeft: 18,
              paddingRight: 18,
              paddingTop: 10,
              paddingBottom: 10,
            }}
          >
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View layout={{ flex: 1 }}>
                <Text fontSize={15} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
                  {hit.conversationTitle}
                </Text>
              </View>
              <Text fontSize={12} color={theme.secondary}>
                {kindLabel(hit.kind)}
              </Text>
            </View>
            <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
              {hit.authorName}
            </Text>
            <Text fontSize={12} color={theme.secondary} numberOfLines={2}>
              {hit.snippet || hit.text}
            </Text>
          </View>
        </Pressable>
      ))}

      {nextCursor !== null ? (
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 8, paddingBottom: 12 }}>
          <Button
            compact
            tone="secondary"
            disabled={searching}
            label={m(msg("Load more"))}
            onPress={() => void search(nextCursor, true)}
          />
        </View>
      ) : null}
    </GroupedSection>
  );
}

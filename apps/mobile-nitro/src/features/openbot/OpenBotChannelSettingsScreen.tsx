import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_MAX,
  OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN,
  type OpenBotChannel,
  type OpenBotChannelRetryRule,
} from "@t3tools/contracts/openbotChannels";
import { formatMessageTimestamp } from "@t3tools/shared/messageTimestamp";
import { useEnvironmentScope } from "../../state/server.ts";
import { OpenBotMemoryText } from "./OpenBotMemoryText.tsx";
import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { useNavigation, useRoute, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { channelBrowserKey, channelBrowserOf } from "@t3tools/shared/openbotChannelPresentation";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { SettingsPage, ToggleRow } from "../settings/controls.tsx";
import { BotContextControls } from "./BotContextControls.tsx";
import { ChannelFoldersSection } from "./OpenBotChannelFolders.tsx";
import { ChannelRoutinesSection } from "./OpenBotChannelRoutines.tsx";
import { ChannelPictureSection } from "./OpenBotPictureEditors.tsx";
import { OpenBotShareCardButton } from "./OpenBotShareCard.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type Navigation = StackNavigationProp<SettingsRoutes>;

export function OpenBotChannelSettingsScreen() {
  const { environmentId, channelId } = useRoute()
    .params as SettingsRoutes["OpenBotChannelSettings"];
  const pageResult = useAtomValue(
    serverEnvironment.openbotChannelLive({
      environmentId,
      input: { channelId: channelId ?? "__new__" },
    }),
  );
  const existing =
    channelId !== null ? AsyncResult.getOrElse(pageResult, () => null)?.channel : null;
  return (
    <ChannelSettingsForm
      key={`${environmentId}:${channelId ?? "new"}:${existing?.revision ?? 0}`}
      environmentId={environmentId}
      channelId={channelId}
      existing={existing ?? null}
    />
  );
}

function ChannelSettingsForm({
  environmentId,
  channelId,
  existing,
}: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string | null;
  readonly existing: OpenBotChannel | null;
}) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<Navigation>();
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canAdmin = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canSetRetry = useAtomValue(
    serverEnvironment.setOpenBotChannelRetry.permissionAtom(environmentId),
  );
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];

  const [name, setName] = useState(existing?.name ?? "");
  const [title, setTitle] = useState(existing?.title ?? "");
  const [instructions, setInstructions] = useState(existing?.instructions ?? "");
  const [memberIds, setMemberIds] = useState<string[]>(
    existing ? existing.members.map((member) => member.agentId) : [],
  );
  const [memberSearch, setMemberSearch] = useState("");
  const [leadAgentId, setLeadAgentId] = useState<string | null>(existing?.leadAgentId ?? null);
  const [isolated, setIsolated] = useState(existing?.isolated ?? false);
  const [decisionRoutingEnabled, setDecisionRoutingEnabled] = useState(
    existing?.decisionRoutingEnabled !== false,
  );
  const [parallelLimit, setParallelLimit] = useState(
    existing?.parallelLimit ?? OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT,
  );
  const [pendingRetryRule, setPendingRetryRule] = useState<OpenBotChannelRetryRule | null>(null);
  const retryRule: OpenBotChannelRetryRule = pendingRetryRule ?? existing?.retryRule ?? "wait";
  const [browserKey, setBrowserKey] = useState(() => channelBrowserKey(existing?.browser));
  const browserOptions = [
    { value: "none", label: m(msg("No one")) },
    { value: "members", label: m(msg("All members")) },
    ...bots
      .filter((bot) => memberIds.includes(bot.id))
      .map((bot) => ({
        value: `member:${bot.id}`,
        label: bot.name,
      })),
  ];
  const [saving, setSaving] = useState(false);

  const toggleMember = (botId: string) => {
    if (browserKey == `member:${botId}`) setBrowserKey("none");
    setMemberIds((prev) => {
      if (prev.includes(botId)) {
        const next = prev.filter((id) => id !== botId);
        if (leadAgentId === botId) setLeadAgentId(next[0] ?? null);
        return next;
      }
      if (prev.length === 0) setLeadAgentId(botId);
      return [...prev, botId];
    });
  };

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed || memberIds.length === 0 || saving) return;
    setSaving(true);
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.saveOpenBotChannel, {
      environmentId,
      input: {
        ...(channelId === null ? {} : { channelId }),
        draft: {
          name: trimmed,
          title: title.trim(),
          instructions: instructions.trim(),
          members: memberIds.map((agentId) => ({ agentId })),
          leadAgentId: leadAgentId && memberIds.includes(leadAgentId) ? leadAgentId : memberIds[0]!,
          isolated,
          decisionRoutingEnabled,
          parallelLimit,
          browser: channelBrowserOf(browserKey),
          ...(existing ? { icon: existing.icon ?? null } : {}),
        },
      },
    }).finally(() => setSaving(false));
    if (!reportOpenBotFailure(m(msg("Could not save channel")), outcome, m)) {
      navigation.goBack();
    }
  };

  const runContextAction = async (
    action: "new-conversation" | "compact" | "delete-history",
    confirmTitle: string,
    confirmMessage: string,
  ) => {
    if (!channelId) return;
    const confirmed = await confirmAlert({
      title: confirmTitle,
      message: confirmMessage,
      confirmTitle: m(msg("Confirm")),
      destructive: action === "delete-history",
    });
    if (!confirmed) return;
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotChannelContext,
      { environmentId, input: { channelId, action } },
    );
    reportOpenBotFailure(m(msg("Action failed")), outcome, m);
  };

  const normalizedMemberSearch = memberSearch.trim().toLowerCase();
  const visibleBots = bots.filter((bot) => {
    if (!normalizedMemberSearch) return true;
    return `${bot.name} ${bot.title}`.toLowerCase().includes(normalizedMemberSearch);
  });
  const effectiveLeadId =
    leadAgentId !== null && memberIds.includes(leadAgentId) ? leadAgentId : (memberIds[0] ?? null);
  const hasLead = leadAgentId !== null && memberIds.includes(leadAgentId);
  const parallelOptions = Array.from(
    { length: OPENBOT_CHANNEL_PARALLEL_LIMIT_MAX - OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN + 1 },
    (_, index) => OPENBOT_CHANNEL_PARALLEL_LIMIT_MIN + index,
  );
  const retryOptions: ReadonlyArray<{
    readonly value: OpenBotChannelRetryRule;
    readonly label: string;
    readonly description: string;
  }> = [
    {
      value: "wait",
      label: m(msg("Wait for me")),
      description: m(msg("Pause and let you retry or pick another bot.")),
    },
    {
      value: "backup",
      label: m(msg("Try backup model")),
      description: m(msg("Automatically retry with the bot's fallback model.")),
    },
    {
      value: "lead",
      label: m(msg("Hand off to lead")),
      description: m(msg("Automatically hand off failed work to the channel lead.")),
    },
  ];
  const handleRetryRuleChange = async (value: OpenBotChannelRetryRule) => {
    if (!channelId || !canSetRetry || pendingRetryRule !== null || value === retryRule) return;
    if (value === "lead" && !hasLead) return;
    setPendingRetryRule(value);
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.setOpenBotChannelRetry,
      { environmentId, input: { channelId, rule: value } },
    );
    setPendingRetryRule(null);
    reportOpenBotFailure(m(msg("Could not update automatic retries.")), outcome, m);
  };

  return (
    <SettingsPage>
      {existing ? (
        <>
          <ChannelPictureSection environmentId={environmentId} channel={existing} bots={bots} />
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "flex-end",
              paddingLeft: 18,
              paddingRight: 18,
            }}
          >
            <OpenBotShareCardButton
              target={{
                kind: "channel",
                name: existing.name,
                title: existing.title ?? "",
                memberNames: existing.members.map(
                  (member) =>
                    bots.find((candidate) => candidate.id === member.agentId)?.name ??
                    member.agentId,
                ),
              }}
            />
          </View>
        </>
      ) : null}
      <GroupedSection title={m(msg("Details"))}>
        <View
          layout={{ gap: 10, paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}
        >
          <TextInput
            defaultValue={name}
            placeholder={m(msg("Channel name"))}
            onTextChanged={(change) => setName(change.text)}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={title}
            placeholder={m(msg("Title (optional)"))}
            onTextChanged={(change) => setTitle(change.text)}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={instructions}
            placeholder={m(msg("Channel instructions (optional)"))}
            multiline
            onTextChanged={(change) => setInstructions(change.text)}
            layout={{ minHeight: 84 }}
          />
        </View>
      </GroupedSection>

      <GroupedSection title={m(msg("Members"))}>
        {bots.length === 0 ? (
          <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}>
            <Text fontSize={14} color={theme.secondary}>
              {m(msg("Create a bot first to add members."))}
            </Text>
          </View>
        ) : (
          <>
            <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 8 }}>
              <TextInput
                defaultValue={memberSearch}
                placeholder={m(msg("Search members…"))}
                onTextChanged={(change) => setMemberSearch(change.text)}
                layout={{ minHeight: 34 }}
              />
            </View>
            {visibleBots.length === 0 ? (
              <View
                layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 8, paddingBottom: 12 }}
              >
                <Text fontSize={13} color={theme.secondary}>
                  {m(msg("No matching bots."))}
                </Text>
              </View>
            ) : (
              visibleBots.map((bot) => {
                const selected = memberIds.includes(bot.id);
                const isLead = selected && leadAgentId === bot.id;
                return (
                  <View
                    key={bot.id}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      paddingLeft: 18,
                      paddingRight: 18,
                      paddingTop: 10,
                      paddingBottom: 10,
                    }}
                  >
                    <Pressable onPress={() => toggleMember(bot.id)} layout={{ flex: 1 }}>
                      <Text
                        fontSize={15}
                        fontWeight="medium"
                        color={selected ? theme.foreground : theme.secondary}
                      >
                        {`${selected ? "✓ " : ""}${bot.name}`}
                      </Text>
                    </Pressable>
                    {selected ? (
                      <Button
                        compact
                        tone={isLead ? "primary" : "secondary"}
                        label={isLead ? m(msg("Lead")) : m(msg("Set lead"))}
                        onPress={() => setLeadAgentId(bot.id)}
                      />
                    ) : null}
                  </View>
                );
              })
            )}
          </>
        )}
      </GroupedSection>

      <GroupedSection title={m(msg("Routing & concurrency"))}>
        <ToggleRow
          title={m(msg("Decision routing"))}
          description={m(
            msg("Automatically choose which member handles messages without @mentions."),
          )}
          value={decisionRoutingEnabled}
          onChange={setDecisionRoutingEnabled}
        />
        {!existing?.archived ? (
          <View
            layout={{
              gap: 8,
              paddingLeft: 18,
              paddingRight: 18,
              paddingTop: 10,
              paddingBottom: 12,
            }}
          >
            <Text fontSize={15} fontWeight="medium" color={theme.foreground}>
              {m(msg("Max concurrent bots"))}
            </Text>
            <Text fontSize={12} color={theme.secondary}>
              {m(
                msg(
                  "How many bots can work at the same time in this channel. Extra bots queue until a slot frees up.",
                ),
              )}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {parallelOptions.map((option) => (
                <Button
                  key={option}
                  compact
                  tone={parallelLimit === option ? "primary" : "secondary"}
                  label={
                    option === OPENBOT_CHANNEL_PARALLEL_LIMIT_DEFAULT
                      ? `${option} (${m(msg("default"))})`
                      : String(option)
                  }
                  onPress={() => setParallelLimit(option)}
                />
              ))}
            </View>
          </View>
        ) : null}
        {channelId ? (
          <View
            layout={{
              gap: 8,
              paddingLeft: 18,
              paddingRight: 18,
              paddingTop: 10,
              paddingBottom: 12,
            }}
          >
            <Text fontSize={15} fontWeight="medium" color={theme.foreground}>
              {m(msg("Automatic retries"))}
            </Text>
            <Text fontSize={12} color={theme.secondary}>
              {m(msg("Choose what happens when a member hits a temporary error or rate limit."))}
            </Text>
            {retryOptions.map((option) => {
              const disabled =
                !canSetRetry || pendingRetryRule !== null || (option.value === "lead" && !hasLead);
              const checked = retryRule === option.value;
              return (
                <Pressable
                  key={option.value}
                  onPress={() => {
                    if (!disabled) void handleRetryRuleChange(option.value);
                  }}
                >
                  <View
                    layout={{ gap: 2, padding: 10 }}
                    style={{ background: theme.subtle, cornerRadius: 10 }}
                  >
                    <Text
                      fontSize={14}
                      fontWeight={checked ? "medium" : "regular"}
                      color={checked ? theme.foreground : theme.secondary}
                    >
                      {`${checked ? "✓ " : ""}${option.label}`}
                    </Text>
                    <Text fontSize={12} color={theme.secondary}>
                      {option.description}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
            {retryRule !== "wait" ? (
              <Text fontSize={12} color={theme.secondary}>
                {m(msg("Up to 3 retries. Only 1 if the turn cost more than $0.25."))}
              </Text>
            ) : null}
          </View>
        ) : null}
      </GroupedSection>

      <GroupedSection title={m(msg("Privacy & browser"))}>
        <ToggleRow
          title={m(msg("Keep memories in this channel"))}
          description={m(msg("Isolate learned memories from other channels."))}
          value={isolated}
          onChange={setIsolated}
        />
        <View
          layout={{ gap: 8, paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}
        >
          <Text fontSize={15} fontWeight="medium" color={theme.foreground}>
            {m(msg("Browser access"))}
          </Text>
          {browserOptions.map(({ value, label }) => (
            <Pressable
              key={value}
              onPress={() => setBrowserKey(value)}
              layout={{ paddingTop: 6, paddingBottom: 6 }}
            >
              <Text fontSize={15} color={value == browserKey ? theme.foreground : theme.secondary}>
                {`${value == browserKey ? "✓ " : ""}${label}`}
              </Text>
            </Pressable>
          ))}
        </View>
      </GroupedSection>

      <Button
        fullWidth
        tone="primary"
        label={channelId ? m(msg("Save channel")) : m(msg("Create channel"))}
        disabled={name.trim().length === 0 || memberIds.length === 0 || saving}
        onPress={() => void handleSave()}
      />

      {channelId ? (
        <>
          <ChannelMemoriesSection environmentId={environmentId} channelId={channelId} />
          {existing ? (
            <ChannelFoldersSection environmentId={environmentId} channel={existing} />
          ) : null}
          <ChannelRoutinesSection environmentId={environmentId} target={{ channelId }} />

          {effectiveLeadId ? (
            <BotContextControls
              environmentId={environmentId}
              agentId={effectiveLeadId}
              agentName={bots.find((b) => b.id === effectiveLeadId)?.name}
              channelId={channelId}
            />
          ) : null}

          <GroupedSection title={m(msg("Conversation"))}>
            <View
              layout={{
                flexDirection: "row",
                flexWrap: "wrap",
                gap: 8,
                paddingLeft: 18,
                paddingRight: 18,
                paddingTop: 12,
                paddingBottom: 12,
              }}
            >
              <Button
                compact
                tone="secondary"
                label={m(msg("New conversation"))}
                onPress={() =>
                  void runContextAction(
                    "new-conversation",
                    m(msg("Start a new conversation?")),
                    m(msg("Each bot will start on a fresh thread while channel messages stay.")),
                  )
                }
              />
              <Button
                compact
                tone="secondary"
                label={m(msg("Compact context"))}
                onPress={() =>
                  void runContextAction(
                    "compact",
                    m(msg("Compact context?")),
                    m(msg("Ask each member bot's active thread to compact its context.")),
                  )
                }
              />
              <Button
                compact
                tone="danger"
                label={m(msg("Delete history"))}
                onPress={() =>
                  void runContextAction(
                    "delete-history",
                    m(msg("Delete channel history?")),
                    m(msg("This removes all messages and bot threads in this channel.")),
                  )
                }
              />
            </View>
          </GroupedSection>

          {canAdmin ? (
            <GroupedSection title={m(msg("Danger zone"))}>
              <View
                layout={{
                  flexDirection: "row",
                  flexWrap: "wrap",
                  gap: 8,
                  paddingLeft: 18,
                  paddingRight: 18,
                  paddingTop: 12,
                  paddingBottom: 12,
                }}
              >
                {!existing?.archived ? (
                  <Button
                    compact
                    tone="secondary"
                    label={m(msg("Archive channel"))}
                    onPress={async () => {
                      const confirmed = await confirmAlert({
                        title: m(msg("Archive channel?")),
                        message: m(msg("You can restore archived channels later.")),
                        confirmTitle: m(msg("Archive")),
                      });
                      if (!confirmed) return;
                      const outcome = await runAtomCommand(
                        appAtomRegistry,
                        serverEnvironment.archiveOpenBotChannel,
                        { environmentId, input: { channelId } },
                      );
                      if (!reportOpenBotFailure(m(msg("Could not archive channel")), outcome, m)) {
                        navigation.goBack();
                      }
                    }}
                  />
                ) : null}
                <Button
                  compact
                  tone="danger"
                  label={m(msg("Delete permanently"))}
                  onPress={async () => {
                    const confirmed = await confirmAlert({
                      title: m(msg("Delete channel permanently?")),
                      message: m(msg("This cannot be undone.")),
                      confirmTitle: m(msg("Delete")),
                      destructive: true,
                    });
                    if (!confirmed) return;
                    const outcome = await runAtomCommand(
                      appAtomRegistry,
                      serverEnvironment.deleteOpenBotChannel,
                      { environmentId, input: { channelId } },
                    );
                    if (!reportOpenBotFailure(m(msg("Could not delete channel")), outcome, m)) {
                      navigation.goBack();
                    }
                  }}
                />
              </View>
            </GroupedSection>
          ) : null}
        </>
      ) : null}
    </SettingsPage>
  );
}

function ChannelMemoriesSection({
  environmentId,
  channelId,
}: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const result = useAtomValue(
    serverEnvironment.openbotChannelMemoriesLive({ environmentId, input: { channelId } }),
  );
  const [text, setText] = useState("");
  const [search, setSearch] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const memories = AsyncResult.getOrElse(result, () => null)?.memories ?? [];
  const normalizedSearch = search.trim().toLowerCase();
  const filteredMemories = memories.filter((memory) =>
    normalizedSearch.length === 0 ? true : memory.text.toLowerCase().includes(normalizedSearch),
  );

  const handleAdd = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotChannelMemory,
      { environmentId, input: { channelId, change: { _tag: "create", text: trimmed } } },
    );
    if (!reportOpenBotFailure(m(msg("Could not save memory")), outcome, m)) {
      setText("");
      setResetKey((k) => k + 1);
    }
  };

  return (
    <GroupedSection title={m(msg("Memories"))}>
      <View
        layout={{ gap: 8, paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}
      >
        <TextInput
          key={resetKey}
          defaultValue={text}
          placeholder={m(msg("Add a channel memory…"))}
          onTextChanged={(change) => setText(change.text)}
          layout={{ minHeight: 34 }}
        />
        <Button
          compact
          tone="secondary"
          label={m(msg("Add memory"))}
          disabled={text.trim().length === 0}
          onPress={() => void handleAdd()}
        />
        {memories.length > 0 ? (
          <TextInput
            defaultValue={search}
            placeholder={m(msg("Search memories…"))}
            onTextChanged={(change) => setSearch(change.text)}
            layout={{ minHeight: 34 }}
          />
        ) : null}
      </View>
      {filteredMemories.map((memory) => (
        <View
          key={memory.id}
          layout={{ gap: 6, paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 10 }}
        >
          <View
            layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
          >
            <Text fontSize={12} fontWeight="medium" color={theme.primaryText}>
              {memory.origin === "automatic" ? m(msg("Learned")) : m(msg("Added by you"))}
            </Text>
            <Text fontSize={12} color={theme.secondary}>
              {formatMessageTimestamp(memory.updatedAt)}
            </Text>
          </View>
          <OpenBotMemoryText
            text={memory.text}
            kind="channel"
            onSave={async (text) => {
              const outcome = await runAtomCommand(
                appAtomRegistry,
                serverEnvironment.changeOpenBotChannelMemory,
                {
                  environmentId,
                  input: { channelId, change: { _tag: "update", memoryId: memory.id, text } },
                },
              );
              return !reportOpenBotFailure(m(msg("Could not update memory")), outcome, m);
            }}
          />
          <Button
            compact
            tone="text"
            label={m(msg("Delete"))}
            onPress={() =>
              void runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotChannelMemory, {
                environmentId,
                input: { channelId, change: { _tag: "delete", memoryId: memory.id } },
              })
            }
          />
        </View>
      ))}
      {memories.length > 0 ? (
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}>
          <Button
            compact
            tone="danger"
            label={m(msg("Clear all memories"))}
            onPress={async () => {
              const confirmed = await confirmAlert({
                title: m(msg("Clear all memories?")),
                message: m(msg("This removes all saved memories in this channel.")),
                confirmTitle: m(msg("Clear")),
                destructive: true,
              });
              if (!confirmed) return;
              void runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotChannelMemory, {
                environmentId,
                input: { channelId, change: { _tag: "clear" } },
              });
            }}
          />
        </View>
      ) : null}
    </GroupedSection>
  );
}

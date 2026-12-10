import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OpenBotChannelBrowser } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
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
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { SettingsPage, Switch, ToggleRow } from "../settings/controls.tsx";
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
  readonly existing: {
    readonly id: string;
    readonly name: string;
    readonly title: string;
    readonly instructions: string;
    readonly members: ReadonlyArray<{ readonly agentId: string }>;
    readonly leadAgentId: string | null;
    readonly isolated?: boolean | undefined;
    readonly browser?: OpenBotChannelBrowser | undefined;
    readonly archived?: boolean | undefined;
  } | null;
}) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<Navigation>();
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];

  const [name, setName] = useState(existing?.name ?? "");
  const [title, setTitle] = useState(existing?.title ?? "");
  const [instructions, setInstructions] = useState(existing?.instructions ?? "");
  const [memberIds, setMemberIds] = useState<string[]>(
    existing ? existing.members.map((member) => member.agentId) : [],
  );
  const [leadAgentId, setLeadAgentId] = useState<string | null>(existing?.leadAgentId ?? null);
  const [isolated, setIsolated] = useState(existing?.isolated ?? false);
  const [browserKind, setBrowserKind] = useState<"none" | "members">(
    existing?.browser?.kind === "members" ? "members" : "none",
  );
  const [saving, setSaving] = useState(false);

  const toggleMember = (botId: string) => {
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
          browser: { kind: browserKind },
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

  return (
    <SettingsPage>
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
          bots.map((bot) => {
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
          <SegmentedControl
            selected={browserKind}
            onSelect={(value) => setBrowserKind(value)}
            options={[
              { value: "none" as const, label: m(msg("No one")) },
              { value: "members" as const, label: m(msg("All members")) },
            ]}
          />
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
          <ChannelRoutinesSection environmentId={environmentId} channelId={channelId} />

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
  const [resetKey, setResetKey] = useState(0);
  const memories = AsyncResult.getOrElse(result, () => null)?.memories ?? [];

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
      </View>
      {memories.map((memory) => (
        <View
          key={memory.id}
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
          <Text fontSize={14} color={theme.foreground} numberOfLines={0} layout={{ flex: 1 }}>
            {memory.text}
          </Text>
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

function ChannelRoutinesSection({
  environmentId,
  channelId,
}: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const result = useAtomValue(
    serverEnvironment.openbotChannelRoutinesLive({ environmentId, input: { channelId } }),
  );
  const [name, setName] = useState("");
  const [time, setTime] = useState("09:00");
  const [instruction, setInstruction] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const routines = AsyncResult.getOrElse(result, () => null)?.routines ?? [];

  const handleCreate = async () => {
    if (!name.trim() || !instruction.trim()) return;
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotChannelRoutine,
      {
        environmentId,
        input: {
          channelId,
          change: {
            _tag: "create",
            name: name.trim(),
            instruction: instruction.trim(),
            active: true,
            schedule: { kind: "daily", time: /^\d{2}:\d{2}$/.test(time) ? time : "09:00" },
          },
        },
      },
    );
    if (!reportOpenBotFailure(m(msg("Could not create routine")), outcome, m)) {
      setName("");
      setInstruction("");
      setResetKey((k) => k + 1);
    }
  };

  return (
    <GroupedSection title={m(msg("Routines"))}>
      {routines.map((routine) => (
        <View
          key={routine.id}
          layout={{ gap: 8, paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 10 }}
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
              <Text fontSize={15} fontWeight="medium" color={theme.foreground}>
                {routine.name}
              </Text>
              <Text fontSize={13} color={theme.secondary} numberOfLines={2}>
                {routine.instruction}
              </Text>
            </View>
            <Switch
              value={routine.active}
              onChange={(active) =>
                void runAtomCommand(
                  appAtomRegistry,
                  serverEnvironment.changeOpenBotChannelRoutine,
                  {
                    environmentId,
                    input: {
                      channelId,
                      change: { _tag: "update", routineId: routine.id, active },
                    },
                  },
                )
              }
            />
          </View>
          <View layout={{ flexDirection: "row", gap: 8 }}>
            <Button
              compact
              tone="secondary"
              label={m(msg("Run now"))}
              onPress={() =>
                void runAtomCommand(
                  appAtomRegistry,
                  serverEnvironment.changeOpenBotChannelRoutine,
                  {
                    environmentId,
                    input: { channelId, change: { _tag: "test", routineId: routine.id } },
                  },
                )
              }
            />
            <Button
              compact
              tone="text"
              label={m(msg("Delete"))}
              onPress={() =>
                void runAtomCommand(
                  appAtomRegistry,
                  serverEnvironment.changeOpenBotChannelRoutine,
                  {
                    environmentId,
                    input: { channelId, change: { _tag: "delete", routineId: routine.id } },
                  },
                )
              }
            />
          </View>
        </View>
      ))}
      <View
        layout={{ gap: 8, paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}
      >
        <TextInput
          key={`r-name-${resetKey}`}
          defaultValue={name}
          placeholder={m(msg("New daily routine name"))}
          onTextChanged={(change) => setName(change.text)}
          layout={{ minHeight: 34 }}
        />
        <TextInput
          key={`r-time-${resetKey}`}
          defaultValue={time}
          placeholder="09:00"
          onTextChanged={(change) => setTime(change.text)}
          layout={{ minHeight: 34 }}
        />
        <TextInput
          key={`r-inst-${resetKey}`}
          defaultValue={instruction}
          placeholder={m(msg("Instruction for each run"))}
          multiline
          onTextChanged={(change) => setInstruction(change.text)}
          layout={{ minHeight: 60 }}
        />
        <Button
          compact
          tone="secondary"
          label={m(msg("Add routine"))}
          disabled={!name.trim() || !instruction.trim()}
          onPress={() => void handleCreate()}
        />
      </View>
    </GroupedSection>
  );
}

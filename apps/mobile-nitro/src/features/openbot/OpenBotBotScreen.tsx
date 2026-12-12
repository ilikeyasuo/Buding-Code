import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  OPENBOT_BACKUP_MODEL_LIMIT,
  OPENBOT_BOT_NAME_MAX_LENGTH,
  type EnvironmentId,
  type ModelSelection,
  type OpenBotBackupModels,
  type OpenBotBot,
  type OpenBotBotMemoryInclusion,
  type RuntimeMode,
} from "@t3tools/contracts";
import { openBotCopyName } from "@t3tools/shared/openbotChannelPresentation";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useEffect, useState } from "react";
import { useNavigation, useRoute, type StackNavigationProp } from "nitro-ui-navigation";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { alert, confirmAlert } from "../../ui/uikit.ts";
import { openModelPickerForDraft } from "../modelPicker/ModelPicker.tsx";
import { ActionRow, SettingsPage, ToggleRow } from "../settings/controls.tsx";
import { BotPictureSection } from "./OpenBotPictureEditors.tsx";
import { formatEssentialBudget, reportOpenBotFailure } from "./openbotHelpers.ts";

type Navigation = StackNavigationProp<SettingsRoutes>;

export function OpenBotBotScreen() {
  const { environmentId, botId } = useRoute().params as SettingsRoutes["OpenBotBot"];
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const bot = botId !== null ? (bots.find((b) => b.id === botId) ?? null) : null;

  return (
    <BotEditorForm
      key={`${environmentId}:${botId ?? "new"}:${bot?.name ?? ""}`}
      environmentId={environmentId}
      bot={bot}
      bots={bots}
    />
  );
}

const sameModel = (a: ModelSelection, b: ModelSelection) =>
  a.instanceId === b.instanceId && a.model === b.model;

function BotEditorForm({
  environmentId,
  bot,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot | null;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<Navigation>();

  const [name, setName] = useState(bot?.name ?? "");
  const [title, setTitle] = useState(bot?.title ?? "");
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(bot?.runtimeMode ?? "full-access");
  const [selection, setSelection] = useState<ModelSelection | null>(bot?.modelSelection ?? null);
  const [backups, setBackups] = useState<OpenBotBackupModels>(
    bot?.backupModels ?? { automatic: true, order: [] },
  );
  const [backupsChanged, setBackupsChanged] = useState(false);
  const [duties, setDuties] = useState("");
  const [dutiesKey, setDutiesKey] = useState(0);
  const [loadedDuties, setLoadedDuties] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copying, setCopying] = useState(false);

  useEffect(() => {
    if (!bot) return;
    let active = true;
    const load = async () => {
      const outcome = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.readOpenBotInstructions,
        { environmentId, input: { botId: bot.id } },
      );
      if (!active || outcome._tag !== "Success") return;
      setDuties(outcome.value.text);
      setLoadedDuties(outcome.value.text);
      setDutiesKey((k) => k + 1);
    };
    void load();
    return () => {
      active = false;
    };
  }, [bot, environmentId]);

  const changeBackups = (next: OpenBotBackupModels) => {
    setBackups(next);
    setBackupsChanged(true);
  };
  const pickModel = () =>
    openModelPickerForDraft({
      environmentId,
      projectId: bot?.projectId ?? null,
      selection,
      runtimeMode,
      onSelectModel: setSelection,
      onUpdateRuntimeMode: setRuntimeMode,
    });
  const pickBackup = () =>
    openModelPickerForDraft({
      environmentId,
      projectId: bot?.projectId ?? null,
      selection: null,
      runtimeMode,
      onSelectModel: (next) => {
        // A backup runs on another provider than the bot's own model, as OpenBot requires.
        if (next.instanceId === selection?.instanceId) {
          alert(
            m(msg("Pick a model from another provider")),
            m(msg("A backup model runs when the bot's own provider is limited.")),
          );
          return;
        }
        if (backups.order.some((choice) => sameModel(choice, next))) return;
        changeBackups({ ...backups, order: [...backups.order, next] });
      },
      onUpdateRuntimeMode: () => undefined,
    });

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    if (bot === null) {
      const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.createOpenBotBot, {
        environmentId,
        input: {
          name: trimmed,
          title: title.trim(),
          runtimeMode,
          ...(selection ? { modelSelection: selection } : {}),
          duties,
        },
      }).finally(() => setSaving(false));
      if (!reportOpenBotFailure(m(msg("Could not create bot")), outcome, m)) navigation.goBack();
      return;
    }
    const modelChanged =
      selection !== null &&
      (bot.modelSelection === null || !sameModel(selection, bot.modelSelection));
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.updateOpenBotBot, {
      environmentId,
      input: {
        botId: bot.id,
        name: trimmed,
        title: title.trim(),
        ...(runtimeMode !== bot.runtimeMode ? { runtimeMode } : {}),
        ...(modelChanged ? { modelSelection: selection } : {}),
        ...(backupsChanged ? { backupModels: backups } : {}),
      },
    });
    if (reportOpenBotFailure(m(msg("Could not update bot")), outcome, m)) {
      setSaving(false);
      return;
    }
    if (loadedDuties !== null && duties !== loadedDuties) {
      const saved = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.saveOpenBotInstructions,
        { environmentId, input: { botId: bot.id, text: duties, expected: loadedDuties } },
      ).finally(() => setSaving(false));
      if (reportOpenBotFailure(m(msg("Could not save duties")), saved, m)) return;
    } else {
      setSaving(false);
    }
    navigation.goBack();
  };

  // OpenBot's copy takes the bot's workspace, picture, title, runtime and models.
  const handleCopy = async (source: OpenBotBot) => {
    if (copying) return;
    setCopying(true);
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.createOpenBotBot, {
      environmentId,
      input: {
        name: openBotCopyName(
          source.name,
          bots.map((entry) => entry.name),
          OPENBOT_BOT_NAME_MAX_LENGTH,
        ),
        copyFromBotId: source.id,
      },
    }).finally(() => setCopying(false));
    if (reportOpenBotFailure(m(msg("Could not duplicate the bot.")), outcome, m)) return;
    if (outcome._tag !== "Success") return;
    navigation.replace("OpenBotBot", { environmentId, botId: outcome.value.id });
  };

  const handleRemove = async (target: OpenBotBot) => {
    const confirmed = await confirmAlert({
      title: target.name,
      message: m(msg("Its project, duties and threads stay, and you can restore it later.")),
      confirmTitle: m(msg("Remove")),
      destructive: true,
    });
    if (!confirmed) return;
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.removeOpenBotBot, {
      environmentId,
      input: { botId: target.id },
    });
    if (!reportOpenBotFailure(m(msg("Could not remove bot")), outcome, m)) navigation.goBack();
  };

  const ownModel = selection?.model ?? m(msg("the bot's model"));
  const move = (from: number, to: number) => {
    const order = [...backups.order];
    const [moved] = order.splice(from, 1);
    if (moved === undefined) return;
    order.splice(to, 0, moved);
    changeBackups({ ...backups, order });
  };

  return (
    <SettingsPage>
      {bot ? <BotPictureSection environmentId={environmentId} bot={bot} /> : null}
      <GroupedSection title={m(msg("Profile"))}>
        <View
          layout={{ gap: 10, paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}
        >
          <TextInput
            defaultValue={name}
            placeholder={m(msg("Bot name"))}
            onTextChanged={(change) => setName(change.text)}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={title}
            placeholder={m(msg("Role / title (optional)"))}
            onTextChanged={(change) => setTitle(change.text)}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            key={dutiesKey}
            defaultValue={duties}
            placeholder={m(msg("Duties & rules (AGENTS.md)"))}
            multiline
            onTextChanged={(change) => setDuties(change.text)}
            layout={{ minHeight: 100 }}
          />
        </View>
      </GroupedSection>

      <GroupedSection title={m(msg("Model"))}>
        <Pressable onPress={pickModel}>
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              gap: 10,
              minHeight: 48,
              paddingLeft: 18,
              paddingRight: 18,
            }}
          >
            <View layout={{ flex: 1, minWidth: 0 }}>
              <Text fontSize={16} color={theme.foreground} numberOfLines={1}>
                {selection?.model ?? m(msg("Default model"))}
              </Text>
              {selection ? (
                <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                  {selection.instanceId}
                </Text>
              ) : null}
            </View>
            <Icon name="chevron.right" size={14} color={theme.tertiary} />
          </View>
        </Pressable>
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 4, paddingBottom: 12 }}>
          <SegmentedControl
            selected={runtimeMode}
            onSelect={(value) => setRuntimeMode(value)}
            options={[
              { value: "approval-required" as const, label: m(msg("Supervised")) },
              { value: "auto" as const, label: m(msg("Auto")) },
              { value: "full-access" as const, label: m(msg("Full")) },
            ]}
          />
        </View>
      </GroupedSection>

      {bot ? (
        <GroupedSection title={m(msg("Backup models"))}>
          <View
            layout={{ gap: 6, paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 4 }}
          >
            <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
              {m(
                msg`When ${{ model: ownModel }} reaches its usage limit, ${{ bot: bot.name }} continues channel work on the first backup that is not limited, and goes back to ${{ model: ownModel }} when the limit ends.`,
              )}
            </Text>
          </View>
          <ToggleRow
            title={m(msg("Switch automatically"))}
            value={backups.automatic}
            onChange={(automatic) => changeBackups({ ...backups, automatic })}
          />
          {backups.order.map((choice, index) => (
            <View
              key={`${choice.instanceId}:${choice.model}`}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                gap: 8,
                paddingLeft: 18,
                paddingRight: 12,
                paddingTop: 8,
                paddingBottom: 8,
              }}
            >
              <Text fontSize={12} color={theme.secondary} layout={{ width: 16 }}>
                {String(index + 1)}
              </Text>
              <View layout={{ flex: 1, minWidth: 0 }}>
                <Text fontSize={15} color={theme.foreground} numberOfLines={1}>
                  {choice.model}
                </Text>
                <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                  {choice.instanceId}
                </Text>
              </View>
              <IconAction
                icon="chevron.up"
                disabled={index === 0}
                onPress={() => move(index, index - 1)}
              />
              <IconAction
                icon="chevron.down"
                disabled={index === backups.order.length - 1}
                onPress={() => move(index, index + 1)}
              />
              <IconAction
                icon="xmark"
                onPress={() =>
                  changeBackups({
                    ...backups,
                    order: backups.order.filter((_, at) => at !== index),
                  })
                }
              />
            </View>
          ))}
          <ActionRow
            icon="plus"
            title={m(msg("Add backup model"))}
            disabled={backups.order.length >= OPENBOT_BACKUP_MODEL_LIMIT}
            onPress={pickBackup}
          />
        </GroupedSection>
      ) : null}

      <Button
        fullWidth
        tone="primary"
        label={bot ? m(msg("Save bot")) : m(msg("Create bot"))}
        disabled={name.trim().length === 0 || saving}
        onPress={() => void handleSave()}
      />

      {bot ? (
        <>
          <BotMemoriesSection environmentId={environmentId} bot={bot} />
          <GroupedSection title={m(msg("Bot"))}>
            <ActionRow
              icon="plus.square.on.square"
              title={m(msg("Duplicate bot"))}
              busy={copying}
              onPress={() => void handleCopy(bot)}
            />
          </GroupedSection>
          <GroupedSection title={m(msg("Danger zone"))}>
            <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}>
              <Button
                compact
                tone="danger"
                label={m(msg("Remove bot"))}
                onPress={() => void handleRemove(bot)}
              />
            </View>
          </GroupedSection>
        </>
      ) : null}
    </SettingsPage>
  );
}

function IconAction(props: {
  readonly icon: string;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  const disabled = props.disabled === true;
  const glyph = (
    <View layout={{ width: 32, height: 32, alignItems: "center", justifyContent: "center" }}>
      <Icon name={props.icon} size={14} color={disabled ? theme.tertiary : theme.icon} />
    </View>
  );
  return disabled ? glyph : <Pressable onPress={props.onPress}>{glyph}</Pressable>;
}

function BotMemoriesSection({
  environmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}) {
  const m = useMessages();
  const theme = useTheme();
  const result = useAtomValue(
    serverEnvironment.openbotBotMemoriesLive({ environmentId, input: { botId: bot.id } }),
  );
  const [text, setText] = useState("");
  const [resetKey, setResetKey] = useState(0);
  const [inclusion, setInclusion] = useState<OpenBotBotMemoryInclusion>("essential");
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const memories = snapshot?.memories ?? [];

  const changeInclusion = async (memoryId: string, next: OpenBotBotMemoryInclusion) => {
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotBotMemory,
      {
        environmentId,
        input: { botId: bot.id, change: { _tag: "set-inclusion", memoryId, inclusion: next } },
      },
    );
    reportOpenBotFailure(m(msg("Could not update memory")), outcome, m);
  };

  const handleAdd = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotBotMemory,
      {
        environmentId,
        input: { botId: bot.id, change: { _tag: "create", text: trimmed, inclusion } },
      },
    );
    if (!reportOpenBotFailure(m(msg("Could not save memory")), outcome, m)) {
      setText("");
      setResetKey((k) => k + 1);
    }
  };

  return (
    <GroupedSection title={m(msg("Memories"))}>
      {snapshot ? (
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingLeft: 18,
            paddingRight: 18,
            paddingTop: 10,
            paddingBottom: 6,
          }}
        >
          <Text fontSize={12} color={theme.secondary}>
            {m(msg("Always-included budget"))}
          </Text>
          <Text fontSize={12} color={theme.secondary}>
            {formatEssentialBudget(snapshot.essentialBytes, snapshot.essentialBudgetBytes)}
          </Text>
        </View>
      ) : null}
      <View
        layout={{ gap: 8, paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}
      >
        <TextInput
          key={resetKey}
          defaultValue={text}
          placeholder={m(msg("Add a lasting fact or preference…"))}
          onTextChanged={(change) => setText(change.text)}
          layout={{ minHeight: 34 }}
        />
        <SegmentedControl
          selected={inclusion}
          onSelect={(value) => setInclusion(value)}
          options={[
            { value: "essential" as const, label: m(msg("Always included")) },
            { value: "searchable" as const, label: m(msg("Searchable")) },
          ]}
        />
        <Button
          compact
          tone="secondary"
          label={m(msg("Add memory"))}
          disabled={text.trim().length === 0}
          onPress={() => void handleAdd()}
        />
      </View>
      {memories.map((memory) => {
        const essential = memory.inclusion === "essential";
        return (
          <View
            key={memory.id}
            layout={{
              gap: 6,
              paddingLeft: 18,
              paddingRight: 18,
              paddingTop: 10,
              paddingBottom: 10,
            }}
          >
            <Text fontSize={14} color={theme.foreground} numberOfLines={0}>
              {memory.text}
            </Text>
            <View
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <Text fontSize={12} color={theme.secondary}>
                {essential ? m(msg("Always included")) : m(msg("Searchable"))}
              </Text>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <Button
                  compact
                  tone="text"
                  label={essential ? m(msg("Make searchable")) : m(msg("Always include"))}
                  onPress={() =>
                    void changeInclusion(memory.id, essential ? "searchable" : "essential")
                  }
                />
                <Button
                  compact
                  tone="text"
                  label={m(msg("Delete"))}
                  onPress={() =>
                    void runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotBotMemory, {
                      environmentId,
                      input: { botId: bot.id, change: { _tag: "delete", memoryId: memory.id } },
                    })
                  }
                />
              </View>
            </View>
          </View>
        );
      })}
      {memories.length > 0 ? (
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 12 }}>
          <Button
            compact
            tone="danger"
            label={m(msg("Clear all memories"))}
            onPress={async () => {
              const confirmed = await confirmAlert({
                title: m(msg("Clear all memories?")),
                message: m(msg("This removes all saved memories for this bot.")),
                confirmTitle: m(msg("Clear")),
                destructive: true,
              });
              if (!confirmed) return;
              void runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotBotMemory, {
                environmentId,
                input: { botId: bot.id, change: { _tag: "clear" } },
              });
            }}
          />
        </View>
      ) : null}
    </GroupedSection>
  );
}

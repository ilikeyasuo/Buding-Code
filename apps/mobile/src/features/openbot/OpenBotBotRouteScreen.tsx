import { useAtomValue } from "@effect/atom-react";
import { StackActions, useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import {
  OPENBOT_BACKUP_MODEL_LIMIT,
  OPENBOT_BOT_NAME_MAX_LENGTH,
  type EnvironmentId,
  type OpenBotBackupModels,
  type OpenBotBot,
  type OpenBotBotMemoryInclusion,
} from "@t3tools/contracts";
import { openBotCopyName } from "@t3tools/shared/openbotChannelPresentation";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react-native";
import { useEffect, useState } from "react";
import { Pressable, TextInput, View } from "react-native";

import { SymbolView, type AppSymbolName } from "../../components/ui/AppSymbol";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { clearBotRuntimePicks, useBotRuntime } from "./OpenBotBotModelPicker";
import { formatEssentialBudget, reportOpenBotFailure } from "./openbotHelpers";
import { BotPictureSection } from "./OpenBotPictureEditors";

export interface OpenBotBotRouteParams {
  readonly environmentId: EnvironmentId;
  readonly botId: string | null;
}

export function OpenBotBotRouteScreen() {
  const route = useRoute<RouteProp<Record<string, OpenBotBotRouteParams>, "SettingsOpenBotBot">>();
  const { environmentId, botId } = route.params;
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const bot =
    botId !== null
      ? (AsyncResult.getOrElse(botsResult, () => null)?.bots.find((b) => b.id === botId) ?? null)
      : null;

  return (
    <BotEditorForm
      key={`${environmentId}:${botId ?? "new"}:${bot?.name ?? ""}`}
      environmentId={environmentId}
      bot={bot}
      bots={AsyncResult.getOrElse(botsResult, () => null)?.bots ?? []}
    />
  );
}

function BotEditorForm({
  environmentId,
  bot,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot | null;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const createBot = useAtomCommand(serverEnvironment.createOpenBotBot, { reportFailure: false });
  const updateBot = useAtomCommand(serverEnvironment.updateOpenBotBot, { reportFailure: false });
  const removeBot = useAtomCommand(serverEnvironment.removeOpenBotBot, { reportFailure: false });
  const readInstructions = useAtomCommand(serverEnvironment.readOpenBotInstructions, {
    reportFailure: false,
  });
  const saveInstructions = useAtomCommand(serverEnvironment.saveOpenBotInstructions, {
    reportFailure: false,
  });
  const runtime = useBotRuntime(environmentId, bot);
  const runtimeKey = runtime.key;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- unsaved model picks live in a shared atom for the picker route; leaving the editor drops them
  useEffect(() => () => clearBotRuntimePicks(runtimeKey), [runtimeKey]);

  const [name, setName] = useState(bot?.name ?? "");
  const [title, setTitle] = useState(bot?.title ?? "");
  const [duties, setDuties] = useState("");
  const [loadedDuties, setLoadedDuties] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [copying, setCopying] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads AGENTS.md from the server when opening an existing bot editor
  useEffect(() => {
    if (!bot) return;
    let active = true;
    const load = async () => {
      const outcome = await readInstructions({ environmentId, input: { botId: bot.id } });
      if (!active || outcome._tag !== "Success") return;
      setDuties(outcome.value.text);
      setLoadedDuties(outcome.value.text);
    };
    void load();
    return () => {
      active = false;
    };
  }, [bot, environmentId, readInstructions]);

  const pickModel = (purpose: "model" | "backup") =>
    navigation.dispatch(
      StackActions.push("SettingsOpenBotBotModel", {
        environmentId,
        botId: bot?.id ?? null,
        purpose,
      }),
    );

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    if (bot === null) {
      const outcome = await createBot({
        environmentId,
        input: {
          name: trimmed,
          title: title.trim(),
          runtimeMode: runtime.runtimeMode,
          ...(runtime.selection ? { modelSelection: runtime.selection } : {}),
          duties,
        },
      }).finally(() => setSaving(false));
      if (!reportOpenBotFailure(gt`Could not create bot`, outcome)) {
        clearBotRuntimePicks(runtime.key);
        navigation.goBack();
      }
      return;
    }
    const outcome = await updateBot({
      environmentId,
      input: {
        botId: bot.id,
        name: trimmed,
        title: title.trim(),
        ...(runtime.modeChanged ? { runtimeMode: runtime.runtimeMode } : {}),
        ...(runtime.modelChanged && runtime.selection ? { modelSelection: runtime.selection } : {}),
        ...(runtime.backupsChanged ? { backupModels: runtime.backups } : {}),
      },
    });
    if (reportOpenBotFailure(gt`Could not update bot`, outcome)) {
      setSaving(false);
      return;
    }
    clearBotRuntimePicks(runtime.key);
    if (loadedDuties !== null && duties !== loadedDuties) {
      const saved = await saveInstructions({
        environmentId,
        input: { botId: bot.id, text: duties, expected: loadedDuties },
      }).finally(() => setSaving(false));
      if (reportOpenBotFailure(gt`Could not save duties`, saved)) return;
    } else {
      setSaving(false);
    }
    navigation.goBack();
  };

  // OpenBot's copy takes the bot's workspace, picture, title, runtime and models.
  const handleCopy = async (source: OpenBotBot) => {
    if (copying) return;
    setCopying(true);
    const outcome = await createBot({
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
    if (reportOpenBotFailure(gt`Could not duplicate ${{ bot: source.name }}`, outcome)) return;
    if (outcome._tag === "Success") {
      navigation.dispatch(
        StackActions.replace("SettingsOpenBotBot", { environmentId, botId: outcome.value.id }),
      );
    }
  };

  const handleRemove = async (target: OpenBotBot) => {
    const outcome = await removeBot({ environmentId, input: { botId: target.id } });
    if (!reportOpenBotFailure(gt`Could not remove bot`, outcome)) navigation.goBack();
  };

  return (
    <SettingsScreen title={bot ? bot.name : gt`New bot`}>
      <ScrollView contentContainerClassName="gap-6 px-4 py-4">
        {bot ? <BotPictureSection environmentId={environmentId} bot={bot} /> : null}
        <SettingsSection title={gt`Profile`}>
          <View className="gap-3 px-4 py-3">
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder={gt`Bot name`}
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            />
            <TextInput
              value={title}
              onChangeText={setTitle}
              placeholder={gt`Role / title (optional)`}
              className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            />
            <TextInput
              value={duties}
              onChangeText={setDuties}
              placeholder={gt`Duties & rules (AGENTS.md)`}
              multiline
              className="min-h-28 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
            />
          </View>
        </SettingsSection>

        <SettingsSection title={gt`Model`}>
          <Pressable
            accessibilityRole="button"
            onPress={() => pickModel("model")}
            className="flex-row items-center justify-between gap-3 border-b border-border-subtle px-4 py-3"
          >
            <Text className="text-sm text-foreground">
              <T>Model</T>
            </Text>
            <View className="min-w-0 flex-row items-center gap-1">
              <Text className="min-w-0 shrink text-sm text-foreground-muted" numberOfLines={1}>
                {runtime.selection?.model ?? gt`Default model`}
              </Text>
              <SymbolView name="chevron.right" size={12} tintColorClassName="accent-chevron" />
            </View>
          </Pressable>
          <View className="px-4 py-3">
            <SegmentedControl
              selected={runtime.runtimeMode}
              onSelect={runtime.setRuntimeMode}
              options={[
                { value: "approval-required" as const, label: gt`Supervised` },
                { value: "auto" as const, label: gt`Auto` },
                { value: "full-access" as const, label: gt`Full` },
              ]}
            />
          </View>
        </SettingsSection>

        {bot && runtime.selection ? (
          <BackupModelsSection
            botName={name.trim() || bot.name}
            ownModel={runtime.selection.model}
            value={runtime.backups}
            onChange={runtime.setBackups}
            onAdd={() => pickModel("backup")}
          />
        ) : null}

        <Button
          fullWidth
          tone="primary"
          label={bot ? gt`Save bot` : gt`Create bot`}
          disabled={name.trim().length === 0 || saving}
          loading={saving}
          onPress={() => void handleSave()}
        />

        {bot ? (
          <>
            <Button
              fullWidth
              tone="secondary"
              label={gt`Duplicate bot`}
              loading={copying}
              disabled={copying}
              onPress={() => void handleCopy(bot)}
            />
            <BotMemoriesSection environmentId={environmentId} bot={bot} />
            <SettingsSection title={gt`Danger zone`}>
              <View className="px-4 py-3">
                <Button
                  size="compact"
                  tone="danger"
                  label={gt`Remove bot`}
                  onPress={() =>
                    Dialog.confirm({
                      title: gt`Remove ${{ name: bot.name }}?`,
                      message: gt`Its project, duties and threads stay, and you can restore it later.`,
                      confirmText: gt`Remove`,
                      destructive: true,
                      onConfirm: () => void handleRemove(bot),
                    })
                  }
                />
              </View>
            </SettingsSection>
          </>
        ) : null}
      </ScrollView>
    </SettingsScreen>
  );
}

/** OpenBot's backup models: where channel work moves while the bot's own model is limited. */
function BackupModelsSection(props: {
  readonly botName: string;
  readonly ownModel: string;
  readonly value: OpenBotBackupModels;
  readonly onChange: (next: OpenBotBackupModels) => void;
  readonly onAdd: () => void;
}) {
  const gt = useGT();
  const { value } = props;
  const move = (from: number, to: number) => {
    const order = [...value.order];
    const [moved] = order.splice(from, 1);
    if (moved === undefined) return;
    order.splice(to, 0, moved);
    props.onChange({ ...value, order });
  };
  return (
    <SettingsSection title={gt`Backup models`}>
      <View className="gap-2 border-b border-border-subtle px-4 py-3">
        <Text className="text-xs text-foreground-muted">
          <T>
            When <Var>{props.ownModel}</Var> reaches its usage limit, <Var>{props.botName}</Var>{" "}
            continues channel work on the first backup that is not limited, and goes back to{" "}
            <Var>{props.ownModel}</Var> when the limit ends.
          </T>
        </Text>
        <View className="flex-row items-center justify-between">
          <Text className="text-sm text-foreground">
            <T>Switch automatically</T>
          </Text>
          <ThemedSwitch
            value={value.automatic}
            onValueChange={(automatic) => props.onChange({ ...value, automatic })}
          />
        </View>
      </View>
      {value.order.map((choice, index) => (
        <View
          key={`${choice.instanceId}:${choice.model}`}
          className="flex-row items-center gap-2 border-b border-border-subtle px-4 py-2.5"
        >
          <Text className="w-4 text-xs tabular-nums text-foreground-muted">{index + 1}</Text>
          <View className="min-w-0 flex-1">
            <Text className="text-sm text-foreground" numberOfLines={1}>
              {choice.model}
            </Text>
            <Text className="text-xs text-foreground-muted" numberOfLines={1}>
              {choice.instanceId}
            </Text>
          </View>
          <IconAction
            label={gt`Move ${{ model: choice.model }} up`}
            icon="chevron.up"
            disabled={index === 0}
            onPress={() => move(index, index - 1)}
          />
          <IconAction
            label={gt`Move ${{ model: choice.model }} down`}
            icon="chevron.down"
            disabled={index === value.order.length - 1}
            onPress={() => move(index, index + 1)}
          />
          <IconAction
            label={gt`Remove ${{ model: choice.model }}`}
            icon="xmark"
            onPress={() =>
              props.onChange({ ...value, order: value.order.filter((_, at) => at !== index) })
            }
          />
        </View>
      ))}
      <View className="px-4 py-3">
        <Button
          size="compact"
          tone="secondary"
          icon="plus"
          label={gt`Add backup model`}
          disabled={value.order.length >= OPENBOT_BACKUP_MODEL_LIMIT}
          onPress={props.onAdd}
        />
      </View>
    </SettingsSection>
  );
}

function IconAction(props: {
  readonly label: string;
  readonly icon: AppSymbolName;
  readonly disabled?: boolean;
  readonly onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={props.label}
      accessibilityState={{ disabled: props.disabled }}
      disabled={props.disabled}
      onPress={props.onPress}
      className="size-8 items-center justify-center disabled:opacity-40"
    >
      <SymbolView name={props.icon} size={14} tintColorClassName="accent-icon" />
    </Pressable>
  );
}

function BotMemoriesSection({
  environmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}) {
  const gt = useGT();
  const result = useAtomValue(
    serverEnvironment.openbotBotMemoriesLive({ environmentId, input: { botId: bot.id } }),
  );
  const change = useAtomCommand(serverEnvironment.changeOpenBotBotMemory, {
    reportFailure: false,
  });
  const [text, setText] = useState("");
  const [inclusion, setInclusion] = useState<OpenBotBotMemoryInclusion>("essential");
  const snapshot = AsyncResult.getOrElse(result, () => null);
  const memories = snapshot?.memories ?? [];

  const changeInclusion = async (memoryId: string, next: OpenBotBotMemoryInclusion) => {
    const outcome = await change({
      environmentId,
      input: { botId: bot.id, change: { _tag: "set-inclusion", memoryId, inclusion: next } },
    });
    reportOpenBotFailure(gt`Could not update memory`, outcome);
  };

  const handleAdd = async () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const outcome = await change({
      environmentId,
      input: { botId: bot.id, change: { _tag: "create", text: trimmed, inclusion } },
    });
    if (!reportOpenBotFailure(gt`Could not save memory`, outcome)) setText("");
  };

  return (
    <SettingsSection title={gt`Memories`}>
      {snapshot ? (
        <View className="flex-row items-center justify-between border-b border-border-subtle px-4 py-2.5">
          <Text className="text-xs text-foreground-muted">
            <T>Always-included budget</T>
          </Text>
          <Text className="text-xs text-foreground-muted">
            {formatEssentialBudget(snapshot.essentialBytes, snapshot.essentialBudgetBytes)}
          </Text>
        </View>
      ) : null}
      <View className="gap-2 border-b border-border-subtle px-4 py-3">
        <TextInput
          value={text}
          onChangeText={setText}
          placeholder={gt`Add a lasting fact or preference…`}
          className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
        />
        <SegmentedControl
          selected={inclusion}
          onSelect={(value) => setInclusion(value)}
          options={[
            { value: "essential" as const, label: gt`Always included` },
            { value: "searchable" as const, label: gt`Searchable` },
          ]}
        />
        <Button
          size="compact"
          tone="secondary"
          label={gt`Add memory`}
          disabled={text.trim().length === 0}
          onPress={() => void handleAdd()}
        />
      </View>
      {memories.map((memory) => {
        const essential = memory.inclusion === "essential";
        return (
          <View key={memory.id} className="gap-1.5 border-b border-border-subtle px-4 py-3">
            <Text className="text-sm text-foreground">{memory.text}</Text>
            <View className="flex-row items-center justify-between gap-2">
              <Text className="text-xs text-foreground-muted">
                {essential ? gt`Always included` : gt`Searchable`}
              </Text>
              <View className="flex-row gap-2">
                <Button
                  size="compact"
                  tone="text"
                  label={essential ? gt`Make searchable` : gt`Always include`}
                  onPress={() =>
                    void changeInclusion(memory.id, essential ? "searchable" : "essential")
                  }
                />
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Delete`}
                  onPress={() =>
                    void change({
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
        <View className="px-4 py-3">
          <Button
            size="compact"
            tone="danger"
            label={gt`Clear all memories`}
            onPress={() =>
              Dialog.confirm({
                title: gt`Clear all memories?`,
                message: gt`This removes all ${{ count: memories.length }} memories saved for ${{ name: bot.name }}.`,
                confirmText: gt`Clear`,
                destructive: true,
                onConfirm: () => {
                  void change({
                    environmentId,
                    input: { botId: bot.id, change: { _tag: "clear" } },
                  });
                },
              })
            }
          />
        </View>
      ) : null}
    </SettingsSection>
  );
}

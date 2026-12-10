import { useAtomValue } from "@effect/atom-react";
import { useNavigation, useRoute, type RouteProp } from "@react-navigation/native";
import type {
  EnvironmentId,
  OpenBotBot,
  OpenBotBotMemoryInclusion,
  RuntimeMode,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { formatEssentialBudget, reportOpenBotFailure } from "./openbotHelpers";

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
    />
  );
}

function BotEditorForm({
  environmentId,
  bot,
}: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot | null;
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

  const [name, setName] = useState(bot?.name ?? "");
  const [title, setTitle] = useState(bot?.title ?? "");
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(bot?.runtimeMode ?? "full-access");
  const [duties, setDuties] = useState("");
  const [loadedDuties, setLoadedDuties] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads AGENTS.md from the server when opening an existing bot editor
  useEffect(() => {
    if (!bot) return;
    let active = true;
    void readInstructions({ environmentId, input: { botId: bot.id } }).then((outcome) => {
      if (!active || outcome._tag !== "Success") return;
      setDuties(outcome.value.text);
      setLoadedDuties(outcome.value.text);
    });
    return () => {
      active = false;
    };
  }, [bot, environmentId, readInstructions]);

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    if (bot === null) {
      const outcome = await createBot({
        environmentId,
        input: { name: trimmed, title: title.trim(), runtimeMode, duties },
      }).finally(() => setSaving(false));
      if (!reportOpenBotFailure(gt`Could not create bot`, outcome)) navigation.goBack();
      return;
    }
    const outcome = await updateBot({
      environmentId,
      input: { botId: bot.id, name: trimmed, title: title.trim(), runtimeMode },
    });
    if (reportOpenBotFailure(gt`Could not update bot`, outcome)) {
      setSaving(false);
      return;
    }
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

  return (
    <SettingsScreen title={bot ? bot.name : gt`New bot`}>
      <ScrollView contentContainerClassName="gap-6 px-4 py-4">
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
            <SegmentedControl
              selected={runtimeMode}
              onSelect={(value) => setRuntimeMode(value)}
              options={[
                { value: "approval-required" as const, label: gt`Supervised` },
                { value: "auto" as const, label: gt`Auto` },
                { value: "full-access" as const, label: gt`Full` },
              ]}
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
                      onConfirm: () => {
                        void removeBot({
                          environmentId,
                          input: { botId: bot.id },
                        }).then((outcome) => {
                          if (!reportOpenBotFailure(gt`Could not remove bot`, outcome)) {
                            navigation.goBack();
                          }
                        });
                      },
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
                    void change({
                      environmentId,
                      input: {
                        botId: bot.id,
                        change: {
                          _tag: "set-inclusion",
                          memoryId: memory.id,
                          inclusion: essential ? "searchable" : "essential",
                        },
                      },
                    }).then((outcome) => {
                      reportOpenBotFailure(gt`Could not update memory`, outcome);
                    })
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

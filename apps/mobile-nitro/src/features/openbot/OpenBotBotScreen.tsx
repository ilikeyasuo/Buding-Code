import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OpenBotBot,
  OpenBotBotMemoryInclusion,
  RuntimeMode,
} from "@t3tools/contracts";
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
import { confirmAlert } from "../../ui/uikit.ts";
import { SettingsPage } from "../settings/controls.tsx";
import { formatEssentialBudget, reportOpenBotFailure } from "./openbotHelpers.ts";

type Navigation = StackNavigationProp<SettingsRoutes>;

export function OpenBotBotScreen() {
  const { environmentId, botId } = useRoute().params as SettingsRoutes["OpenBotBot"];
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
  const m = useMessages();
  const navigation = useNavigation<Navigation>();

  const [name, setName] = useState(bot?.name ?? "");
  const [title, setTitle] = useState(bot?.title ?? "");
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(bot?.runtimeMode ?? "full-access");
  const [duties, setDuties] = useState("");
  const [dutiesKey, setDutiesKey] = useState(0);
  const [loadedDuties, setLoadedDuties] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!bot) return;
    let active = true;
    void runAtomCommand(appAtomRegistry, serverEnvironment.readOpenBotInstructions, {
      environmentId,
      input: { botId: bot.id },
    }).then((outcome) => {
      if (!active || outcome._tag !== "Success") return;
      setDuties(outcome.value.text);
      setLoadedDuties(outcome.value.text);
      setDutiesKey((k) => k + 1);
    });
    return () => {
      active = false;
    };
  }, [bot, environmentId]);

  const handleSave = async () => {
    const trimmed = name.trim();
    if (!trimmed || saving) return;
    setSaving(true);
    if (bot === null) {
      const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.createOpenBotBot, {
        environmentId,
        input: { name: trimmed, title: title.trim(), runtimeMode, duties },
      }).finally(() => setSaving(false));
      if (!reportOpenBotFailure(m(msg("Could not create bot")), outcome, m)) navigation.goBack();
      return;
    }
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.updateOpenBotBot, {
      environmentId,
      input: { botId: bot.id, name: trimmed, title: title.trim(), runtimeMode },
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

  return (
    <SettingsPage>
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
          <SegmentedControl
            selected={runtimeMode}
            onSelect={(value) => setRuntimeMode(value)}
            options={[
              { value: "approval-required" as const, label: m(msg("Supervised")) },
              { value: "auto" as const, label: m(msg("Auto")) },
              { value: "full-access" as const, label: m(msg("Full")) },
            ]}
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
          <GroupedSection title={m(msg("Danger zone"))}>
            <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}>
              <Button
                compact
                tone="danger"
                label={m(msg("Remove bot"))}
                onPress={async () => {
                  const confirmed = await confirmAlert({
                    title: bot.name,
                    message: m(
                      msg("Its project, duties and threads stay, and you can restore it later."),
                    ),
                    confirmTitle: m(msg("Remove")),
                    destructive: true,
                  });
                  if (!confirmed) return;
                  const outcome = await runAtomCommand(
                    appAtomRegistry,
                    serverEnvironment.removeOpenBotBot,
                    { environmentId, input: { botId: bot.id } },
                  );
                  if (!reportOpenBotFailure(m(msg("Could not remove bot")), outcome, m)) {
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
                    void runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotBotMemory, {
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
                      reportOpenBotFailure(m(msg("Could not update memory")), outcome, m);
                    })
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

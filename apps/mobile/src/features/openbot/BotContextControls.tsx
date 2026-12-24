import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotContextAction, OpenBotContextResult } from "@t3tools/contracts/openbotRuntime";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { reportOpenBotFailure } from "./openbotHelpers";

const CACHE_EXPIRY_PRESETS = [
  { ms: 60_000, label: msg("1m") },
  { ms: 300_000, label: msg("5m") },
  { ms: 900_000, label: msg("15m") },
  { ms: 1_800_000, label: msg("30m") },
] as const;

export function BotContextControls({
  environmentId,
  agentId,
  agentName,
  channelId,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentId: string;
  readonly agentName?: string;
  readonly channelId?: string | null;
}) {
  const m = useMessages();
  const canOperate = useAtomValue(
    serverEnvironment.openbotContextAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotContextAction, {
    reportFailure: false,
  });

  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<OpenBotContextResult | null>(null);

  const exec = async (input: OpenBotContextAction) => {
    setBusy(true);
    const outcome = await runAction({ environmentId, input }).finally(() => setBusy(false));
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Context controls")), outcome);
      return null;
    }
    setResult(outcome.value);
    return outcome.value;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads live context status from the server when the context panel opens for an agent
  useEffect(() => {
    let active = true;
    void runAction({
      environmentId,
      input: {
        _tag: "status",
        agentId,
        ...(channelId ? { channelId } : {}),
      },
    }).then((outcome) => {
      if (active && outcome._tag === "Success") {
        setResult(outcome.value);
      }
    });
    return () => {
      active = false;
    };
  }, [environmentId, agentId, channelId, runAction]);

  const state = result?.state ?? null;

  return (
    <SettingsSection
      title={agentName ? m(msg`Context · ${{ name: agentName }}`) : m(msg("Context & compaction"))}
    >
      <View className="gap-2.5 px-4 py-3">
        {state ? (
          <View className="gap-1">
            <Text className="text-sm font-t3-medium text-foreground">
              {state.usedTokens !== null && state.windowTokens !== null
                ? m(
                    msg`Tokens: ${{ used: state.usedTokens.toLocaleString() }} / ${{ total: state.windowTokens.toLocaleString() }}`,
                  )
                : m(msg`Compaction status: ${{ status: state.compactionStatus }}`)}
            </Text>
            <Text className="text-xs text-foreground-muted">
              {m(
                msg`Auto-compact threshold: ${{ percent: Math.round(state.autoCompactAt * 100) }}%`,
              )}
            </Text>
            {state.lastCompactedAt ? (
              <Text className="text-xs text-foreground-muted">
                {m(
                  msg`Last compacted: ${{ time: new Date(state.lastCompactedAt).toLocaleString() }}${{ trigger: state.lastCompactionTrigger ? ` (${state.lastCompactionTrigger})` : "" }}`,
                )}
              </Text>
            ) : null}
            {state.cacheExpiryAt ? (
              <Text className="text-xs text-foreground-muted">
                {m(
                  msg`Cache expires: ${{ time: new Date(state.cacheExpiryAt).toLocaleTimeString() }}`,
                )}
              </Text>
            ) : null}
          </View>
        ) : (
          <Text className="text-xs text-foreground-muted">{m(msg("Loading context status…"))}</Text>
        )}

        <View className="flex-row flex-wrap gap-2">
          <Button
            size="compact"
            tone="secondary"
            disabled={!canOperate || busy}
            label={m(msg("Refresh"))}
            onPress={() =>
              void exec({
                _tag: "status",
                agentId,
                ...(channelId ? { channelId } : {}),
              })
            }
          />
          <Button
            size="compact"
            tone="primary"
            disabled={!canOperate || busy}
            label={m(msg("Compact context"))}
            onPress={() =>
              void exec({
                _tag: "compact",
                agentId,
                ...(channelId ? { channelId } : {}),
                reason: "manual",
              })
            }
          />
          <Button
            size="compact"
            tone="danger"
            disabled={!canOperate || busy}
            label={m(msg("Reset context"))}
            onPress={() =>
              Dialog.confirm({
                title: m(msg("Reset context?")),
                message: m(
                  msg("Starts a fresh context window for this bot while keeping chat history."),
                ),
                confirmText: m(msg("Reset")),
                destructive: true,
                onConfirm: () => {
                  void exec({
                    _tag: "reset",
                    agentId,
                    ...(channelId ? { channelId } : {}),
                  });
                },
              })
            }
          />
        </View>
      </View>

      {result ? (
        <>
          <View className="ml-4 h-px bg-border-subtle" />
          <SettingsSwitchRow
            label={m(msg("Compact on cache expiry"))}
            subtitle={m(msg("Automatically compact idle context before prompt cache expires."))}
            value={result.cacheExpiryEnabled}
            disabled={!canOperate || busy}
            onValueChange={(enabled) =>
              void exec({
                _tag: "setCacheExpiry",
                enabled,
                delayMs: result.cacheExpiryDelayMs,
              })
            }
          />
          {result.cacheExpiryEnabled ? (
            <View className="gap-1.5 border-t border-border-subtle px-4 py-3">
              <Text className="text-xs text-foreground-muted">{m(msg("Cache expiry delay"))}</Text>
              <View className="flex-row flex-wrap gap-1.5">
                {CACHE_EXPIRY_PRESETS.map((preset) => (
                  <Button
                    key={preset.ms}
                    size="compact"
                    tone={result.cacheExpiryDelayMs === preset.ms ? "primary" : "secondary"}
                    disabled={!canOperate || busy}
                    label={m(preset.label)}
                    onPress={() =>
                      void exec({
                        _tag: "setCacheExpiry",
                        enabled: true,
                        delayMs: preset.ms,
                      })
                    }
                  />
                ))}
              </View>
            </View>
          ) : null}
        </>
      ) : null}
    </SettingsSection>
  );
}

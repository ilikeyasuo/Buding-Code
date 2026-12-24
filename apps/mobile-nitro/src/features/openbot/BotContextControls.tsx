import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotContextAction, OpenBotContextResult } from "@t3tools/contracts/openbotRuntime";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
  const theme = useTheme();
  const canOperate = useAtomValue(
    serverEnvironment.openbotContextAction.permissionAtom(environmentId),
  );

  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<OpenBotContextResult | null>(null);

  const exec = async (input: OpenBotContextAction) => {
    setBusy(true);
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotContextAction, {
      environmentId,
      input,
    }).finally(() => setBusy(false));
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Context controls")), outcome, m);
      return null;
    }
    setResult(outcome.value);
    return outcome.value;
  };

  useEffect(() => {
    let active = true;
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotContextAction, {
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
  }, [environmentId, agentId, channelId]);

  const state = result?.state ?? null;

  return (
    <GroupedSection
      title={agentName ? m(msg`Context · ${{ name: agentName }}`) : m(msg("Context & compaction"))}
    >
      <View layout={{ gap: 10, padding: 14 }}>
        {state ? (
          <View layout={{ gap: 3 }}>
            <Text fontSize={13} fontWeight="medium" color={theme.foreground}>
              {state.usedTokens !== null && state.windowTokens !== null
                ? m(
                    msg`Tokens: ${{ used: state.usedTokens.toLocaleString() }} / ${{ total: state.windowTokens.toLocaleString() }}`,
                  )
                : m(msg`Compaction status: ${{ status: state.compactionStatus }}`)}
            </Text>
            <Text fontSize={12} color={theme.secondary}>
              {m(
                msg`Auto-compact threshold: ${{ percent: Math.round(state.autoCompactAt * 100) }}%`,
              )}
            </Text>
            {state.lastCompactedAt ? (
              <Text fontSize={12} color={theme.secondary}>
                {m(
                  msg`Last compacted: ${{ time: new Date(state.lastCompactedAt).toLocaleString() }}${{ trigger: state.lastCompactionTrigger ? ` (${state.lastCompactionTrigger})` : "" }}`,
                )}
              </Text>
            ) : null}
            {state.cacheExpiryAt ? (
              <Text fontSize={12} color={theme.secondary}>
                {m(
                  msg`Cache expires: ${{ time: new Date(state.cacheExpiryAt).toLocaleTimeString() }}`,
                )}
              </Text>
            ) : null}
          </View>
        ) : (
          <Text fontSize={12} color={theme.secondary}>
            {m(msg("Loading context status…"))}
          </Text>
        )}

        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            compact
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
            compact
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
            compact
            tone="danger"
            disabled={!canOperate || busy}
            label={m(msg("Reset context"))}
            onPress={() =>
              void confirmAlert({
                title: m(msg("Reset context?")),
                message: m(
                  msg("Starts a fresh context window for this bot while keeping chat history."),
                ),
                confirmTitle: m(msg("Reset")),
                destructive: true,
              }).then((confirmed) => {
                if (confirmed) {
                  void exec({
                    _tag: "reset",
                    agentId,
                    ...(channelId ? { channelId } : {}),
                  });
                }
              })
            }
          />
        </View>

        {result ? (
          <View layout={{ gap: 8, paddingTop: 4 }}>
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text fontSize={13} color={theme.foreground} layout={{ flex: 1 }}>
                {m(msg("Compact on cache expiry"))}
              </Text>
              <Button
                compact
                tone={result.cacheExpiryEnabled ? "primary" : "secondary"}
                disabled={!canOperate || busy}
                label={result.cacheExpiryEnabled ? m(msg("On")) : m(msg("Off"))}
                onPress={() =>
                  void exec({
                    _tag: "setCacheExpiry",
                    enabled: !result.cacheExpiryEnabled,
                    delayMs: result.cacheExpiryDelayMs,
                  })
                }
              />
            </View>
            {result.cacheExpiryEnabled ? (
              <View layout={{ gap: 4 }}>
                <Text fontSize={12} color={theme.secondary}>
                  {m(msg("Cache expiry delay"))}
                </Text>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {CACHE_EXPIRY_PRESETS.map((preset) => (
                    <Button
                      key={preset.ms}
                      compact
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
          </View>
        ) : null}
      </View>
    </GroupedSection>
  );
}

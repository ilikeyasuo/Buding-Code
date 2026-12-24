import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { channelMessageCopyText } from "@t3tools/shared/openbotChannelCitations";
import { openBotQuoteText } from "@t3tools/shared/openbotQuote";
import { msg } from "gt-i18n";
import { useEffect } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { workspaceConnections } from "../../state/threadList.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import {
  discardOpenBotChannelMessage,
  retryOpenBotChannelMessage,
  startOpenBotChannelOutbox,
  useOpenBotChannelOutbox,
  type QueuedOpenBotChannelMessage,
} from "./openbotChannelOutbox.ts";

function outboxPreviewText(
  message: QueuedOpenBotChannelMessage,
  attachmentFallback: (count: number) => string,
): string {
  const plain = openBotQuoteText(channelMessageCopyText(message.text)).trim();
  if (plain.length > 0) return plain;
  return attachmentFallback(message.attachments.length);
}

/** Shows pending, sending, or failed offline channel sends above the composer with retry/discard. */
export function OpenBotChannelOutboxStrip(props: {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
}) {
  const m = useMessages();
  const theme = useTheme();
  const queued = useOpenBotChannelOutbox(props.environmentId, props.channelId);
  const environments = useAtomValue(workspaceConnections.environmentsAtom);
  const connected = environments.some(
    (environment) =>
      environment.environmentId === props.environmentId &&
      environment.connectionState === "connected",
  );

  useEffect(() => {
    void startOpenBotChannelOutbox();
  }, []);

  if (queued.length === 0) return null;

  return (
    <View layout={{ gap: 6 }}>
      {queued.map((item) => {
        const failed = item.state === "failed";
        const sending = item.state === "sending";
        const statusLabel = sending
          ? m(msg("Sending…"))
          : failed
            ? (item.error ?? m(msg("Could not send the message.")))
            : connected
              ? m(msg("Queued · retrying…"))
              : m(msg("Queued · waiting to reconnect"));

        return (
          <View
            key={item.clientMessageId}
            layout={{
              gap: 6,
              paddingLeft: 12,
              paddingRight: 12,
              paddingTop: 8,
              paddingBottom: 8,
              borderWidth: 1,
            }}
            style={{
              cornerRadius: 14,
              background: theme.sheet,
              borderColor: failed ? theme.danger : theme.borderSubtle,
            }}
          >
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              {sending ? (
                <ActivityIndicator />
              ) : (
                <Icon
                  name={failed ? "exclamationmark.triangle.fill" : "clock"}
                  size={13}
                  color={failed ? theme.danger : theme.secondary}
                />
              )}
              <View layout={{ flex: 1, gap: 2 }}>
                <Text fontSize={13} color={theme.foreground} numberOfLines={2}>
                  {outboxPreviewText(item, (count) =>
                    count === 1 ? m(msg("1 attachment")) : m(msg`${{ count }} attachments`),
                  )}
                </Text>
                <Text
                  fontSize={11}
                  color={failed ? theme.danger : theme.secondary}
                  numberOfLines={2}
                >
                  {statusLabel}
                </Text>
              </View>
            </View>
            {sending ? null : (
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                {failed || connected ? (
                  <Button
                    compact
                    tone="secondary"
                    label={m(msg("Retry"))}
                    onPress={() => retryOpenBotChannelMessage(item.clientMessageId)}
                  />
                ) : null}
                <Button
                  compact
                  tone="text"
                  label={m(msg("Discard"))}
                  onPress={() => discardOpenBotChannelMessage(item.clientMessageId)}
                />
              </View>
            )}
          </View>
        );
      })}
    </View>
  );
}

import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  findBrowserTakeover,
  type BrowserTakeoverTarget,
} from "@t3tools/client-runtime/state/preview";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { previewEnvironment } from "../../state/preview.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";

export function BrowserTakeoverCard({
  target,
  viewer,
}: {
  readonly target: BrowserTakeoverTarget;
  readonly viewer?: { tabId: string; close: () => void };
}) {
  const { environmentId } = target;
  const m = useMessages();
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const pending = useAtomValue(previewEnvironment.pendingTakeovers(environmentId));
  const request = findBrowserTakeover(pending, target);
  const [sending, setSending] = useState(false);
  if (!request || (viewer && viewer.tabId != request.card.tabId)) return null;
  const { card, member } = request;
  const { threadId, tabId, requestId } = card;
  const finish = async (decision: "complete" | "cancel") => {
    setSending(true);
    const result = await runAtomCommand(appAtomRegistry, previewEnvironment.respondToTakeover, {
      environmentId,
      input: { threadId, tabId, requestId, decision },
    });
    setSending(false);
    if (result._tag == "Failure") alert(m(msg("Could not respond to the browser request")), "");
    else viewer?.close();
  };
  const title =
    card.reason == "sign-in-blocked"
      ? m(msg("Sign-in blocked"))
      : m(msg("Browser takeover requested"));
  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingLeft: 16,
        paddingRight: 16,
        paddingTop: 8,
        paddingBottom: 8,
      }}
    >
      <View layout={{ flex: 1 }}>
        <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
          {member ? member + " · " + title : title}
        </Text>
        {card.origin && (
          <Text fontSize={12} color={theme.secondary}>
            {card.origin}
          </Text>
        )}
      </View>
      <Button
        compact
        tone="text"
        label={m(msg("Cancel"))}
        disabled={sending}
        onPress={() => void finish("cancel")}
      />
      {viewer ? (
        <Button
          compact
          label={m(msg("Done"))}
          disabled={sending}
          onPress={() => void finish("complete")}
        />
      ) : (
        <Button
          compact
          label={m(msg("Take over"))}
          onPress={() =>
            navigation.push("ThreadBrowserPreview", { environmentId, threadId, tabId })
          }
        />
      )}
    </View>
  );
}

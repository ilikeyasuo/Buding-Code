import { useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import {
  findBrowserTakeover,
  type BrowserTakeoverTarget,
} from "@t3tools/client-runtime/state/preview";
import { useGT } from "gt-react-native";
import { useState } from "react";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { previewEnvironment } from "../../state/preview";
import { useAtomCommand } from "../../state/use-atom-command";

export function BrowserTakeoverCard({
  target,
  viewer,
}: {
  readonly target: BrowserTakeoverTarget;
  readonly viewer?: { tabId: string; close: () => void };
}) {
  const { environmentId } = target;
  const gt = useGT();
  const navigation = useNavigation();
  const pending = useAtomValue(previewEnvironment.pendingTakeovers(environmentId));
  const request = findBrowserTakeover(pending, target);
  const respond = useAtomCommand(previewEnvironment.respondToTakeover, "browser takeover");
  const [sending, setSending] = useState(false);
  if (!request || (viewer && viewer.tabId != request.card.tabId)) return null;
  const { card, member } = request;
  const { threadId, tabId, requestId } = card;
  const finish = async (decision: "complete" | "cancel") => {
    setSending(true);
    const result = await respond({
      environmentId,
      input: { threadId, tabId, requestId, decision },
    });
    setSending(false);
    if (result._tag == "Failure") Dialog.alert(gt`Could not respond to the browser request`, "");
    else viewer?.close();
  };
  const title =
    card.reason == "sign-in-blocked" ? gt`Sign-in blocked` : gt`Browser takeover requested`;
  return (
    <View className="flex-row items-center gap-2 px-4 py-2">
      <View className="flex-1">
        <Text className="text-sm font-medium">
          {member && member + " · "}
          {title}
        </Text>
        {card.origin && (
          <Text className="text-xs text-muted-foreground" numberOfLines={1}>
            {card.origin}
          </Text>
        )}
      </View>
      <Button
        size="compact"
        tone="text"
        label={gt`Cancel`}
        disabled={sending}
        onPress={() => void finish("cancel")}
      />
      {viewer ? (
        <Button
          size="compact"
          label={gt`Done`}
          disabled={sending}
          onPress={() => void finish("complete")}
        />
      ) : (
        <Button
          size="compact"
          label={gt`Take over`}
          onPress={() =>
            navigation.navigate("ThreadBrowserPreview", { environmentId, threadId, tabId })
          }
        />
      )}
    </View>
  );
}

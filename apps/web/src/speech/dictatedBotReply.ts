import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { followDictatedReply } from "@t3tools/client-runtime/voice-input";
import type { MessageId, ScopedThreadRef } from "@t3tools/contracts";
import { getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentThreadDetails } from "../state/threads";
import { readAloudController } from "./readAloud";

const awaiting = new Map<string, () => void>();

/** Follow the submitted DM through draft promotion and navigation, for at most ten minutes. */
export function followDictatedBotReply(ref: ScopedThreadRef, messageId: MessageId | null) {
  const key = scopedThreadKey(ref);
  awaiting.get(key)?.();
  const settings = getClientSettings().readAloud;
  if (!messageId || !settings.readReplies || settings.provider == "off") return;
  const timer = setTimeout(() => {
    unsubscribe();
    awaiting.delete(key);
  }, 10 * 60_000);
  awaiting.set(key, () => {
    clearTimeout(timer);
    unsubscribe();
    awaiting.delete(key);
  });
  const unsubscribe = followDictatedReply({
    registry: appAtomRegistry,
    source: { thread: environmentThreadDetails.quietThreadAtom(ref), messageId },
    done(reply) {
      clearTimeout(timer);
      awaiting.delete(key);
      const current = getClientSettings().readAloud;
      if (reply && current.readReplies && current.provider != "off") {
        void readAloudController.start(`${key}:${reply.id}`, reply.text, current);
      }
    },
  });
}

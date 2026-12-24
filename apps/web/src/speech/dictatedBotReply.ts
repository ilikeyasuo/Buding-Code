import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { followDictatedReply } from "@t3tools/client-runtime/voice-input";
import type { EnvironmentId, MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ReadAloudSettings } from "@t3tools/contracts/readAloud";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getClientSettings } from "../hooks/useSettings";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { environmentThreadDetails } from "../state/threads";
import { readAloudController } from "./readAloud";

const awaiting = new Map<string, () => void>();

export function resolveEffectiveReadAloudSettings(
  settings: ReadAloudSettings,
  serverReadRepliesAloud: boolean,
  hasSystemSpeech = typeof window !== "undefined" && "speechSynthesis" in window,
): ReadAloudSettings {
  if (!serverReadRepliesAloud) return settings;
  const nextProvider =
    settings.provider === "off" && hasSystemSpeech ? "system" : settings.provider;
  if (settings.readReplies && nextProvider === settings.provider) return settings;
  return { ...settings, readReplies: true, provider: nextProvider };
}

function readServerReadRepliesAloud(environmentId: EnvironmentId): boolean {
  const result = appAtomRegistry.get(
    serverEnvironment.openbotAgentExtras({ environmentId, input: {} }),
  );
  return AsyncResult.getOrElse(result, () => null)?.voiceAudio.readRepliesAloud === true;
}

/** Follow the submitted DM through draft promotion and navigation, for at most ten minutes. */
export function followDictatedBotReply(ref: ScopedThreadRef, messageId: MessageId | null) {
  const key = scopedThreadKey(ref);
  awaiting.get(key)?.();
  const settings = resolveEffectiveReadAloudSettings(
    getClientSettings().readAloud,
    readServerReadRepliesAloud(ref.environmentId),
  );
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
      const current = resolveEffectiveReadAloudSettings(
        getClientSettings().readAloud,
        readServerReadRepliesAloud(ref.environmentId),
      );
      if (reply && current.readReplies && current.provider != "off") {
        void readAloudController.start(`${key}:${reply.id}`, reply.text, current);
      }
    },
  });
}

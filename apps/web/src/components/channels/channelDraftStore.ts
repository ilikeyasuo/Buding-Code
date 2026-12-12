import {
  emptyOpenBotMentionDraft,
  type OpenBotMentionDraft,
} from "@t3tools/shared/openbotMentionDraft";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { releaseDraftAttachment } from "../../lib/attachmentUploadQueue";
import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import { createDeferredStorage } from "../../lib/storage";

export type StagedAttachment = ComposerImageAttachment | ComposerFileAttachment;

interface Draft {
  readonly body: OpenBotMentionDraft;
  readonly files: ReadonlyArray<StagedAttachment>;
  readonly replyId: string | null;
}

const empty: Draft = { body: emptyOpenBotMentionDraft, files: [], replyId: null };
const storage = createDeferredStorage<string>(globalThis.localStorage, (value) => value);
if (typeof window !== "undefined") window.addEventListener("pagehide", storage.flush);

// File handles and reply targets survive navigation, but only the text persists across app launches.
const useDrafts = create<Record<string, Draft>>()(
  persist(() => ({}), {
    name: "t3code:channel-drafts:v1",
    storage: createJSONStorage(() => storage),
    partialize: (drafts: Record<string, Draft>) =>
      Object.fromEntries(
        Object.entries(drafts).flatMap(([key, draft]) =>
          draft.body.text.trim() ? [[key, { ...empty, body: draft.body }]] : [],
        ),
      ),
  }),
);

export function useChannelDraft(key: string) {
  return useDrafts((drafts) => drafts[key] ?? empty);
}

export function useChannelReplyId(key: string) {
  return useDrafts((drafts) => drafts[key]?.replyId);
}

export function updateChannelDraft(key: string, patch: (current: Draft) => Partial<Draft>) {
  useDrafts.setState((drafts) => {
    const current = drafts[key] ?? empty;
    const next = { ...current, ...patch(current) };
    if (!next.body.text && !next.files.length && !next.replyId) {
      const { [key]: _removed, ...rest } = drafts;
      return rest;
    }
    return { ...drafts, [key]: next };
  }, true);
}

export function clearChannelDraft(environmentId: string, channelId: string) {
  const key = JSON.stringify([environmentId, channelId]);
  const draft = useDrafts.getState()[key];
  if (!draft) return;
  for (const file of draft.files) {
    releaseDraftAttachment(file);
    if (file.type == "image") URL.revokeObjectURL(file.previewUrl);
  }
  updateChannelDraft(key, () => empty);
}

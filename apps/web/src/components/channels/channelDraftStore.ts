import {
  emptyOpenBotMentionDraft,
  type OpenBotMentionDraft,
} from "@t3tools/shared/openbotMentionDraft";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { releaseDraftAttachment } from "../../lib/attachmentUploadQueue";
import type { ComposerFileAttachment, ComposerImageAttachment } from "../../composerDraftStore";
import { createDeferredStorage } from "../../lib/storage";
import { randomUUID } from "../../lib/utils";
import {
  classifyComposerAttachmentFile,
  composerFileAttachmentMimeType,
  normalizeComposerImageFileMimeType,
} from "../chat/composerAttachmentFiles";

export type StagedAttachment = ComposerImageAttachment | ComposerFileAttachment;

/** A picked file as a draft attachment, ready for `startAttachmentUpload`. */
export function stageAttachment(picked: File): StagedAttachment {
  if (classifyComposerAttachmentFile(picked) === "image") {
    const file = normalizeComposerImageFileMimeType(picked);
    return {
      type: "image",
      id: randomUUID(),
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
      previewUrl: URL.createObjectURL(file),
    };
  }
  return {
    type: "file",
    id: randomUUID(),
    name: picked.name,
    mimeType: composerFileAttachmentMimeType(picked),
    sizeBytes: picked.size,
    file: picked,
  };
}

interface Draft {
  readonly body: OpenBotMentionDraft;
  readonly files: ReadonlyArray<StagedAttachment>;
  readonly replyId: string | null;
  /** Dictation wrote into the text, so OpenBot reads the reply aloud when that setting is on. */
  readonly dictated?: boolean;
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

/** The draft now, for a send that runs after dictation has written into it. */
export function readChannelDraft(key: string): Draft {
  return useDrafts.getState()[key] ?? empty;
}

export function updateChannelDraft(key: string, patch: (current: Draft) => Partial<Draft>) {
  useDrafts.setState((drafts) => {
    const current = drafts[key] ?? empty;
    const next = { ...current, ...patch(current) };
    if (!next.body.text) delete next.dictated;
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

import {
  editOpenBotMentionDraft,
  emptyOpenBotMentionDraft,
  insertOpenBotMention,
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

export interface ChannelDraft {
  readonly body: OpenBotMentionDraft;
  readonly files: ReadonlyArray<StagedAttachment>;
  readonly replyId: string | null;
  /** Leading member mention inserted automatically by Reply or Cite so switching targets replaces it. */
  readonly autoMentionAgentId?: string | null | undefined;
  /** Dictation wrote into the text, so OpenBot reads the reply aloud when that setting is on. */
  readonly dictated?: boolean;
}

const empty: ChannelDraft = {
  body: emptyOpenBotMentionDraft,
  files: [],
  replyId: null,
  autoMentionAgentId: null,
};

const escapeMentionRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** End offset (including a single trailing space) of a leading auto-inserted mention, or null if absent. */
export function leadingAutoMentionReplaceEnd(draft: ChannelDraft): number | null {
  if (!draft.autoMentionAgentId) return null;
  const leadingWs = draft.body.text.length - draft.body.text.trimStart().length;
  const first = draft.body.mentions[0];
  if (!first || first.start !== leadingWs || first.id !== draft.autoMentionAgentId) return null;
  const mentionEnd = first.start + 1 + first.name.length;
  return draft.body.text[mentionEnd] === " " ? mentionEnd + 1 : mentionEnd;
}

export function applyAutoMentionForMember(
  current: ChannelDraft,
  member: { readonly id: string; readonly name: string },
): Pick<ChannelDraft, "body" | "autoMentionAgentId"> {
  const text = current.body.text;
  const trimmedStart = text.trimStart();
  const leadingWs = text.length - trimmedStart.length;
  const first = current.body.mentions[0];
  const hasLeadingMention = first !== undefined && first.start === leadingWs;
  if (
    (hasLeadingMention && first.id === member.id) ||
    /^@everyone(?:\s|$)/iu.test(trimmedStart) ||
    (!hasLeadingMention &&
      member.name.trim().length > 0 &&
      new RegExp(`^@${escapeMentionRegExp(member.name.trim())}(?:\\s|$)`, "iu").test(trimmedStart))
  ) {
    return {
      body: current.body,
      autoMentionAgentId: current.autoMentionAgentId ?? null,
    };
  }
  const replaceEnd = leadingAutoMentionReplaceEnd(current) ?? leadingWs;
  return {
    body: insertOpenBotMention(current.body, member, 0, replaceEnd),
    autoMentionAgentId: member.id,
  };
}

export function applyChannelCitationToDraft(
  current: ChannelDraft,
  input: {
    readonly citationText: string;
    readonly insertAt: number;
    readonly targetMember?: { readonly id: string; readonly name: string } | undefined;
    readonly maxLength: number;
  },
): {
  readonly patch: Partial<ChannelDraft>;
  readonly nextText: string;
  readonly citationStart: number;
  readonly nextCursor: number;
  readonly insertedSpaces: { readonly before: boolean; readonly after: boolean };
} | null {
  const mentionUpdate = input.targetMember
    ? applyAutoMentionForMember(current, input.targetMember)
    : { body: current.body, autoMentionAgentId: current.autoMentionAgentId ?? null };
  const bodyAfterMention = mentionUpdate.body;
  const mentionDelta = bodyAfterMention.text.length - current.body.text.length;
  const rawInsertAt = Math.max(0, Math.min(input.insertAt, current.body.text.length));
  const minAfterLeadingMention =
    input.targetMember && bodyAfterMention.mentions[0]?.start === 0
      ? Math.min(
          bodyAfterMention.text.length,
          bodyAfterMention.mentions[0].start + 1 + bodyAfterMention.mentions[0].name.length + 1,
        )
      : 0;
  const insertAt = Math.max(
    minAfterLeadingMention,
    Math.min(bodyAfterMention.text.length, rawInsertAt + mentionDelta),
  );
  const needsLeadingSpace = insertAt > 0 && !/\s/u.test(bodyAfterMention.text[insertAt - 1] ?? "");
  const boundary = needsLeadingSpace ? " " : "";
  const hasTrailingSpace =
    input.citationText.endsWith(" ") && bodyAfterMention.text[insertAt] === " ";
  const replaceEnd = hasTrailingSpace ? insertAt + 1 : insertAt;
  const nextText =
    bodyAfterMention.text.slice(0, insertAt) +
    boundary +
    input.citationText +
    bodyAfterMention.text.slice(replaceEnd);
  if (nextText.length > input.maxLength) return null;
  const nextBody = editOpenBotMentionDraft(bodyAfterMention, nextText);
  const citationStart = insertAt + boundary.length;
  const nextCursor = citationStart + input.citationText.length;
  return {
    patch: {
      body: nextBody,
      autoMentionAgentId: mentionUpdate.autoMentionAgentId,
    },
    nextText,
    citationStart,
    nextCursor,
    insertedSpaces: { before: needsLeadingSpace, after: !hasTrailingSpace },
  };
}
const storage = createDeferredStorage<string>(globalThis.localStorage, (value) => value);
if (typeof window !== "undefined") window.addEventListener("pagehide", storage.flush);

// File handles and reply targets survive navigation, but only the text persists across app launches.
const useDrafts = create<Record<string, ChannelDraft>>()(
  persist(() => ({}), {
    name: "t3code:channel-drafts:v1",
    storage: createJSONStorage(() => storage),
    partialize: (drafts: Record<string, ChannelDraft>) =>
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
export function readChannelDraft(key: string): ChannelDraft {
  return useDrafts.getState()[key] ?? empty;
}

export function updateChannelDraft(
  key: string,
  patch: (current: ChannelDraft) => Partial<ChannelDraft>,
) {
  useDrafts.setState((drafts) => {
    const current = drafts[key] ?? empty;
    const next = { ...current, ...patch(current) };
    if (!next.body.text) {
      delete next.dictated;
      next.autoMentionAgentId = null;
    }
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

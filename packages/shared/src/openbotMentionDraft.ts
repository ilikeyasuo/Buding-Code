import { serializeChatTagReference } from "./chat-tag-references.ts";

type Member = { readonly id: string; readonly name: string };
type Mention = Member & { readonly start: number };

export interface OpenBotMentionDraft {
  readonly text: string;
  /** Selected bots retain their IDs even when two members have the same display name. */
  readonly mentions: ReadonlyArray<Mention>;
}

export const emptyOpenBotMentionDraft: OpenBotMentionDraft = { text: "", mentions: [] };

export function editOpenBotMentionDraft(
  draft: OpenBotMentionDraft,
  text: string,
): OpenBotMentionDraft {
  if (!draft.mentions.length) return { text, mentions: [] };
  const before = draft.text;
  if (before === text) return draft;
  let start = 0;
  while (start < before.length && before[start] === text[start]) start++;
  const delta = text.length - before.length;
  let end = before.length;
  while (end > start && end + delta > start && before[end - 1] === text[end + delta - 1]) end--;
  const mentions = draft.mentions.flatMap((mention) => {
    if (mention.start + 1 + mention.name.length <= start) return [mention];
    if (mention.start >= end) return [{ ...mention, start: mention.start + delta }];
    return [];
  });
  return { text, mentions };
}

export function insertOpenBotMention(
  draft: OpenBotMentionDraft,
  member: Member | null,
  start: number,
  end: number,
): OpenBotMentionDraft {
  const inserted = member ? `@${member.name} ` : "@everyone ";
  const text = draft.text.slice(0, start) + inserted + draft.text.slice(end);
  const mentions: Mention[] = [];
  for (const mention of draft.mentions) {
    if (mention.start + 1 + mention.name.length <= start) mentions.push(mention);
    else if (mention.start >= end) {
      mentions.push({ ...mention, start: mention.start + text.length - draft.text.length });
    }
  }
  if (member) mentions.push({ id: member.id, name: member.name, start });
  return { text, mentions: mentions.sort((a, b) => a.start - b.start) };
}

export function appendOpenBotMention(
  draft: OpenBotMentionDraft,
  member: Member | null,
): OpenBotMentionDraft {
  if (
    member
      ? draft.mentions.some(({ id }) => id == member.id)
      : /(?:^|\s)@everyone(?:\s|$)/u.test(draft.text)
  )
    return draft;
  const spaced =
    draft.text && !/\s$/u.test(draft.text) ? { ...draft, text: draft.text + " " } : draft;
  return insertOpenBotMention(spaced, member, spaced.text.length, spaced.text.length);
}

export function serializeOpenBotMentionDraft(draft: OpenBotMentionDraft): string {
  let text = "";
  let cursor = 0;
  for (const mention of draft.mentions) {
    text += draft.text.slice(cursor, mention.start);
    text += serializeChatTagReference("agent", mention.name, mention.id);
    cursor = mention.start + 1 + mention.name.length;
  }
  return text + draft.text.slice(cursor);
}

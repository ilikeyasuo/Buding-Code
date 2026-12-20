import {
  collectAssistantCitations,
  formatAssistantCitationHref,
  MAX_CITATION_HREF_LENGTH,
  parseAssistantCitationHref,
} from "./assistantCitations.ts";
import { expandChatTagReferences } from "./chat-tag-references.ts";

const ANY_CITATION_LINK = new RegExp(
  String.raw`\[(?:\\.|[^\]\\])*\]\((t3-citation:\/\/v1\/[^\s)]{1,${MAX_CITATION_HREF_LENGTH - "t3-citation://v1/".length}})\)`,
  "g",
);

function escapeMarkdownLinkLabel(text: string): string {
  return text
    .replace(/\r?\n+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[\\[\]]/g, "\\$&");
}

/**
 * Replaces composer `[Assistant quote](t3-citation://...)` markers with readable quote text in the
 * link label so bots reading the raw channel transcript see the exact quoted passage in plain UTF-8,
 * while markdown renderers still parse the `t3-citation://` href into a clickable citation card.
 */
export function serializeChannelCitations(text: string): string {
  const matches = collectAssistantCitations(text);
  if (matches.length === 0) return text;
  let output = "";
  let cursor = 0;
  for (const match of matches) {
    output += text.slice(cursor, match.start);
    const label = escapeMarkdownLinkLabel(match.citation.text) || "Assistant quote";
    if (match.citation.comment !== undefined) {
      const { comment, ...baseCitation } = match.citation;
      output += `[${label}](${formatAssistantCitationHref(baseCitation)}) ${comment}`;
    } else {
      output += `[${label}](${formatAssistantCitationHref(match.citation)})`;
    }
    cursor = match.end;
  }
  return output + text.slice(cursor);
}

/** Expands channel mentions and strips citation URLs when copying a channel message. */
export function channelMessageCopyText(text: string): string {
  const withoutCitationUrls = text.replace(ANY_CITATION_LINK, (source, href: string) => {
    const citation = parseAssistantCitationHref(href);
    if (!citation) return source;
    return citation.comment === undefined ? citation.text : `${citation.text}\n${citation.comment}`;
  });
  return expandChatTagReferences(withoutCitationUrls);
}

// oxlint-disable effecttsgo/global-date -- Standalone Chrome MV3 extension runs outside the Effect runtime.
import type {
  XPost,
  XReplyPayload,
} from "../../../packages/contracts/src/openbotBrowserExtensionX.ts";

const MAX_MESSAGE_TEXT_LENGTH = 50_000;

export function xPostMessage(payload: XReplyPayload): string {
  const before = payload.posts.slice(0, payload.replyTo);
  const target = payload.posts[payload.replyTo];
  const after = payload.posts.slice(payload.replyTo + 1);
  const parts = [payload.message.trim() || "Sent from X"];
  if (before.length) {
    parts.push(
      `Earlier in the thread:\n\n${before.map((post) => postBlock(post, true)).join("\n\n")}`,
    );
  }
  if (target) {
    parts.push(`Replying to:\n\n${postBlock(target, false)}`);
  }
  if (after.length) {
    parts.push(
      `Continued by the author:\n\n${after.map((post) => postBlock(post, true)).join("\n\n")}`,
    );
  }
  const text = parts.join("\n\n");
  const link = target?.url ? `Post link: ${target.url}` : "";
  const room = MAX_MESSAGE_TEXT_LENGTH - (link ? link.length + 2 : 0);
  const body = text.length > room ? `${text.slice(0, room - 1)}…` : text;
  return link ? `${body}\n\n${link}` : body;
}

function formatDate(iso: string): string {
  if (!iso || Number.isNaN(Date.parse(iso))) return "";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(iso));
}

function postBlock(post: XPost, withLink: boolean): string {
  const time = formatDate(post.time);
  const author =
    post.authorName && post.handle
      ? `${post.authorName} (${post.handle})`
      : post.authorName || post.handle;
  const head = [author, time].filter(Boolean).join(" · ");
  const lines = [head];
  if (withLink && post.url) lines.push(post.url);
  if (post.text) lines.push(quote(post.text));
  if (post.article) lines.push(`Article:\n${quote(post.article)}`);
  if (post.media.length) lines.push(`Pictures: ${post.media.join(" ")}`);
  return lines.join("\n");
}

const quote = (text: string): string =>
  text
    .trim()
    .split("\n")
    .map((line) => (line.trim() ? `> ${line}` : ""))
    .join("\n");

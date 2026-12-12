import type { Nodes } from "mdast";
import remarkCjkFriendly from "remark-cjk-friendly";
import remarkCjkFriendlyGfmStrikethrough from "remark-cjk-friendly-gfm-strikethrough";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { expandChatTagReferences } from "./chat-tag-references.ts";

const parser = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkCjkFriendly)
  .use(remarkCjkFriendlyGfmStrikethrough);

type Style = { bold?: boolean; italic?: boolean; strike?: boolean; code?: boolean };

/** A quote links back to its message. Keep inline formatting without nesting links or loading media. */
export function openBotQuoteParts(markdown: string) {
  const parts: Array<Style & { text: string }> = [];
  function visit(node: Nodes, style: Style) {
    if (node.type === "image" || node.type === "imageReference") {
      if (node.alt) parts.push({ ...style, text: node.alt });
      return;
    }
    if (node.type === "break") parts.push({ text: " " });
    if (node.type === "code" || node.type === "inlineCode") {
      parts.push({ ...style, code: true, text: node.value });
    }
    if (node.type === "text") parts.push({ ...style, text: node.value });
    if (!("children" in node)) return;
    if (node.type === "strong" || node.type === "heading") style = { ...style, bold: true };
    if (node.type === "emphasis") style = { ...style, italic: true };
    if (node.type === "delete") style = { ...style, strike: true };
    for (const child of node.children) {
      if (
        parts.length &&
        (child.type === "paragraph" ||
          child.type === "heading" ||
          child.type === "tableCell" ||
          child.type === "code")
      ) {
        parts.push({ text: " " });
      }
      visit(child, style);
    }
  }
  visit(parser.parse(expandChatTagReferences(markdown)), {});
  return parts;
}

export function openBotQuoteText(markdown: string) {
  return openBotQuoteParts(markdown)
    .map((part) => part.text)
    .join("");
}

import { openBotQuoteParts } from "@t3tools/shared/openbotQuote";
import { Fragment } from "react";

export function ChannelQuote({ text }: { readonly text: string }) {
  let offset = 0;
  return openBotQuoteParts(text).map((part) => {
    const key = offset;
    offset += part.text.length + 1;
    let content: React.ReactNode = part.text;
    if (part.code) content = <code>{content}</code>;
    if (part.bold) content = <strong>{content}</strong>;
    if (part.italic) content = <em>{content}</em>;
    if (part.strike) content = <s>{content}</s>;
    return <Fragment key={key}>{content}</Fragment>;
  });
}

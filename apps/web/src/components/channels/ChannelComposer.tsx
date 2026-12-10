import {
  OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
  type OpenBotBot,
  type OpenBotChannelMessage,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ArrowUpIcon, AtSignIcon, UsersIcon, XIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { MemberAvatar } from "./ChannelAvatar";

/** OpenBot routes by the names at the start of a message, so mentions go in front. */
function withLeadingMention(text: string, name: string): string {
  const mention = `@${name}`;
  const trimmed = text.trimStart();
  if (trimmed.toLowerCase().startsWith(mention.toLowerCase())) return text;
  return `${mention} ${trimmed}`;
}

export function ChannelComposer(props: {
  readonly members: ReadonlyArray<OpenBotBot>;
  readonly lead: OpenBotBot | undefined;
  readonly reply: OpenBotChannelMessage | null;
  readonly onCancelReply: () => void;
  readonly onSend: (text: string) => Promise<boolean>;
}) {
  const gt = useGT();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const canSend = !sending && text.trim().length > 0;

  const send = async () => {
    if (!canSend) return;
    setSending(true);
    const sent = await props.onSend(text.trim()).finally(() => setSending(false));
    if (sent) setText("");
    inputRef.current?.focus();
  };
  const mention = (name: string) => {
    setText((current) => withLeadingMention(current, name));
    inputRef.current?.focus();
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-4">
      <div className="rounded-2xl border bg-card shadow-xs/5 focus-within:border-ring">
        {props.reply ? (
          <div className="flex items-center gap-2 border-b px-3 py-2 text-xs text-muted-foreground">
            <span className="shrink-0">
              <T>
                Replying to{" "}
                <span className="font-medium text-foreground">
                  <Var>{props.reply.author.name}</Var>
                </span>
              </T>
            </span>
            <span className="min-w-0 flex-1 truncate">{props.reply.message.text}</span>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Cancel reply`}
              onClick={props.onCancelReply}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        ) : null}
        <textarea
          ref={inputRef}
          aria-label={gt`Message the channel`}
          placeholder={
            props.lead
              ? gt`Message ${{ name: props.lead.name }}, or @ a member`
              : gt`Message the channel`
          }
          className="max-h-60 min-h-11 w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm outline-none placeholder:text-muted-foreground/72"
          rows={1}
          value={text}
          maxLength={OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }}
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          <Menu>
            <MenuTrigger
              render={<Button size="icon-sm" variant="ghost" aria-label={gt`Mention a member`} />}
              disabled={props.members.length === 0}
            >
              <AtSignIcon aria-hidden />
            </MenuTrigger>
            <MenuPopup align="start" side="top">
              {props.members.map((member) => (
                <MenuItem key={member.id} onClick={() => mention(member.name)}>
                  <MemberAvatar id={member.id} name={member.name} className="size-5 text-3xs" />
                  <span className="min-w-0 truncate">{member.name}</span>
                  {member.id === props.lead?.id ? (
                    <span className="ms-auto text-xs text-muted-foreground">
                      <T>Lead</T>
                    </span>
                  ) : null}
                </MenuItem>
              ))}
              {props.members.length > 1 ? (
                <>
                  <MenuSeparator />
                  <MenuItem onClick={() => mention("everyone")}>
                    <UsersIcon aria-hidden />
                    <T context="mention every member of the channel">Everyone</T>
                  </MenuItem>
                </>
              ) : null}
            </MenuPopup>
          </Menu>
          <span className="min-w-0 flex-1" />
          <Button
            size="icon-sm"
            aria-label={gt`Send`}
            disabled={!canSend}
            onClick={() => void send()}
          >
            <ArrowUpIcon aria-hidden />
          </Button>
        </div>
      </div>
    </div>
  );
}

import {
  OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH,
  type OpenBotBot,
  type OpenBotChannelMessage,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { ArrowUpIcon, AtSignIcon, UsersIcon, XIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { cn } from "../../lib/utils";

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

/** The `@name` being typed right before the caret, if any. */
function typedMention(text: string, caret: number) {
  const match = /(?:^|\s)@([^\s@]{0,40})$/u.exec(text.slice(0, caret));
  return match ? { query: match[1]!, start: caret - match[1]!.length - 1 } : null;
}

const EVERYONE = "everyone";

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
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const listId = useId();
  const canSend = !sending && text.trim().length > 0;
  const typed = typedMention(text, caret);
  const needle = typed?.query.toLowerCase() ?? "";
  const options =
    typed === null || typed.start === dismissedAt
      ? []
      : [
          ...props.members.filter((member) => member.name.toLowerCase().includes(needle)),
          ...(props.members.length > 1 && EVERYONE.startsWith(needle) ? [null] : []),
        ];
  const highlighted = Math.min(active, options.length - 1);
  const choose = (member: OpenBotBot | null) => {
    if (typed === null) return;
    const inserted = `@${member?.name ?? EVERYONE} `;
    const next = text.slice(0, typed.start) + inserted + text.slice(caret);
    const at = typed.start + inserted.length;
    setText(next);
    setCaret(at);
    setActive(0);
    requestAnimationFrame(() => inputRef.current?.setSelectionRange(at, at));
  };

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
      <div className="relative rounded-2xl border bg-card shadow-xs/5 focus-within:border-ring">
        {options.length > 0 ? (
          <ul
            id={listId}
            role="listbox"
            aria-label={gt`Members`}
            className="absolute inset-x-2 bottom-full z-10 mb-1 max-h-60 overflow-y-auto rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg/5"
          >
            {options.map((member, index) => (
              <li
                key={member?.id ?? EVERYONE}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === highlighted}
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(member);
                }}
                onMouseEnter={() => setActive(index)}
                className={cn(
                  "flex cursor-default items-center gap-2 rounded-lg px-2 py-1.5 text-sm",
                  index === highlighted && "bg-accent text-accent-foreground",
                )}
              >
                {member ? (
                  <>
                    <MemberAvatar id={member.id} name={member.name} className="size-5 text-3xs" />
                    <span className="min-w-0 truncate">{member.name}</span>
                    {member.title.length > 0 ? (
                      <span className="min-w-0 truncate text-xs text-muted-foreground">
                        {member.title}
                      </span>
                    ) : null}
                  </>
                ) : (
                  <>
                    <UsersIcon aria-hidden className="size-4 text-muted-foreground" />
                    <T context="mention every member of the channel">Everyone</T>
                  </>
                )}
              </li>
            ))}
          </ul>
        ) : null}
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
          role="combobox"
          aria-expanded={options.length > 0}
          aria-controls={options.length > 0 ? listId : undefined}
          aria-activedescendant={options.length > 0 ? `${listId}-${highlighted}` : undefined}
          aria-autocomplete="list"
          className="field-sizing-content max-h-60 min-h-11 w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-sm outline-none placeholder:text-muted-foreground/72"
          rows={1}
          value={text}
          maxLength={OPENBOT_CHANNEL_MESSAGE_MAX_LENGTH}
          onChange={(event) => {
            setText(event.target.value);
            setCaret(event.target.selectionStart);
            setActive(0);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (options.length > 0) {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                const step = event.key === "ArrowDown" ? 1 : -1;
                return setActive((highlighted + step + options.length) % options.length);
              }
              if (event.key === "Enter" || event.key === "Tab") {
                event.preventDefault();
                return choose(options[highlighted] ?? null);
              }
              if (event.key === "Escape") {
                event.preventDefault();
                return setDismissedAt(typed?.start ?? null);
              }
            }
            if (event.key !== "Enter" || event.shiftKey) return;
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

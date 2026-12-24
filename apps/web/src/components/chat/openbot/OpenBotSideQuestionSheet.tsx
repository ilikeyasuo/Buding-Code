import { useAtomValue } from "@effect/atom-react";
import { composerRequiresModifier } from "@t3tools/client-runtime/composer-shortcut-context";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotSideQuestionTurn } from "@t3tools/contracts/openbotRuntime";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpIcon,
  MessageCircleQuestionIcon,
  RefreshCwIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { useClientSettings } from "../../../hooks/useSettings";
import { randomUUID } from "../../../lib/utils";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Sheet, SheetDescription, SheetHeader, SheetPopup, SheetTitle } from "../../ui/sheet";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";

interface SideQuestionExchange {
  readonly id: string;
  readonly question: string;
  readonly answer: string | null;
  readonly model: string | null;
}

export interface OpenBotSideQuestionSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly bots: ReadonlyArray<Pick<OpenBotBot, "id" | "name">>;
  readonly defaultAgentId?: string | null | undefined;
  readonly threadId?: string | null | undefined;
  readonly channelId?: string | null | undefined;
}

export function OpenBotSideQuestionSheet(props: OpenBotSideQuestionSheetProps) {
  const targetKey = `${props.environmentId}:${props.threadId ?? ""}:${props.channelId ?? ""}:${
    props.channelId ? "" : (props.defaultAgentId ?? "")
  }`;
  return <OpenBotSideQuestionSheetInner key={targetKey} {...props} />;
}

function OpenBotSideQuestionSheetInner({
  open,
  onOpenChange,
  environmentId,
  bots,
  defaultAgentId,
  threadId = null,
  channelId = null,
}: OpenBotSideQuestionSheetProps) {
  const gt = useGT();
  const messages = useMessages();
  const sendShortcut = useClientSettings((settings) => settings.sendShortcut);
  const canOperate = useAtomValue(
    serverEnvironment.openbotSideQuestion.permissionAtom(environmentId),
  );
  const askSideQuestion = useAtomCommand(serverEnvironment.openbotSideQuestion, {
    reportFailure: false,
  });

  const [selectedAgentId, setSelectedAgentId] = useState<string>("");
  const [exchanges, setExchanges] = useState<readonly SideQuestionExchange[]>([]);
  const [draft, setDraft] = useState("");
  const [asking, setAsking] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const effectiveAgentId = bots.some((bot) => bot.id === selectedAgentId)
    ? selectedAgentId
    : defaultAgentId && bots.some((bot) => bot.id === defaultAgentId)
      ? defaultAgentId
      : (bots[0]?.id ?? "");
  const activeBot = bots.find((bot) => bot.id === effectiveAgentId) ?? null;

  const submitQuestion = async (rawQuestion: string) => {
    const question = rawQuestion.trim();
    if (!question || !effectiveAgentId || !canOperate || asking) return;
    const earlier: OpenBotSideQuestionTurn[] = exchanges
      .filter(
        (entry): entry is SideQuestionExchange & { readonly answer: string } =>
          entry.answer !== null,
      )
      .map((entry) => ({
        question: entry.question,
        answer: entry.answer,
      }));
    const pendingId = randomUUID();
    setAsking(true);
    setErrorText(null);
    setDraft("");
    setExchanges((prev) => [...prev, { id: pendingId, question, answer: null, model: null }]);

    const result = await askSideQuestion({
      environmentId,
      input: {
        agentId: effectiveAgentId,
        ...(threadId ? { threadId } : {}),
        ...(channelId ? { channelId } : {}),
        question,
        ...(earlier.length > 0 ? { earlier } : {}),
      },
    });
    setAsking(false);

    if (result._tag === "Success") {
      setExchanges((prev) =>
        prev.map((entry) =>
          entry.id === pendingId
            ? {
                ...entry,
                answer: result.value.answer,
                model: result.value.model,
              }
            : entry,
        ),
      );
      return;
    }

    setExchanges((prev) => prev.filter((entry) => entry.id !== pendingId));
    setDraft(question);
    if (!isAtomCommandInterrupted(result)) {
      const error = squashAtomCommandFailure(result);
      setErrorText(thrownErrorMessage(error, messages) ?? gt`Could not answer the side question.`);
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup side="right" className="flex w-[min(90vw,28rem)] flex-col">
        <SheetHeader>
          <div className="flex items-center justify-between gap-2 pe-6">
            <SheetTitle>
              <span className="inline-flex items-center gap-2">
                <MessageCircleQuestionIcon className="size-4 text-muted-foreground" aria-hidden />
                <T>Side question</T>
              </span>
            </SheetTitle>
            {exchanges.length > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={asking}
                onClick={() => {
                  setExchanges([]);
                  setErrorText(null);
                }}
              >
                <Trash2Icon className="size-3" aria-hidden />
                <T>Clear</T>
              </Button>
            ) : null}
          </div>
          <SheetDescription>
            <T>
              Ask a quick contextual question without adding it to the main conversation history.
            </T>
          </SheetDescription>
        </SheetHeader>

        {bots.length > 1 ? (
          <div className="flex items-center gap-2 border-b px-6 py-2.5">
            <span className="text-xs text-muted-foreground">
              <T>Ask bot</T>
            </span>
            <Select
              value={effectiveAgentId}
              disabled={asking}
              onValueChange={(value) => {
                if (value) {
                  setSelectedAgentId(value);
                  setExchanges([]);
                  setErrorText(null);
                }
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Select bot for side question`}>
                <SelectValue>
                  {(value: string) => bots.find((bot) => bot.id === value)?.name ?? value}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {bots.map((bot) => (
                  <SelectItem key={bot.id} value={bot.id}>
                    {bot.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        ) : null}

        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-6 py-4">
          {exchanges.length === 0 ? (
            <div className="my-auto flex flex-col items-center gap-2 text-center text-xs text-muted-foreground">
              <MessageCircleQuestionIcon className="size-7 opacity-60" aria-hidden />
              <p className="font-medium text-foreground">
                <T>Ephemeral side Q&amp;A</T>
              </p>
              <p>
                {activeBot ? (
                  <T>
                    Ask <Var>{activeBot.name}</Var> something about this conversation. Your side
                    question stays out of the main thread.
                  </T>
                ) : (
                  <T>Select a bot to ask a quick side question.</T>
                )}
              </p>
            </div>
          ) : (
            <div className="space-y-4">
              {exchanges.map((exchange) => (
                <div key={exchange.id} className="space-y-2">
                  <div className="ms-6 rounded-xl bg-primary/10 px-3 py-2 text-xs whitespace-pre-wrap text-foreground">
                    {exchange.question}
                  </div>
                  {exchange.answer === null ? (
                    <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
                      <Spinner className="size-3.5" />
                      <span>
                        <T>Thinking…</T>
                      </span>
                    </div>
                  ) : (
                    <div className="me-4 space-y-1.5 rounded-xl border border-border/70 bg-card px-3 py-2.5 text-xs">
                      <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                        <span className="font-medium text-foreground">
                          {activeBot?.name ?? effectiveAgentId}
                        </span>
                        {exchange.model ? (
                          <Badge size="sm" variant="outline">
                            {exchange.model}
                          </Badge>
                        ) : null}
                      </div>
                      <div className="leading-relaxed whitespace-pre-wrap text-foreground">
                        {exchange.answer}
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="space-y-2 border-t px-6 py-3">
          {errorText ? (
            <div
              role="alert"
              className="flex items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <AlertTriangleIcon className="size-3.5 shrink-0" aria-hidden />
                <span className="truncate">{errorText}</span>
              </span>
              {draft.trim().length > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  disabled={asking}
                  onClick={() => void submitQuestion(draft)}
                >
                  <RefreshCwIcon className="size-3" aria-hidden />
                  <T>Retry</T>
                </Button>
              ) : null}
            </div>
          ) : null}

          <form
            className="flex items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              void submitQuestion(draft);
            }}
          >
            <Textarea
              rows={2}
              value={draft}
              disabled={!canOperate || !effectiveAgentId || asking}
              aria-label={gt`Ask a side question`}
              placeholder={gt`Ask a side question…`}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.keyCode === 229) return;
                if (event.key !== "Enter" || event.shiftKey || event.altKey) return;
                const hasModifier = event.metaKey || event.ctrlKey;
                if (composerRequiresModifier(sendShortcut, draft) !== hasModifier) return;
                event.preventDefault();
                if (!event.repeat) void submitQuestion(draft);
              }}
            />
            <Button
              type="submit"
              size="icon-sm"
              variant="default"
              disabled={!canOperate || !effectiveAgentId || asking || draft.trim().length === 0}
              aria-label={gt`Send side question`}
            >
              <ArrowUpIcon aria-hidden />
            </Button>
          </form>
        </div>
      </SheetPopup>
    </Sheet>
  );
}

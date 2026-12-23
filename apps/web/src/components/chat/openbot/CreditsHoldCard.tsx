import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { CoinsIcon, ShieldOffIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { OpenBotChatCard, type OpenBotCardStatus, useSuggestionDismissed } from "./OpenBotChatCard";

export interface OpenBotCreditsHoldCardData {
  readonly kind: "credits-hold";
  readonly reason: "balance" | "agentsOff";
  readonly cost: number;
  readonly balance?: number | null | undefined;
  readonly own?: number | null | undefined;
  readonly images?: number | undefined;
  readonly videos?: number | undefined;
  readonly canEnable?: boolean | undefined;
  readonly message?: string | undefined;
}

export interface CreditsHoldCardProps {
  readonly cardKey: string;
  readonly data: OpenBotCreditsHoldCardData;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean) | undefined;
}

export function CreditsHoldCard({ cardKey, data, onReply }: CreditsHoldCardProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useSuggestionDismissed(`credits-hold:${cardKey}`);
  const [busy, setBusy] = useState(false);
  const [resolvedText, setResolvedText] = useState<string | null>(null);

  if (dismissed) return null;

  const images = data.images ?? 0;
  const videos = data.videos ?? 0;
  const hasOwnCredits = typeof data.own === "number" && data.own >= data.cost;

  const sendAction = async (replyText: string, statusLabel: string) => {
    if (busy) return;
    if (!onReply) {
      setDismissed(true);
      return;
    }
    setBusy(true);
    const ok = await Promise.resolve(onReply(replyText)).catch(() => false);
    setBusy(false);
    if (ok) setResolvedText(statusLabel);
  };

  const title =
    data.reason === "balance" ? <T>More credits needed</T> : <T>Credits are turned off for bots</T>;

  const summary =
    data.message ??
    (data.reason === "balance"
      ? images > 0 && videos > 0
        ? gt`This media step costs ${{ cost: data.cost }} credits (balance: ${{ balance: data.balance ?? 0 }}).`
        : videos > 0
          ? gt`Generating ${{ count: videos }} video(s) costs ${{ cost: data.cost }} credits (balance: ${{ balance: data.balance ?? 0 }}).`
          : images > 0
            ? gt`Generating ${{ count: images }} image(s) costs ${{ cost: data.cost }} credits (balance: ${{ balance: data.balance ?? 0 }}).`
            : gt`This step costs ${{ cost: data.cost }} credits (balance: ${{ balance: data.balance ?? 0 }}).`
      : data.canEnable
        ? gt`Bot credit spending is currently disabled on this server.`
        : gt`Ask a server admin to enable bot credit spending.`);

  const status: OpenBotCardStatus | undefined = resolvedText
    ? { kind: "done", text: resolvedText }
    : undefined;

  return (
    <OpenBotChatCard
      icon={
        data.reason === "balance" ? (
          <CoinsIcon className="size-4 text-warning" />
        ) : (
          <ShieldOffIcon className="size-4 text-warning" />
        )
      }
      eyebrow={<T>Credits hold</T>}
      title={title}
      subtitle={
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <Badge size="sm" variant="warning">
            <T>
              <Var>{data.cost}</Var> credits
            </T>
          </Badge>
          {typeof data.balance === "number" ? (
            <Badge size="sm" variant="outline">
              <T>
                Balance: <Var>{data.balance}</Var>
              </T>
            </Badge>
          ) : null}
        </div>
      }
      status={status}
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{summary}</p>
      {hasOwnCredits ? (
        <p className="text-xs text-muted-foreground">
          <T>
            Your personal balance has <Var>{data.own}</Var> credits available for this step.
          </T>
        </p>
      ) : null}
      {!resolvedText ? (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => setDismissed(true)}
          >
            <T>Skip</T>
          </Button>
          {data.reason === "balance" && !hasOwnCredits ? (
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={busy}
              onClick={() => void navigate({ to: "/usage", hash: "credits-billing" })}
            >
              <CoinsIcon className="size-3" aria-hidden />
              <T>Buy credits</T>
            </Button>
          ) : null}
          {data.reason === "balance" && hasOwnCredits ? (
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={busy}
              onClick={() =>
                void sendAction(
                  gt`Use my personal credits for this step and continue.`,
                  gt`Continuing with personal credits`,
                )
              }
            >
              <T>Use my credits</T>
            </Button>
          ) : null}
          {data.reason === "agentsOff" && data.canEnable ? (
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={busy}
              onClick={() =>
                void navigate({ to: "/settings/platform", hash: "server-media-approval" })
              }
            >
              <T>Turn on</T>
            </Button>
          ) : null}
        </div>
      ) : null}
    </OpenBotChatCard>
  );
}

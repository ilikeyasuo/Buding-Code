import { T, useGT, Var } from "gt-react";
import { AlertCircleIcon, ExternalLinkIcon, WalletIcon } from "lucide-react";

import { useOwnerWindow } from "../../../lib/ownerWindow";
import { readOpenBotDesktopBridge } from "../../../openbotDesktopBridge";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { OpenBotChatCard, type OpenBotCardStatus } from "./OpenBotChatCard";

export type OpenBotNearPaymentRecordState =
  | "sending"
  | "paid"
  | "rejected"
  | "failed"
  | "uncertain";

export interface OpenBotNearPaymentRecordCardData {
  readonly kind: "near-payment-record";
  readonly state: OpenBotNearPaymentRecordState;
  readonly amount: string;
  readonly symbol: string;
  readonly domain: string;
  readonly reason: string;
  readonly automatic?: boolean | undefined;
  readonly transactionHash?: string | null | undefined;
  readonly detail?: string | null | undefined;
}

export function nearTransactionUrl(hash: string): string {
  return `https://nearblocks.io/txns/${encodeURIComponent(hash)}`;
}

export interface NearPaymentRecordCardProps {
  readonly data: OpenBotNearPaymentRecordCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}

export function NearPaymentRecordCard({ data, onOpenLink }: NearPaymentRecordCardProps) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const formattedAmount = `${data.amount} ${data.symbol}`.trim();
  const txUrl =
    data.state === "paid" && data.transactionHash ? nearTransactionUrl(data.transactionHash) : null;

  const openTransaction = () => {
    if (!txUrl) return;
    if (onOpenLink) {
      onOpenLink(txUrl);
      return;
    }
    const externalLinks = readOpenBotDesktopBridge()?.externalLinks;
    if (externalLinks) {
      void externalLinks.open(txUrl).catch(() => undefined);
      return;
    }
    if (window.desktopBridge?.openExternal) {
      void window.desktopBridge.openExternal(txUrl).catch(() => undefined);
      return;
    }
    ownerWindow.open(txUrl, "_blank", "noopener,noreferrer");
  };

  const title =
    data.state === "paid" ? (
      <T>
        Paid <Var>{formattedAmount}</Var>
      </T>
    ) : data.state === "sending" || data.state === "uncertain" ? (
      <T>
        Paying <Var>{formattedAmount}</Var>
      </T>
    ) : (
      <T>
        Did not pay <Var>{formattedAmount}</Var>
      </T>
    );

  const badgeVariant =
    data.state === "paid"
      ? "success"
      : data.state === "sending"
        ? "info"
        : data.state === "uncertain"
          ? "warning"
          : "secondary";

  const badgeLabel =
    data.state === "paid" ? (
      data.automatic ? (
        <T>Automatic</T>
      ) : (
        <T>Approved</T>
      )
    ) : data.state === "sending" ? (
      <T>Sending</T>
    ) : data.state === "rejected" ? (
      <T>Rejected</T>
    ) : data.state === "failed" ? (
      <T>Payment failed</T>
    ) : (
      <T>Not confirmed</T>
    );

  const status: OpenBotCardStatus | undefined =
    data.state === "sending"
      ? { kind: "busy", text: gt`Sending payment…` }
      : data.state === "failed" && data.detail
        ? { kind: "error", text: data.detail }
        : data.state !== "paid" && data.detail
          ? { kind: "note", text: data.detail }
          : undefined;

  const subtitleText = [data.domain, data.reason].filter(Boolean).join(" · ");

  return (
    <OpenBotChatCard
      icon={<WalletIcon className="size-4" />}
      eyebrow={<T>NEAR payment</T>}
      title={title}
      subtitle={
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <Badge size="sm" variant={badgeVariant}>
            {data.state === "uncertain" ? <AlertCircleIcon className="size-3" aria-hidden /> : null}
            {badgeLabel}
          </Badge>
          {subtitleText ? (
            <span className="truncate text-xs text-muted-foreground">{subtitleText}</span>
          ) : null}
        </div>
      }
      headerActions={
        txUrl ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label={gt`View transaction on NearBlocks`}
            onClick={openTransaction}
          >
            <ExternalLinkIcon className="size-3.5" aria-hidden />
            <T>Transaction</T>
          </Button>
        ) : undefined
      }
      status={status}
    />
  );
}

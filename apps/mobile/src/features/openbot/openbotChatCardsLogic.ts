import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotCreditsHoldCardData,
  OpenBotMcpSignInCardData,
  OpenBotNearPaymentRecordCardData,
} from "@t3tools/shared/openbotChatCards";

export function nearTransactionUrl(hash: string): string {
  return `https://nearblocks.io/txns/${encodeURIComponent(hash)}`;
}

export function safeExternalHttpUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function displayMcpAddress(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return raw;
  }
}

export function resolveMcpSignInTarget(
  environmentId: EnvironmentId,
  card: OpenBotMcpSignInCardData,
): string {
  const direct = safeExternalHttpUrl(card.signInUrl);
  if (direct) return direct;
  return `openbot://sections/${encodeURIComponent(environmentId)}/extensions`;
}

export type CreditsHoldPrimaryAction = "use-own" | "buy-credits" | "turn-on" | "none";

export function resolveCreditsHoldPrimaryAction(
  card: OpenBotCreditsHoldCardData,
): CreditsHoldPrimaryAction {
  const hasOwnCredits = typeof card.own === "number" && card.own >= card.cost;
  if (card.reason === "balance") {
    return hasOwnCredits ? "use-own" : "buy-credits";
  }
  if (card.reason === "agentsOff" && card.canEnable) {
    return "turn-on";
  }
  return "none";
}

export interface NearPaymentRecordPresentation {
  readonly formattedAmount: string;
  readonly transactionUrl: string | null;
  readonly subtitle: string;
  readonly danger: boolean;
}

export function describeNearPaymentRecord(
  card: OpenBotNearPaymentRecordCardData,
): NearPaymentRecordPresentation {
  const formattedAmount = `${card.amount} ${card.symbol}`.trim();
  const transactionUrl =
    card.state === "paid" && card.transactionHash ? nearTransactionUrl(card.transactionHash) : null;
  const subtitle = [card.domain, card.reason].filter(Boolean).join(" · ");
  return {
    formattedAmount,
    transactionUrl,
    subtitle,
    danger: card.state === "failed",
  };
}

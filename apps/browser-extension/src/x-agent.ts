import {
  X_AGENT_LISTING_ID,
  type XReplyPayload,
} from "../../../packages/contracts/src/openbotBrowserExtensionX.ts";
import { t } from "./i18n/index.ts";
import { saveXChat } from "./storage.ts";
import { type XLabels, type XSendResult, type XStatusAnswer } from "./x-messages.ts";
import { xPostMessage } from "./x-post-message.ts";

export function localizedXLabels(): XLabels {
  return {
    armed: t("x.armed"),
    sentTitle: t("x.sentTitle"),
    sentBody: t("x.sentBody"),
    droppedTitle: t("x.droppedTitle"),
    droppedBody: t("x.droppedBody"),
  };
}

export interface XBotSummary {
  readonly id: string;
  readonly name: string;
  readonly title?: string;
  readonly marketplaceSource?: { readonly listingId?: string } | null;
}

export interface XTarget {
  readonly bots: () => readonly XBotSummary[];
  readonly preferredBotId: () => string;
  readonly startTask: (input: {
    readonly agentId: string;
    readonly brief: string;
    readonly clientMessageId: string;
  }) => Promise<{ readonly taskId: string | null }>;
}

export function resolveXAgent(
  bots: readonly XBotSummary[],
  preferredBotId: string,
): XBotSummary | null {
  const trimmedPreferred = preferredBotId.trim();
  if (trimmedPreferred) {
    const preferred = bots.find((bot) => bot.id === trimmedPreferred);
    if (preferred) return preferred;
  }
  const byListing = bots.find((bot) => bot.marketplaceSource?.listingId === X_AGENT_LISTING_ID);
  if (byListing) return byListing;
  return null;
}

export function xServerFailed(error: unknown): XStatusAnswer {
  const detail = error instanceof Error ? error.message.slice(0, 160) : "";
  return {
    ready: false,
    reason: detail ? `server-failed (${detail})` : "server-failed",
    hint: "Open the Buding-Code side panel and check your server connection.",
  };
}

export function xStatus(target: XTarget): XStatusAnswer {
  try {
    const agent = resolveXAgent(target.bots(), target.preferredBotId());
    if (!agent) {
      return {
        ready: false,
        reason: "no-x-agent",
        hint: "Install the OpenBot X Desk agent or choose an X agent in extension settings.",
      };
    }
    return { ready: true, labels: localizedXLabels() };
  } catch (error) {
    return xServerFailed(error);
  }
}

export async function xSend(
  target: XTarget,
  payload: XReplyPayload,
  clientMessageId: string,
): Promise<XSendResult> {
  let sending = false;
  try {
    const agent = resolveXAgent(target.bots(), target.preferredBotId());
    if (!agent) {
      return {
        ok: false,
        error: "No X agent is configured. Pick one in Side Panel Settings.",
        reached: false,
      };
    }
    const brief = xPostMessage(payload);
    sending = true;
    const { taskId } = await target.startTask({
      agentId: agent.id,
      brief,
      clientMessageId,
    });
    await saveXChat(clientMessageId, { agentId: agent.id, taskId });
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error && error.message ? error.message : "Failed to send X post.",
      reached: sending,
    };
  }
}

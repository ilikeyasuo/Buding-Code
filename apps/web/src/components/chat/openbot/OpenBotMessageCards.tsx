import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useState } from "react";

import {
  clearChatVisualBackdrop,
  readChatVisualBackdrop,
  setChatVisualBackdrop,
} from "../../../lib/chatVisualBackdrop";
import { useOwnerWindow } from "../../../lib/ownerWindow";
import { readOpenBotDesktopBridge } from "../../../openbotDesktopBridge";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { openOpenBotWorkspaceModal } from "../../sidebar/OpenBotWorkspaceModalsHost";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "../../ui/sheet";
import { toastManager } from "../../ui/toast";
import { BrowserSecretCard, type BrowserSecretDecisionPayload } from "./BrowserSecretCard";
import { ChatChartView } from "./ChatChartView";
import { ChatVisualReply } from "./ChatVisualReply";
import { ComparisonTable } from "./ComparisonTable";
import { CreditsHoldCard } from "./CreditsHoldCard";
import { DashboardPageChatCard } from "./DashboardPageChatCard";
import { FeedbackSentCard, type WithdrawFeedbackStatus } from "./FeedbackSentCard";
import { GoogleAppsStopChatCard } from "./GoogleAppsStopChatCard";
import { HealthRequestCard } from "./HealthRequestCard";
import { InlineMediaCard } from "./InlineMediaCards";
import {
  InstructionsChangeActions,
  type OpenBotInstructionsChangeCardData,
} from "./InstructionsChangeActions";
import { MarketplaceSuggestionChatCard } from "./MarketplaceSuggestionChatCard";
import { McpSignInChatCard } from "./McpSignInChatCard";
import { MediaApprovalCard } from "./MediaApprovalCard";
import { MeetTranscriptCard } from "./MeetTranscriptCard";
import { NearPaymentRecordCard } from "./NearPaymentRecordCard";
import { RoutineChatCard } from "./RoutineChatCard";
import { RoutineRunCard, type OpenBotRoutineRunEntry } from "./RoutineRunCard";
import { RoutineWebhookChatCard } from "./RoutineWebhookChatCard";
import { ServerInstallChatCard } from "./ServerInstallChatCard";
import { SettingLinkChatCard } from "./SettingLinkChatCard";
import { SkillSuggestionChatCard } from "./SkillSuggestionChatCard";
import { TraceWaterfall } from "./TraceWaterfall";
import type { OpenBotChatCardPayload, OpenBotChatVisualCardData } from "./parseOpenBotChatCards";

export interface OpenBotMessageCardsProps {
  readonly environmentId: EnvironmentId;
  readonly messageId: string;
  readonly cards: ReadonlyArray<OpenBotChatCardPayload>;
  readonly botId?: string | null | undefined;
  readonly agentName?: string | null | undefined;
  readonly channelId?: string | null | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean) | undefined;
  readonly onVisualMessage?: ((text: string) => void) | undefined;
  readonly onVisualContext?: ((text: string) => void) | undefined;
  readonly onVisualQuote?: ((text: string) => void) | undefined;
  readonly onVisualOpenLink?: ((url: string) => void) | undefined;
  readonly onVisualOpenFile?: ((path: string) => void) | undefined;
  readonly onVisualOpenInSidePanel?: ((visual: OpenBotChatVisualCardData) => void) | undefined;
  readonly onVisualUseAsBackdrop?: ((visual: OpenBotChatVisualCardData) => void) | undefined;
  readonly onOpenBrowser?: (() => void) | undefined;
  readonly onBrowserSecretRespond?:
    | ((input: BrowserSecretDecisionPayload) => Promise<void> | void)
    | undefined;
  readonly onHealthDecline?: ((requestId?: string) => Promise<void> | void) | undefined;
  readonly onInstructionsAccept?:
    | ((data: OpenBotInstructionsChangeCardData) => Promise<void> | void)
    | undefined;
  readonly onInstructionsReject?:
    | ((data: OpenBotInstructionsChangeCardData) => Promise<void> | void)
    | undefined;
  readonly onInstructionsUndo?:
    | ((data: OpenBotInstructionsChangeCardData) => Promise<void> | void)
    | undefined;
  readonly onMeetOpen?: ((callId?: string) => void) | undefined;
  readonly onMeetControl?:
    | ((action: "reconnect" | "leave", callId?: string) => Promise<void> | void)
    | undefined;
  readonly onTraceSelectSpan?: ((spanId: string) => void) | undefined;
  readonly onFeedbackWithdraw?:
    | ((input: { messageId?: string; number: number }) => Promise<WithdrawFeedbackStatus>)
    | undefined;
  readonly onRoutineRunOpenThread?: ((run: OpenBotRoutineRunEntry) => void) | undefined;
  readonly onRoutineRunStop?: ((run: OpenBotRoutineRunEntry) => Promise<void> | void) | undefined;
}

export function useOpenBotMessageCardHandlers({
  environmentId,
  botId,
  onReply,
  onInsertQuote,
  onInsertContext,
}: {
  readonly environmentId: EnvironmentId;
  readonly botId?: string | null | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean) | undefined;
  readonly onInsertQuote?: ((text: string) => void) | undefined;
  readonly onInsertContext?: ((text: string) => void) | undefined;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const ownerWindow = useOwnerWindow();
  const [sidePanelVisual, setSidePanelVisual] = useState<OpenBotChatVisualCardData | null>(null);
  const canVault = useAtomValue(serverEnvironment.openbotVaultAction.permissionAtom(environmentId));
  const runVault = useAtomCommand(serverEnvironment.openbotVaultAction, {
    reportFailure: false,
  });
  const canMobileBridge = useAtomValue(
    serverEnvironment.openbotMobileBridgeAction.permissionAtom(environmentId),
  );
  const runMobileBridge = useAtomCommand(serverEnvironment.openbotMobileBridgeAction, {
    reportFailure: false,
  });
  const canSaveInstructions = useAtomValue(
    serverEnvironment.saveOpenBotInstructions.permissionAtom(environmentId),
  );
  const saveInstructions = useAtomCommand(serverEnvironment.saveOpenBotInstructions, {
    reportFailure: false,
  });
  const canMeet = useAtomValue(serverEnvironment.openbotMeetAction.permissionAtom(environmentId));
  const runMeet = useAtomCommand(serverEnvironment.openbotMeetAction, {
    reportFailure: false,
  });

  const onVisualOpenLink = (url: string) => {
    const externalLinks = readOpenBotDesktopBridge()?.externalLinks;
    if (externalLinks) {
      void externalLinks.open(url).catch(() => undefined);
      return;
    }
    if (window.desktopBridge?.openExternal) {
      void window.desktopBridge.openExternal(url).catch(() => undefined);
      return;
    }
    ownerWindow.open(url, "_blank", "noopener,noreferrer");
  };

  const onVisualContext = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (onInsertContext) {
      onInsertContext(trimmed);
      return;
    }
    if (onInsertQuote) {
      onInsertQuote(trimmed);
      return;
    }
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(trimmed).catch(() => undefined);
      toastManager.add({ type: "info", title: gt`Copied context to clipboard` });
    }
  };

  const onVisualQuote = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (onInsertQuote) {
      onInsertQuote(trimmed);
      return;
    }
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(trimmed).catch(() => undefined);
      toastManager.add({ type: "info", title: gt`Copied quote to clipboard` });
    }
  };

  const onVisualOpenFile = (filePath: string) => {
    const trimmed = filePath.trim();
    if (!trimmed) return;
    openOpenBotWorkspaceModal("library", { itemId: trimmed });
  };

  const onVisualUseAsBackdrop = (visual: OpenBotChatVisualCardData) => {
    if (!visual.html && !visual.src) return;
    const previous = readChatVisualBackdrop();
    const saved = setChatVisualBackdrop({
      title: visual.title ?? "",
      ...(visual.html ? { html: visual.html } : {}),
      ...(visual.src ? { src: visual.src } : {}),
      updatedAt: new Date().toISOString(),
    });
    if (!saved) {
      toastManager.add({ type: "error", title: gt`Could not save visual backdrop` });
      return;
    }
    const toastId = toastManager.add({
      type: "success",
      title: gt`Visual set as chat backdrop`,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(toastId);
          if (previous === null) {
            clearChatVisualBackdrop();
          } else {
            setChatVisualBackdrop(previous);
          }
        },
      },
    });
  };

  const onOpenBrowser = () => {
    const focus = readOpenBotDesktopBridge()?.browserWindow?.focus;
    if (focus) {
      void focus().catch(() => undefined);
      return;
    }
    void navigate({ to: "/settings/browser" });
  };

  const onVisualOpenInSidePanel = (visual: OpenBotChatVisualCardData) => {
    setSidePanelVisual(visual);
  };

  const onBrowserSecretRespond = async (input: BrowserSecretDecisionPayload) => {
    if (input.decision === "submit") {
      if (!canVault) {
        throw new Error(gt`Vault credential submission is unavailable on this connection.`);
      }
      const res = await runVault({
        environmentId,
        input: {
          _tag: "respondSecretRequest",
          requestId: input.requestId,
          approved: true,
          ...(input.secret !== undefined ? { manualSecret: input.secret } : {}),
          ...(input.saveToVault ? { saveToVault: true } : {}),
        },
      });
      if (res._tag !== "Success") {
        throw new Error(gt`Failed to submit browser credential.`);
      }
      return;
    }

    if (input.decision === "cancel") {
      if (canVault) {
        const res = await runVault({
          environmentId,
          input: {
            _tag: "respondSecretRequest",
            requestId: input.requestId,
            approved: false,
          },
        });
        if (res._tag === "Success") return;
      }
      if (onReply) {
        const sent = await Promise.resolve(
          onReply(`Cancelled browser credential request ${input.requestId}.`),
        );
        if (sent) return;
      }
      throw new Error(gt`Failed to cancel browser credential request.`);
    }

    if (canVault) {
      await runVault({
        environmentId,
        input: {
          _tag: "dismissSecretRequest",
          requestId: input.requestId,
        },
      });
    }
    void readOpenBotDesktopBridge()
      ?.browserWindow?.focus?.()
      .catch(() => undefined);
    if (onReply) {
      const sent = await Promise.resolve(
        onReply(`Taking over browser sign-in for request ${input.requestId}.`),
      );
      if (sent) return;
    }
    if (!canVault) {
      throw new Error(gt`Failed to request browser takeover.`);
    }
  };

  const onHealthDecline = async (requestId?: string) => {
    if (requestId && canMobileBridge) {
      const res = await runMobileBridge({
        environmentId,
        input: { _tag: "decline", requestId },
      });
      if (res._tag === "Success") return;
      throw new Error(gt`Failed to decline request.`);
    }
    if (onReply) {
      const sent = await Promise.resolve(
        onReply(`Declined health request${requestId ? ` (${requestId})` : ""}.`),
      );
      if (sent) return;
    }
    throw new Error(gt`Failed to decline request.`);
  };

  const onInstructionsAccept = async (data: OpenBotInstructionsChangeCardData) => {
    const targetBotId = data.agentId ?? botId ?? null;
    if (targetBotId && canSaveInstructions) {
      const res = await saveInstructions({
        environmentId,
        input: {
          botId: targetBotId,
          text: data.after,
          expected: data.before,
        },
      });
      if (res._tag === "Success") return;
      throw new Error(gt`Failed to apply instructions edit.`);
    }
    if (onReply) {
      const suffix = data.filePath ? ` to ${data.filePath}` : "";
      const sent = await Promise.resolve(
        onReply(`Approved proposed instructions update${suffix}.`),
      );
      if (sent) return;
    }
    throw new Error(gt`Failed to apply instructions edit.`);
  };

  const onInstructionsReject = async (data: OpenBotInstructionsChangeCardData) => {
    if (onReply) {
      const suffix = data.filePath ? ` to ${data.filePath}` : "";
      const sent = await Promise.resolve(
        onReply(`Rejected proposed instructions update${suffix}.`),
      );
      if (sent) return;
    }
    throw new Error(gt`Failed to reject instructions edit.`);
  };

  const onInstructionsUndo = async (data: OpenBotInstructionsChangeCardData) => {
    const targetBotId = data.agentId ?? botId ?? null;
    if (targetBotId && canSaveInstructions) {
      const res = await saveInstructions({
        environmentId,
        input: {
          botId: targetBotId,
          text: data.before,
          expected: data.after,
        },
      });
      if (res._tag === "Success") return;
      throw new Error(gt`Failed to undo instructions edit.`);
    }
    if (onReply) {
      const suffix = data.filePath ? ` to ${data.filePath}` : "";
      const sent = await Promise.resolve(onReply(`Reverted instructions update${suffix}.`));
      if (sent) return;
    }
    throw new Error(gt`Failed to undo instructions edit.`);
  };

  const onMeetOpen = (callId?: string) => {
    openOpenBotWorkspaceModal("meet", callId ? { itemId: callId } : undefined);
  };

  const onMeetControl = async (action: "reconnect" | "leave", callId?: string) => {
    if (callId && canMeet) {
      if (action === "leave") {
        const res = await runMeet({
          environmentId,
          input: { _tag: "leave", callId },
        });
        if (res._tag === "Success") return;
      } else {
        const callRes = await runMeet({
          environmentId,
          input: { _tag: "getCall", callId },
        });
        if (callRes._tag === "Success" && callRes.value._tag === "call") {
          const call = callRes.value.call;
          const joinRes = await runMeet({
            environmentId,
            input: {
              _tag: "join",
              agentId: call.agentId,
              codeOrUrl: call.url || call.code,
              ...(call.threadId ? { threadId: call.threadId } : {}),
            },
          });
          if (joinRes._tag === "Success") return;
        }
      }
    }
    if (onReply) {
      await Promise.resolve(
        onReply(
          action === "leave"
            ? `Leave Google Meet call${callId ? ` ${callId}` : ""}.`
            : `Reconnect to Google Meet call${callId ? ` ${callId}` : ""}.`,
        ),
      ).catch(() => undefined);
      return;
    }
    openOpenBotWorkspaceModal("meet", callId ? { itemId: callId } : undefined);
  };

  const sidePanel = sidePanelVisual ? (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) setSidePanelVisual(null);
      }}
    >
      <SheetPopup side="right" className="w-full sm:max-w-2xl">
        <SheetHeader>
          <SheetTitle>{sidePanelVisual.title ?? ""}</SheetTitle>
        </SheetHeader>
        <div className="min-h-0 flex-1 overflow-auto p-4">
          <ChatVisualReply
            data={{ ...sidePanelVisual, height: 560 }}
            onMessage={onInsertQuote ?? (onReply ? (text) => void onReply(text) : undefined)}
            onContext={onVisualContext}
            onQuote={onVisualQuote}
            onOpenLink={onVisualOpenLink}
            onOpenFile={onVisualOpenFile}
            onUseAsBackdrop={() => onVisualUseAsBackdrop(sidePanelVisual)}
          />
        </div>
      </SheetPopup>
    </Sheet>
  ) : null;

  return {
    cardProps: {
      onReply,
      onVisualContext,
      onVisualQuote,
      onVisualOpenLink,
      onVisualOpenFile,
      onVisualOpenInSidePanel,
      onVisualUseAsBackdrop,
      onOpenBrowser,
      onBrowserSecretRespond,
      onHealthDecline,
      onInstructionsAccept,
      onInstructionsReject,
      onInstructionsUndo,
      onMeetOpen,
      onMeetControl,
    },
    sidePanel,
  } as const;
}

export function OpenBotMessageCards({
  environmentId,
  messageId,
  cards,
  botId,
  agentName,
  channelId,
  onReply,
  onVisualMessage,
  onVisualContext,
  onVisualQuote,
  onVisualOpenLink,
  onVisualOpenFile,
  onVisualOpenInSidePanel,
  onVisualUseAsBackdrop,
  onOpenBrowser,
  onBrowserSecretRespond,
  onHealthDecline,
  onInstructionsAccept,
  onInstructionsReject,
  onInstructionsUndo,
  onMeetOpen,
  onMeetControl,
  onTraceSelectSpan,
  onFeedbackWithdraw,
  onRoutineRunOpenThread,
  onRoutineRunStop,
}: OpenBotMessageCardsProps) {
  const gt = useGT();
  if (cards.length === 0) return null;

  return (
    <div className="mt-2 flex flex-col gap-2" data-openbot-chat-cards="true">
      {cards.map((card, index) => {
        const key = `${messageId}:${card.kind}:${index}`;
        switch (card.kind) {
          case "skill-suggestion":
            return (
              <SkillSuggestionChatCard
                key={key}
                environmentId={environmentId}
                cardKey={key}
                data={card}
                botId={botId}
                onReply={onReply}
              />
            );
          case "marketplace-suggestion":
            return (
              <MarketplaceSuggestionChatCard
                key={key}
                environmentId={environmentId}
                cardKey={key}
                data={card}
                botId={botId}
              />
            );
          case "routine":
            return (
              <RoutineChatCard
                key={key}
                environmentId={environmentId}
                data={card}
                botId={botId}
                channelId={channelId}
              />
            );
          case "routine-run":
            return (
              <RoutineRunCard
                key={key}
                environmentId={environmentId}
                data={card}
                botId={botId}
                channelId={channelId}
                onOpenThread={onRoutineRunOpenThread}
                onStopRun={onRoutineRunStop}
              />
            );
          case "comparison-table":
            return <ComparisonTable key={key} data={card} />;
          case "feedback-sent": {
            const fillTarget =
              onVisualQuote ?? (onReply ? (text: string) => void onReply(text) : undefined);
            const fixPrompt = gt`Remove my report #${{ number: String(card.number) }} from GitHub, and send it again without this:`;
            const removePrompt = gt`Remove my report #${{ number: String(card.number) }} from GitHub.`;
            return (
              <FeedbackSentCard
                key={key}
                title={card.title}
                number={card.number}
                url={card.url}
                withdrawn={card.withdrawn}
                onOpenLink={onVisualOpenLink}
                onFix={fillTarget ? () => fillTarget(fixPrompt) : undefined}
                onWithdraw={
                  onFeedbackWithdraw
                    ? () =>
                        onFeedbackWithdraw({
                          ...(card.messageId ? { messageId: card.messageId } : {}),
                          number: card.number,
                        })
                    : undefined
                }
                onAskRemove={fillTarget ? () => fillTarget(removePrompt) : undefined}
              />
            );
          }
          case "routine-webhook":
            return (
              <RoutineWebhookChatCard
                key={key}
                environmentId={environmentId}
                data={card}
                botId={botId}
                channelId={channelId}
              />
            );
          case "dashboard-page":
            return <DashboardPageChatCard key={key} environmentId={environmentId} data={card} />;
          case "setting-link":
            return (
              <SettingLinkChatCard
                key={key}
                data={card}
                environmentId={environmentId}
                botId={botId}
                agentName={agentName}
                channelId={channelId}
              />
            );
          case "chat-visual":
            return (
              <ChatVisualReply
                key={key}
                data={card}
                onMessage={
                  onVisualMessage ??
                  onVisualQuote ??
                  (onReply ? (text) => void onReply(text) : undefined)
                }
                onContext={onVisualContext}
                onQuote={onVisualQuote}
                onOpenLink={onVisualOpenLink}
                onOpenFile={onVisualOpenFile}
                onOpenInSidePanel={
                  onVisualOpenInSidePanel ? () => onVisualOpenInSidePanel(card) : undefined
                }
                onUseAsBackdrop={
                  onVisualUseAsBackdrop ? () => onVisualUseAsBackdrop(card) : undefined
                }
              />
            );
          case "chart":
            return <ChatChartView key={key} data={card} />;
          case "media-approval":
            return (
              <MediaApprovalCard
                key={key}
                environmentId={environmentId}
                data={card}
                onReply={onReply}
              />
            );
          case "server-install":
            return <ServerInstallChatCard key={key} data={card} />;
          case "google-apps-stop":
            return (
              <GoogleAppsStopChatCard
                key={key}
                environmentId={environmentId}
                cardKey={key}
                data={card}
                onReply={onReply}
              />
            );
          case "near-payment-record":
            return <NearPaymentRecordCard key={key} data={card} onOpenLink={onVisualOpenLink} />;
          case "mcp-sign-in":
            return (
              <McpSignInChatCard
                key={key}
                environmentId={environmentId}
                data={card}
                onReply={onReply}
              />
            );
          case "credits-hold":
            return <CreditsHoldCard key={key} cardKey={key} data={card} onReply={onReply} />;
          case "browser-secret":
            return (
              <BrowserSecretCard
                key={key}
                data={card}
                onOpenBrowser={onOpenBrowser}
                onRespond={onBrowserSecretRespond}
                onReply={onReply}
              />
            );
          case "health-request":
            return (
              <HealthRequestCard
                key={key}
                data={card}
                onDecline={onHealthDecline ? () => onHealthDecline(card.requestId) : undefined}
                onReply={onReply}
              />
            );
          case "instructions-change":
            return (
              <InstructionsChangeActions
                key={key}
                data={card}
                onAccept={onInstructionsAccept}
                onReject={onInstructionsReject}
                onUndo={onInstructionsUndo}
                onReply={onReply}
              />
            );
          case "meet-transcript":
            return (
              <MeetTranscriptCard
                key={key}
                data={card}
                onOpen={onMeetOpen ? () => onMeetOpen(card.callId) : undefined}
                onControl={
                  onMeetControl ? (action) => onMeetControl(action, card.callId) : undefined
                }
                onReply={onReply}
              />
            );
          case "trace-waterfall":
            return <TraceWaterfall key={key} data={card} onSelectSpan={onTraceSelectSpan} />;
          case "inline-media":
            return <InlineMediaCard key={key} data={card} />;
        }
      })}
    </div>
  );
}

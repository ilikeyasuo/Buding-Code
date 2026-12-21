import type { EnvironmentId } from "@t3tools/contracts";

import { BrowserSecretCard, type BrowserSecretDecisionPayload } from "./BrowserSecretCard";
import { ChatChartView } from "./ChatChartView";
import { ChatVisualReply } from "./ChatVisualReply";
import { DashboardPageChatCard } from "./DashboardPageChatCard";
import { GoogleAppsStopChatCard } from "./GoogleAppsStopChatCard";
import { HealthRequestCard } from "./HealthRequestCard";
import { InlineMediaCard } from "./InlineMediaCards";
import {
  InstructionsChangeActions,
  type OpenBotInstructionsChangeCardData,
} from "./InstructionsChangeActions";
import { MarketplaceSuggestionChatCard } from "./MarketplaceSuggestionChatCard";
import { MediaApprovalCard } from "./MediaApprovalCard";
import { MeetTranscriptCard } from "./MeetTranscriptCard";
import { RoutineChatCard } from "./RoutineChatCard";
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
  readonly onVisualOpenInSidePanel?: ((visual: OpenBotChatVisualCardData) => void) | undefined;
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
  onVisualOpenInSidePanel,
  onBrowserSecretRespond,
  onHealthDecline,
  onInstructionsAccept,
  onInstructionsReject,
  onInstructionsUndo,
  onMeetOpen,
  onMeetControl,
  onTraceSelectSpan,
}: OpenBotMessageCardsProps) {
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
            return <SettingLinkChatCard key={key} data={card} agentName={agentName} />;
          case "chat-visual":
            return (
              <ChatVisualReply
                key={key}
                data={card}
                onMessage={onVisualMessage ?? (onReply ? (text) => void onReply(text) : undefined)}
                onContext={onVisualContext}
                onQuote={onVisualQuote}
                onOpenLink={onVisualOpenLink}
                onOpenInSidePanel={
                  onVisualOpenInSidePanel ? () => onVisualOpenInSidePanel(card) : undefined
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
          case "browser-secret":
            return (
              <BrowserSecretCard
                key={key}
                data={card}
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

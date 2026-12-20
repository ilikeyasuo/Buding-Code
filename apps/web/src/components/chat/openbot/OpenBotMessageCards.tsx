import type { EnvironmentId } from "@t3tools/contracts";

import { ChatVisualReply } from "./ChatVisualReply";
import { DashboardPageChatCard } from "./DashboardPageChatCard";
import { GoogleAppsStopChatCard } from "./GoogleAppsStopChatCard";
import { MarketplaceSuggestionChatCard } from "./MarketplaceSuggestionChatCard";
import { MediaApprovalCard } from "./MediaApprovalCard";
import { RoutineChatCard } from "./RoutineChatCard";
import { RoutineWebhookChatCard } from "./RoutineWebhookChatCard";
import { ServerInstallChatCard } from "./ServerInstallChatCard";
import { SettingLinkChatCard } from "./SettingLinkChatCard";
import { SkillSuggestionChatCard } from "./SkillSuggestionChatCard";
import type { OpenBotChatCardPayload } from "./parseOpenBotChatCards";

export interface OpenBotMessageCardsProps {
  readonly environmentId: EnvironmentId;
  readonly messageId: string;
  readonly cards: ReadonlyArray<OpenBotChatCardPayload>;
  readonly botId?: string | null | undefined;
  readonly agentName?: string | null | undefined;
  readonly channelId?: string | null | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean) | undefined;
}

export function OpenBotMessageCards({
  environmentId,
  messageId,
  cards,
  botId,
  agentName,
  channelId,
  onReply,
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
            return <ChatVisualReply key={key} data={card} />;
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
        }
      })}
    </div>
  );
}

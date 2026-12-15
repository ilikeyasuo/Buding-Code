import { openBotMarketLink } from "@t3tools/shared/openbotLinks";
import { createFileRoute, useLocation } from "@tanstack/react-router";

import { BotsSettingsPanel } from "../components/settings/BotsSettings";

declare module "@tanstack/react-router" {
  interface HistoryState {
    openBotMarketLink?: string;
  }
}

function BotSettingsRoute() {
  const link = useLocation({ select: (location) => location.state.openBotMarketLink });
  return <BotsSettingsPanel preview={openBotMarketLink(link)} />;
}

export const Route = createFileRoute("/_chat/settings/bots")({
  component: BotSettingsRoute,
});

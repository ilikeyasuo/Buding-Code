import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createFileRoute } from "@tanstack/react-router";

import { ChannelPage } from "../components/channels/ChannelPage";

export const Route = createFileRoute("/_chat/channels/$environmentId/$channelId")({
  component: ChannelRoute,
});

function ChannelRoute() {
  const { environmentId, channelId } = Route.useParams();
  return <ChannelPage environmentId={environmentId as EnvironmentId} channelId={channelId} />;
}

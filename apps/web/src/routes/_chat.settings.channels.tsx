import { createFileRoute } from "@tanstack/react-router";
import { ExternalChannelsSettingsPanel } from "../components/settings/ExternalChannelsSettings";

export const Route = createFileRoute("/_chat/settings/channels")({
  component: ExternalChannelsSettingsPanel,
});

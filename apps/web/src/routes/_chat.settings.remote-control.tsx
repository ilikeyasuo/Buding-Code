import { createFileRoute } from "@tanstack/react-router";
import { RemoteControlSettingsPanel } from "../components/settings/RemoteControlSettings";

export const Route = createFileRoute("/_chat/settings/remote-control")({
  component: RemoteControlSettingsPanel,
});

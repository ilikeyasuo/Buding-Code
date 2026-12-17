import { createFileRoute } from "@tanstack/react-router";
import { PlatformSettingsPanel } from "../components/settings/PlatformSettings";

export const Route = createFileRoute("/_chat/settings/platform")({
  component: PlatformSettingsPanel,
});

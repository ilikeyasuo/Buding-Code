import { createFileRoute } from "@tanstack/react-router";
import { SandboxSettingsPage } from "../components/settings/SandboxSettingsPage";

function SettingsSandboxesRoute() {
  return <SandboxSettingsPage />;
}

export const Route = createFileRoute("/_chat/settings/sandboxes")({
  component: SettingsSandboxesRoute,
});

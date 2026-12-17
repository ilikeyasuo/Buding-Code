import { createFileRoute } from "@tanstack/react-router";
import { DeviceManagementSettingsPanel } from "../components/settings/DeviceManagementSettings";

export const Route = createFileRoute("/_chat/settings/device-management")({
  component: DeviceManagementSettingsPanel,
});

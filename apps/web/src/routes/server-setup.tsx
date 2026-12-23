import { createFileRoute } from "@tanstack/react-router";
import { ServerSetupScreen } from "../components/servers/ServerSetupScreen";

export const Route = createFileRoute("/server-setup")({
  component: ServerSetupScreen,
});

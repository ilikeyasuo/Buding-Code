import { createFileRoute } from "@tanstack/react-router";
import { UpdateRequiredScreen } from "../components/servers/UpdateRequiredScreen";

export const Route = createFileRoute("/update-required")({
  component: UpdateRequiredScreen,
});

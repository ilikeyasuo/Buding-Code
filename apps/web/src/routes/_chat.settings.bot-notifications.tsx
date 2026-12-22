import { createFileRoute, redirect } from "@tanstack/react-router";

// Merged into General → Notifications (Advanced). Redirect old links directly to the anchor.
export const Route = createFileRoute("/_chat/settings/bot-notifications")({
  beforeLoad: () => {
    throw redirect({ to: "/settings/general", hash: "bot-notifications", replace: true });
  },
});

import { Outlet, createFileRoute, redirect } from "@tanstack/react-router";

import {
  FirstBotOnboarding,
  useFirstBotOnboardingTarget,
} from "../components/bots/FirstBotOnboarding";
import { ThreadRouteView } from "../components/ThreadRouteView";
import { GlobalVoiceInputIndicator } from "../components/chat/GlobalVoiceInputIndicator";
import { ClientComputerBridge } from "../components/desktop/bots/ClientComputerBridge";
import { ComputerUseOverlayBridge } from "../components/desktop/bots/ComputerUseOverlayBridge";
import { ScreenAskHost } from "../components/desktop/bots/ScreenAskModal";
import { isAppModalPage } from "../components/sidebar/mainAppLocation";
import { SidebarInset } from "../components/ui/sidebar";
import { resolveThreadRouteTarget } from "../threadRoutes";
import { retainThreadFindForRoute } from "../components/chat/threadFindStore";
import { ThreadLinkPrompt } from "../components/promptLinks/ThreadLinkPrompt";
import { T3CodeFirstLaunchImportDialog } from "../components/settings/T3CodeImportCard";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";

function ChatRouteLayout() {
  // Render both routes here so draft promotion keeps the same ChatView mounted.
  const { shownTarget, modalOpen } = useShownThreadRouteTarget();
  const onboardingEnvironmentId = useFirstBotOnboardingTarget(modalOpen);
  return (
    <>
      {shownTarget?.kind === "server" && !modalOpen && onboardingEnvironmentId === null ? (
        <ThreadLinkPrompt threadRef={shownTarget.threadRef} />
      ) : null}
      {onboardingEnvironmentId !== null ? (
        <FirstBotOnboarding environmentId={onboardingEnvironmentId} />
      ) : shownTarget ? (
        <ThreadRouteView target={shownTarget} background={modalOpen} />
      ) : modalOpen ? (
        <SidebarInset className="h-dvh" />
      ) : (
        <Outlet />
      )}
      {modalOpen ? <Outlet /> : null}
      <T3CodeFirstLaunchImportDialog disabled={modalOpen} />
      <GlobalVoiceInputIndicator hidden={modalOpen} />
      <ComputerUseOverlayBridge />
      <ClientComputerBridge />
      <ScreenAskHost />
    </>
  );
}

export const Route = createFileRoute("/_chat")({
  beforeLoad: async ({ context, location }) => {
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }
    return { appModalPage: isAppModalPage(location.pathname) };
  },
  component: ChatRouteLayout,
  // Every match carries the whole location's params, so this layout sees the thread route's too.
  onEnter: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onStay: ({ context, params }) => retainThreadFindForRouteMatch(context.appModalPage, params),
  onLeave: () => retainThreadFindForRoute({ modalPage: false, threadRef: null }),
});

function retainThreadFindForRouteMatch(
  modalPage: boolean,
  params: Partial<Record<"environmentId" | "threadId", string>>,
) {
  const target = resolveThreadRouteTarget(params);
  retainThreadFindForRoute({
    modalPage,
    threadRef: target?.kind === "server" ? target.threadRef : null,
  });
}

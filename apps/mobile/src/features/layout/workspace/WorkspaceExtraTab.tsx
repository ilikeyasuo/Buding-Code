import type { ReactNode } from "react";
import { type NavigationTab } from "./navigation-tab-order";
import { NativeStackScreenOptions } from "../../../native/StackHeader";
import { OpenBotHubRouteScreen } from "../../openbot/OpenBotHubRouteScreen";
import { UsageRouteScreen } from "../../usage/UsageRouteScreen";
import { WorkflowsScreen } from "../../workflows/WorkflowsScreen";

export function WorkspaceExtraTab(props: {
  readonly tab: Extract<NavigationTab, "bots" | "usage" | "workflows">;
  readonly headerTrailing?: ReactNode;
}) {
  if (props.tab === "bots") {
    return <OpenBotHubRouteScreen workspace />;
  }
  return (
    <>
      <NativeStackScreenOptions options={{ headerSearchBarOptions: undefined }} />
      {props.tab === "workflows" ? (
        <WorkflowsScreen />
      ) : (
        <UsageRouteScreen workspace headerTrailing={props.headerTrailing} />
      )}
    </>
  );
}

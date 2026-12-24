import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HomeWidget } from "@t3tools/contracts/homeWidget";
import { msg } from "gt-react-native";
import { Platform } from "react-native";

import * as Dialog from "../components/ui/Dialog";
import type { MessageResolver } from "../i18n/messages";
import { setSelectedHomeWidgetId } from "./homeWidgetsRuntime";

/**
 * Guides the user to place a custom widget on their Home Screen.
 */
export function addHomeWidgetToHomeScreen(
  m: MessageResolver,
  environmentId: EnvironmentId,
  widget: HomeWidget,
): void {
  const title = widget.title;
  void setSelectedHomeWidgetId(`${environmentId}/${widget.id}`);
  Dialog.alert(
    m(msg("Add to Home Screen")),
    Platform.OS === "android"
      ? m(
          msg`Touch and hold an empty spot on your Home Screen, tap Widgets, and add Custom Widget from Bud Code. Then choose “${{ title }}”.`,
        )
      : m(
          msg`Touch and hold an empty spot on your Home Screen, tap Edit, then Add Widget. Search for Bud Code and add Custom Widget. Then touch and hold it, tap Edit Widget, and choose “${{ title }}”.`,
        ),
    [{ text: m(msg("OK")), style: "cancel" }],
  );
}

import { useAtomValue } from "@effect/atom-react";
import type { PreviewStreamControl } from "@t3tools/client-runtime/preview/server-browser-stream";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { Alert, Linking } from "react-native";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { readNativeLocation, setDeviceBridgeAlwaysAllowed } from "../openbot/openbotDeviceBridge";
import { browserPermissionSite } from "./browserOverlayLogic";

export { browserPermissionSite } from "./browserOverlayLogic";

export interface BrowserLocation {
  readonly latitude: number;
  readonly longitude: number;
  readonly accuracyMeters: number | null;
}

export interface BrowserPermissionRequestState {
  readonly tabId: string;
  readonly id: string;
  readonly origin: string;
  readonly permission: "geolocation";
}

export interface BrowserPermissionAnswer {
  readonly tabId: string;
  readonly requestId: string;
  readonly allow: boolean;
  readonly always?: boolean;
  readonly location?: BrowserLocation;
}

export async function answerBrowserLocation(
  send: (answer: BrowserPermissionAnswer) => Promise<void> | void,
  request: BrowserPermissionRequestState,
  allow: boolean,
  always = false,
): Promise<"answered" | "blocked" | "unavailable"> {
  let location: BrowserLocation | null = null;
  if (allow) {
    const reading = await readNativeLocation(true);
    if (reading.status === "blocked") return "blocked";
    if (
      reading.status !== "found" ||
      reading.location.latitude === undefined ||
      reading.location.longitude === undefined
    ) {
      return "unavailable";
    }
    location = {
      latitude: reading.location.latitude,
      longitude: reading.location.longitude,
      accuracyMeters: reading.location.accuracyMeters ?? null,
    };
  }
  await send({
    tabId: request.tabId,
    requestId: request.id,
    allow,
    ...(location ? { location, ...(always ? { always: true } : {}) } : {}),
  });
  return "answered";
}

/**
 * Prompts the user when either:
 * 1. The preview stream carries a `geolocation` dialog (`control.dialog.type === "geolocation"`), or
 * 2. An OpenBot mobile device-bridge location request arrives for the active browser thread.
 */
export function useBrowserLocationRequest({
  environmentId,
  threadId,
  tabId,
  dialog,
  enabled,
  onAnswerStreamDialog,
  notify,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId: string;
  readonly tabId: string | null;
  readonly dialog: PreviewStreamControl["dialog"];
  readonly enabled: boolean;
  readonly onAnswerStreamDialog: (answer: BrowserPermissionAnswer) => Promise<void> | void;
  readonly notify: (message: string) => void;
}): void {
  const m = useMessages();
  const bridgeResult = useAtomValue(
    serverEnvironment.openbotMobileBridge({ environmentId, input: {} }),
  );
  const canOperateBridge = useAtomValue(
    serverEnvironment.openbotMobileBridgeAction.permissionAtom(environmentId),
  );
  const runBridgeAction = useAtomCommand(serverEnvironment.openbotMobileBridgeAction, {
    reportFailure: false,
  });

  const streamRequest: BrowserPermissionRequestState | null =
    enabled && tabId && dialog?.type === "geolocation"
      ? {
          tabId,
          id: dialog.dialogId ?? `${tabId}:geolocation:${dialog.defaultValue || dialog.message}`,
          origin: dialog.defaultValue || dialog.message,
          permission: "geolocation",
        }
      : null;

  const bridgeRequest =
    enabled && canOperateBridge && !streamRequest && AsyncResult.isSuccess(bridgeResult)
      ? (bridgeResult.value.pendingRequests.find(
          (entry) =>
            entry.status === "pending" && entry.kind === "location" && entry.threadId === threadId,
        ) ?? null)
      : null;

  const shown = useRef<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the native geolocation permission Alert when a browser or bot location request arrives
  useEffect(() => {
    const activeId = streamRequest
      ? `stream:${streamRequest.id}`
      : bridgeRequest
        ? `bridge:${bridgeRequest.requestId}`
        : null;
    if (!activeId || shown.current === `${activeId}:${attempt}`) return;
    shown.current = `${activeId}:${attempt}`;

    const askAgain = () => setAttempt((value) => value + 1);
    const openLocationSettings = () => {
      Alert.alert(
        m(msg("Location permission required")),
        m(msg("Enable location access in Settings so the browser can share your location.")),
        [
          { text: m(msg("Cancel")), style: "cancel" },
          { text: m(msg("Open Settings")), onPress: () => void Linking.openSettings() },
        ],
      );
    };

    if (streamRequest) {
      const request = streamRequest;
      const run = (allow: boolean, always = false) => {
        void answerBrowserLocation(onAnswerStreamDialog, request, allow, always)
          .then(async (result) => {
            if (result === "answered") return;
            if (result === "blocked") {
              openLocationSettings();
              await answerBrowserLocation(onAnswerStreamDialog, request, false, false);
              return;
            }
            notify(m(msg("Could not get the location of this device.")));
            askAgain();
          })
          .catch(() => {
            notify(m(msg("Could not answer the location request.")));
            askAgain();
          });
      };

      Alert.alert(
        m(msg`${{ site: browserPermissionSite(request.origin) }} wants to know your location`),
        m(msg("Allow only for sites that you trust.")),
        [
          { text: m(msg("Block")), style: "cancel", onPress: () => run(false) },
          { text: m(msg("Allow always")), onPress: () => run(true, true) },
          { text: m(msg("Allow")), onPress: () => run(true) },
        ],
        { cancelable: false },
      );
      return;
    }

    if (bridgeRequest) {
      const request = bridgeRequest;
      const site = request.reason?.trim() || request.agentName;
      const run = (allow: boolean, always = false) => {
        void (async () => {
          if (!allow) {
            await runBridgeAction({
              environmentId,
              input: {
                _tag: "respond",
                requestId: request.requestId,
                status: "declined",
              },
            });
            return;
          }
          const reading = await readNativeLocation(true);
          if (reading.status === "blocked") {
            openLocationSettings();
            await runBridgeAction({
              environmentId,
              input: {
                _tag: "respond",
                requestId: request.requestId,
                status: "declined",
              },
            });
            return;
          }
          if (reading.status !== "found") {
            notify(m(msg("Could not get the location of this device.")));
            askAgain();
            return;
          }
          if (always) {
            await setDeviceBridgeAlwaysAllowed(environmentId, request.agentId, "location", true);
          }
          await runBridgeAction({
            environmentId,
            input: {
              _tag: "respond",
              requestId: request.requestId,
              status: "shared",
              location: reading.location,
            },
          });
        })().catch(() => {
          notify(m(msg("Could not answer the location request.")));
          askAgain();
        });
      };

      Alert.alert(
        m(msg`${{ site }} wants to know your location`),
        m(msg("Allow only for sites that you trust.")),
        [
          { text: m(msg("Block")), style: "cancel", onPress: () => run(false) },
          { text: m(msg("Allow always")), onPress: () => run(true, true) },
          { text: m(msg("Allow")), onPress: () => run(true) },
        ],
        { cancelable: false },
      );
    }
  }, [
    streamRequest,
    bridgeRequest,
    attempt,
    environmentId,
    onAnswerStreamDialog,
    runBridgeAction,
    notify,
    m,
  ]);
}

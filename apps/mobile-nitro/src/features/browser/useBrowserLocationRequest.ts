import { useAtomValue } from "@effect/atom-react";
import type { PreviewStreamControl } from "@t3tools/client-runtime/preview/server-browser-stream";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useEffect, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { showAlert } from "../../ui/uikit.ts";
import {
  captureNativeLocation,
  setDeviceBridgeAlwaysAllowed,
} from "../openbot/openbotDeviceBridge.ts";
import { browserPermissionSite } from "./browserOverlayLogic.ts";

export { browserPermissionSite } from "./browserOverlayLogic.ts";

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
    const reading = await captureNativeLocation(true);
    if (!reading.ok) {
      return reading.permissionDenied ? "blocked" : "unavailable";
    }
    if (reading.location?.latitude === undefined || reading.location?.longitude === undefined) {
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

  useEffect(() => {
    const activeId = streamRequest
      ? `stream:${streamRequest.id}`
      : bridgeRequest
        ? `bridge:${bridgeRequest.requestId}`
        : null;
    if (!activeId || shown.current === `${activeId}:${attempt}`) return;
    shown.current = `${activeId}:${attempt}`;

    const askAgain = () => setAttempt((value) => value + 1);
    const openLocationSettings = async () => {
      const choice = await showAlert(
        m(msg("Location permission required")),
        m(msg("Enable location access in Settings so the browser can share your location.")),
        [{ title: m(msg("Cancel")), style: "cancel" }, { title: m(msg("Open Settings")) }],
      );
      if (choice === 1) t3Platform().openAppSettings();
    };

    if (streamRequest) {
      const request = streamRequest;
      void (async () => {
        const choice = await showAlert(
          m(msg`${{ site: browserPermissionSite(request.origin) }} wants to know your location`),
          m(msg("Allow only for sites that you trust.")),
          [
            { title: m(msg("Block")), style: "cancel" },
            { title: m(msg("Allow always")) },
            { title: m(msg("Allow")) },
          ],
        );
        const allow = choice === 1 || choice === 2;
        const always = choice === 1;
        const result = await answerBrowserLocation(onAnswerStreamDialog, request, allow, always);
        if (result === "answered") return;
        if (result === "blocked") {
          await openLocationSettings();
          await answerBrowserLocation(onAnswerStreamDialog, request, false, false);
          return;
        }
        notify(m(msg("Could not get the location of this device.")));
        askAgain();
      })().catch(() => {
        notify(m(msg("Could not answer the location request.")));
        askAgain();
      });
      return;
    }

    if (bridgeRequest) {
      const request = bridgeRequest;
      const site = request.reason?.trim() || request.agentName;
      void (async () => {
        const choice = await showAlert(
          m(msg`${{ site }} wants to know your location`),
          m(msg("Allow only for sites that you trust.")),
          [
            { title: m(msg("Block")), style: "cancel" },
            { title: m(msg("Allow always")) },
            { title: m(msg("Allow")) },
          ],
        );
        const allow = choice === 1 || choice === 2;
        const always = choice === 1;
        if (!allow) {
          await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMobileBridgeAction, {
            environmentId,
            input: {
              _tag: "respond",
              requestId: request.requestId,
              status: "declined",
            },
          });
          return;
        }
        const reading = await captureNativeLocation(true);
        if (!reading.ok) {
          if (reading.permissionDenied) {
            await openLocationSettings();
            await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMobileBridgeAction, {
              environmentId,
              input: {
                _tag: "respond",
                requestId: request.requestId,
                status: "declined",
              },
            });
            return;
          }
          notify(m(msg("Could not get the location of this device.")));
          askAgain();
          return;
        }
        if (always) {
          setDeviceBridgeAlwaysAllowed(environmentId, request.agentId, "location", true);
        }
        await runAtomCommand(appAtomRegistry, serverEnvironment.openbotMobileBridgeAction, {
          environmentId,
          input: {
            _tag: "respond",
            requestId: request.requestId,
            status: "shared",
            ...(reading.location ? { location: reading.location } : {}),
          },
        });
      })().catch(() => {
        notify(m(msg("Could not answer the location request.")));
        askAgain();
      });
    }
  }, [streamRequest, bridgeRequest, attempt, environmentId, onAnswerStreamDialog, notify, m]);
}

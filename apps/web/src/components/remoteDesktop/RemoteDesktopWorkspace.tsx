import { useAtomValue } from "@effect/atom-react";
import {
  EMPTY_TERMINAL_BUFFER_STATE,
  terminalOutputText,
} from "@t3tools/client-runtime/state/terminal";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopRemoteDesktopDisplayInfo } from "@t3tools/contracts/ipc";
import type {
  RemoteDesktopAction,
  RemoteDesktopActionResult,
  RemoteDesktopActiveSession,
  RemoteDesktopConnectionKind,
  RemoteDesktopControlEvent,
  RemoteDesktopMouseButton,
  RemoteDesktopSessionMode,
  RemoteDesktopSignalEnvelope,
  RemoteDesktopTransport,
} from "@t3tools/contracts/remoteDesktop";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowLeftIcon,
  ClipboardPasteIcon,
  CopyIcon,
  CornerDownLeftIcon,
  LaptopIcon,
  MonitorIcon,
  PlayIcon,
  RefreshCwIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  TerminalIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";

import { isElectron } from "../../env";
import { cn, isMacPlatform } from "../../lib/utils";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { useIsClientHostEnvironment } from "../../state/clientHostEnvironment";
import { useEnvironment } from "../../state/environments";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { terminalEnvironment } from "../../state/terminal";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";

const DEFAULT_STUN_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

const WEBRTC_FALLBACK_DELAY_MS = 1_200;
const SIGNAL_POLL_INTERVAL_MS = 750;
const FRAME_MIN_INTERVAL_MS = 90;
const FRAME_MAX_INTERVAL_MS = 650;
const MOUSE_MOVE_THROTTLE_MS = 50;

export interface OpenRemoteDesktopOptions {
  readonly sessionId?: string;
  readonly targetLabel?: string;
  readonly targetCode?: string;
  readonly targetDeviceId?: string;
  readonly transport?: RemoteDesktopTransport;
  readonly mode?: RemoteDesktopSessionMode;
  readonly guestSandbox?: boolean;
  readonly p2pEndpoints?: readonly string[];
}

export interface RemoteCliDrawerInfo {
  readonly environmentId: EnvironmentId;
  readonly deviceId: string;
  readonly deviceName: string;
  readonly platform?: string;
  readonly connectionKind: RemoteDesktopConnectionKind;
  readonly transport: RemoteDesktopTransport;
  readonly launchHint: string;
  readonly targetEnvironmentId?: EnvironmentId;
}

interface RemoteDesktopUiState {
  readonly environmentId: EnvironmentId | null;
  readonly visible: boolean;
  readonly sessionId: string | null;
  readonly targetLabel: string | null;
  readonly targetCode: string | null;
  readonly targetDeviceId: string | null;
  readonly transport: RemoteDesktopTransport;
  readonly mode: RemoteDesktopSessionMode;
  readonly guestSandbox: boolean;
  readonly p2pEndpoints: readonly string[];
  readonly cliDrawer: RemoteCliDrawerInfo | null;
}

const useRemoteDesktopUiStore = create<RemoteDesktopUiState>(() => ({
  environmentId: null,
  visible: false,
  sessionId: null,
  targetLabel: null,
  targetCode: null,
  targetDeviceId: null,
  transport: "p2p",
  mode: "webrtc",
  guestSandbox: false,
  p2pEndpoints: [],
  cliDrawer: null,
}));

/** Opens (or resumes) the fullscreen Remote Desktop workspace for an environment or native session. */
export function openRemoteDesktopWorkspace(
  environmentId: EnvironmentId,
  options?: OpenRemoteDesktopOptions,
) {
  useRemoteDesktopUiStore.setState((current) => {
    const switchingEnv = current.environmentId !== environmentId;
    return {
      ...current,
      environmentId,
      visible: true,
      sessionId: options?.sessionId ?? (switchingEnv ? null : current.sessionId),
      targetLabel: options?.targetLabel ?? (switchingEnv ? null : current.targetLabel),
      targetCode: options?.targetCode ?? (switchingEnv ? null : current.targetCode),
      targetDeviceId: options?.targetDeviceId ?? (switchingEnv ? null : current.targetDeviceId),
      transport: options?.transport ?? (switchingEnv ? "p2p" : current.transport),
      mode: options?.mode ?? (switchingEnv ? "webrtc" : current.mode),
      guestSandbox: options?.guestSandbox ?? (switchingEnv ? false : current.guestSandbox),
      p2pEndpoints: options?.p2pEndpoints ?? (switchingEnv ? [] : current.p2pEndpoints),
    };
  });
}

/** Opens the interactive Remote CLI drawer for a target device. */
export function openRemoteCliDrawer(info: RemoteCliDrawerInfo) {
  useRemoteDesktopUiStore.setState((current) => ({
    ...current,
    cliDrawer: info,
  }));
}

function closeRemoteCliDrawer() {
  useRemoteDesktopUiStore.setState((current) => ({
    ...current,
    cliDrawer: null,
  }));
}

function hideRemoteDesktopWorkspace() {
  useRemoteDesktopUiStore.setState((current) => ({ ...current, visible: false }));
}

function clearRemoteDesktopWorkspace() {
  useRemoteDesktopUiStore.setState((current) => ({
    ...current,
    environmentId: null,
    visible: false,
    sessionId: null,
    targetLabel: null,
    targetCode: null,
    targetDeviceId: null,
    transport: "p2p",
    mode: "webrtc",
    guestSandbox: false,
    p2pEndpoints: [],
  }));
}

function stripAnsiEscapeCodes(raw: string): string {
  return raw.replace(
    /\u001b\[[0-9;?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/gu,
    "",
  );
}

function formatConnectionKindLabel(
  kind: RemoteDesktopConnectionKind,
  gt: ReturnType<typeof useGT>,
): string {
  switch (kind) {
    case "local":
      return gt`Local direct`;
    case "tailscale":
      return gt`Tailscale direct`;
    case "p2p":
      return gt`P2P direct`;
    case "relay":
      return gt`Relay`;
  }
}

function mouseButtonFromEvent(button: number): RemoteDesktopMouseButton {
  if (button === 2) return "right";
  if (button === 1) return "middle";
  return "left";
}

function collectKeyModifiers(event: React.KeyboardEvent): string[] {
  const mods: string[] = [];
  if (event.metaKey) mods.push("command");
  if (event.ctrlKey) mods.push("control");
  if (event.altKey) mods.push("alt");
  if (event.shiftKey) mods.push("shift");
  return mods;
}

function mapPointerCoordinates(
  element: HTMLElement,
  clientX: number,
  clientY: number,
  remoteWidth: number,
  remoteHeight: number,
): { readonly x: number; readonly y: number } {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return { x: 0, y: 0 };
  }
  const safeRemoteW = Math.max(1, remoteWidth);
  const safeRemoteH = Math.max(1, remoteHeight);
  const elementRatio = rect.width / rect.height;
  const remoteRatio = safeRemoteW / safeRemoteH;

  let renderWidth = rect.width;
  let renderHeight = rect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (elementRatio > remoteRatio) {
    renderHeight = rect.height;
    renderWidth = rect.height * remoteRatio;
    offsetX = (rect.width - renderWidth) / 2;
  } else {
    renderWidth = rect.width;
    renderHeight = rect.width / remoteRatio;
    offsetY = (rect.height - renderHeight) / 2;
  }

  const normalizedX = Math.max(0, Math.min(1, (clientX - rect.left - offsetX) / renderWidth));
  const normalizedY = Math.max(0, Math.min(1, (clientY - rect.top - offsetY) / renderHeight));
  return {
    x: Math.round(normalizedX * safeRemoteW),
    y: Math.round(normalizedY * safeRemoteH),
  };
}

function extractCommandErrorMessage(
  result: { readonly _tag: "Failure"; readonly cause: unknown },
  fallback: string,
): string {
  const error = squashAtomCommandFailure(result as never);
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }
  return fallback;
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
    return false;
  }
  return navigator.clipboard
    .writeText(text)
    .then(() => true)
    .catch(() => false);
}

/** 1-click header button with a live dot whenever a remote desktop session is active. */
export function RemoteDesktopHeaderButton({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const canManage = useAtomValue(
    serverEnvironment.remoteDesktopAction.permissionAtom(environmentId),
  );
  const live = useAtomValue(serverEnvironment.remoteDesktop({ environmentId, input: {} }));
  const visibleEnvId = useRemoteDesktopUiStore((state) =>
    state.visible ? state.environmentId : null,
  );
  if (!canManage || !AsyncResult.isSuccess(live)) return null;
  const active = live.value.activeSessions.length > 0;
  const expanded = visibleEnvId === environmentId;
  const label = active ? gt`Resume remote desktop` : gt`Open remote desktop`;

  return (
    <SharedTooltipTrigger
      label={label}
      side="bottom"
      render={
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={label}
          aria-expanded={expanded}
          className="relative shrink-0 [-webkit-app-region:no-drag]"
          onClick={() => openRemoteDesktopWorkspace(environmentId)}
        >
          <MonitorIcon className="size-3.5" aria-hidden />
          {active ? (
            <span
              aria-hidden
              className="absolute top-1 right-1 size-1.5 rounded-full bg-success ring-2 ring-background"
            />
          ) : null}
        </Button>
      }
    />
  );
}

/** Mounted once at the app root so Settings or any conversation header can open Remote Desktop or Remote CLI. */
export function RemoteDesktopWorkspaceHost() {
  const environmentId = useRemoteDesktopUiStore((state) => state.environmentId);
  const visible = useRemoteDesktopUiStore((state) => state.visible);
  const cliDrawer = useRemoteDesktopUiStore((state) => state.cliDrawer);

  return (
    <>
      {environmentId && visible ? (
        <RemoteDesktopWorkspaceOverlay key={environmentId} environmentId={environmentId} />
      ) : null}
      {cliDrawer ? (
        <RemoteCliDrawerOverlay
          key={`${cliDrawer.environmentId}:${cliDrawer.deviceId}`}
          info={cliDrawer}
        />
      ) : null}
    </>
  );
}

type StreamPhase = "idle" | "connecting" | "webrtc" | "frame_stream" | "error";

interface CapturedFrameView {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  readonly seq: number;
}

function createRemotePeerConnection(transport: RemoteDesktopTransport): RTCPeerConnection | null {
  if (typeof RTCPeerConnection === "undefined") return null;
  const config: RTCConfiguration =
    transport === "p2p" ? { iceServers: DEFAULT_STUN_SERVERS } : { iceServers: [] };
  return new RTCPeerConnection(config);
}

function RemoteDesktopWorkspaceOverlay({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const messages = useMessages();
  const environments = useOpenBotEnvironments();
  const isLocalHost = useIsClientHostEnvironment(environmentId);
  const currentEnv = environments.find((env) => env.environmentId === environmentId) ?? null;

  const storeSessionId = useRemoteDesktopUiStore((state) => state.sessionId);
  const storeTargetLabel = useRemoteDesktopUiStore((state) => state.targetLabel);
  const storeTargetCode = useRemoteDesktopUiStore((state) => state.targetCode);
  const storeTransport = useRemoteDesktopUiStore((state) => state.transport);
  const storeMode = useRemoteDesktopUiStore((state) => state.mode);
  const storeGuestSandbox = useRemoteDesktopUiStore((state) => state.guestSandbox);

  const live = useAtomValue(serverEnvironment.remoteDesktop({ environmentId, input: {} }));
  const runAction = useAtomCommand(serverEnvironment.remoteDesktopAction, {
    reportFailure: false,
  });

  const snapshot = AsyncResult.isSuccess(live) ? live.value : null;
  const snapshotActiveSession: RemoteDesktopActiveSession | null =
    (storeSessionId
      ? snapshot?.activeSessions.find((session) => session.sessionId === storeSessionId)
      : snapshot?.activeSessions[0]) ?? null;

  const activeSessionId = storeSessionId ?? snapshotActiveSession?.sessionId ?? null;
  const activeTransport: RemoteDesktopTransport =
    snapshotActiveSession?.transport ?? storeTransport;
  const activeGuestSandbox = snapshotActiveSession?.guestSandbox ?? storeGuestSandbox;
  const activeTargetCode = snapshotActiveSession?.targetCode ?? storeTargetCode;

  const matchedDevice =
    snapshot?.devices.find((device) => device.deviceId === snapshotActiveSession?.targetDeviceId) ??
    snapshot?.devices.find((device) => device.isOwnDevice) ??
    null;

  const targetLabel =
    storeTargetLabel ??
    (activeTargetCode
      ? gt`Remote code ${{ code: activeTargetCode }}`
      : (matchedDevice?.name ?? currentEnv?.label ?? gt`Current machine`));

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dataChannelRef = useRef<RTCDataChannel | null>(null);
  const lastMouseMoveMsRef = useRef(0);
  const frameTimestampsRef = useRef<number[]>([]);

  const [connecting, setConnecting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [sessionState, setSessionState] = useState<{
    readonly sessionId: string | null;
    readonly phase: StreamPhase;
    readonly frameView: CapturedFrameView | null;
    readonly fps: number;
    readonly errorText: string | null;
    readonly dataChannelOpen: boolean;
  }>({
    sessionId: activeSessionId,
    phase: activeSessionId ? "connecting" : "idle",
    frameView: null,
    fps: 0,
    errorText: null,
    dataChannelOpen: false,
  });
  const [pasteBarOpen, setPasteBarOpen] = useState(false);
  const [pasteDraft, setPasteDraft] = useState("");
  const [sendingPaste, setSendingPaste] = useState(false);
  const [localDisplays, setLocalDisplays] = useState<readonly DesktopRemoteDesktopDisplayInfo[]>(
    [],
  );
  const [selectedDisplayId, setSelectedDisplayId] = useState<string>("");

  const capturer =
    typeof window !== "undefined" ? window.desktopBridge?.remoteDesktopCapturer : undefined;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Load connected desktop displays from Electron's remoteDesktopCapturer bridge and refresh when monitors change.
  useEffect(() => {
    if (!capturer) return;
    let active = true;
    const refreshDisplays = () => {
      void capturer
        .listDisplays()
        .then((inventory) => {
          if (!active) return;
          setLocalDisplays(inventory.displays);
          setSelectedDisplayId((current) => {
            if (current && inventory.displays.some((d) => d.displayId === current)) return current;
            const primary = inventory.displays.find((d) => d.isPrimary) ?? inventory.displays[0];
            return primary?.displayId ?? "";
          });
        })
        .catch(() => undefined);
    };
    refreshDisplays();
    const unsub = capturer.onDisplaysChanged?.(refreshDisplays);
    return () => {
      active = false;
      unsub?.();
    };
  }, [capturer]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sync active remote desktop sessions to Electron's tray menu via remoteDesktopCapturer.
  useEffect(() => {
    if (!capturer?.setActiveSessions) return;
    const names = (snapshot?.activeSessions ?? []).map(
      (session) => session.targetCode ?? session.targetDeviceId ?? session.sessionId,
    );
    void capturer.setActiveSessions(names).catch(() => undefined);
  }, [capturer, snapshot?.activeSessions]);

  const handleSelectDisplay = async (nextDisplayId: string) => {
    setSelectedDisplayId(nextDisplayId);
    if (!capturer) return;
    const frame = await capturer.captureDisplayJpeg(nextDisplayId, 1600, 75).catch(() => null);
    if (frame && activeSessionId) {
      setSessionState((prev) => ({
        ...prev,
        sessionId: activeSessionId,
        phase: prev.phase === "webrtc" ? "webrtc" : "frame_stream",
        frameView: {
          src: `data:${frame.mimeType};base64,${frame.dataBase64}`,
          width: frame.width,
          height: frame.height,
          seq: (prev.frameView?.seq ?? 0) + 1,
        },
        errorText: null,
      }));
    }
  };

  const isCurrentSessionState = sessionState.sessionId === activeSessionId;
  const streamPhase: StreamPhase = !activeSessionId
    ? "idle"
    : isCurrentSessionState
      ? sessionState.phase
      : "connecting";
  const frameView = isCurrentSessionState ? sessionState.frameView : null;
  const fps = isCurrentSessionState ? sessionState.fps : 0;
  const errorText = isCurrentSessionState ? sessionState.errorText : null;
  const dataChannelOpen = isCurrentSessionState ? sessionState.dataChannelOpen : false;

  const updateSessionState = (
    forSessionId: string | null,
    patch: Partial<{
      readonly phase: StreamPhase;
      readonly frameView: CapturedFrameView | null;
      readonly fps: number;
      readonly errorText: string | null;
      readonly dataChannelOpen: boolean;
    }>,
  ) => {
    setSessionState((prev) => {
      const base =
        prev.sessionId === forSessionId
          ? prev
          : {
              sessionId: forSessionId,
              phase: forSessionId ? ("connecting" as const) : ("idle" as const),
              frameView: null,
              fps: 0,
              errorText: null,
              dataChannelOpen: false,
            };
      return { ...base, ...patch };
    });
  };

  const remoteDimensions = {
    width: frameView?.width ?? snapshotActiveSession?.width ?? 1280,
    height: frameView?.height ?? snapshotActiveSession?.height ?? 720,
  };

  const runSessionAction = useEffectEvent((input: RemoteDesktopAction) =>
    runAction({ environmentId, input }),
  );

  const patchSessionFromEffect = useEffectEvent(updateSessionState);

  const captureFrameErrorFallback = useEffectEvent(
    () => gt`Could not capture remote screen frame.`,
  );

  const dispatchRemoteAction = useEffectEvent(
    async (input: RemoteDesktopAction): Promise<RemoteDesktopActionResult | null> => {
      const res = await runAction({ environmentId, input });
      if (res._tag === "Success") return res.value;
      if (!isAtomCommandInterrupted(res)) {
        const message = extractCommandErrorMessage(res, gt`Remote desktop request failed.`);
        updateSessionState(activeSessionId, { errorText: message });
      }
      return null;
    },
  );

  const sendControlEvent = (event: RemoteDesktopControlEvent) => {
    if (!activeSessionId) return;
    const channel = dataChannelRef.current;
    if (channel && channel.readyState === "open") {
      channel.send(JSON.stringify({ _tag: "control", event }));
      return;
    }
    void runAction({
      environmentId,
      input: {
        _tag: "sendSignal",
        sessionId: activeSessionId,
        sender: "viewer",
        signal: { _tag: "control", event },
      },
    });
  };

  const recordFrameTick = useEffectEvent((sessionId: string) => {
    const now = performance.now();
    const next = frameTimestampsRef.current.filter((stamp) => now - stamp <= 1_000);
    next.push(now);
    frameTimestampsRef.current = next;
    updateSessionState(sessionId, { fps: next.length });
  });

  const requestSingleFrame = async () => {
    if (!activeSessionId) return;
    const result = await dispatchRemoteAction({
      _tag: "captureFrame",
      sessionId: activeSessionId,
      maxWidth: 1280,
      quality: 75,
    });
    if (result && result._tag === "frame") {
      updateSessionState(activeSessionId, {
        frameView: {
          src: `data:${result.frame.mimeType};base64,${result.frame.dataBase64}`,
          width: result.frame.width,
          height: result.frame.height,
          seq: result.frame.seq,
        },
        phase: "frame_stream",
        errorText: null,
      });
      recordFrameTick(activeSessionId);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Coordinate RTCPeerConnection signaling, DataChannel setup, and adaptive JPEG frame fallback for the active session.
  useEffect(() => {
    if (!activeSessionId) {
      return;
    }

    let cancelled = false;
    let webrtcTrackActive = false;
    let signalSeq = 0;
    let pollTimer: number | null = null;
    let frameTimer: number | null = null;
    let fallbackTimer: number | null = null;
    let frameLoopStarted = false;

    frameTimestampsRef.current = [];

    const pc = createRemotePeerConnection(activeTransport);

    const startFrameFallbackLoop = () => {
      if (cancelled || frameLoopStarted || webrtcTrackActive) return;
      frameLoopStarted = true;

      const tick = async () => {
        if (cancelled || webrtcTrackActive) return;
        const startedAt = performance.now();
        const res = await runSessionAction({
          _tag: "captureFrame",
          sessionId: activeSessionId,
          maxWidth: 1280,
          quality: 75,
        });
        if (cancelled || webrtcTrackActive) return;
        const elapsedMs = performance.now() - startedAt;

        if (res._tag === "Success" && res.value._tag === "frame") {
          patchSessionFromEffect(activeSessionId, {
            frameView: {
              src: `data:${res.value.frame.mimeType};base64,${res.value.frame.dataBase64}`,
              width: res.value.frame.width,
              height: res.value.frame.height,
              seq: res.value.frame.seq,
            },
            phase: "frame_stream",
            errorText: null,
          });
          recordFrameTick(activeSessionId);
        } else if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
          patchSessionFromEffect(activeSessionId, {
            errorText: extractCommandErrorMessage(res, captureFrameErrorFallback()),
            phase: "error",
          });
          return;
        }

        const adaptiveDelay = Math.max(
          FRAME_MIN_INTERVAL_MS,
          Math.min(FRAME_MAX_INTERVAL_MS, Math.round(elapsedMs * 0.65)),
        );
        frameTimer = window.setTimeout(() => {
          void tick();
        }, adaptiveDelay);
      };

      void tick();
    };

    const applyIncomingSignal = async (envelope: RemoteDesktopSignalEnvelope) => {
      if (cancelled || envelope.sender === "viewer") return;
      const { signal } = envelope;
      if (signal._tag === "answer" && pc && pc.signalingState === "have-local-offer") {
        await pc.setRemoteDescription({ type: "answer", sdp: signal.sdp }).catch(() => undefined);
      } else if (signal._tag === "ice" && pc && signal.candidate.length > 0) {
        await pc
          .addIceCandidate({
            candidate: signal.candidate,
            sdpMid: signal.sdpMid ?? null,
            sdpMLineIndex: signal.sdpMLineIndex ?? null,
          })
          .catch(() => undefined);
      } else if (signal._tag === "frame" && !webrtcTrackActive) {
        patchSessionFromEffect(activeSessionId, {
          frameView: {
            src: `data:${signal.mimeType};base64,${signal.dataBase64}`,
            width: signal.width,
            height: signal.height,
            seq: signal.seq,
          },
          phase: "frame_stream",
          errorText: null,
        });
        recordFrameTick(activeSessionId);
      }
    };

    const scheduleSignalPoll = () => {
      if (cancelled) return;
      pollTimer = window.setTimeout(async () => {
        if (cancelled) return;
        const res = await runSessionAction({
          _tag: "pollSignals",
          sessionId: activeSessionId,
          sinceSeq: signalSeq,
        });
        if (cancelled) return;
        if (res._tag === "Success" && res.value._tag === "signals") {
          for (const envelope of res.value.signals) {
            if (envelope.seq > signalSeq) {
              signalSeq = envelope.seq;
            }
            await applyIncomingSignal(envelope);
          }
        }
        scheduleSignalPoll();
      }, SIGNAL_POLL_INTERVAL_MS);
    };

    if (pc && storeMode !== "frame_stream") {
      const channel = pc.createDataChannel("control", { ordered: true });
      dataChannelRef.current = channel;
      channel.onopen = () => {
        if (!cancelled) patchSessionFromEffect(activeSessionId, { dataChannelOpen: true });
      };
      channel.onclose = () => {
        if (!cancelled) patchSessionFromEffect(activeSessionId, { dataChannelOpen: false });
      };

      pc.ontrack = (event) => {
        if (cancelled) return;
        const stream = event.streams[0];
        if (!stream) return;
        webrtcTrackActive = true;
        if (frameTimer !== null) {
          window.clearTimeout(frameTimer);
          frameTimer = null;
        }
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
        }
        patchSessionFromEffect(activeSessionId, { phase: "webrtc", errorText: null });
      };

      pc.onicecandidate = (event) => {
        if (cancelled || !event.candidate) return;
        void runSessionAction({
          _tag: "sendSignal",
          sessionId: activeSessionId,
          sender: "viewer",
          signal: {
            _tag: "ice",
            candidate: event.candidate.candidate,
            sdpMid: event.candidate.sdpMid,
            sdpMLineIndex: event.candidate.sdpMLineIndex,
          },
        });
      };

      pc.onconnectionstatechange = () => {
        if (cancelled) return;
        if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
          if (!webrtcTrackActive) {
            startFrameFallbackLoop();
          }
        }
      };

      void (async () => {
        pc.addTransceiver("video", { direction: "recvonly" });
        const offer = await pc.createOffer().catch(() => null);
        if (!offer || !offer.sdp || cancelled) {
          startFrameFallbackLoop();
          return;
        }
        await pc.setLocalDescription(offer).catch(() => undefined);
        await runSessionAction({
          _tag: "sendSignal",
          sessionId: activeSessionId,
          sender: "viewer",
          signal: {
            _tag: "offer",
            sdp: offer.sdp,
          },
        });
      })();

      scheduleSignalPoll();
      fallbackTimer = window.setTimeout(startFrameFallbackLoop, WEBRTC_FALLBACK_DELAY_MS);
    } else {
      startFrameFallbackLoop();
    }

    return () => {
      cancelled = true;
      if (pollTimer !== null) window.clearTimeout(pollTimer);
      if (frameTimer !== null) window.clearTimeout(frameTimer);
      if (fallbackTimer !== null) window.clearTimeout(fallbackTimer);
      if (dataChannelRef.current) {
        dataChannelRef.current.close();
        dataChannelRef.current = null;
      }
      if (pc) {
        pc.close();
      }
    };
  }, [activeSessionId, activeTransport, storeMode]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close overlay on Escape when focus is outside the active remote desktop viewport.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (viewportRef.current && document.activeElement === viewportRef.current) return;
      hideRemoteDesktopWorkspace();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleConnectLocalDevice = async () => {
    const targetDevice =
      snapshot?.devices.find((device) => device.isOwnDevice) ?? snapshot?.devices[0];
    if (!targetDevice) return;
    setConnecting(true);
    updateSessionState(activeSessionId, { errorText: null });
    const res = await runAction({
      environmentId,
      input: {
        _tag: "connectToDevice",
        deviceId: targetDevice.deviceId,
        transportPreference: targetDevice.transportPreference,
      },
    });
    setConnecting(false);
    if (res._tag === "Success" && res.value._tag === "session") {
      openRemoteDesktopWorkspace(environmentId, {
        sessionId: res.value.session.sessionId,
        targetLabel: targetDevice.name,
        targetDeviceId: targetDevice.deviceId,
        transport: res.value.session.transport,
        mode: res.value.session.mode,
        guestSandbox: res.value.session.guestSandbox,
        p2pEndpoints: res.value.p2pEndpoints,
      });
    } else if (res._tag === "Failure" && !isAtomCommandInterrupted(res)) {
      updateSessionState(activeSessionId, {
        errorText: extractCommandErrorMessage(res, gt`Could not start remote desktop session.`),
        phase: "error",
      });
    }
  };

  const handleDisconnect = async () => {
    setDisconnecting(true);
    if (activeSessionId) {
      await runAction({
        environmentId,
        input: { _tag: "disconnectSession", sessionId: activeSessionId },
      });
    }
    setDisconnecting(false);
    clearRemoteDesktopWorkspace();
  };

  const handleClipboardPasteClick = async () => {
    if (!activeSessionId) return;
    if (typeof navigator !== "undefined" && navigator.clipboard?.readText) {
      const clipboardText = await navigator.clipboard.readText().catch(() => null);
      if (clipboardText !== null && clipboardText.length > 0) {
        sendControlEvent({ _tag: "ClipboardPaste", text: clipboardText });
        toastManager.add({
          type: "success",
          title: gt`Clipboard pasted to remote desktop`,
        });
        return;
      }
    }
    setPasteBarOpen((open) => !open);
  };

  const handleSubmitPasteDraft = async () => {
    const text = pasteDraft;
    if (!text || !activeSessionId) return;
    setSendingPaste(true);
    sendControlEvent({ _tag: "ClipboardPaste", text });
    setSendingPaste(false);
    setPasteDraft("");
    setPasteBarOpen(false);
    toastManager.add({
      type: "success",
      title: gt`Clipboard text sent`,
    });
  };

  const handleViewportMouseMove = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!activeSessionId || !viewportRef.current) return;
    const now = performance.now();
    if (now - lastMouseMoveMsRef.current < MOUSE_MOVE_THROTTLE_MS) return;
    lastMouseMoveMsRef.current = now;
    const coords = mapPointerCoordinates(
      viewportRef.current,
      event.clientX,
      event.clientY,
      remoteDimensions.width,
      remoteDimensions.height,
    );
    sendControlEvent({ _tag: "MouseMove", x: coords.x, y: coords.y });
  };

  const handleViewportMouseDown = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!activeSessionId || !viewportRef.current) return;
    viewportRef.current.focus();
    const coords = mapPointerCoordinates(
      viewportRef.current,
      event.clientX,
      event.clientY,
      remoteDimensions.width,
      remoteDimensions.height,
    );
    sendControlEvent({
      _tag: "MouseClick",
      x: coords.x,
      y: coords.y,
      button: mouseButtonFromEvent(event.button),
      clicks: event.detail >= 2 ? 2 : 1,
    });
  };

  const handleViewportWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    if (!activeSessionId || !viewportRef.current) return;
    const coords = mapPointerCoordinates(
      viewportRef.current,
      event.clientX,
      event.clientY,
      remoteDimensions.width,
      remoteDimensions.height,
    );
    sendControlEvent({
      _tag: "MouseWheel",
      x: coords.x,
      y: coords.y,
      deltaX: Math.round(event.deltaX),
      deltaY: Math.round(event.deltaY),
    });
  };

  const handleViewportKeyEvent = (
    event: React.KeyboardEvent<HTMLDivElement>,
    action: "down" | "up",
  ) => {
    if (!activeSessionId) return;
    event.preventDefault();
    event.stopPropagation();
    const modifiers = collectKeyModifiers(event);
    const printableText =
      action === "down" &&
      event.key.length === 1 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey
        ? event.key
        : undefined;
    sendControlEvent({
      _tag: "KeyEvent",
      key: event.key,
      action,
      ...(modifiers.length > 0 ? { modifiers } : {}),
      ...(printableText !== undefined ? { text: printableText } : {}),
    });
  };

  const queryError = AsyncResult.isFailure(live)
    ? formatEnvironmentQueryError(live.cause, messages)
    : null;
  const effectiveError = errorText ?? queryError;
  const isScreenRecordingPermissionError = Boolean(
    effectiveError &&
    /Screen Recording|screen capture unavailable|permission denied/iu.test(effectiveError),
  );
  const showingLiveStream =
    Boolean(activeSessionId) && (streamPhase === "webrtc" || streamPhase === "frame_stream");

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={gt`Remote Desktop`}
      className="fixed inset-0 z-50 flex flex-col bg-background text-foreground"
    >
      <header
        className={cn(
          "flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border px-3 [-webkit-app-region:drag]",
          isElectron && isMacPlatform(navigator.platform) && "pl-20",
          isElectron && "wco:pr-(--workspace-native-controls-inset)",
        )}
      >
        <div className="flex min-w-0 items-center gap-2 [-webkit-app-region:no-drag]">
          <Button type="button" size="sm" variant="ghost" onClick={hideRemoteDesktopWorkspace}>
            <ArrowLeftIcon className="size-3.5" aria-hidden />
            <T>Back</T>
          </Button>
          {environments.length > 1 && !activeSessionId ? (
            <Select
              value={environmentId}
              onValueChange={(value) => {
                if (value) openRemoteDesktopWorkspace(value as EnvironmentId);
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Target machine`}>
                <SelectValue>
                  {(value: string) =>
                    environments.find((item) => item.environmentId === value)?.label ?? targetLabel
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {environments.map((env) => (
                  <SelectItem key={env.environmentId} value={env.environmentId}>
                    {env.label}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : (
            <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <LaptopIcon className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate font-medium text-foreground">{targetLabel}</span>
            </div>
          )}

          {activeSessionId ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Badge variant={activeTransport === "p2p" ? "info" : "warning"} size="sm">
                {activeTransport === "p2p" ? "P2P" : <T>Relay</T>}
              </Badge>
              <Badge variant="outline" size="sm">
                {streamPhase === "webrtc" ? "WebRTC" : <T>Frame stream</T>}
              </Badge>
              {showingLiveStream ? (
                <Badge variant="secondary" size="sm">
                  <T>
                    <Var>{fps}</Var> FPS
                  </T>
                </Badge>
              ) : null}
              {dataChannelOpen ? (
                <Badge variant="success" size="sm">
                  <T>Input direct</T>
                </Badge>
              ) : null}
              {activeGuestSandbox ? (
                <Badge variant="warning" size="sm">
                  <ShieldCheckIcon className="size-3" aria-hidden />
                  <T>Guest sandbox</T>
                </Badge>
              ) : null}
            </div>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1.5 [-webkit-app-region:no-drag]">
          {localDisplays.length > 1 ? (
            <Select
              value={selectedDisplayId}
              onValueChange={(value) => {
                if (typeof value === "string" && value.length > 0) {
                  void handleSelectDisplay(value);
                }
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Active display`}>
                <SelectValue>
                  {(value: string) => {
                    const matched = localDisplays.find((d) => d.displayId === value);
                    if (!matched) return gt`Select display`;
                    return matched.isPrimary
                      ? `${matched.name} (${matched.width}×${matched.height})`
                      : `${matched.name} (${matched.width}×${matched.height})`;
                  }}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {localDisplays.map((display) => (
                  <SelectItem key={display.displayId} value={display.displayId}>
                    {display.name} · {display.width}×{display.height}
                    {display.isPrimary ? ` (${gt`Primary`})` : ""}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}
          {activeSessionId ? (
            <>
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => void handleClipboardPasteClick()}
              >
                <ClipboardPasteIcon className="size-3.5" aria-hidden />
                <T>Paste clipboard</T>
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Refresh frame`}
                onClick={() => void requestSingleFrame()}
              >
                <RefreshCwIcon className="size-3.5" aria-hidden />
              </Button>
              <Button
                type="button"
                size="sm"
                variant="destructive-outline"
                disabled={disconnecting}
                onClick={() => void handleDisconnect()}
              >
                {disconnecting ? <T>Disconnecting…</T> : <T>Disconnect</T>}
              </Button>
            </>
          ) : null}
        </div>
      </header>

      {pasteBarOpen && activeSessionId ? (
        <div className="flex items-center gap-2 border-b border-border bg-muted/40 px-4 py-2">
          <div className="min-w-0 flex-1">
            <Input
              size="compact"
              value={pasteDraft}
              placeholder={gt`Paste or type text to send to remote clipboard…`}
              aria-label={gt`Remote clipboard text`}
              onChange={(event) => setPasteDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  void handleSubmitPasteDraft();
                }
              }}
            />
          </div>
          <Button
            type="button"
            size="xs"
            disabled={sendingPaste || pasteDraft.length === 0}
            onClick={() => void handleSubmitPasteDraft()}
          >
            <T>Send paste</T>
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Close paste bar`}
            onClick={() => setPasteBarOpen(false)}
          >
            <XIcon className="size-3.5" aria-hidden />
          </Button>
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 items-center justify-center bg-black/95 p-2">
        {activeSessionId ? (
          <div
            ref={viewportRef}
            tabIndex={0}
            role="application"
            aria-label={gt`Interactive remote desktop viewport`}
            className="relative flex size-full items-center justify-center overflow-hidden rounded-md outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            onMouseMove={handleViewportMouseMove}
            onMouseDown={handleViewportMouseDown}
            onWheel={handleViewportWheel}
            onContextMenu={(event) => event.preventDefault()}
            onKeyDown={(event) => handleViewportKeyEvent(event, "down")}
            onKeyUp={(event) => handleViewportKeyEvent(event, "up")}
          >
            <video
              ref={videoRef}
              autoPlay
              playsInline
              muted
              className={cn(
                "max-h-full max-w-full object-contain select-none",
                streamPhase !== "webrtc" && "hidden",
              )}
            />
            {streamPhase !== "webrtc" && frameView ? (
              <img
                src={frameView.src}
                alt={gt`Remote desktop screen`}
                draggable={false}
                className="max-h-full max-w-full object-contain select-none"
              />
            ) : null}
          </div>
        ) : null}

        {!activeSessionId && !snapshot && !queryError ? (
          <div className="flex flex-col items-center gap-2 text-center text-sm text-muted-foreground">
            <MonitorIcon className="size-8" aria-hidden />
            <p>
              <T>Loading remote desktop…</T>
            </p>
          </div>
        ) : effectiveError ? (
          <div
            role="alert"
            className="absolute max-w-md space-y-4 rounded-xl border border-border bg-background p-6 shadow-lg"
          >
            <div className="flex items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-destructive/10 text-destructive">
                <ShieldAlertIcon className="size-5" aria-hidden />
              </div>
              <div className="min-w-0 space-y-1">
                <h2 className="text-sm font-semibold">
                  {isScreenRecordingPermissionError ? (
                    <T>Screen Recording permission required</T>
                  ) : (
                    <T>Could not stream remote desktop</T>
                  )}
                </h2>
                <p className="text-xs text-muted-foreground">{effectiveError}</p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              {activeSessionId ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={disconnecting}
                  onClick={() => void handleDisconnect()}
                >
                  <T>Disconnect</T>
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                onClick={() =>
                  activeSessionId ? void requestSingleFrame() : void handleConnectLocalDevice()
                }
              >
                <RefreshCwIcon className="size-3.5" aria-hidden />
                <T>Retry</T>
              </Button>
            </div>
          </div>
        ) : !activeSessionId ? (
          <div className="max-w-md space-y-4 rounded-xl border border-border bg-background p-6 shadow-lg">
            <div className="flex items-start gap-3">
              <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-foreground">
                <MonitorIcon className="size-5" aria-hidden />
              </div>
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <h2 className="text-sm font-semibold">{targetLabel}</h2>
                  <Badge variant="outline" size="sm">
                    {isLocalHost ? <T>This device</T> : <T>Remote machine</T>}
                  </Badge>
                </div>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Connect directly over native WebRTC P2P with automatic relay and adaptive frame
                    streaming fallback.
                  </T>
                </p>
              </div>
            </div>
            <div className="flex items-center justify-end gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={hideRemoteDesktopWorkspace}>
                <T>Cancel</T>
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={connecting}
                onClick={() => void handleConnectLocalDevice()}
              >
                <PlayIcon className="size-3.5" aria-hidden />
                {connecting ? <T>Connecting…</T> : <T>Connect to desktop</T>}
              </Button>
            </div>
          </div>
        ) : streamPhase === "connecting" ? (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-background/85 text-sm">
            <MonitorIcon className="size-7 text-muted-foreground" aria-hidden />
            <p className="font-medium">
              <T>
                Negotiating remote desktop stream with <Var>{targetLabel}</Var>…
              </T>
            </p>
            <p className="text-xs text-muted-foreground">
              {activeTransport === "p2p" ? (
                <T>Trying P2P direct WebRTC first, with automatic frame stream fallback.</T>
              ) : (
                <T>Connecting via relay transport…</T>
              )}
            </p>
          </div>
        ) : null}
      </div>
    </div>,
    document.body,
  );
}

const REMOTE_CLI_TERMINAL_ID = "remote-cli-1";

function LiveRemoteCliSession({
  environmentId,
  cwd,
  deviceId,
  deviceName,
}: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly deviceId: string;
  readonly deviceName: string;
}) {
  const gt = useGT();
  const threadId = `remote-cli:${deviceId}`;
  const attachResult = useAtomValue(
    terminalEnvironment.attach({
      environmentId,
      input: {
        threadId,
        terminalId: REMOTE_CLI_TERMINAL_ID,
        cwd,
        cols: 100,
        rows: 28,
        restartIfNotRunning: true,
      },
    }),
  );
  const writeTerminal = useAtomCommand(terminalEnvironment.write, { reportFailure: false });
  const clearTerminal = useAtomCommand(terminalEnvironment.clear, { reportFailure: false });
  const closeTerminal = useAtomCommand(terminalEnvironment.close, { reportFailure: false });

  const [commandDraft, setCommandDraft] = useState("");
  const [commandHistory, setCommandHistory] = useState<readonly string[]>([]);
  const [historyIndex, setHistoryIndex] = useState(-1);
  const outputEndRef = useRef<HTMLDivElement | null>(null);

  const buffer = AsyncResult.getOrElse(attachResult, () => EMPTY_TERMINAL_BUFFER_STATE);
  const renderedOutput = stripAnsiEscapeCodes(terminalOutputText(buffer.output));
  const isRunning = buffer.status === "running" || buffer.status === "starting";

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep the terminal scroll viewport anchored to the latest shell output.
  useEffect(() => {
    if (renderedOutput.length > 0) {
      outputEndRef.current?.scrollIntoView({ block: "end" });
    }
  }, [renderedOutput]);

  const sendRawInput = async (data: string) => {
    await writeTerminal({
      environmentId,
      input: {
        threadId,
        terminalId: REMOTE_CLI_TERMINAL_ID,
        data,
      },
    });
  };

  const handleSubmitCommand = async () => {
    const line = commandDraft;
    setCommandDraft("");
    setHistoryIndex(-1);
    if (line.trim().length > 0) {
      setCommandHistory((prev) => [line, ...prev.slice(0, 49)]);
    }
    await sendRawInput(`${line}\r`);
  };

  const handleClear = async () => {
    await clearTerminal({
      environmentId,
      input: { threadId, terminalId: REMOTE_CLI_TERMINAL_ID },
    });
  };

  const handleCloseSession = async () => {
    await closeTerminal({
      environmentId,
      input: { threadId, terminalId: REMOTE_CLI_TERMINAL_ID },
    });
    closeRemoteCliDrawer();
  };

  const handleCopyOutput = async () => {
    const copied = await copyTextToClipboard(renderedOutput);
    toastManager.add({
      type: copied ? "success" : "error",
      title: copied ? gt`Terminal output copied` : gt`Could not copy terminal output`,
    });
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge variant={isRunning ? "success" : "secondary"} size="sm">
            {isRunning ? <T>Shell connected</T> : <T>Connecting shell…</T>}
          </Badge>
          <span className="truncate font-mono text-xs text-muted-foreground">{cwd}</span>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void sendRawInput("uname -a && uptime\r")}
          >
            {/* oxlint-disable-next-line t3code/no-untranslated-copy -- Shell command shortcut label. */}
            uname / uptime
          </Button>
          <Button
            type="button"
            size="xs"
            variant="outline"
            onClick={() => void sendRawInput("\u0003")}
          >
            Ctrl+C
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={renderedOutput.length === 0}
            onClick={() => void handleCopyOutput()}
          >
            <CopyIcon className="size-3" aria-hidden />
            <T>Copy</T>
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={() => void handleClear()}>
            <Trash2Icon className="size-3" aria-hidden />
            <T>Clear</T>
          </Button>
          <Button
            type="button"
            size="xs"
            variant="ghost-destructive"
            onClick={() => void handleCloseSession()}
          >
            <T>End shell</T>
          </Button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-border bg-code p-3 font-mono text-xs leading-relaxed text-foreground">
        {renderedOutput.length > 0 ? (
          <pre className="whitespace-pre-wrap break-all">{renderedOutput}</pre>
        ) : (
          <p className="text-muted-foreground">
            <T>
              Remote CLI session ready on <Var>{deviceName}</Var>. Type a command below to execute.
            </T>
          </p>
        )}
        <div ref={outputEndRef} />
      </div>

      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void handleSubmitCommand();
        }}
      >
        <div className="min-w-0 flex-1">
          <Input
            size="sm"
            font="mono"
            value={commandDraft}
            placeholder={gt`Enter shell command (e.g. ls -la, git status)…`}
            aria-label={gt`Remote CLI command`}
            onChange={(event) => setCommandDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowUp" && commandHistory.length > 0) {
                event.preventDefault();
                const nextIndex = Math.min(commandHistory.length - 1, historyIndex + 1);
                setHistoryIndex(nextIndex);
                setCommandDraft(commandHistory[nextIndex] ?? "");
              } else if (event.key === "ArrowDown" && historyIndex >= 0) {
                event.preventDefault();
                const nextIndex = historyIndex - 1;
                setHistoryIndex(nextIndex);
                setCommandDraft(nextIndex >= 0 ? (commandHistory[nextIndex] ?? "") : "");
              }
            }}
          />
        </div>
        <Button type="submit" size="sm">
          <CornerDownLeftIcon className="size-3.5" aria-hidden />
          <T>Run</T>
        </Button>
      </form>
    </div>
  );
}

function RemoteCliDrawerOverlay({ info }: { readonly info: RemoteCliDrawerInfo }) {
  const gt = useGT();
  const resolvedEnvId = info.targetEnvironmentId ?? info.environmentId;
  const targetEnvironment = useEnvironment(resolvedEnvId);
  const liveCwd =
    targetEnvironment?.connection.phase === "connected"
      ? (targetEnvironment.serverConfig?.cwd ?? null)
      : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Close the Remote CLI drawer on Escape.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeRemoteCliDrawer();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleCopyLaunchHint = async () => {
    const copied = await copyTextToClipboard(info.launchHint);
    toastManager.add({
      type: copied ? "success" : "error",
      title: copied ? gt`Remote CLI URI copied` : gt`Could not copy Remote CLI URI`,
    });
  };

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-label={gt`Remote CLI`}
      className="fixed inset-0 z-50 flex justify-end bg-black/45"
      onClick={(event) => {
        if (event.target === event.currentTarget) closeRemoteCliDrawer();
      }}
    >
      <div className="flex h-full w-full max-w-2xl flex-col border-s border-border bg-background shadow-2xl">
        <header className="flex shrink-0 items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div className="flex min-w-0 items-center gap-2">
            <div className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/40">
              <TerminalIcon className="size-4 text-foreground" aria-hidden />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="truncate text-sm font-semibold text-foreground">
                  {info.deviceName}
                </h2>
                <Badge variant="outline" size="sm">
                  {formatConnectionKindLabel(info.connectionKind, gt)}
                </Badge>
                <Badge variant={info.transport === "p2p" ? "info" : "warning"} size="sm">
                  {info.transport === "p2p" ? "P2P" : <T>Relay</T>}
                </Badge>
              </div>
              <p className="truncate text-xs text-muted-foreground">
                <T>Interactive Remote CLI session</T>
              </p>
            </div>
          </div>
          <Button
            type="button"
            size="icon-sm"
            variant="ghost"
            aria-label={gt`Close Remote CLI`}
            onClick={closeRemoteCliDrawer}
          >
            <XIcon className="size-4" aria-hidden />
          </Button>
        </header>

        <div className="flex min-h-0 flex-1 flex-col gap-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2">
            <div className="min-w-0 flex-1">
              <div className="text-2xs font-medium text-muted-foreground">
                <T>Remote CLI endpoint</T>
              </div>
              <div className="truncate font-mono text-xs text-foreground">{info.launchHint}</div>
            </div>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => void handleCopyLaunchHint()}
            >
              <CopyIcon className="size-3" aria-hidden />
              <T>Copy URI</T>
            </Button>
          </div>

          {liveCwd ? (
            <LiveRemoteCliSession
              environmentId={resolvedEnvId}
              cwd={liveCwd}
              deviceId={info.deviceId}
              deviceName={info.deviceName}
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-3 rounded-lg border border-dashed border-border p-6 text-center">
              <TerminalIcon className="size-7 text-muted-foreground" aria-hidden />
              <div className="max-w-md space-y-1">
                <p className="text-sm font-medium text-foreground">
                  <T>Remote CLI ready via endpoint URI</T>
                </p>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Connect this peer environment in Settings to stream an interactive shell inside
                    this drawer, or copy the Remote CLI URI above to attach from your local
                    terminal.
                  </T>
                </p>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

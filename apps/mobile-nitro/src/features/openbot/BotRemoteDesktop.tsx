import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  RemoteDesktopAction,
  RemoteDesktopActiveSession,
  RemoteDesktopAuthMode,
  RemoteDesktopControlEvent,
  RemoteDesktopFrame,
  RemoteDesktopTempCodeRotation,
  RemoteDeviceSummary,
} from "@t3tools/contracts/remoteDesktop";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { type PostToPage, WebView } from "../../ui/WebView.tsx";
import { Switch } from "../settings/controls.tsx";
import {
  authenticateOpenBotBiometric,
  openbotAppLockAtom,
  syncOpenBotPrivacyCurtain,
} from "./openbotAppLockStore.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";
import { OpenBotLockGate } from "./OpenBotAppLock.tsx";
import { startLoopbackViewerProxy, type LoopbackViewerProxyHandle } from "./remoteViewerProxy.ts";

const AUTH_MODES: readonly RemoteDesktopAuthMode[] = [
  "temp_only",
  "permanent_only",
  "temp_or_permanent",
];

const ROTATION_POLICIES: readonly RemoteDesktopTempCodeRotation[] = [
  "after_each_connection",
  "hourly",
  "daily",
  "manual",
];

type TouchMode = "trackpad" | "direct";
type ViewMode = "stream" | "frame";
type ModifierKey = "Control" | "Alt" | "Meta" | "Shift";

const MODIFIER_KEYS: readonly ModifierKey[] = ["Control", "Alt", "Meta", "Shift"];
const SPECIAL_KEYS = [
  { key: "Enter", label: "Enter" },
  { key: "Tab", label: "Tab" },
  { key: "Escape", label: "Esc" },
  { key: "Backspace", label: "⌫" },
  { key: "Space", label: "Space" },
  { key: "ArrowLeft", label: "←" },
  { key: "ArrowUp", label: "↑" },
  { key: "ArrowDown", label: "↓" },
  { key: "ArrowRight", label: "→" },
] as const;

interface WebRtcConnectionStats {
  readonly width: number | null;
  readonly height: number | null;
  readonly codec: string | null;
  readonly fps: number | null;
  readonly bitrateKbps: number | null;
  readonly decodeMs: number | null;
  readonly bufferMs: number | null;
  readonly hostMs: number | null;
  readonly packetsLost: number | null;
  readonly framesDropped: number | null;
  readonly nacks: number | null;
  readonly route: string | null;
  readonly updatedAt: number;
}

interface WebRtcTotalsSnapshot {
  readonly at: number;
  readonly decode: number | null;
  readonly buffer: number | null;
}

function asFiniteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function perFrameLatencyMs(
  total: number | null,
  before: number | null,
  seconds: number,
  fps: number | null,
): number | null {
  if (total === null || before === null || !fps || seconds <= 0 || total < before) return null;
  return Math.round((((total - before) * 1000) / (fps * seconds)) * 10) / 10;
}

function parseWebRtcStatsMessage(
  raw: string,
  previous: WebRtcTotalsSnapshot | null,
  now = Date.now(),
): {
  readonly stats: Partial<WebRtcConnectionStats>;
  readonly nextTotals: WebRtcTotalsSnapshot;
} | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    const payload =
      parsed.type === "webrtc-stats" && typeof parsed.stats === "object" && parsed.stats !== null
        ? (parsed.stats as Record<string, unknown>)
        : parsed;
    const transport =
      typeof payload.transport === "object" && payload.transport !== null
        ? (payload.transport as Record<string, unknown>)
        : null;
    const width = asFiniteNumber(payload.videoWidth ?? payload.width);
    const height = asFiniteNumber(payload.videoHeight ?? payload.height);
    const fps = asFiniteNumber(transport?.webrtcFps ?? payload.fps ?? payload.videoFps);
    const codec =
      typeof payload.videoCodec === "string"
        ? payload.videoCodec.slice(0, 32)
        : typeof payload.codec === "string"
          ? payload.codec.slice(0, 32)
          : null;
    const packetsLost = asFiniteNumber(transport?.webrtcPacketsLost ?? payload.packetsLost);
    const framesDropped = asFiniteNumber(transport?.webrtcFramesDropped ?? payload.framesDropped);
    const nacks = asFiniteNumber(transport?.webrtcNackCount ?? payload.nacks);
    const hostMs = asFiniteNumber(payload.avgHostProcessingLatencyMs ?? payload.hostMs);
    const totalDecode = asFiniteNumber(transport?.webrtcTotalDecodeTimeMs);
    const totalBuffer = asFiniteNumber(transport?.webrtcJitterBufferDelayMs);
    const seconds = previous ? (now - previous.at) / 1000 : 0;
    const decodeMs =
      asFiniteNumber(payload.decodeMs) ??
      perFrameLatencyMs(totalDecode, previous?.decode ?? null, seconds, fps);
    const bufferMs =
      asFiniteNumber(payload.bufferMs) ??
      perFrameLatencyMs(totalBuffer, previous?.buffer ?? null, seconds, fps);
    const bitrateKbps = asFiniteNumber(payload.bitrateKbps);
    const route =
      typeof payload.route === "string"
        ? payload.route
        : typeof payload.transport === "string"
          ? payload.transport
          : null;
    if (
      width === null &&
      height === null &&
      fps === null &&
      codec === null &&
      packetsLost === null &&
      route === null
    ) {
      return null;
    }
    return {
      stats: {
        width,
        height,
        codec,
        fps,
        bitrateKbps,
        decodeMs,
        bufferMs,
        hostMs,
        packetsLost,
        framesDropped,
        nacks,
        route,
        updatedAt: now,
      },
      nextTotals: { at: now, decode: totalDecode, buffer: totalBuffer },
    };
  } catch {
    return null;
  }
}

function buildInteractiveStageHtml(emptyLabel: string): string {
  const safeEmpty = emptyLabel.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"><style>
html,body{margin:0;width:100%;height:100%;background:#000;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none;}
#stage{position:relative;width:100%;height:100%;display:flex;align-items:center;justify-content:center;overflow:hidden;}
#img{max-width:100%;max-height:100%;object-fit:contain;transform-origin:center center;display:none;pointer-events:none;}
#empty{color:#999;font:12px -apple-system,system-ui,sans-serif;text-align:center;padding:12px;}
#cursor{position:absolute;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:7px;border:2px solid #fff;background:#0a84ff;pointer-events:none;left:50%;top:50%;}
</style></head><body><div id="stage"><img id="img" /><div id="empty">${safeEmpty}</div><div id="cursor"></div></div><script>
(function(){
var stage=document.getElementById('stage'),img=document.getElementById('img'),empty=document.getElementById('empty'),cursor=document.getElementById('cursor');
var mode='trackpad',zoom=1,panX=0,panY=0,cx=0.5,cy=0.5,fw=1280,fh=720,moved=false,startX=0,startY=0,ox=0.5,oy=0.5,opx=0,opy=0,lastTap=0,lastMove=0;
function emit(obj){var s=JSON.stringify(obj);if(window.ReactNativeWebView&&window.ReactNativeWebView.postMessage){window.ReactNativeWebView.postMessage(s);return;}if(window.webkit&&window.webkit.messageHandlers&&window.webkit.messageHandlers.nitro){window.webkit.messageHandlers.nitro.postMessage(s);}}
function applyTransform(){img.style.transform='translate('+panX+'px,'+panY+'px) scale('+zoom+')';cursor.style.display=mode==='trackpad'?'block':'none';cursor.style.left=(cx*100)+'%';cursor.style.top=(cy*100)+'%';}
window.addEventListener('message',function(e){
  var d=typeof e.data==='string'?JSON.parse(e.data):e.data;
  if(!d)return;
  if(d.type==='frame'){img.src=d.uri;img.style.display='block';empty.style.display='none';if(d.width)fw=d.width;if(d.height)fh=d.height;}
  if(d.type==='config'){if(d.mode)mode=d.mode;if(typeof d.zoom==='number'){zoom=d.zoom;if(zoom<=1){panX=0;panY=0;}}applyTransform();}
});
stage.addEventListener('touchstart',function(e){
  if(e.touches.length!==1)return;
  var t=e.touches[0];moved=false;startX=t.clientX;startY=t.clientY;ox=cx;oy=cy;opx=panX;opy=panY;
},{passive:false});
stage.addEventListener('touchmove',function(e){
  e.preventDefault();
  if(e.touches.length===2){
    emit({type:'wheel',x:Math.round(cx*fw),y:Math.round(cy*fh),deltaY:(e.touches[0].clientY-startY)>0?-60:60});
    return;
  }
  if(e.touches.length!==1)return;
  var t=e.touches[0],dx=t.clientX-startX,dy=t.clientY-startY;
  if(Math.abs(dx)>4||Math.abs(dy)>4)moved=true;
  if(!moved)return;
  var r=stage.getBoundingClientRect();
  if(mode==='trackpad'){
    cx=Math.max(0,Math.min(1,ox+dx/Math.max(1,r.width)));
    cy=Math.max(0,Math.min(1,oy+dy/Math.max(1,r.height)));
    applyTransform();
    var now=Date.now();
    if(now-lastMove>=60){lastMove=now;emit({type:'move',x:Math.round(cx*fw),y:Math.round(cy*fh)});}
  }else if(zoom>1){
    var mx=(zoom-1)*r.width/2,my=(zoom-1)*r.height/2;
    panX=Math.max(-mx,Math.min(mx,opx+dx));panY=Math.max(-my,Math.min(my,opy+dy));
    applyTransform();
  }
},{passive:false});
stage.addEventListener('touchend',function(e){
  if(moved)return;
  var r=stage.getBoundingClientRect();
  if(mode==='direct'&&e.changedTouches.length>0){
    var t=e.changedTouches[0];
    cx=Math.max(0,Math.min(1,(t.clientX-r.left)/Math.max(1,r.width)));
    cy=Math.max(0,Math.min(1,(t.clientY-r.top)/Math.max(1,r.height)));
  }
  var now=Date.now(),clicks=(now-lastTap)<300?2:1;lastTap=now;
  emit({type:'click',x:Math.round(cx*fw),y:Math.round(cy*fh),clicks:clicks});
});
applyTransform();
})();
</script></body></html>`;
}

export function BotRemoteDesktop({ environmentId }: { readonly environmentId: EnvironmentId }) {
  return (
    <OpenBotLockGate scope="remoteDesktop">
      <BotRemoteDesktopContent environmentId={environmentId} />
    </OpenBotLockGate>
  );
}

function BotRemoteDesktopContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const snapshotResult = useAtomValue(
    serverEnvironment.remoteDesktop({ environmentId, input: {} }),
  );
  const extensionsResult = useAtomValue(
    serverEnvironment.openbotExtensions({ environmentId, input: {} }),
  );
  const canManageDesktop = useAtomValue(
    serverEnvironment.remoteDesktopAction.permissionAtom(environmentId),
  );
  const canManageExtensions = useAtomValue(
    serverEnvironment.openbotExtensionsAction.permissionAtom(environmentId),
  );

  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [permanentPasswordDraft, setPermanentPasswordDraft] = useState("");
  const [connectCode, setConnectCode] = useState("");
  const [connectPassword, setConnectPassword] = useState("");
  const [viewingSessionId, setViewingSessionId] = useState<string | null>(null);
  const [frame, setFrame] = useState<RemoteDesktopFrame | null>(null);
  const [pollIntervalMs, setPollIntervalMs] = useState<0 | 1000 | 2500>(2500);
  const [pasteDraft, setPasteDraft] = useState("");
  const [connectFormKey, setConnectFormKey] = useState(0);
  const [pasteInputKey, setPasteInputKey] = useState(0);
  const [touchMode, setTouchMode] = useState<TouchMode>("trackpad");
  const [viewMode, setViewMode] = useState<ViewMode>("stream");
  const [streamStatus, setStreamStatus] = useState<
    "connecting" | "connected" | "switching" | "fallback"
  >("connecting");
  const [streamFallbackReason, setStreamFallbackReason] = useState<string | null>(null);
  const [activeModifiers, setActiveModifiers] = useState<readonly ModifierKey[]>([]);
  const [zoom, setZoom] = useState<number>(1);
  const [requireUnlock, setRequireUnlock] = useState(false);
  const [keepAwake, setKeepAwake] = useState(true);
  const [useLoopbackProxy, setUseLoopbackProxy] = useState(true);
  const [proxyState, setProxyState] = useState<{
    readonly url: string;
    readonly handle: LoopbackViewerProxyHandle | null;
    readonly error: string | null;
  } | null>(null);
  const [frameCount, setFrameCount] = useState(0);
  const [lastFrameMs, setLastFrameMs] = useState<number | null>(null);
  const [statsOpen, setStatsOpen] = useState(false);
  const [webrtcStats, setWebrtcStats] = useState<WebRtcConnectionStats | null>(null);
  const prevTotalsRef = useRef<WebRtcTotalsSnapshot | null>(null);
  const [cursorPx, setCursorPx] = useState<{ x: number; y: number }>({ x: 640, y: 360 });
  const stagePostRef = useRef<PostToPage | null>(null);

  const snapshot = AsyncResult.isSuccess(snapshotResult) ? snapshotResult.value : null;
  const host = snapshot?.host ?? null;
  const devices = snapshot?.devices ?? [];
  const activeSessions = snapshot?.activeSessions ?? [];
  const sunshine = AsyncResult.isSuccess(extensionsResult)
    ? extensionsResult.value.remoteDesktop
    : null;

  const activeStreamSession = sunshine?.sessions?.find((s) => Boolean(s.viewerUrl?.trim())) ?? null;
  const activeViewerUrl = activeStreamSession?.viewerUrl?.trim() || null;
  const isViewerOpen = viewingSessionId !== null || activeViewerUrl !== null;

  useEffect(() => {
    const shouldKeepAwake = isViewerOpen && keepAwake;
    try {
      t3Platform().setKeepAwake(shouldKeepAwake);
    } catch {}
    return () => {
      try {
        t3Platform().setKeepAwake(false);
      } catch {}
    };
  }, [isViewerOpen, keepAwake]);

  useEffect(() => {
    if (!isViewerOpen) return;
    try {
      t3Platform().setPrivacyCurtainEnabled(true);
    } catch {}
    return () => {
      syncOpenBotPrivacyCurtain(appAtomRegistry.get(openbotAppLockAtom).config);
    };
  }, [isViewerOpen]);

  const activeProxyEnabled = Boolean(activeViewerUrl && viewMode === "stream" && useLoopbackProxy);
  const proxyHandle =
    activeProxyEnabled && proxyState?.url === activeViewerUrl ? proxyState.handle : null;
  const proxyError =
    activeProxyEnabled && proxyState?.url === activeViewerUrl ? proxyState.error : null;

  useEffect(() => {
    if (!activeViewerUrl || viewMode !== "stream" || !useLoopbackProxy) return;
    let cancelled = false;
    let activeHandle: LoopbackViewerProxyHandle | null = null;
    void startLoopbackViewerProxy(activeViewerUrl)
      .then((handle) => {
        if (cancelled) {
          void handle.stop();
          return;
        }
        activeHandle = handle;
        setProxyState({ url: activeViewerUrl, handle, error: null });
      })
      .catch((error) => {
        if (cancelled) return;
        setProxyState({
          url: activeViewerUrl,
          handle: null,
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      cancelled = true;
      if (activeHandle) void activeHandle.stop();
    };
  }, [activeViewerUrl, viewMode, useLoopbackProxy]);

  const stageHtml = useMemo(
    () => buildInteractiveStageHtml(m(msg("Capturing remote screen…"))),
    [m],
  );

  useEffect(() => {
    if (!frame || !stagePostRef.current) return;
    stagePostRef.current({
      type: "frame",
      uri: `data:${frame.mimeType};base64,${frame.dataBase64}`,
      width: frame.width,
      height: frame.height,
    });
  }, [frame]);

  useEffect(() => {
    stagePostRef.current?.({ type: "config", mode: touchMode, zoom });
  }, [touchMode, zoom]);

  const authModeLabel = (mode: RemoteDesktopAuthMode) => {
    if (mode === "temp_only") return m(msg("Temp code"));
    if (mode === "permanent_only") return m(msg("Permanent"));
    if (mode === "temp_or_permanent") return m(msg("Both"));
    return String(mode);
  };

  const rotationLabel = (policy: RemoteDesktopTempCodeRotation) => {
    if (policy === "after_each_connection") return m(msg("Per session"));
    if (policy === "hourly") return m(msg("Hourly"));
    if (policy === "daily") return m(msg("Daily"));
    if (policy === "manual") return m(msg("Manual"));
    return String(policy);
  };

  const invokeDesktop = async (key: string, action: RemoteDesktopAction, failureTitle: string) => {
    if (!canManageDesktop || busyKey !== null) return null;
    setBusyKey(key);
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.remoteDesktopAction, {
      environmentId,
      input: action,
    });
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(failureTitle, outcome, m);
      return null;
    }
    return outcome.value;
  };

  const sendControlEvent = async (sessionId: string, event: RemoteDesktopControlEvent) => {
    if (!canManageDesktop) return;
    await runAtomCommand(appAtomRegistry, serverEnvironment.remoteDesktopAction, {
      environmentId,
      input: {
        _tag: "sendSignal",
        sessionId,
        signal: { _tag: "control", event },
      },
    });
  };

  const captureSessionFrame = async (sessionId: string) => {
    if (!canManageDesktop) return;
    const startedAt = Date.now();
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.remoteDesktopAction, {
      environmentId,
      input: { _tag: "captureFrame", sessionId, maxWidth: 960, quality: 70 },
    });
    if (outcome._tag === "Success" && outcome.value._tag === "frame") {
      setFrame(outcome.value.frame);
      setFrameCount((count) => count + 1);
      setLastFrameMs(Math.max(1, Date.now() - startedAt));
    } else if (outcome._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not capture remote screen")), outcome, m);
    }
  };

  const captureOnInterval = useEffectEvent((sessionId: string) => {
    void captureSessionFrame(sessionId);
  });

  useEffect(() => {
    if (!viewingSessionId || pollIntervalMs === 0) return;
    if (viewMode === "stream" && activeViewerUrl) return;
    const timer = setInterval(() => {
      captureOnInterval(viewingSessionId);
    }, pollIntervalMs);
    return () => clearInterval(timer);
  }, [pollIntervalMs, viewingSessionId, viewMode, activeViewerUrl]);

  const openSessionViewer = async (sessionId: string) => {
    if (requireUnlock) {
      const outcome = await authenticateOpenBotBiometric(m(msg("Unlock remote desktop session")));
      if (outcome === "cancelled" || outcome === "failed") return;
      if (outcome === "unavailable") {
        const ok = await confirmAlert({
          title: m(msg("Unlock remote desktop")),
          message: m(msg("Confirm to view and control this remote desktop session.")),
          confirmTitle: m(msg("Unlock")),
        });
        if (!ok) return;
      }
    }
    setStreamFallbackReason(null);
    setStreamStatus(activeViewerUrl ? "connecting" : "fallback");
    setViewMode(activeViewerUrl ? "stream" : "frame");
    setViewingSessionId(sessionId);
    void captureSessionFrame(sessionId);
  };

  const handleConnectByCode = async () => {
    const code = connectCode.trim();
    const password = connectPassword.trim();
    if (!code || !password) return;
    const result = await invokeDesktop(
      "connect",
      { _tag: "connectByCode", remoteCode: code, password },
      m(msg("Could not connect to remote desktop")),
    );
    if (result && result._tag === "session") {
      setConnectCode("");
      setConnectPassword("");
      setConnectFormKey((k) => k + 1);
      void openSessionViewer(result.session.sessionId);
    }
  };

  const handleConnectDevice = async (device: RemoteDeviceSummary) => {
    const result = await invokeDesktop(
      `device:${device.deviceId}`,
      {
        _tag: "connectToDevice",
        deviceId: device.deviceId,
        transportPreference: device.transportPreference,
      },
      m(msg("Could not connect to device")),
    );
    if (result && result._tag === "session") {
      void openSessionViewer(result.session.sessionId);
    }
  };

  const handleDisconnect = async (session: RemoteDesktopActiveSession) => {
    const result = await invokeDesktop(
      `disconnect:${session.sessionId}`,
      { _tag: "disconnectSession", sessionId: session.sessionId },
      m(msg("Could not disconnect remote session")),
    );
    if (result !== null && viewingSessionId === session.sessionId) {
      setViewingSessionId(null);
      setFrame(null);
    }
  };

  const handleSendKey = async (sessionId: string, key: string) => {
    await invokeDesktop(
      `key:${key}`,
      {
        _tag: "sendSignal",
        sessionId,
        signal: {
          _tag: "control",
          event: {
            _tag: "KeyEvent",
            action: "press",
            key,
            ...(activeModifiers.length > 0 ? { modifiers: [...activeModifiers] } : undefined),
          },
        },
      },
      m(msg("Could not send key")),
    );
    void captureSessionFrame(sessionId);
  };

  const handleSendPaste = async (sessionId: string) => {
    const text = pasteDraft.trim();
    if (!text) return;
    const result = await invokeDesktop(
      "paste",
      {
        _tag: "sendSignal",
        sessionId,
        signal: {
          _tag: "control",
          event: { _tag: "ClipboardPaste", text },
        },
      },
      m(msg("Could not send text")),
    );
    if (result !== null) {
      setPasteDraft("");
      setPasteInputKey((k) => k + 1);
      void captureSessionFrame(sessionId);
    }
  };

  const handleTypeText = async (sessionId: string) => {
    const text = pasteDraft;
    if (!text) return;
    const result = await invokeDesktop(
      "type",
      {
        _tag: "sendSignal",
        sessionId,
        signal: {
          _tag: "control",
          event: { _tag: "KeyEvent", action: "press", key: "Unidentified", text },
        },
      },
      m(msg("Could not send text")),
    );
    if (result !== null) {
      setPasteDraft("");
      setPasteInputKey((k) => k + 1);
      void captureSessionFrame(sessionId);
    }
  };

  const invokeSunshine = async (
    key: string,
    input:
      | { readonly _tag: "installSunshine" }
      | { readonly _tag: "startRemoteDesktop" }
      | { readonly _tag: "stopRemoteDesktop" }
      | { readonly _tag: "refreshRemoteDesktop" }
      | { readonly _tag: "createRemoteSession" }
      | { readonly _tag: "selectRemoteDisplay"; readonly displayId: string }
      | { readonly _tag: "closeRemoteSession"; readonly sessionId: string },
    failureTitle: string,
  ) => {
    if (!canManageExtensions || busyKey !== null) return;
    setBusyKey(key);
    const outcome = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotExtensionsAction,
      { environmentId, input },
    );
    setBusyKey(null);
    if (outcome._tag !== "Success") {
      reportOpenBotFailure(failureTitle, outcome, m);
    }
  };

  const viewingSession = activeSessions.find((session) => session.sessionId === viewingSessionId);

  const handleStageMessage = (raw: string) => {
    if (!viewingSession) return;
    let payload: { type?: string; x?: number; y?: number; clicks?: number; deltaY?: number };
    try {
      payload = JSON.parse(raw) as typeof payload;
    } catch {
      return;
    }
    const x = typeof payload.x === "number" ? payload.x : cursorPx.x;
    const y = typeof payload.y === "number" ? payload.y : cursorPx.y;
    setCursorPx({ x, y });
    if (payload.type === "move") {
      void sendControlEvent(viewingSession.sessionId, { _tag: "MouseMove", x, y });
    } else if (payload.type === "click") {
      void sendControlEvent(viewingSession.sessionId, {
        _tag: "MouseClick",
        x,
        y,
        button: "left",
        clicks: payload.clicks === 2 ? 2 : 1,
      });
      setTimeout(() => void captureSessionFrame(viewingSession.sessionId), 250);
    } else if (payload.type === "wheel") {
      void sendControlEvent(viewingSession.sessionId, {
        _tag: "MouseWheel",
        x,
        y,
        deltaX: 0,
        deltaY: typeof payload.deltaY === "number" ? payload.deltaY : 60,
      });
    }
  };

  const toggleModifier = (mod: ModifierKey) => {
    setActiveModifiers((prev) =>
      prev.includes(mod) ? prev.filter((item) => item !== mod) : [...prev, mod],
    );
  };

  const handleStreamMessage = (raw: string) => {
    const parsed = parseWebRtcStatsMessage(raw, prevTotalsRef.current);
    if (!parsed) return;
    prevTotalsRef.current = parsed.nextTotals;
    const next = parsed.stats;
    setWebrtcStats((prev) => ({
      width: next.width ?? prev?.width ?? null,
      height: next.height ?? prev?.height ?? null,
      codec: next.codec ?? prev?.codec ?? null,
      fps: next.fps ?? prev?.fps ?? null,
      bitrateKbps: next.bitrateKbps ?? prev?.bitrateKbps ?? null,
      decodeMs: next.decodeMs ?? prev?.decodeMs ?? null,
      bufferMs: next.bufferMs ?? prev?.bufferMs ?? null,
      hostMs: next.hostMs ?? prev?.hostMs ?? null,
      packetsLost: next.packetsLost ?? prev?.packetsLost ?? null,
      framesDropped: next.framesDropped ?? prev?.framesDropped ?? null,
      nacks: next.nacks ?? prev?.nacks ?? null,
      route: next.route ?? prev?.route ?? null,
      updatedAt: next.updatedAt ?? prev?.updatedAt ?? 0,
    }));
  };

  return (
    <GroupedSection title={m(msg("Remote Desktop"))}>
      {!host ? (
        <View layout={{ paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 }}>
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("Loading remote desktop status…"))}
          </Text>
        </View>
      ) : (
        <View
          layout={{
            gap: 10,
            paddingLeft: 18,
            paddingRight: 18,
            paddingTop: 12,
            paddingBottom: 14,
          }}
        >
          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <View layout={{ flex: 1 }}>
              <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
                {host.enabled ? m(msg("Host enabled")) : m(msg("Host disabled"))}
              </Text>
              <Text fontSize={12} color={theme.secondary}>
                {`${m(msg("Remote code"))}: ${host.remoteCode}${host.tempCode ? ` · ${m(msg("Temp"))}: ${host.tempCode}` : ""}`}
              </Text>
            </View>
            {canManageDesktop ? (
              <View layout={{ flexDirection: "row", gap: 6 }}>
                <Button
                  compact
                  tone={host.enabled ? "secondary" : "primary"}
                  label={host.enabled ? m(msg("Disable")) : m(msg("Enable"))}
                  disabled={busyKey !== null}
                  onPress={() =>
                    void invokeDesktop(
                      "toggle",
                      { _tag: "setEnabled", enabled: !host.enabled },
                      m(msg("Could not update remote desktop")),
                    )
                  }
                />
                <Button
                  compact
                  tone="secondary"
                  label={m(msg("Refresh"))}
                  disabled={busyKey !== null}
                  onPress={() =>
                    void invokeDesktop(
                      "refresh",
                      { _tag: "refreshStatus" },
                      m(msg("Could not refresh remote desktop status")),
                    )
                  }
                />
              </View>
            ) : null}
          </View>

          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text fontSize={13} color={theme.foreground} layout={{ flex: 1 }}>
              {m(msg("Require biometric / device unlock before viewing"))}
            </Text>
            <Switch value={requireUnlock} onChange={setRequireUnlock} />
          </View>

          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text fontSize={13} color={theme.foreground} layout={{ flex: 1 }}>
              {m(msg("Keep screen awake while viewing"))}
            </Text>
            <Switch value={keepAwake} onChange={setKeepAwake} />
          </View>

          <View
            layout={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              gap: 8,
            }}
          >
            <Text fontSize={13} color={theme.foreground} layout={{ flex: 1 }}>
              {m(msg("Route live stream via loopback proxy"))}
            </Text>
            <Switch value={useLoopbackProxy} onChange={setUseLoopbackProxy} />
          </View>

          {canManageDesktop ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                compact
                tone="secondary"
                label={m(msg("Rotate code"))}
                disabled={busyKey !== null}
                onPress={() =>
                  void invokeDesktop(
                    "rotate-code",
                    { _tag: "rotateRemoteCode" },
                    m(msg("Could not rotate remote code")),
                  )
                }
              />
              <Button
                compact
                tone="secondary"
                label={m(msg("Refresh temp code"))}
                disabled={busyKey !== null}
                onPress={() =>
                  void invokeDesktop(
                    "refresh-temp",
                    { _tag: "refreshTempCode" },
                    m(msg("Could not refresh temporary code")),
                  )
                }
              />
            </View>
          ) : null}

          <View layout={{ gap: 6 }}>
            <Text fontSize={12} color={theme.secondary}>
              {m(msg("Auth mode"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {AUTH_MODES.map((mode) => {
                const selected = host.authMode === mode;
                return (
                  <Pressable
                    key={mode}
                    disabled={!canManageDesktop || busyKey !== null}
                    onPress={() =>
                      void invokeDesktop(
                        `auth:${mode}`,
                        { _tag: "setAuthMode", authMode: mode },
                        m(msg("Could not update auth mode")),
                      )
                    }
                    layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6 }}
                    style={{
                      background: selected ? theme.primary : theme.subtle,
                      cornerRadius: 8,
                    }}
                  >
                    <Text
                      fontSize={12}
                      color={selected ? theme.primaryForeground : theme.foreground}
                    >
                      {authModeLabel(mode)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View layout={{ gap: 6 }}>
            <Text fontSize={12} color={theme.secondary}>
              {m(msg("Temp code rotation"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {ROTATION_POLICIES.map((policy) => {
                const selected = host.tempCodeRotation === policy;
                return (
                  <Pressable
                    key={policy}
                    disabled={!canManageDesktop || busyKey !== null}
                    onPress={() =>
                      void invokeDesktop(
                        `rot:${policy}`,
                        { _tag: "setTempCodeRotation", rotation: policy },
                        m(msg("Could not update rotation policy")),
                      )
                    }
                    layout={{ paddingLeft: 10, paddingRight: 10, paddingTop: 6, paddingBottom: 6 }}
                    style={{
                      background: selected ? theme.primary : theme.subtle,
                      cornerRadius: 8,
                    }}
                  >
                    <Text
                      fontSize={12}
                      color={selected ? theme.primaryForeground : theme.foreground}
                    >
                      {rotationLabel(policy)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {canManageDesktop ? (
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <View layout={{ flex: 1 }}>
                <TextInput
                  defaultValue={permanentPasswordDraft}
                  onTextChanged={(event) => setPermanentPasswordDraft(event.text)}
                  placeholder={m(msg("Set permanent password"))}
                  layout={{ minHeight: 34 }}
                />
              </View>
              <Button
                compact
                tone="secondary"
                label={m(msg("Save"))}
                disabled={busyKey !== null || !permanentPasswordDraft.trim()}
                onPress={() => {
                  const password = permanentPasswordDraft.trim();
                  if (!password) return;
                  void invokeDesktop(
                    "perm-pwd",
                    { _tag: "setPermanentPassword", password },
                    m(msg("Could not set permanent password")),
                  ).then((res) => {
                    if (res !== null) setPermanentPasswordDraft("");
                  });
                }}
              />
            </View>
          ) : null}

          {sunshine ? (
            <View
              layout={{ gap: 8, padding: 10 }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                  {m(msg("Sunshine / Stream Host"))}
                </Text>
                <Text fontSize={12} color={theme.secondary}>
                  {`${sunshine.running ? m(msg("Running")) : m(msg("Stopped"))} · ${sunshine.provider}`}
                </Text>
              </View>
              {sunshine.lastError ? (
                <Text fontSize={12} color={theme.danger}>
                  {sunshine.lastError}
                </Text>
              ) : null}
              {canManageExtensions ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {!sunshine.sunshineInstalled ? (
                    <Button
                      compact
                      tone="primary"
                      label={m(msg("Install Sunshine"))}
                      disabled={busyKey !== null}
                      onPress={() =>
                        void invokeSunshine(
                          "install-sunshine",
                          { _tag: "installSunshine" },
                          m(msg("Could not install Sunshine")),
                        )
                      }
                    />
                  ) : (
                    <>
                      <Button
                        compact
                        tone={sunshine.running ? "secondary" : "primary"}
                        label={sunshine.running ? m(msg("Stop host")) : m(msg("Start host"))}
                        disabled={busyKey !== null}
                        onPress={() =>
                          void invokeSunshine(
                            sunshine.running ? "stop-sunshine" : "start-sunshine",
                            { _tag: sunshine.running ? "stopRemoteDesktop" : "startRemoteDesktop" },
                            m(msg("Could not update Sunshine host")),
                          )
                        }
                      />
                      <Button
                        compact
                        tone="secondary"
                        label={m(msg("New stream session"))}
                        disabled={busyKey !== null || (!sunshine.enabled && !sunshine.running)}
                        onPress={() =>
                          void invokeSunshine(
                            "create-stream",
                            { _tag: "createRemoteSession" },
                            m(msg("Could not create stream session")),
                          )
                        }
                      />
                    </>
                  )}
                  <Button
                    compact
                    tone="secondary"
                    label={m(msg("Refresh runtime"))}
                    disabled={busyKey !== null}
                    onPress={() =>
                      void invokeSunshine(
                        "refresh-sunshine",
                        { _tag: "refreshRemoteDesktop" },
                        m(msg("Could not refresh Sunshine status")),
                      )
                    }
                  />
                </View>
              ) : null}
              {sunshine.displays && sunshine.displays.length > 0 ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {sunshine.displays.map((display) => (
                    <Button
                      key={display.id}
                      compact
                      tone={sunshine.selectedDisplayId === display.id ? "primary" : "secondary"}
                      label={display.label}
                      disabled={busyKey !== null || !canManageExtensions}
                      onPress={() =>
                        void invokeSunshine(
                          `display:${display.id}`,
                          { _tag: "selectRemoteDisplay", displayId: display.id },
                          m(msg("Could not select display")),
                        )
                      }
                    />
                  ))}
                </View>
              ) : null}
            </View>
          ) : null}

          {canManageDesktop ? (
            <View
              layout={{ gap: 8, padding: 10 }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                {m(msg("Connect by remote code"))}
              </Text>
              <TextInput
                key={`connect-code-${connectFormKey}`}
                defaultValue={connectCode}
                onTextChanged={(event) => setConnectCode(event.text)}
                placeholder={m(msg("Remote code (e.g. 123-456-789)"))}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                key={`connect-password-${connectFormKey}`}
                defaultValue={connectPassword}
                onTextChanged={(event) => setConnectPassword(event.text)}
                placeholder={m(msg("Temporary or permanent password"))}
                layout={{ minHeight: 34 }}
              />
              <Button
                compact
                tone="primary"
                label={m(msg("Connect"))}
                disabled={busyKey !== null || !connectCode.trim() || !connectPassword.trim()}
                onPress={() => void handleConnectByCode()}
              />
            </View>
          ) : null}

          {devices.length > 0 ? (
            <View layout={{ gap: 6 }}>
              <Text fontSize={12} color={theme.secondary}>
                {m(msg("Devices"))}
              </Text>
              {devices.map((device) => (
                <View
                  key={device.deviceId}
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                    padding: 10,
                  }}
                  style={{ background: theme.subtle, cornerRadius: 10 }}
                >
                  <View layout={{ flex: 1 }}>
                    <Text fontSize={14} fontWeight="medium" color={theme.foreground}>
                      {device.name}
                    </Text>
                    <Text fontSize={12} color={theme.secondary}>
                      {`${device.online ? m(msg("Online")) : m(msg("Offline"))} · ${device.platform}`}
                    </Text>
                  </View>
                  {canManageDesktop ? (
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Connect"))}
                      disabled={
                        busyKey !== null || !device.online || device.desktopStatus !== "ready"
                      }
                      onPress={() => void handleConnectDevice(device)}
                    />
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}

          {activeSessions.length > 0 ? (
            <View layout={{ gap: 6 }}>
              <Text fontSize={12} color={theme.secondary}>
                {m(msg("Active sessions"))}
              </Text>
              {activeSessions.map((session) => {
                const isViewing = viewingSessionId === session.sessionId;
                return (
                  <View
                    key={session.sessionId}
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                      padding: 10,
                    }}
                    style={{ background: theme.subtle, cornerRadius: 10 }}
                  >
                    <View layout={{ flex: 1 }}>
                      <Text
                        fontSize={14}
                        fontWeight="medium"
                        color={theme.foreground}
                        numberOfLines={1}
                      >
                        {session.targetCode ?? session.targetDeviceId ?? session.sessionId}
                      </Text>
                      <Text fontSize={12} color={theme.secondary}>
                        {`${session.transport} · ${session.mode}`}
                      </Text>
                    </View>
                    <View layout={{ flexDirection: "row", gap: 6 }}>
                      <Button
                        compact
                        tone={isViewing ? "primary" : "secondary"}
                        label={isViewing ? m(msg("Hide")) : m(msg("View"))}
                        onPress={() => {
                          if (isViewing) {
                            setViewingSessionId(null);
                          } else {
                            void openSessionViewer(session.sessionId);
                          }
                        }}
                      />
                      {canManageDesktop ? (
                        <Button
                          compact
                          tone="danger"
                          label={m(msg("Disconnect"))}
                          disabled={busyKey !== null}
                          onPress={() => void handleDisconnect(session)}
                        />
                      ) : null}
                    </View>
                  </View>
                );
              })}
            </View>
          ) : null}

          {viewingSession || activeViewerUrl ? (
            <View
              layout={{ gap: 10, padding: 10 }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                    {m(msg("Interactive remote viewer"))}
                  </Text>
                  <Text fontSize={11} color={theme.secondary} numberOfLines={1}>
                    {viewMode === "stream" && activeViewerUrl
                      ? streamStatus === "connected"
                        ? m(
                            msg`Connected · ${{
                              route:
                                webrtcStats?.route ??
                                activeStreamSession?.transport ??
                                (proxyHandle ? "loopback" : "direct"),
                            }}`,
                          )
                        : streamStatus === "switching"
                          ? m(msg("Switching display…"))
                          : m(msg("Connecting WebRTC stream…"))
                      : m(msg`Frame mode · ${{ transport: viewingSession?.transport ?? "" }}`)}
                  </Text>
                </View>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <Button
                    compact
                    tone={statsOpen ? "primary" : "secondary"}
                    label={m(msg("Stats"))}
                    onPress={() => setStatsOpen((open) => !open)}
                  />
                  {activeViewerUrl && viewingSession ? (
                    <>
                      <Button
                        compact
                        tone={viewMode === "stream" ? "primary" : "secondary"}
                        label={m(msg("Live stream"))}
                        onPress={() => {
                          setStreamFallbackReason(null);
                          setStreamStatus("connecting");
                          setViewMode("stream");
                        }}
                      />
                      <Button
                        compact
                        tone={viewMode === "frame" ? "primary" : "secondary"}
                        label={m(msg("Frames"))}
                        onPress={() => {
                          setStreamStatus("fallback");
                          setViewMode("frame");
                        }}
                      />
                    </>
                  ) : null}
                </View>
              </View>

              {statsOpen ? (
                <View
                  layout={{ gap: 4, padding: 10, borderWidth: 1 }}
                  style={{
                    background: theme.card,
                    borderColor: theme.border,
                    cornerRadius: 8,
                  }}
                >
                  <Text fontSize={12} fontWeight="semibold" color={theme.foreground}>
                    {m(msg("Connection stats"))}
                  </Text>
                  <Text fontSize={11} color={theme.secondary} numberOfLines={0}>
                    {m(
                      msg`Route: ${{
                        route:
                          webrtcStats?.route ??
                          activeStreamSession?.transport ??
                          viewingSession?.transport ??
                          (proxyHandle ? "loopback" : "direct"),
                      }} · Mode: ${{
                        mode: viewMode === "stream" ? "WebRTC" : (viewingSession?.mode ?? "frame"),
                      }}`,
                    )}
                  </Text>
                  <Text fontSize={11} color={theme.secondary} numberOfLines={0}>
                    {m(
                      msg`Resolution: ${{
                        width: webrtcStats?.width ?? frame?.width ?? viewingSession?.width ?? "",
                      }}×${{
                        height:
                          webrtcStats?.height ?? frame?.height ?? viewingSession?.height ?? "",
                      }} · FPS: ${{
                        fps: webrtcStats?.fps ?? viewingSession?.fps ?? sunshine?.fps ?? "",
                      }}`,
                    )}
                  </Text>
                  <Text fontSize={11} color={theme.secondary} numberOfLines={0}>
                    {m(
                      msg`Codec: ${{ codec: webrtcStats?.codec ?? "" }} · Bitrate: ${{
                        bitrate: webrtcStats?.bitrateKbps ?? sunshine?.bitrateKbps ?? "",
                      }} kbps`,
                    )}
                  </Text>
                  {webrtcStats?.hostMs != null ||
                  webrtcStats?.decodeMs != null ||
                  webrtcStats?.bufferMs != null ? (
                    <Text fontSize={11} color={theme.secondary} numberOfLines={0}>
                      {m(
                        msg`Latency: Host ${{ host: webrtcStats.hostMs ?? "" }}ms · Decode ${{
                          decode: webrtcStats.decodeMs ?? "",
                        }}ms · Buffer ${{ buffer: webrtcStats.bufferMs ?? "" }}ms`,
                      )}
                    </Text>
                  ) : null}
                  {webrtcStats?.packetsLost != null ||
                  webrtcStats?.framesDropped != null ||
                  webrtcStats?.nacks != null ? (
                    <Text fontSize={11} color={theme.secondary} numberOfLines={0}>
                      {m(
                        msg`Packets lost: ${{ lost: webrtcStats.packetsLost ?? "" }} · Dropped: ${{
                          dropped: webrtcStats.framesDropped ?? "",
                        }} · NACKs: ${{ nacks: webrtcStats.nacks ?? "" }}`,
                      )}
                    </Text>
                  ) : null}
                </View>
              ) : null}

              {(() => {
                const viewerDisplays =
                  (activeStreamSession?.displays?.length
                    ? activeStreamSession.displays
                    : sunshine?.displays) ?? [];
                const activeDisplayId =
                  activeStreamSession?.selectedDisplayId ?? sunshine?.selectedDisplayId ?? null;
                const statusParts = [
                  activeStreamSession?.phase ?? (viewingSession ? "connected" : null),
                  activeStreamSession?.transport ?? viewingSession?.transport ?? null,
                  sunshine ? `${sunshine.fps} fps` : null,
                  sunshine ? `${sunshine.bitrateKbps} kbps` : null,
                  frame ? `${frame.width}×${frame.height}` : null,
                  lastFrameMs !== null ? `${lastFrameMs}ms` : null,
                  frameCount > 0 ? `#${frameCount}` : null,
                  proxyHandle ? `127.0.0.1:${proxyHandle.port}` : null,
                  keepAwake ? m(msg("Awake")) : null,
                ].filter((part): part is string => Boolean(part));
                return (
                  <View layout={{ gap: 6 }}>
                    {statusParts.length > 0 ? (
                      <Text fontSize={11} color={theme.secondary} numberOfLines={0}>
                        {statusParts.join(" · ")}
                      </Text>
                    ) : null}
                    {viewerDisplays.length > 1 ? (
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        {viewerDisplays.map((display) => (
                          <Button
                            key={`viewer-display:${display.id}`}
                            compact
                            tone={activeDisplayId === display.id ? "primary" : "secondary"}
                            label={`${display.label} (${display.width}×${display.height})`}
                            disabled={busyKey !== null || !canManageExtensions}
                            onPress={() => {
                              setStreamStatus("switching");
                              void invokeSunshine(
                                `viewer-display:${display.id}`,
                                { _tag: "selectRemoteDisplay", displayId: display.id },
                                m(msg("Could not select display")),
                              ).finally(() => {
                                if (viewMode === "stream" && activeViewerUrl) {
                                  setStreamStatus("connected");
                                }
                              });
                            }}
                          />
                        ))}
                      </View>
                    ) : null}
                  </View>
                );
              })()}

              {proxyError ? (
                <Text fontSize={11} color={theme.secondary} numberOfLines={0}>
                  {m(msg`Loopback proxy fallback: ${{ reason: proxyError }}`)}
                </Text>
              ) : null}

              {streamFallbackReason ? (
                <View
                  layout={{
                    flexDirection: "row",
                    alignItems: "center",
                    justifyContent: "space-between",
                    gap: 8,
                  }}
                >
                  <Text
                    fontSize={12}
                    color={theme.secondary}
                    layout={{ flex: 1 }}
                    numberOfLines={0}
                  >
                    {streamFallbackReason}
                  </Text>
                  {activeViewerUrl ? (
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Retry stream"))}
                      onPress={() => {
                        setStreamFallbackReason(null);
                        setStreamStatus("connecting");
                        setViewMode("stream");
                      }}
                    />
                  ) : null}
                </View>
              ) : null}

              {viewMode === "stream" && activeViewerUrl ? (
                <View
                  layout={{ height: 260, overflow: "hidden" }}
                  style={{ background: "#000000", cornerRadius: 10 }}
                >
                  {(() => {
                    const effectiveUrl = activeProxyEnabled
                      ? (proxyHandle?.localUrl ?? (proxyError ? activeViewerUrl : null))
                      : activeViewerUrl;
                    if (!effectiveUrl) {
                      return (
                        <View
                          layout={{
                            flex: 1,
                            alignItems: "center",
                            justifyContent: "center",
                            padding: 16,
                          }}
                        >
                          <Text fontSize={12} color="#ffffffcc">
                            {m(msg("Starting loopback viewer proxy…"))}
                          </Text>
                        </View>
                      );
                    }
                    return (
                      <WebView
                        key={effectiveUrl}
                        source={{ url: effectiveUrl }}
                        allowedURLs={[effectiveUrl, activeViewerUrl]}
                        mediaPlaybackRequiresUserAction={false}
                        onLoadEnd={() => setStreamStatus("connected")}
                        onMessage={handleStreamMessage}
                        onLoadError={() => {
                          setStreamStatus("fallback");
                          setStreamFallbackReason(
                            m(msg("Direct/relay stream unavailable; fell back to frame mode.")),
                          );
                          setViewMode("frame");
                          if (viewingSession) void captureSessionFrame(viewingSession.sessionId);
                        }}
                        layout={{ flex: 1 }}
                      />
                    );
                  })()}
                </View>
              ) : viewingSession ? (
                <>
                  <View
                    layout={{
                      flexDirection: "row",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: 8,
                    }}
                  >
                    <View layout={{ flex: 1 }}>
                      <SegmentedControl<TouchMode>
                        selected={touchMode}
                        onSelect={setTouchMode}
                        options={[
                          { value: "trackpad", label: m(msg("Trackpad")) },
                          { value: "direct", label: m(msg("Touch")) },
                        ]}
                      />
                    </View>
                    <View layout={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                      <Button
                        compact
                        tone="secondary"
                        label="−"
                        disabled={zoom <= 1}
                        onPress={() => setZoom((z) => Math.max(1, Number((z - 0.5).toFixed(1))))}
                      />
                      <Text fontSize={12} color={theme.secondary}>
                        {`${Math.round(zoom * 100)}%`}
                      </Text>
                      <Button
                        compact
                        tone="secondary"
                        label="+"
                        disabled={zoom >= 3}
                        onPress={() => setZoom((z) => Math.min(3, Number((z + 0.5).toFixed(1))))}
                      />
                    </View>
                  </View>

                  <View
                    layout={{ height: 240, overflow: "hidden" }}
                    style={{ background: "#000000", cornerRadius: 10 }}
                  >
                    <WebView
                      source={{ html: stageHtml }}
                      allowedURLs={["about:blank"]}
                      scrollEnabled={false}
                      nested
                      onMessage={handleStageMessage}
                      onLoadEnd={() => {
                        const post = stagePostRef.current;
                        if (!post) return;
                        post({ type: "config", mode: touchMode, zoom });
                        if (frame) {
                          post({
                            type: "frame",
                            uri: `data:${frame.mimeType};base64,${frame.dataBase64}`,
                            width: frame.width,
                            height: frame.height,
                          });
                        }
                      }}
                      onAttach={(post) => {
                        stagePostRef.current = post;
                        post({ type: "config", mode: touchMode, zoom });
                        if (frame) {
                          post({
                            type: "frame",
                            uri: `data:${frame.mimeType};base64,${frame.dataBase64}`,
                            width: frame.width,
                            height: frame.height,
                          });
                        }
                        return () => {
                          stagePostRef.current = null;
                        };
                      }}
                      layout={{ flex: 1 }}
                    />
                  </View>

                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Right click"))}
                      disabled={!canManageDesktop}
                      onPress={() => {
                        void sendControlEvent(viewingSession.sessionId, {
                          _tag: "MouseClick",
                          x: cursorPx.x,
                          y: cursorPx.y,
                          button: "right",
                          clicks: 1,
                        });
                        setTimeout(() => void captureSessionFrame(viewingSession.sessionId), 250);
                      }}
                    />
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Scroll up"))}
                      disabled={!canManageDesktop}
                      onPress={() =>
                        void sendControlEvent(viewingSession.sessionId, {
                          _tag: "MouseWheel",
                          x: cursorPx.x,
                          y: cursorPx.y,
                          deltaX: 0,
                          deltaY: -120,
                        })
                      }
                    />
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Scroll down"))}
                      disabled={!canManageDesktop}
                      onPress={() =>
                        void sendControlEvent(viewingSession.sessionId, {
                          _tag: "MouseWheel",
                          x: cursorPx.x,
                          y: cursorPx.y,
                          deltaX: 0,
                          deltaY: 120,
                        })
                      }
                    />
                    <Button
                      compact
                      tone={pollIntervalMs === 1000 ? "primary" : "secondary"}
                      label={m(msg("1s"))}
                      onPress={() => setPollIntervalMs(pollIntervalMs === 1000 ? 0 : 1000)}
                    />
                    <Button
                      compact
                      tone={pollIntervalMs === 2500 ? "primary" : "secondary"}
                      label={m(msg("2.5s"))}
                      onPress={() => setPollIntervalMs(pollIntervalMs === 2500 ? 0 : 2500)}
                    />
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Refresh"))}
                      onPress={() => void captureSessionFrame(viewingSession.sessionId)}
                    />
                  </View>
                </>
              ) : null}

              {viewingSession && canManageDesktop ? (
                <View layout={{ gap: 8 }}>
                  <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                    <View layout={{ flex: 1 }}>
                      <TextInput
                        key={`paste-${pasteInputKey}`}
                        defaultValue={pasteDraft}
                        onTextChanged={(event) => setPasteDraft(event.text)}
                        placeholder={m(msg("Type or paste text to remote desktop"))}
                        layout={{ minHeight: 34 }}
                      />
                    </View>
                    <Button
                      compact
                      tone="primary"
                      label={m(msg("Type"))}
                      disabled={busyKey !== null || !pasteDraft}
                      onPress={() => void handleTypeText(viewingSession.sessionId)}
                    />
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Paste"))}
                      disabled={busyKey !== null || !pasteDraft.trim()}
                      onPress={() => void handleSendPaste(viewingSession.sessionId)}
                    />
                  </View>
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {MODIFIER_KEYS.map((mod) => (
                      <Button
                        key={mod}
                        compact
                        tone={activeModifiers.includes(mod) ? "primary" : "secondary"}
                        label={mod}
                        onPress={() => toggleModifier(mod)}
                      />
                    ))}
                  </View>
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {SPECIAL_KEYS.map((item) => (
                      <Button
                        key={item.key}
                        compact
                        tone="secondary"
                        label={item.label}
                        disabled={busyKey !== null}
                        onPress={() => void handleSendKey(viewingSession.sessionId, item.key)}
                      />
                    ))}
                  </View>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      )}
    </GroupedSection>
  );
}

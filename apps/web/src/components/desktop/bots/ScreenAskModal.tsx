import { useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import { useNavigate } from "@tanstack/react-router";
import * as DateTime from "effect/DateTime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, Var } from "gt-react";
import {
  ArrowUpIcon,
  CameraIcon,
  CheckIcon,
  ClipboardPasteIcon,
  CopyIcon,
  CropIcon,
  ExternalLinkIcon,
  EyeOffIcon,
  HighlighterIcon,
  ImagePlusIcon,
  PencilIcon,
  Redo2Icon,
  RotateCcwIcon,
  ScanIcon,
  SquareIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { lazy, Suspense, useEffect, useRef, useState } from "react";

import { useNewThreadHandler } from "../../../hooks/useHandleNewThread";
import { useStableCallback } from "../../../hooks/useStableCallback";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseAttachmentUpload,
  startAttachmentUpload,
} from "../../../lib/attachmentUploadQueue";
import { cn, isMacPlatform, newMessageId, newThreadId, randomUUID } from "../../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../../providerInstances";
import { useEnvironmentSpeechInput } from "../../../speech/useEnvironmentSpeechInput";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../../state/threads";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useOrchestrationCommand } from "../../../state/use-orchestration-command";
import { revealThreadPopout } from "../../../threadPopoutStore";
import { MemberAvatar } from "../../channels/ChannelAvatar";
import { MemberRequest } from "../../channels/ChannelRequests";
import { ComposerSpeechControls } from "../../chat/ComposerSpeechButton";
import { BrowserTakeoverCard } from "../../preview/BrowserTakeoverCard";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Textarea } from "../../ui/textarea";
import { toastManager } from "../../ui/toast";
import { usePanelEnvironments, type DockSeat, type PanelEnvironment } from "./activity";
import { needsShortcutWelcome, ScreenShortcutWelcome } from "./ScreenShortcutWelcome";
import {
  closeScreenAsk,
  getScreenAskShortcutPreference,
  openScreenAsk,
  type ScreenAskInitialImage,
  type ScreenAskSelectionBounds,
  setScreenAskShortcutPreference,
  toggleScreenAsk,
  useScreenAskState,
} from "./screenAskStore";

const ChatMarkdown = lazy(() => import("../../ChatMarkdown"));

type MarkupTool = "crop" | "arrow" | "box" | "pen" | "highlight" | "cover";

interface CanvasPoint {
  readonly x: number;
  readonly y: number;
}

interface CropRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

interface ActiveCropDrag {
  readonly pointerId: number;
  readonly bounds: DOMRect;
  readonly mode: "draw" | "move" | "resize";
  readonly start: CanvasPoint;
  readonly original: CropRect | null;
  readonly anchor: CanvasPoint | null;
  moved: boolean;
}

const MIN_CROP_SIDE = 16;
const CROP_CORNER_GRAB_PX = 14;

function clampInt(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value)));
}

function shiftCropRect(
  rect: CropRect,
  dx: number,
  dy: number,
  maxWidth: number,
  maxHeight: number,
): CropRect {
  return {
    ...rect,
    x: clampInt(rect.x + dx, 0, Math.max(0, maxWidth - rect.width)),
    y: clampInt(rect.y + dy, 0, Math.max(0, maxHeight - rect.height)),
  };
}

function cropRectBetween(
  a: CanvasPoint,
  b: CanvasPoint,
  maxWidth: number,
  maxHeight: number,
): CropRect {
  const x1 = clampInt(Math.min(a.x, b.x), 0, maxWidth);
  const y1 = clampInt(Math.min(a.y, b.y), 0, maxHeight);
  const x2 = clampInt(Math.max(a.x, b.x), 0, maxWidth);
  const y2 = clampInt(Math.max(a.y, b.y), 0, maxHeight);
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

function detectCropHandle(
  rect: CropRect | null,
  point: CanvasPoint,
  grabRadius: number,
): {
  readonly mode: "move" | "resize";
  readonly cursor: string;
  readonly anchor: CanvasPoint | null;
} | null {
  if (!rect) return null;
  const dx = point.x - rect.x;
  const dy = point.y - rect.y;
  if (
    dx < -grabRadius ||
    dy < -grabRadius ||
    dx > rect.width + grabRadius ||
    dy > rect.height + grabRadius
  ) {
    return null;
  }
  const nearX = dx < rect.width / 2 ? 0 : rect.width;
  const nearY = dy < rect.height / 2 ? 0 : rect.height;
  if (Math.abs(dx - nearX) <= grabRadius && Math.abs(dy - nearY) <= grabRadius) {
    return {
      mode: "resize",
      cursor: (nearX === 0) === (nearY === 0) ? "nwse-resize" : "nesw-resize",
      anchor: { x: rect.x + rect.width - nearX, y: rect.y + rect.height - nearY },
    };
  }
  if (dx >= 0 && dy >= 0 && dx <= rect.width && dy <= rect.height) {
    return { mode: "move", cursor: "move", anchor: null };
  }
  return null;
}

function matchesAccelerator(event: KeyboardEvent, accelerator: string | null): boolean {
  if (!accelerator) return false;
  const parts = accelerator
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return false;

  const isMac = isMacPlatform(navigator.platform);
  let needMeta = false;
  let needCtrl = false;
  let needShift = false;
  let needAlt = false;
  let targetKey: string | null = null;

  for (const part of parts) {
    const lower = part.toLowerCase();
    if (lower === "commandorcontrol" || lower === "cmdorctrl") {
      if (isMac) needMeta = true;
      else needCtrl = true;
    } else if (lower === "command" || lower === "cmd" || lower === "super" || lower === "meta") {
      needMeta = true;
    } else if (lower === "control" || lower === "ctrl") {
      needCtrl = true;
    } else if (lower === "shift") {
      needShift = true;
    } else if (lower === "alt" || lower === "option") {
      needAlt = true;
    } else {
      targetKey = lower;
    }
  }

  if (!targetKey) return false;
  if (event.metaKey !== needMeta) return false;
  if (event.ctrlKey !== needCtrl) return false;
  if (event.shiftKey !== needShift) return false;
  if (event.altKey !== needAlt) return false;
  if (targetKey === "space") {
    return event.code === "Space" || event.key === " " || event.key === "\u00a0";
  }
  if (/^[a-z]$/u.test(targetKey)) {
    return event.code === `Key${targetKey.toUpperCase()}` || event.key.toLowerCase() === targetKey;
  }
  if (/^[0-9]$/u.test(targetKey)) {
    return (
      event.code === `Digit${targetKey}` ||
      event.code === `Numpad${targetKey}` ||
      event.key === targetKey
    );
  }
  return event.key.toLowerCase() === targetKey;
}

function formatAcceleratorHint(accelerator: string | null): string | null {
  if (!accelerator || accelerator === "off") return null;
  const isMac = isMacPlatform(navigator.platform);
  const parts = accelerator
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) return null;
  if (isMac) {
    return parts
      .map((part) => {
        const lower = part.toLowerCase();
        if (
          lower === "commandorcontrol" ||
          lower === "cmdorctrl" ||
          lower === "command" ||
          lower === "cmd"
        )
          return "⌘";
        if (lower === "control" || lower === "ctrl") return "⌃";
        if (lower === "shift") return "⇧";
        if (lower === "alt" || lower === "option") return "⌥";
        return part.toUpperCase();
      })
      .join("");
  }
  return parts
    .map((part) => {
      const lower = part.toLowerCase();
      if (lower === "commandorcontrol" || lower === "cmdorctrl") return "Ctrl";
      return part.length === 1 ? part.toUpperCase() : part;
    })
    .join("+");
}

interface ScreenMark {
  readonly tool: MarkupTool;
  readonly color: string;
  readonly start: CanvasPoint;
  readonly end: CanvasPoint;
  readonly points: readonly CanvasPoint[];
  readonly weight: number;
}

interface ActiveStroke {
  readonly pointerId: number;
  readonly bounds: DOMRect;
  readonly tool: MarkupTool;
  readonly color: string;
  readonly start: CanvasPoint;
  end: CanvasPoint;
  readonly points: CanvasPoint[];
  readonly weight: number;
}

interface LoadedImage {
  readonly element: HTMLImageElement;
  readonly width: number;
  readonly height: number;
  readonly dataUrl: string;
}

interface SentScreenAsk {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
  readonly prompt: string;
  readonly thumbnailUrl: string | null;
  readonly sentAt: number;
  readonly threadId: ThreadId | null;
  readonly floatingMessageId: string;
}

const MARKUP_COLORS = [
  { id: "red", hex: "#f02f43" },
  { id: "amber", hex: "#f59e0b" },
  { id: "blue", hex: "#2563eb" },
  { id: "green", hex: "#10b981" },
  { id: "white", hex: "#ffffff" },
] as const;

function nowEpochMs(): number {
  return Date.now();
}

const MAX_EXPORT_DIMENSION = 1920;

const EMPTY_DETAIL_ATOM = Atom.make<null>(null).pipe(Atom.withLabel("screen-ask-empty-detail"));
const FALSE_ATOM = Atom.make(false).pipe(Atom.withLabel("screen-ask-false"));

function normalizeRect(start: CanvasPoint, end: CanvasPoint) {
  return {
    x: Math.min(start.x, end.x),
    y: Math.min(start.y, end.y),
    width: Math.abs(end.x - start.x),
    height: Math.abs(end.y - start.y),
  };
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return `rgba(245, 158, 11, ${alpha})`;
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function paintScreenMarks(context: CanvasRenderingContext2D, marks: readonly ScreenMark[]) {
  context.save();
  context.lineCap = "round";
  context.lineJoin = "round";
  for (const mark of marks) {
    if (mark.tool === "cover") continue;
    const rect = normalizeRect(mark.start, mark.end);
    if (mark.tool === "highlight") {
      context.beginPath();
      context.moveTo(mark.start.x, mark.start.y);
      for (const point of mark.points) context.lineTo(point.x, point.y);
      context.lineTo(mark.end.x, mark.end.y);
      context.strokeStyle = hexToRgba(mark.color, 0.38);
      context.lineWidth = mark.weight * 4.5;
      context.stroke();
      continue;
    }
    context.beginPath();
    if (mark.tool === "box") {
      context.roundRect(rect.x, rect.y, rect.width, rect.height, mark.weight);
    } else {
      context.moveTo(mark.start.x, mark.start.y);
      for (const point of mark.points) context.lineTo(point.x, point.y);
      context.lineTo(mark.end.x, mark.end.y);
      if (mark.tool === "arrow") {
        const angle = Math.atan2(mark.end.y - mark.start.y, mark.end.x - mark.start.x);
        const headLength = Math.min(6 * mark.weight, Math.hypot(rect.width, rect.height) * 0.45);
        for (const offset of [-0.5, 0.5]) {
          context.moveTo(mark.end.x, mark.end.y);
          context.lineTo(
            mark.end.x - headLength * Math.cos(angle + offset),
            mark.end.y - headLength * Math.sin(angle + offset),
          );
        }
      }
    }
    context.strokeStyle = mark.color === "#ffffff" ? "rgb(0 0 0 / 70%)" : "rgb(255 255 255 / 88%)";
    context.lineWidth = mark.weight * 1.65;
    context.stroke();
    context.strokeStyle = mark.color;
    context.lineWidth = mark.weight;
    context.stroke();
  }
  context.fillStyle = "#000000";
  for (const mark of marks) {
    if (mark.tool !== "cover") continue;
    const rect = normalizeRect(mark.start, mark.end);
    context.fillRect(rect.x, rect.y, rect.width, rect.height);
  }
  context.restore();
}

function paintCropOverlay(
  context: CanvasRenderingContext2D,
  imageWidth: number,
  imageHeight: number,
  crop: CropRect,
) {
  context.save();
  context.fillStyle = "rgba(0, 0, 0, 0.45)";
  context.beginPath();
  context.rect(0, 0, imageWidth, imageHeight);
  context.rect(crop.x, crop.y, crop.width, crop.height);
  context.fill("evenodd");

  const strokeWidth = Math.max(2, Math.round(Math.max(imageWidth, imageHeight) / 480));
  context.strokeStyle = "#ffffff";
  context.lineWidth = strokeWidth;
  context.strokeRect(crop.x, crop.y, crop.width, crop.height);

  const handleSize = Math.max(8, strokeWidth * 4);
  const half = handleSize / 2;
  const corners = [
    [crop.x, crop.y],
    [crop.x + crop.width, crop.y],
    [crop.x, crop.y + crop.height],
    [crop.x + crop.width, crop.y + crop.height],
  ] as const;
  context.fillStyle = "#ffffff";
  context.strokeStyle = "rgba(0, 0, 0, 0.7)";
  context.lineWidth = Math.max(1, strokeWidth * 0.6);
  for (const [cx, cy] of corners) {
    context.fillRect(cx - half, cy - half, handleSize, handleSize);
    context.strokeRect(cx - half, cy - half, handleSize, handleSize);
  }
  context.restore();
}

function renderAnnotatedCanvas(
  canvas: HTMLCanvasElement,
  image: LoadedImage,
  marks: readonly ScreenMark[],
  crop: CropRect | null = null,
) {
  if (canvas.width !== image.width || canvas.height !== image.height) {
    canvas.width = image.width;
    canvas.height = image.height;
  }
  const context = canvas.getContext("2d");
  if (!context) return;
  context.clearRect(0, 0, image.width, image.height);
  context.drawImage(image.element, 0, 0, image.width, image.height);
  paintScreenMarks(context, marks);
  if (crop) {
    paintCropOverlay(context, image.width, image.height, crop);
  }
}

function loadImageFromDataUrl(dataUrl: string): Promise<LoadedImage | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth || img.width;
      const height = img.naturalHeight || img.height;
      if (width <= 0 || height <= 0) {
        resolve(null);
        return;
      }
      resolve({ element: img, width, height, dataUrl });
    };
    img.onerror = () => resolve(null);
    img.src = dataUrl;
  });
}

function readFileAsDataUrl(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function exportAnnotatedPng(
  image: LoadedImage,
  marks: readonly ScreenMark[],
  crop: CropRect | null = null,
): { readonly base64: string; readonly dataUrl: string; readonly blob: Promise<Blob | null> } {
  const sourceX = crop ? clampInt(crop.x, 0, Math.max(0, image.width - 1)) : 0;
  const sourceY = crop ? clampInt(crop.y, 0, Math.max(0, image.height - 1)) : 0;
  const sourceWidth = crop
    ? Math.max(1, clampInt(crop.width, 1, image.width - sourceX))
    : image.width;
  const sourceHeight = crop
    ? Math.max(1, clampInt(crop.height, 1, image.height - sourceY))
    : image.height;
  const scale = Math.min(
    1,
    MAX_EXPORT_DIMENSION / Math.max(1, sourceWidth),
    MAX_EXPORT_DIMENSION / Math.max(1, sourceHeight),
  );
  const outWidth = Math.max(1, Math.round(sourceWidth * scale));
  const outHeight = Math.max(1, Math.round(sourceHeight * scale));
  const offscreen = document.createElement("canvas");
  offscreen.width = outWidth;
  offscreen.height = outHeight;
  const ctx = offscreen.getContext("2d");
  if (ctx) {
    ctx.save();
    ctx.scale(scale, scale);
    ctx.translate(-sourceX, -sourceY);
    ctx.drawImage(image.element, 0, 0, image.width, image.height);
    paintScreenMarks(ctx, marks);
    ctx.restore();
  }
  const dataUrl = offscreen.toDataURL("image/png");
  const base64 = dataUrl.includes(",") ? (dataUrl.split(",")[1] ?? "") : dataUrl;
  const blob = new Promise<Blob | null>((resolve) => {
    offscreen.toBlob((result) => resolve(result), "image/png");
  });
  return { base64, dataUrl, blob };
}

function botSeatsOf(environment: PanelEnvironment | undefined) {
  if (!environment) return [];
  return environment.seats.filter(
    (seat): seat is Extract<DockSeat, { kind: "bot" }> => seat.kind === "bot",
  );
}

function ScreenAskReplyView({
  sent,
  environment,
  onAskAnother,
  onClose,
}: {
  readonly sent: SentScreenAsk;
  readonly environment: PanelEnvironment | undefined;
  readonly onAskAnother: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const startDraft = useNewThreadHandler();
  const seat = botSeatsOf(environment).find((entry) => entry.bot.id === sent.bot.id);
  const trackedThread =
    seat?.threads.find((thread) => thread.id === sent.threadId) ?? seat?.threads[0] ?? null;
  const trackedThreadId = sent.threadId ?? trackedThread?.id ?? null;
  const trackedRef: ScopedThreadRef | null = trackedThreadId
    ? { environmentId: sent.environmentId, threadId: trackedThreadId }
    : null;
  const detail = useAtomValue(
    trackedRef ? environmentThreadDetails.quietThreadAtom(trackedRef) : EMPTY_DETAIL_ATOM,
  );
  const canOperate = useEnvironmentScope(sent.environmentId, AuthOrchestrationOperateScope);
  const sendTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [followUp, setFollowUp] = useState("");
  const [sendingFollowUp, setSendingFollowUp] = useState(false);
  const [followUpError, setFollowUpError] = useState<string | null>(null);
  const [pendingFollowUps, setPendingFollowUps] = useState<
    readonly { readonly id: string; readonly text: string }[]
  >([]);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const logRef = useRef<HTMLDivElement | null>(null);

  const threadMessages = detail
    ? detail.projection.messages.filter(
        (message) =>
          (message.role === "assistant" || message.role === "user") &&
          DateTime.toEpochMillis(message.updatedAt) >= sent.sentAt - 5_000,
      )
    : [];
  const latestAssistant = threadMessages.findLast((message) => message.role === "assistant");
  const visiblePending = pendingFollowUps.filter(
    (entry) => !threadMessages.some((msg) => msg.id === entry.id),
  );
  const activeRun = trackedThread?.source.activeRunId ?? null;
  const isWorking = Boolean(
    latestAssistant?.streaming || (!latestAssistant && activeRun) || activeRun,
  );
  const hasPendingRuntimeRequest = Boolean(
    trackedThread && (trackedThread.hasPendingApprovals || trackedThread.hasPendingUserInput),
  );
  const desktopScreenAsk =
    typeof window !== "undefined" ? window.desktopBridge?.screenAsk : undefined;

  const speech = useEnvironmentSpeechInput({
    environmentId: sent.environmentId,
    ownerKey: `screen-ask-followup:${sent.environmentId}:${sent.bot.id}`,
    disabled: sendingFollowUp || !canOperate || !trackedRef,
    offerSetup: false,
    readsActivity: false,
    readDraft: () => ({
      text: followUp,
      selection: { start: followUp.length, end: followUp.length },
    }),
    commitDraft: (nextText) => {
      setFollowUp(nextText);
    },
  });

  const scrollSignal = `${threadMessages.length}:${visiblePending.length}:${latestAssistant?.text.length ?? 0}`;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep mini-chat scrolled to the newest message while streaming or sending follow-ups.
  useEffect(() => {
    const el = logRef.current;
    if (!el || !scrollSignal) return;
    el.scrollTop = el.scrollHeight;
  }, [scrollSignal]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Push streaming and completed assistant replies into the Electron floating reply window.
  useEffect(() => {
    if (!desktopScreenAsk?.publishReplies) return;
    const messageId = sent.floatingMessageId;
    const replies: Array<{
      readonly id: string;
      readonly role: "user" | "assistant";
      readonly text: string;
      readonly createdAt: string;
    }> = [
      {
        id: messageId,
        role: "user",
        text: sent.prompt,
        createdAt: new Date(sent.sentAt).toISOString(),
      },
    ];
    for (const msg of threadMessages) {
      if (msg.role === "assistant" && msg.text.trim().length > 0) {
        replies.push({
          id: msg.id,
          role: "assistant",
          text: msg.text,
          createdAt: DateTime.formatIso(msg.updatedAt),
        });
      }
    }
    const status = isWorking ? "streaming" : latestAssistant ? "done" : "streaming";
    void desktopScreenAsk
      .publishReplies({
        serverId: sent.environmentId,
        agentId: sent.bot.id,
        messageId,
        status,
        replies,
      })
      .catch(() => undefined);
  }, [
    desktopScreenAsk,
    isWorking,
    latestAssistant,
    sent.bot.id,
    sent.environmentId,
    sent.floatingMessageId,
    sent.prompt,
    sent.sentAt,
    threadMessages,
  ]);

  const handleCopy = async (id: string, text: string) => {
    if (!text) return;
    const copied = await navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => false);
    if (!copied) {
      toastManager.add({ type: "error", title: gt`Could not copy reply.` });
      return;
    }
    setCopiedId(id);
    window.setTimeout(() => {
      setCopiedId((current) => (current === id ? null : current));
    }, 1_600);
  };

  const handleSendFollowUp = async () => {
    const trimmed = followUp.trim();
    if (!trimmed || sendingFollowUp || !canOperate || !trackedRef || !trackedThread) return;
    const messageId = newMessageId();
    setSendingFollowUp(true);
    setFollowUpError(null);
    const result = await sendTurn({
      environmentId: trackedRef.environmentId,
      input: {
        threadId: trackedRef.threadId,
        message: {
          messageId,
          role: "user",
          text: trimmed,
          attachments: [],
        },
        modelSelection: trackedThread.modelSelection,
        runtimeMode: trackedThread.runtimeMode,
        interactionMode: trackedThread.interactionMode,
        dispatchMode: sent.bot.busyMessageMode === "steer" ? "steer" : "queue",
      },
    });
    setSendingFollowUp(false);
    if (result._tag === "Failure") {
      setFollowUpError(gt`Could not send follow-up message. Please try again.`);
      return;
    }
    setFollowUp("");
    setPendingFollowUps((current) => [...current, { id: messageId, text: trimmed }]);
  };

  const closeWithFloatingReply = () => {
    void desktopScreenAsk?.closeFloatingReply?.().catch(() => undefined);
    onClose();
  };

  const askAnotherWithCleanup = () => {
    void desktopScreenAsk?.closeFloatingReply?.().catch(() => undefined);
    onAskAnother();
  };

  const openFullChat = () => {
    closeWithFloatingReply();
    if (trackedRef && revealThreadPopout(trackedRef)) return;
    void window.desktopBridge?.revealWindow();
    if (trackedRef) {
      void navigate({ to: "/$environmentId/$threadId", params: trackedRef });
    } else {
      void startDraft(scopeProjectRef(sent.environmentId, sent.bot.projectId));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 p-4">
      <div className="flex shrink-0 items-start gap-3 rounded-xl border bg-muted/30 p-3">
        {sent.thumbnailUrl ? (
          <img
            src={sent.thumbnailUrl}
            alt={gt`Annotated screen capture`}
            className="h-16 w-28 shrink-0 rounded-lg border bg-black/5 object-cover"
          />
        ) : null}
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <MemberAvatar
              id={sent.bot.id}
              name={sent.bot.name}
              environmentId={sent.environmentId}
              avatarHue={sent.bot.avatarHue}
              avatarSeed={sent.bot.avatarSeed}
              avatarUrl={sent.bot.avatarUrl}
              className="size-4"
            />
            <span className="font-medium text-foreground">{sent.bot.name}</span>
            <Badge
              variant={isWorking ? "info" : latestAssistant ? "success" : "secondary"}
              size="sm"
            >
              {isWorking ? <T>Working…</T> : latestAssistant ? <T>Replied</T> : <T>Sent</T>}
            </Badge>
          </div>
          <p className="line-clamp-2 whitespace-pre-wrap break-words text-sm">{sent.prompt}</p>
        </div>
      </div>

      {trackedRef ? (
        <div className="flex max-h-52 shrink-0 flex-col gap-2 overflow-y-auto empty:hidden">
          <BrowserTakeoverCard
            target={{
              environmentId: trackedRef.environmentId,
              threads: [{ agentId: sent.bot.id, threadId: trackedRef.threadId }],
              members: [sent.bot],
            }}
          />
          {hasPendingRuntimeRequest ? (
            <MemberRequest threadRef={trackedRef} bot={sent.bot} />
          ) : null}
        </div>
      ) : null}

      <div
        ref={logRef}
        role="log"
        aria-live="polite"
        className="flex min-h-28 flex-1 flex-col gap-2.5 overflow-y-auto rounded-xl border bg-card p-3.5"
      >
        {threadMessages.length > 0 || visiblePending.length > 0 ? (
          <>
            {threadMessages.map((message, index) => {
              const isUser = message.role === "user";
              // Skip duplicating the initial prompt when it's already shown in the top preview card.
              if (index === 0 && isUser && message.text.trim().endsWith(sent.prompt.trim())) {
                return null;
              }
              return (
                <div
                  key={message.id}
                  className={cn(
                    "flex flex-col gap-1 rounded-xl px-3 py-2 text-sm",
                    isUser
                      ? "ml-auto max-w-[85%] bg-primary/10 text-foreground"
                      : "mr-auto w-full bg-muted/40 text-foreground",
                  )}
                >
                  {!isUser ? (
                    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">{sent.bot.name}</span>
                      <div className="flex items-center gap-1.5">
                        {message.streaming ? (
                          <span>
                            <T>Streaming reply…</T>
                          </span>
                        ) : (
                          <>
                            <span className="inline-flex items-center gap-1 text-success">
                              <CheckIcon className="size-3" aria-hidden />
                              <T>Completed</T>
                            </span>
                            {message.text.trim().length > 0 ? (
                              <Button
                                type="button"
                                size="icon-micro"
                                variant="ghost"
                                aria-label={gt`Copy reply`}
                                title={gt`Copy reply`}
                                onClick={() => void handleCopy(message.id, message.text)}
                              >
                                {copiedId === message.id ? (
                                  <CheckIcon className="size-3 text-success" aria-hidden />
                                ) : (
                                  <CopyIcon className="size-3" aria-hidden />
                                )}
                              </Button>
                            ) : null}
                          </>
                        )}
                      </div>
                    </div>
                  ) : null}
                  {isUser ? (
                    <p className="whitespace-pre-wrap break-words">{message.text}</p>
                  ) : (
                    <Suspense
                      fallback={
                        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">
                          {message.text}
                        </p>
                      }
                    >
                      <ChatMarkdown
                        text={message.text}
                        cwd={sent.bot.workspacePath}
                        environmentId={sent.environmentId}
                        threadRef={trackedRef ?? undefined}
                        isStreaming={message.streaming}
                        streamingId={message.id}
                        className="text-sm leading-relaxed"
                      />
                    </Suspense>
                  )}
                </div>
              );
            })}
            {visiblePending.map((entry) => (
              <div
                key={entry.id}
                className="ml-auto max-w-[85%] rounded-xl bg-primary/10 px-3 py-2 text-sm text-foreground opacity-80"
              >
                <p className="whitespace-pre-wrap break-words">{entry.text}</p>
              </div>
            ))}
          </>
        ) : (
          <div className="grid flex-1 place-content-center gap-1 text-center text-xs text-muted-foreground">
            <p className="font-medium text-foreground">
              {isWorking ? (
                <T>
                  <Var>{sent.bot.name}</Var> is looking at your screen…
                </T>
              ) : (
                <T>
                  Sent to <Var>{sent.bot.name}</Var>
                </T>
              )}
            </p>
            <p>
              <T>The reply will appear here automatically, or you can open the full chat thread.</T>
            </p>
          </div>
        )}
      </div>

      {followUpError ? (
        <p role="alert" className="text-xs text-destructive">
          {followUpError}
        </p>
      ) : null}

      {trackedRef && trackedThread && canOperate ? (
        <form
          className="flex shrink-0 items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            speech.submitAfterDictation(() => void handleSendFollowUp());
          }}
        >
          <div className="min-w-0 flex-1">
            <Textarea
              rows={2}
              disabled={sendingFollowUp}
              aria-label={gt`Reply to ${{ name: sent.bot.name }}`}
              placeholder={gt`Ask ${{ name: sent.bot.name }} a follow-up…`}
              value={followUp}
              onChange={(event) => {
                setFollowUp(event.target.value);
                if (followUpError) setFollowUpError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                  event.preventDefault();
                  speech.submitAfterDictation(() => void handleSendFollowUp());
                }
              }}
            />
          </div>
          {speech.available ? (
            <ComposerSpeechControls
              size="compact"
              state={speech.state}
              rawAudio={speech.rawAudio}
              disabled={sendingFollowUp}
              download={speech.download}
              onStart={() => void speech.start()}
              onStop={() => void speech.stop()}
              onCancel={speech.cancel}
              onPrewarm={speech.prewarm}
              onSkipPostProcessing={speech.skipPostProcessing}
            />
          ) : null}
          <Button type="submit" size="sm" disabled={sendingFollowUp || !followUp.trim()}>
            <ArrowUpIcon aria-hidden />
            {sendingFollowUp ? <T>Sending…</T> : <T>Send</T>}
          </Button>
        </form>
      ) : null}

      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t pt-3">
        <Button type="button" size="sm" variant="ghost" onClick={askAnotherWithCleanup}>
          <RotateCcwIcon aria-hidden />
          <T>New screen ask</T>
        </Button>
        <div className="flex items-center gap-2">
          <Button type="button" size="sm" variant="outline" onClick={closeWithFloatingReply}>
            <T>Done</T>
          </Button>
          <Button type="button" size="sm" variant="default" onClick={openFullChat}>
            <ExternalLinkIcon aria-hidden />
            <T>Open full chat</T>
          </Button>
        </div>
      </div>
    </div>
  );
}

function ScreenAskModalContent({
  initialEnvironmentId,
  initialAgentId,
  initialWindowTitle,
  initialImage,
  initialDraft,
  selectionBounds,
  onClose,
}: {
  readonly initialEnvironmentId: EnvironmentId | null;
  readonly initialAgentId: string | null;
  readonly initialWindowTitle: string | null;
  readonly initialImage: ScreenAskInitialImage | null;
  readonly initialDraft: string | null;
  readonly selectionBounds: ScreenAskSelectionBounds | null;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const environments = usePanelEnvironments();
  const defaultEnvId =
    environments.find((env) => env.environmentId === initialEnvironmentId)?.environmentId ??
    environments[0]?.environmentId ??
    null;

  const [selectedEnvId, setSelectedEnvId] = useState<EnvironmentId | null>(defaultEnvId);
  const activeEnvironment =
    environments.find((env) => env.environmentId === selectedEnvId) ?? environments[0];
  const envId = activeEnvironment?.environmentId ?? null;
  const botSeats = botSeatsOf(activeEnvironment);

  const [selectedBotId, setSelectedBotId] = useState<string | null>(initialAgentId);
  const selectedSeat =
    botSeats.find((seat) => seat.bot.id === selectedBotId) ?? botSeats[0] ?? null;
  const targetBot = selectedSeat?.bot ?? null;

  const [tool, setTool] = useState<MarkupTool>("arrow");
  const [color, setColor] = useState<string>(MARKUP_COLORS[0].hex);
  const [marks, setMarks] = useState<readonly ScreenMark[]>([]);
  const [undone, setUndone] = useState<readonly ScreenMark[]>([]);
  const [cropRect, setCropRect] = useState<CropRect | null>(null);
  const [canvasCursor, setCanvasCursor] = useState<string>("crosshair");
  const [loadedImage, setLoadedImage] = useState<LoadedImage | null>(null);
  const [windowTitle, setWindowTitle] = useState<string | null>(initialWindowTitle);
  const [desktopShortcut, setDesktopShortcut] = useState<string>(
    () => getScreenAskShortcutPreference() ?? "off",
  );
  const [capturing, setCapturing] = useState(false);
  const [captureNote, setCaptureNote] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [question, setQuestion] = useState(initialDraft ?? "");
  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const [sent, setSent] = useState<SentScreenAsk | null>(null);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const questionRef = useRef<HTMLTextAreaElement | null>(null);
  const strokeRef = useRef<ActiveStroke | null>(null);
  const cropDragRef = useRef<ActiveCropDrag | null>(null);
  const liveCropRef = useRef<CropRect | null>(null);
  const paintFrameRef = useRef(0);
  const autoCapturedRef = useRef(false);
  const userChangedEnvRef = useRef(false);
  const userChangedBotRef = useRef(false);

  const providers = useAtomValue(
    envId ? serverEnvironment.providersValueAtom(envId) : EMPTY_DETAIL_ATOM,
  );
  const settings = useAtomValue(
    envId ? serverEnvironment.settingsValueAtom(envId) : EMPTY_DETAIL_ATOM,
  );
  const computerUseResult = useAtomValue(
    envId
      ? serverEnvironment.openbotComputerUse({ environmentId: envId, input: {} })
      : EMPTY_DETAIL_ATOM,
  );
  const computerUseSnapshot =
    computerUseResult && AsyncResult.isSuccess(computerUseResult) ? computerUseResult.value : null;
  const canCaptureScreen = useAtomValue(
    envId ? serverEnvironment.openbotComputerUseAction.permissionAtom(envId) : FALSE_ATOM,
  );
  const canUseExtras = useAtomValue(
    envId ? serverEnvironment.openbotAgentExtrasAction.permissionAtom(envId) : FALSE_ATOM,
  );
  const canOperateOrchestration = useEnvironmentScope(envId, AuthOrchestrationOperateScope);

  const runComputerUse = useAtomCommand(serverEnvironment.openbotComputerUseAction, {
    reportFailure: false,
  });
  const runAgentExtras = useAtomCommand(serverEnvironment.openbotAgentExtrasAction, {
    reportFailure: false,
  });
  const sendTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  const speech = useEnvironmentSpeechInput({
    environmentId: envId ?? ("" as EnvironmentId),
    ownerKey: `screen-ask:${envId ?? "none"}`,
    disabled: sending || !envId,
    offerSetup: false,
    readsActivity: false,
    readDraft: () => ({
      text: question,
      selection: { start: question.length, end: question.length },
    }),
    commitDraft: (nextText) => {
      setQuestion(nextText);
    },
  });

  const paintCurrent = useStableCallback(
    (previewMark?: ScreenMark, previewCrop?: CropRect | null) => {
      const canvas = canvasRef.current;
      if (!canvas || !loadedImage) return;
      renderAnnotatedCanvas(
        canvas,
        loadedImage,
        previewMark ? [...marks, previewMark] : marks,
        previewCrop !== undefined ? previewCrop : cropRect,
      );
    },
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Redraw the HTML canvas whenever the screenshot image, markup list, or selection crop changes.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !loadedImage) return;
    renderAnnotatedCanvas(canvas, loadedImage, marks, cropRect);
  }, [loadedImage, marks, cropRect]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel any pending animation frame on unmount.
  useEffect(() => () => window.cancelAnimationFrame(paintFrameRef.current), []);

  const loadImageFile = useStableCallback(async (file: File) => {
    if (!file.type.startsWith("image/")) {
      toastManager.add({ type: "error", title: gt`Choose an image file to annotate.` });
      return;
    }
    const dataUrl = await readFileAsDataUrl(file);
    if (!dataUrl) {
      toastManager.add({ type: "error", title: gt`Could not read the image.` });
      return;
    }
    const next = await loadImageFromDataUrl(dataUrl);
    if (!next) {
      toastManager.add({ type: "error", title: gt`Could not decode the image.` });
      return;
    }
    setLoadedImage(next);
    setMarks([]);
    setUndone([]);
    setCropRect(null);
    setCaptureNote(null);
    setSendError(null);
  });

  const desktopScreenAsk =
    typeof window !== "undefined" ? window.desktopBridge?.screenAsk : undefined;
  const draftHydratedRef = useRef(!desktopScreenAsk?.getDraft);
  const isValidEnvironmentId = useStableCallback((candidate: string) =>
    environments.some((env) => env.environmentId === candidate),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Restore any persisted Screen Ask draft from Electron main process when opening.
  useEffect(() => {
    if (draftHydratedRef.current || !desktopScreenAsk?.getDraft) return;
    let active = true;
    void desktopScreenAsk
      .getDraft()
      .then((saved) => {
        if (!active) return;
        draftHydratedRef.current = true;
        if (!saved) return;
        if (saved.text) {
          setQuestion((current) => (current.length > 0 ? current : saved.text));
        }
        if (
          saved.serverId &&
          !initialEnvironmentId &&
          !userChangedEnvRef.current &&
          isValidEnvironmentId(saved.serverId)
        ) {
          setSelectedEnvId(saved.serverId as EnvironmentId);
        }
        if (saved.agentId && !initialAgentId && !userChangedBotRef.current) {
          setSelectedBotId((current) => current ?? saved.agentId);
        }
      })
      .catch(() => {
        if (active) draftHydratedRef.current = true;
      });
    return () => {
      active = false;
    };
  }, [desktopScreenAsk, initialAgentId, initialEnvironmentId, isValidEnvironmentId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Persist Screen Ask draft text in Electron main process so closing/reopening preserves the in-progress prompt.
  useEffect(() => {
    if (!desktopScreenAsk?.rememberDraft || !draftHydratedRef.current || sent) return;
    void desktopScreenAsk
      .rememberDraft({
        serverId: envId,
        agentId: targetBot?.id ?? null,
        text: question,
      })
      .catch(() => undefined);
  }, [desktopScreenAsk, envId, question, sent, targetBot?.id]);

  const captureFromHost = useStableCallback(async (silentUnavailable: boolean) => {
    if (capturing) return;
    if (desktopScreenAsk && (!envId || !canCaptureScreen)) {
      setCapturing(true);
      setCaptureNote(null);
      const nativeShot = await desktopScreenAsk.captureRegion().catch(() => null);
      setCapturing(false);
      if (nativeShot) {
        const dataUrl = `data:${nativeShot.mimeType};base64,${nativeShot.imageBase64}`;
        const next = await loadImageFromDataUrl(dataUrl);
        if (next) {
          setLoadedImage(next);
          if (nativeShot.windowTitle && !initialWindowTitle) {
            setWindowTitle(nativeShot.windowTitle);
          }
          setMarks([]);
          setUndone([]);
          setSendError(null);
          return;
        }
      }
      if (!silentUnavailable) {
        setCaptureNote(
          gt`Live screen capture is disabled or unavailable. Paste (Cmd/Ctrl+V), drop, or choose a screenshot image instead.`,
        );
      }
      return;
    }
    if (!envId) return;
    if (!canCaptureScreen) {
      if (!silentUnavailable) {
        setCaptureNote(
          gt`Screen capture is unavailable on this connection. Paste, drop, or pick a screenshot below.`,
        );
      }
      return;
    }
    setCapturing(true);
    setCaptureNote(null);
    const [captureResult, windowsResult] = await Promise.all([
      runComputerUse({ environmentId: envId, input: { _tag: "captureScreen" } }),
      runComputerUse({ environmentId: envId, input: { _tag: "listWindows" } }),
    ]);
    setCapturing(false);
    if (
      windowsResult._tag === "Success" &&
      windowsResult.value._tag === "windows" &&
      windowsResult.value.frontmost &&
      !initialWindowTitle
    ) {
      setWindowTitle(windowsResult.value.frontmost);
    }
    if (captureResult._tag === "Success" && captureResult.value._tag === "screenshot") {
      const dataUrl = `data:${captureResult.value.mimeType};base64,${captureResult.value.dataBase64}`;
      const next = await loadImageFromDataUrl(dataUrl);
      if (next) {
        setLoadedImage(next);
        setMarks([]);
        setUndone([]);
        setSendError(null);
        return;
      }
    }
    if (desktopScreenAsk) {
      const fallbackShot = await desktopScreenAsk.captureRegion().catch(() => null);
      if (fallbackShot) {
        const dataUrl = `data:${fallbackShot.mimeType};base64,${fallbackShot.imageBase64}`;
        const next = await loadImageFromDataUrl(dataUrl);
        if (next) {
          setLoadedImage(next);
          if (fallbackShot.windowTitle && !initialWindowTitle) {
            setWindowTitle(fallbackShot.windowTitle);
          }
          setMarks([]);
          setUndone([]);
          setSendError(null);
          return;
        }
      }
    }
    setCaptureNote(
      gt`Live screen capture is disabled or unavailable. Paste (Cmd/Ctrl+V), drop, or choose a screenshot image instead.`,
    );
  });

  const handleDesktopSelectRegion = useStableCallback(() => {
    if (!desktopScreenAsk || sending) return;
    onClose();
    void desktopScreenAsk.openOverlay();
  });

  const handleDesktopShortcutChange = useStableCallback(async (nextValue: string) => {
    if (!desktopScreenAsk) return;
    const accelerator = nextValue === "off" ? null : nextValue;
    const result = await desktopScreenAsk
      .setShortcut(accelerator)
      .catch(() => ({ registered: false, accelerator: null }));
    if (accelerator === null) {
      setScreenAskShortcutPreference(null);
      setDesktopShortcut("off");
      toastManager.add({ type: "success", title: gt`Global Screen Ask hotkey disabled.` });
      return;
    }
    if (result.registered && result.accelerator) {
      setScreenAskShortcutPreference(result.accelerator);
      setDesktopShortcut(result.accelerator);
      toastManager.add({
        type: "success",
        title: gt`Global Screen Ask hotkey set to ${{ shortcut: result.accelerator }}.`,
      });
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Could not register ${{ shortcut: accelerator }}. It may be used by another app.`,
    });
  });

  const captureDisabledByHost = Boolean(
    computerUseSnapshot &&
    (!computerUseSnapshot.allowScreenCapture || computerUseSnapshot.emergencyStopped),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Decode pre-captured desktop overlay image or trigger initial host capture once when opened.
  useEffect(() => {
    if (autoCapturedRef.current) return;
    if (initialImage) {
      autoCapturedRef.current = true;
      const dataUrl = `data:${initialImage.mimeType};base64,${initialImage.imageBase64}`;
      void loadImageFromDataUrl(dataUrl).then((decoded) => {
        if (!decoded) return;
        setLoadedImage(decoded);
        setMarks([]);
        setUndone([]);
        setCaptureNote(null);
        setSendError(null);
      });
      return;
    }
    if (!envId && !desktopScreenAsk) return;
    autoCapturedRef.current = true;
    if (captureDisabledByHost && !desktopScreenAsk) return;
    void captureFromHost(true);
  }, [envId, initialImage, captureDisabledByHost, desktopScreenAsk, captureFromHost]);

  const undoMark = useStableCallback(() => {
    setMarks((current) => {
      const last = current.at(-1);
      if (!last) return current;
      setUndone((previous) => [...previous, last]);
      return current.slice(0, -1);
    });
  });

  const redoMark = useStableCallback(() => {
    setUndone((current) => {
      const last = current.at(-1);
      if (!last) return current;
      setMarks((previous) => [...previous, last]);
      return current.slice(0, -1);
    });
  });

  const clearMarks = () => {
    setMarks([]);
    setUndone([]);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Support clipboard screenshot paste and Cmd/Ctrl+Z undo/redo while the modal is open.
  useEffect(() => {
    const onPaste = (event: ClipboardEvent) => {
      if (sent) return;
      const items = event.clipboardData?.items;
      if (!items) return;
      for (const item of items) {
        if (item.type.startsWith("image/")) {
          const file = item.getAsFile();
          if (file) {
            event.preventDefault();
            void loadImageFile(file);
            return;
          }
        }
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || sending || sent) return;
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable || event.target.closest("input,textarea"))
      ) {
        return;
      }
      const dx = Number(event.key === "ArrowRight") - Number(event.key === "ArrowLeft");
      const dy = Number(event.key === "ArrowDown") - Number(event.key === "ArrowUp");
      if ((dx || dy) && cropRect && loadedImage) {
        event.preventDefault();
        const step = event.altKey ? 10 : 1;
        setCropRect((current) => {
          if (!current) return current;
          if (event.shiftKey) {
            return {
              ...current,
              width: clampInt(
                current.width + dx * step,
                MIN_CROP_SIDE,
                loadedImage.width - current.x,
              ),
              height: clampInt(
                current.height + dy * step,
                MIN_CROP_SIDE,
                loadedImage.height - current.y,
              ),
            };
          }
          return shiftCropRect(
            current,
            dx * step,
            dy * step,
            loadedImage.width,
            loadedImage.height,
          );
        });
        return;
      }
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key !== "z" && key !== "y") return;
      event.preventDefault();
      if (event.shiftKey || key === "y") redoMark();
      else undoMark();
    };
    window.addEventListener("paste", onPaste);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [cropRect, loadedImage, loadImageFile, redoMark, sending, sent, undoMark]);

  const canvasPoint = (
    event: React.PointerEvent<HTMLCanvasElement>,
    bounds: DOMRect,
  ): CanvasPoint => {
    if (!loadedImage || bounds.width <= 0 || bounds.height <= 0) return { x: 0, y: 0 };
    const ratioX = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width));
    const ratioY = Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height));
    return {
      x: Math.round(loadedImage.width * ratioX),
      y: Math.round(loadedImage.height * ratioY),
    };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (
      sending ||
      !loadedImage ||
      strokeRef.current ||
      cropDragRef.current ||
      !event.isPrimary ||
      event.button !== 0
    ) {
      return;
    }
    event.preventDefault();
    const canvas = event.currentTarget;
    canvas.setPointerCapture(event.pointerId);
    const bounds = canvas.getBoundingClientRect();
    const start = canvasPoint(event, bounds);

    if (tool === "crop") {
      const scale = loadedImage.width / Math.max(1, bounds.width);
      const grab = detectCropHandle(cropRect, start, CROP_CORNER_GRAB_PX * scale);
      liveCropRef.current = cropRect;
      cropDragRef.current = {
        pointerId: event.pointerId,
        bounds,
        mode: grab ? grab.mode : "draw",
        start,
        original: cropRect,
        anchor: grab ? grab.anchor : start,
        moved: false,
      };
      return;
    }

    const weight = Math.max(2, (loadedImage.width / Math.max(1, bounds.width)) * 3.2);
    strokeRef.current = {
      pointerId: event.pointerId,
      bounds,
      tool,
      color,
      start,
      end: start,
      points: [],
      weight,
    };
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const activeCrop = cropDragRef.current;
    if (activeCrop) {
      if (activeCrop.pointerId !== event.pointerId || !loadedImage) return;
      const point = canvasPoint(event, activeCrop.bounds);
      const dx = point.x - activeCrop.start.x;
      const dy = point.y - activeCrop.start.y;
      if (!activeCrop.moved && Math.hypot(dx, dy) < 4) return;
      activeCrop.moved = true;
      const nextRect =
        activeCrop.mode === "move" && activeCrop.original
          ? shiftCropRect(activeCrop.original, dx, dy, loadedImage.width, loadedImage.height)
          : cropRectBetween(
              activeCrop.anchor ?? activeCrop.start,
              point,
              loadedImage.width,
              loadedImage.height,
            );
      liveCropRef.current = nextRect;
      if (!paintFrameRef.current) {
        paintFrameRef.current = window.requestAnimationFrame(() => {
          paintFrameRef.current = 0;
          paintCurrent(undefined, liveCropRef.current);
        });
      }
      return;
    }

    const active = strokeRef.current;
    if (!active) {
      if (tool === "crop" && loadedImage && cropRect) {
        const bounds = event.currentTarget.getBoundingClientRect();
        const scale = loadedImage.width / Math.max(1, bounds.width);
        const grab = detectCropHandle(
          cropRect,
          canvasPoint(event, bounds),
          CROP_CORNER_GRAB_PX * scale,
        );
        setCanvasCursor(grab?.cursor ?? "crosshair");
      } else if (canvasCursor !== "crosshair") {
        setCanvasCursor("crosshair");
      }
      return;
    }
    if (active.pointerId !== event.pointerId) return;
    const end = canvasPoint(event, active.bounds);
    if (active.end.x === end.x && active.end.y === end.y) return;
    if (active.tool === "pen" || active.tool === "highlight") {
      active.points.push(active.end);
    }
    active.end = end;
    if (!paintFrameRef.current) {
      paintFrameRef.current = window.requestAnimationFrame(() => {
        paintFrameRef.current = 0;
        const live = strokeRef.current;
        if (!live) return;
        paintCurrent({
          tool: live.tool,
          color: live.color,
          start: live.start,
          end: live.end,
          points: [...live.points],
          weight: live.weight,
        });
      });
    }
  };

  const finishStroke = (event: React.PointerEvent<HTMLCanvasElement>, commit: boolean) => {
    const activeCrop = cropDragRef.current;
    if (activeCrop) {
      if (activeCrop.pointerId !== event.pointerId) return;
      if (commit) handlePointerMove(event);
      const nextCrop = liveCropRef.current;
      cropDragRef.current = null;
      liveCropRef.current = null;
      window.cancelAnimationFrame(paintFrameRef.current);
      paintFrameRef.current = 0;
      if (
        commit &&
        activeCrop.moved &&
        nextCrop &&
        nextCrop.width >= MIN_CROP_SIDE &&
        nextCrop.height >= MIN_CROP_SIDE
      ) {
        setCropRect(nextCrop);
      } else {
        paintCurrent();
      }
      return;
    }

    const active = strokeRef.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (commit) handlePointerMove(event);
    strokeRef.current = null;
    window.cancelAnimationFrame(paintFrameRef.current);
    paintFrameRef.current = 0;
    if (!commit) {
      paintCurrent();
      return;
    }
    const dx = active.end.x !== active.start.x;
    const dy = active.end.y !== active.start.y;
    const freeform =
      active.tool === "arrow" || active.tool === "pen" || active.tool === "highlight";
    if (freeform ? dx || dy || active.points.length > 0 : dx && dy) {
      const mark: ScreenMark = {
        tool: active.tool,
        color: active.color,
        start: active.start,
        end: active.end,
        points: [...active.points],
        weight: active.weight,
      };
      setMarks((current) => [...current, mark]);
      setUndone([]);
    } else {
      paintCurrent();
    }
  };

  const handleSend = async () => {
    const promptText = question.trim();
    if (sending || !envId || !targetBot || !promptText) return;
    setSending(true);
    setSendError(null);

    const exported = loadedImage ? exportAnnotatedPng(loadedImage, marks, cropRect) : null;
    const sentAt = nowEpochMs();
    const isRealOpenBot = !targetBot.id.startsWith("code:");

    const openFloatingReply = async (floatingMessageId: string) => {
      if (!desktopScreenAsk?.showFloatingReply) return;
      const bounds = selectionBounds ?? {
        x: Math.max(40, Math.round(window.screenX + window.outerWidth / 2 - 200)),
        y: Math.max(40, Math.round(window.screenY + 120)),
        width: 400,
        height: 260,
      };
      const shown = await desktopScreenAsk
        .showFloatingReply({
          serverId: envId,
          agentId: targetBot.id,
          messageId: floatingMessageId,
          title: targetBot.name,
          selection: bounds,
        })
        .catch(() => false);
      if (!shown || !desktopScreenAsk.publishReplies) return;
      await desktopScreenAsk
        .publishReplies({
          serverId: envId,
          agentId: targetBot.id,
          messageId: floatingMessageId,
          status: "streaming",
          replies: [
            {
              id: floatingMessageId,
              role: "user",
              text: promptText,
              createdAt: new Date(sentAt).toISOString(),
            },
          ],
        })
        .catch(() => undefined);
    };

    if (canUseExtras && isRealOpenBot) {
      const result = await runAgentExtras({
        environmentId: envId,
        input: {
          _tag: "screenAsk",
          agentId: targetBot.id,
          prompt: promptText,
          ...(exported && exported.base64.length > 0
            ? { imageBase64: exported.base64, mimeType: "image/png" }
            : {}),
          ...(windowTitle ? { windowTitle } : {}),
        },
      });
      if (result._tag === "Success" && result.value._tag === "screenAsk" && result.value.accepted) {
        const floatingMessageId = result.value.deliveryId ?? randomUUID();
        if (desktopScreenAsk?.clearDraft) {
          void desktopScreenAsk.clearDraft().catch(() => undefined);
        }
        await openFloatingReply(floatingMessageId);
        setSending(false);
        setSent({
          environmentId: envId,
          bot: targetBot,
          prompt: promptText,
          thumbnailUrl: exported?.dataUrl ?? null,
          sentAt,
          threadId: selectedSeat?.threads[0]?.id ?? null,
          floatingMessageId,
        });
        return;
      }
    }

    if (!canOperateOrchestration) {
      setSending(false);
      setSendError(gt`This connection cannot send messages to the selected bot.`);
      return;
    }

    const selection =
      targetBot.modelSelection == null && providers && settings
        ? resolveProjectDefaultProviderModelSelection(providers, settings, targetBot.projectId)
        : targetBot.modelSelection;
    if (!selection) {
      setSending(false);
      setSendError(gt`Choose a model for this bot in Settings first.`);
      return;
    }

    let uploadedAttachments: ReturnType<typeof getUploadedAttachments> = [];
    let stagedId: string | null = null;
    if (exported) {
      const pngBlob = await exported.blob;
      if (pngBlob) {
        const file = new File([pngBlob], "screen-ask.png", { type: "image/png" });
        const staged = {
          type: "image" as const,
          id: randomUUID(),
          name: file.name,
          mimeType: file.type,
          sizeBytes: file.size,
          previewUrl: exported.dataUrl,
          file,
        };
        stagedId = staged.id;
        startAttachmentUpload({ environmentId: envId, image: staged });
        await awaitAttachmentUploads([staged.id]);
        uploadedAttachments = getUploadedAttachments({
          environmentId: envId,
          images: [staged],
        });
      }
    }

    if (uploadedAttachments === null) {
      if (stagedId) releaseAttachmentUpload(stagedId);
      setSending(false);
      setSendError(gt`Could not upload the annotated screenshot.`);
      return;
    }

    const existingThread = selectedSeat?.threads[0] ?? null;
    const threadId = existingThread?.id ?? newThreadId();
    const sentMessageId = newMessageId();
    const messageText = windowTitle ? `[Screen: ${windowTitle}]\n${promptText}` : promptText;
    const turnResult = await sendTurn({
      environmentId: envId,
      input: {
        threadId,
        message: {
          messageId: sentMessageId,
          role: "user",
          text: messageText,
          attachments: uploadedAttachments,
        },
        modelSelection: existingThread?.modelSelection ?? selection,
        runtimeMode: existingThread?.runtimeMode ?? targetBot.runtimeMode,
        interactionMode: "default",
        ...(existingThread
          ? { dispatchMode: targetBot.busyMessageMode === "steer" ? "steer" : "queue" }
          : {
              bootstrap: {
                createThread: {
                  projectId: targetBot.projectId,
                  title: promptText.slice(0, 100),
                  modelSelection: selection,
                  runtimeMode: targetBot.runtimeMode,
                  interactionMode: "default",
                  branch: null,
                  worktreePath: null,
                  createdAt: new Date().toISOString(),
                },
              },
            }),
      },
    });
    if (stagedId) releaseAttachmentUpload(stagedId);
    if (turnResult._tag === "Failure") {
      setSending(false);
      setSendError(gt`Could not send your screen question. Please try again.`);
      return;
    }
    if (desktopScreenAsk?.clearDraft) {
      void desktopScreenAsk.clearDraft().catch(() => undefined);
    }
    await openFloatingReply(sentMessageId);
    setSending(false);
    setSent({
      environmentId: envId,
      bot: targetBot,
      prompt: promptText,
      thumbnailUrl: exported?.dataUrl ?? null,
      sentAt,
      threadId,
      floatingMessageId: sentMessageId,
    });
  };

  const tools: ReadonlyArray<{
    readonly id: MarkupTool;
    readonly label: string;
    readonly icon: typeof ArrowUpIcon;
  }> = [
    {
      id: "crop",
      label: gt`Select region (move, resize, or nudge with arrow keys)`,
      icon: CropIcon,
    },
    { id: "arrow", label: gt`Arrow`, icon: ArrowUpIcon },
    { id: "box", label: gt`Rectangle`, icon: SquareIcon },
    { id: "pen", label: gt`Draw`, icon: PencilIcon },
    { id: "highlight", label: gt`Highlight`, icon: HighlighterIcon },
    { id: "cover", label: gt`Redact`, icon: EyeOffIcon },
  ];

  const colorLabels: Record<(typeof MARKUP_COLORS)[number]["id"], string> = {
    red: gt`Red`,
    amber: gt`Amber`,
    blue: gt`Blue`,
    green: gt`Green`,
    white: gt`White`,
  };
  const effectiveCaptureNote =
    captureNote ??
    (captureDisabledByHost
      ? gt`Screen capture is turned off in Computer Use settings. Paste, drop, or choose a screenshot image instead.`
      : null);

  const shortcutHint = formatAcceleratorHint(desktopShortcut);

  const handleCloseModal = () => {
    if (sent) {
      void desktopScreenAsk?.closeFloatingReply?.().catch(() => undefined);
    }
    onClose();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) handleCloseModal();
      }}
    >
      <DialogPopup
        showCloseButton={false}
        className="flex h-[min(88dvh,780px)] flex-col overflow-hidden sm:max-w-4xl"
        onSubmit={(event) => event.stopPropagation()}
      >
        <header className="flex shrink-0 flex-wrap items-center gap-2 border-b px-4 py-2.5">
          <ScanIcon className="size-4 shrink-0 text-primary" aria-hidden />
          <DialogTitle>
            <T>Screen Ask</T>
          </DialogTitle>
          {shortcutHint ? (
            <Badge variant="outline" size="sm">
              {shortcutHint}
            </Badge>
          ) : null}
          {windowTitle ? (
            <Badge variant="secondary" size="sm">
              <span className="max-w-48 truncate">{windowTitle}</span>
            </Badge>
          ) : null}
          <div className="min-w-0 flex-1" />
          {!sent ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {desktopScreenAsk ? (
                <>
                  <Button
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={capturing || sending}
                    onClick={handleDesktopSelectRegion}
                  >
                    <CropIcon aria-hidden />
                    <T>Select region</T>
                  </Button>
                  <Select
                    value={desktopShortcut}
                    onValueChange={(value) => {
                      if (value !== null) {
                        void handleDesktopShortcutChange(value);
                      }
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      className="w-auto min-w-0"
                      aria-label={gt`Global Screen Ask hotkey`}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value="CommandOrControl+Shift+A">
                        {isMacPlatform(navigator.platform) ? "⌘⇧A" : "Ctrl+Shift+A"}
                      </SelectItem>
                      <SelectItem value="CommandOrControl+Shift+S">
                        {isMacPlatform(navigator.platform) ? "⌘⇧S" : "Ctrl+Shift+S"}
                      </SelectItem>
                      <SelectItem value="Alt+Shift+A">
                        {isMacPlatform(navigator.platform) ? "⌥⇧A" : "Alt+Shift+A"}
                      </SelectItem>
                      <SelectItem value="off">
                        <T>Hotkey off</T>
                      </SelectItem>
                    </SelectPopup>
                  </Select>
                </>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={capturing || sending || (!envId && !desktopScreenAsk)}
                onClick={() => void captureFromHost(false)}
              >
                <CameraIcon aria-hidden />
                {capturing ? <T>Capturing…</T> : <T>Capture screen</T>}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                disabled={sending}
                onClick={() => fileInputRef.current?.click()}
              >
                <ImagePlusIcon aria-hidden />
                <T>Choose image</T>
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                hidden
                aria-label={gt`Choose screenshot image`}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void loadImageFile(file);
                }}
              />
            </div>
          ) : null}
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Close`}
            disabled={sending}
            onClick={handleCloseModal}
          >
            <XIcon aria-hidden />
          </Button>
        </header>

        {sent ? (
          <ScreenAskReplyView
            sent={sent}
            environment={activeEnvironment}
            onAskAnother={() => {
              setSent(null);
              setQuestion("");
              setSendError(null);
              window.requestAnimationFrame(() => questionRef.current?.focus());
            }}
            onClose={onClose}
          />
        ) : (
          <div
            className={cn(
              "flex min-h-0 flex-1 flex-col gap-3 p-4",
              isDragOver && "bg-primary/5 ring-2 ring-primary/40 ring-inset",
            )}
            onDragOver={(event) => {
              if (event.dataTransfer.types.includes("Files")) {
                event.preventDefault();
                setIsDragOver(true);
              }
            }}
            onDragLeave={() => setIsDragOver(false)}
            onDrop={(event) => {
              setIsDragOver(false);
              const file = Array.from(event.dataTransfer.files).find((candidate) =>
                candidate.type.startsWith("image/"),
              );
              if (!file) return;
              event.preventDefault();
              void loadImageFile(file);
            }}
          >
            {loadedImage ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border bg-muted/40 px-2.5 py-1.5">
                <div
                  role="toolbar"
                  aria-label={gt`Markup tools`}
                  className="flex flex-wrap items-center gap-1"
                >
                  {tools.map((entry) => {
                    const Icon = entry.icon;
                    return (
                      <Button
                        key={entry.id}
                        type="button"
                        size="icon-xs"
                        variant={tool === entry.id ? "secondary" : "ghost"}
                        aria-label={entry.label}
                        title={entry.label}
                        aria-pressed={tool === entry.id}
                        disabled={sending}
                        onClick={() => setTool(entry.id)}
                      >
                        <Icon aria-hidden />
                      </Button>
                    );
                  })}
                </div>

                <div
                  role="group"
                  aria-label={gt`Markup color`}
                  className="flex items-center gap-1.5"
                >
                  {MARKUP_COLORS.map((swatch) => (
                    <button
                      key={swatch.id}
                      type="button"
                      disabled={sending || tool === "cover"}
                      aria-label={colorLabels[swatch.id]}
                      aria-pressed={color === swatch.hex}
                      onClick={() => setColor(swatch.hex)}
                      className={cn(
                        "size-4 cursor-pointer rounded-full border border-border/80 transition-transform disabled:cursor-not-allowed disabled:opacity-40",
                        color === swatch.hex &&
                          "scale-110 ring-2 ring-ring ring-offset-1 ring-offset-background",
                      )}
                      style={{ backgroundColor: swatch.hex }}
                    />
                  ))}
                </div>

                <div className="flex items-center gap-1">
                  {cropRect ? (
                    <>
                      <Badge variant="secondary" size="sm">
                        {cropRect.width} × {cropRect.height}
                      </Badge>
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={sending}
                        onClick={() => setCropRect(null)}
                      >
                        <XIcon aria-hidden />
                        <T>Reset region</T>
                      </Button>
                    </>
                  ) : null}
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Undo`}
                    title={gt`Undo`}
                    disabled={sending || marks.length === 0}
                    onClick={undoMark}
                  >
                    <Undo2Icon aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost"
                    aria-label={gt`Redo`}
                    title={gt`Redo`}
                    disabled={sending || undone.length === 0}
                    onClick={redoMark}
                  >
                    <Redo2Icon aria-hidden />
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    disabled={sending || marks.length === 0}
                    onClick={clearMarks}
                  >
                    <Trash2Icon aria-hidden />
                    <T>Clear</T>
                  </Button>
                </div>
              </div>
            ) : null}

            <div className="relative flex min-h-48 flex-1 items-center justify-center overflow-hidden rounded-xl border bg-muted/20 p-2">
              {loadedImage ? (
                <canvas
                  ref={canvasRef}
                  aria-label={gt`Annotated screen preview`}
                  className="max-h-full max-w-full touch-none rounded-lg border border-border/60 shadow-xs"
                  style={{ cursor: canvasCursor }}
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={(event) => finishStroke(event, true)}
                  onPointerCancel={(event) => finishStroke(event, false)}
                  onLostPointerCapture={(event) => finishStroke(event, false)}
                  onContextMenu={(event) => event.preventDefault()}
                />
              ) : (
                <div className="flex max-w-sm flex-col items-center gap-2.5 p-6 text-center">
                  <ClipboardPasteIcon className="size-8 text-muted-foreground/70" aria-hidden />
                  <p className="text-sm font-medium">
                    {capturing ? <T>Capturing screen…</T> : <T>No screenshot loaded yet</T>}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {effectiveCaptureNote ?? (
                      <T>
                        Capture your screen, paste an image from your clipboard, or drag and drop a
                        screenshot here to annotate it.
                      </T>
                    )}
                  </p>
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={capturing || !envId}
                      onClick={() => void captureFromHost(false)}
                    >
                      <CameraIcon aria-hidden />
                      <T>Capture screen</T>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      onClick={() => fileInputRef.current?.click()}
                    >
                      <ImagePlusIcon aria-hidden />
                      <T>Pick image</T>
                    </Button>
                  </div>
                </div>
              )}
            </div>

            {effectiveCaptureNote && loadedImage ? (
              <p className="text-xs text-muted-foreground">{effectiveCaptureNote}</p>
            ) : null}
            {sendError ? (
              <p role="alert" className="text-xs text-destructive">
                {sendError}
              </p>
            ) : null}

            <form
              className="flex shrink-0 flex-col gap-2 border-t pt-3"
              onSubmit={(event) => {
                event.preventDefault();
                void handleSend();
              }}
            >
              <div className="flex flex-wrap items-center gap-2">
                {environments.length > 1 && envId ? (
                  <div className="w-40">
                    <Select
                      value={envId}
                      onValueChange={(nextId) => {
                        if (nextId) {
                          userChangedEnvRef.current = true;
                          setSelectedEnvId(nextId);
                          setSelectedBotId(null);
                        }
                      }}
                    >
                      <SelectTrigger size="sm" aria-label={gt`Environment`}>
                        <SelectValue>{activeEnvironment?.label}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup>
                        {environments.map((env) => (
                          <SelectItem key={env.environmentId} value={env.environmentId}>
                            {env.label}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>
                ) : null}

                <div className="w-52">
                  <Select
                    value={targetBot?.id ?? ""}
                    disabled={botSeats.length === 0 || sending}
                    onValueChange={(nextBotId) => {
                      if (nextBotId) {
                        userChangedBotRef.current = true;
                        setSelectedBotId(nextBotId);
                      }
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Target bot`}>
                      <SelectValue>
                        {targetBot && envId ? (
                          <span className="flex items-center gap-1.5 truncate">
                            <MemberAvatar
                              id={targetBot.id}
                              name={targetBot.name}
                              environmentId={envId}
                              avatarHue={targetBot.avatarHue}
                              avatarSeed={targetBot.avatarSeed}
                              avatarUrl={targetBot.avatarUrl}
                              className="size-4"
                            />
                            <span className="truncate">{targetBot.name}</span>
                          </span>
                        ) : (
                          gt`Choose a bot`
                        )}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {botSeats.map((seat) => (
                        <SelectItem key={seat.bot.id} value={seat.bot.id}>
                          <span className="flex items-center gap-2">
                            <MemberAvatar
                              id={seat.bot.id}
                              name={seat.bot.name}
                              environmentId={seat.environmentId}
                              avatarHue={seat.bot.avatarHue}
                              avatarSeed={seat.bot.avatarSeed}
                              avatarUrl={seat.bot.avatarUrl}
                              className="size-4"
                            />
                            <span className="truncate">{seat.bot.name}</span>
                          </span>
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>

                {marks.length > 0 ? (
                  <span className="text-xs text-muted-foreground">
                    <T>
                      <Var>{marks.length}</Var> annotations
                    </T>
                  </span>
                ) : null}
              </div>

              <div className="flex items-end gap-2">
                <div className="min-w-0 flex-1">
                  <Textarea
                    ref={questionRef}
                    rows={2}
                    disabled={sending || !targetBot}
                    aria-label={gt`Ask about this screen`}
                    placeholder={
                      targetBot
                        ? gt`Ask ${{ name: targetBot.name }} about what is on your screen…`
                        : gt`Add a bot to ask about your screen…`
                    }
                    value={question}
                    onChange={(event) => {
                      setQuestion(event.target.value);
                      if (sendError) setSendError(null);
                    }}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        !event.shiftKey &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault();
                        speech.submitAfterDictation(() => void handleSend());
                      }
                    }}
                  />
                </div>
                {speech.available ? (
                  <ComposerSpeechControls
                    size="compact"
                    state={speech.state}
                    rawAudio={speech.rawAudio}
                    disabled={sending}
                    download={speech.download}
                    onStart={() => void speech.start()}
                    onStop={() => void speech.stop()}
                    onCancel={speech.cancel}
                    onPrewarm={speech.prewarm}
                    onSkipPostProcessing={speech.skipPostProcessing}
                  />
                ) : null}
                <Button
                  type="submit"
                  size="sm"
                  disabled={sending || !targetBot || !question.trim()}
                >
                  <ArrowUpIcon aria-hidden />
                  {sending ? <T>Sending…</T> : <T>Send</T>}
                </Button>
              </div>
            </form>
          </div>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function ScreenAskModal() {
  const screenAsk = useScreenAskState();
  const [welcomeDismissed, setWelcomeDismissed] = useState(false);
  if (!screenAsk.open) return null;
  if (!welcomeDismissed && needsShortcutWelcome()) {
    return <ScreenShortcutWelcome onDismiss={() => setWelcomeDismissed(true)} />;
  }
  return (
    <ScreenAskModalContent
      key={screenAsk.sessionKey}
      initialEnvironmentId={screenAsk.environmentId}
      initialAgentId={screenAsk.agentId}
      initialWindowTitle={screenAsk.windowTitle}
      initialImage={screenAsk.initialImage}
      initialDraft={screenAsk.initialDraft}
      selectionBounds={screenAsk.selectionBounds}
      onClose={closeScreenAsk}
    />
  );
}

export function ScreenAskHost() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Register in-app saved Screen Ask shortcut and Electron desktop Screen Ask global hotkey + overlay trigger listener.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      const savedShortcut = getScreenAskShortcutPreference();
      if (!matchesAccelerator(event, savedShortcut)) return;
      event.preventDefault();
      toggleScreenAsk();
    };
    window.addEventListener("keydown", onKeyDown);

    const desktopScreenAsk = window.desktopBridge?.screenAsk;
    let disposeTrigger: (() => void) | undefined;
    if (desktopScreenAsk) {
      const preferred = getScreenAskShortcutPreference();
      void desktopScreenAsk.setShortcut(preferred).catch(() => {});
      disposeTrigger = desktopScreenAsk.onTrigger((payload) => {
        openScreenAsk({
          windowTitle: payload.windowTitle,
          initialImage: {
            imageBase64: payload.imageBase64,
            mimeType: payload.mimeType,
          },
          ...(payload.draft !== undefined ? { initialDraft: payload.draft } : {}),
          ...(payload.bounds !== undefined ? { selectionBounds: payload.bounds } : {}),
        });
      });
    }

    return () => {
      window.removeEventListener("keydown", onKeyDown);
      disposeTrigger?.();
    };
  }, []);

  return <ScreenAskModal />;
}

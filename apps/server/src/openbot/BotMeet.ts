import * as NodeModule from "node:module";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import {
  DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS,
  OpenBotChannelError,
  type OpenBotMeetAction,
  type OpenBotMeetCall,
  type OpenBotMeetCallStatus,
  type OpenBotMeetModelSettings,
  type OpenBotMeetResult,
  type OpenBotMeetSnapshot,
} from "@t3tools/contracts";
import { redactRoutineError } from "@t3tools/openbot-vendor";
import * as Clock from "effect/Clock";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import type { Browser, BrowserContext, Page } from "playwright-core";
import { SpeechService } from "../speech/SpeechService.ts";
import {
  type BotMeetAvatarConfig,
  buildSavedMeetingContext,
  findRetryInvite,
  isMeetRetryMessage,
  MEET_STATUS,
  meetAction,
  MeetChatReplies,
  meetCode,
  meetCommand,
  MeetDiscussion,
  type MeetEntry,
  type MeetGenerateReplyFn,
  type MeetHistoryMessage,
  type MeetSaveAttachmentFn,
  type MeetSearchWebFn,
  MeetWork,
  type MeetWorkMessage,
  removedMeetCommand,
  resolveMeetAvatar,
  sanitizeMeetGuestName,
} from "./BotMeetAssistant.ts";

export {
  addressedTo,
  buildSavedMeetingContext,
  cancelMeetRequest,
  changeMeetRequest,
  findRetryInvite,
  formatNotes,
  isMeetRetryMessage,
  makeMeetFile,
  MEET_AVATAR_FPS,
  MEET_RETRY_WINDOW_MS,
  MEET_STATUS,
  meetAction,
  MeetChatReplies,
  meetCode,
  meetCommand,
  MeetDiscussion,
  MeetFileRequest,
  meetingContext,
  MeetNotes,
  MeetWork,
  mentionedInMeetChat,
  noteExcerpts,
  notesPrompt,
  publicQuery,
  removedMeetCommand,
  resolveMeetAvatar,
  reviseInOneBreath,
  sanitizeMeetGuestName,
  XLSX_MIME_TYPE,
  type BotMeetAvatarConfig,
  type MeetChange,
  type MeetCommandAction,
  type MeetEntry,
  type MeetFile,
  type MeetFlatFrame,
  type MeetGenerateReplyFn,
  type MeetHistoryMessage,
  type MeetPlushEye,
  type MeetReplyPort,
  type MeetRequest,
  type MeetSaveAttachmentFn,
  type MeetSavedFileRecord,
  type MeetSearchWebFn,
  type MeetWorkMessage,
  type MeetWorkOptions,
  type ResolvedMeetAvatar,
} from "./BotMeetAssistant.ts";

const decodeUnknownJson = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Unknown));
const encodeUnknownJson = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));

const requirePlaywright = NodeModule.createRequire(import.meta.url);
const loadPlaywright = (): typeof import("playwright-core") =>
  requirePlaywright("playwright-core") as typeof import("playwright-core");

const OPENBOT_MEET_DEFAULT_MODELS = [
  "whisper-tiny",
  "whisper-base",
  "whisper-small",
  "whisper-large-v3-turbo",
  "server-default",
] as const;

const DEFAULT_MEET_MODEL_ID = "whisper-base";
const MAX_TRANSCRIPT_ENTRIES = 1_000;
const MAX_STORED_CALLS = 100;
const MAX_STORED_HISTORIES = 50;
const MAX_PCM_BYTES = 400_000;
const MAX_QUEUED_SEGMENTS = 8;
const MEET_POLL_INTERVAL_MS = 150;
const MEET_ROOM_POLL_INTERVAL_MS = 500;
const MEET_FORM_TIMEOUT_MS = 45_000;
const MEET_ADMIT_TIMEOUT_MS = 180_000;
const MEET_ALONE_GRACE_MS = 10_000;
const MEET_LEAVE_DRAIN_TIMEOUT_MS = 5_000;
const MEET_LEAVE_CONFIRM_TIMEOUT_MS = 3_500;
const MEET_SWITCH_MODEL_TIMEOUT_MS = 3_000;
const MEET_ORIGIN = "https://meet.google.com";

const MEET_CODE_PATTERN = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/u;
const MEET_URL_PATTERN =
  /^https?:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[/?#].*)?$/iu;

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isActiveCallStatus = (status: OpenBotMeetCallStatus): boolean =>
  status === "joining" || status === "waiting-admit" || status === "joined";

const isTerminalCallStatus = (status: OpenBotMeetCallStatus): boolean =>
  status === "ended" || status === "declined" || status === "failed";

export function extractGoogleMeetCode(codeOrUrl: string): string | null {
  const trimmed = codeOrUrl.trim().toLowerCase();
  if (MEET_CODE_PATTERN.test(trimmed)) return trimmed;
  const match = MEET_URL_PATTERN.exec(codeOrUrl.trim());
  return match?.[1]?.toLowerCase() ?? null;
}

export interface BotMeetAudioSegment {
  readonly pcm16: Uint8Array;
  readonly speaker: string | null;
  readonly gap?: boolean;
}

export interface BotMeetTextEvent {
  readonly id?: string;
  readonly speaker: string;
  readonly text: string;
  readonly source: "caption" | "chat";
}

export interface BotMeetDriverCallbacks {
  readonly onStatus: (status: OpenBotMeetCallStatus, error?: string | null) => Effect.Effect<void>;
  readonly onAudioSegment: (segment: BotMeetAudioSegment) => Effect.Effect<void>;
  readonly onTextEvent: (event: BotMeetTextEvent) => Effect.Effect<void>;
  readonly onAmbiguousNames?: (names: readonly string[]) => Effect.Effect<void>;
  readonly onGap?: () => Effect.Effect<void>;
}

export interface BotMeetSessionHandle {
  readonly switchModel?: () => Effect.Effect<number | null>;
  readonly setThinking?: (active: boolean) => Effect.Effect<void>;
  readonly pendingInput?: (speaker: string) => Effect.Effect<boolean>;
  readonly postReply?: (
    text: string,
    requester?: string,
  ) => Effect.Effect<void, OpenBotChannelError>;
  readonly close: () => Effect.Effect<void>;
}

export interface BotMeetJoinRequest {
  readonly callId: string;
  readonly agentId: string;
  readonly code: string;
  readonly url: string;
  readonly guestName: string;
  readonly modelId: string;
  readonly avatar: BotMeetAvatarConfig;
}

export interface BotMeetBrowserDriver {
  readonly join: (
    request: BotMeetJoinRequest,
    callbacks: BotMeetDriverCallbacks,
  ) => Effect.Effect<BotMeetSessionHandle, OpenBotChannelError>;
}

export type BotMeetTranscriber = (
  pcm16: Uint8Array,
  modelId?: string,
) => Effect.Effect<string, OpenBotChannelError>;

export interface BotMeetSummaryEvent {
  readonly callId: string;
  readonly agentId: string;
  readonly threadId: string | null;
  readonly summary: string;
  readonly itemType: "meet-summary";
}

export interface BotMeetStatusEvent {
  readonly callId: string;
  readonly agentId: string;
  readonly text: string;
}

export type BotMeetAvatarResolver = (
  agentId: string,
) => Effect.Effect<BotMeetAvatarConfig | null> | BotMeetAvatarConfig | null;

export interface BotMeetModelCatalog {
  readonly availableModels: () =>
    | readonly string[]
    | Effect.Effect<readonly string[], OpenBotChannelError>;
  readonly serverModelName?: () => string | null;
}

export interface BotMeetAssistantHooks {
  readonly clean?: (text: string) => string;
  readonly generateReply?: MeetGenerateReplyFn;
  readonly searchWeb?: MeetSearchWebFn;
  readonly saveAttachment?: MeetSaveAttachmentFn;
  readonly ensureThread?: (input: {
    readonly agentId: string;
    readonly title: string;
    readonly archived: boolean;
  }) => Effect.Effect<string, OpenBotChannelError> | string;
  readonly onThreadMessage?: (threadId: string, message: MeetWorkMessage) => void;
  readonly onSummary?: (event: BotMeetSummaryEvent) => Effect.Effect<void> | void;
  readonly onStatusEvent?: (event: BotMeetStatusEvent) => void;
  readonly thinkingDelayMs?: number;
  readonly summaryTimeoutMs?: number;
}

export interface BotMeetOptions extends BotMeetAssistantHooks {
  readonly availableModels?: () =>
    | readonly string[]
    | Effect.Effect<readonly string[], OpenBotChannelError>;
  readonly serverModelName?: () => string | null;
  readonly now?: () => number;
  readonly driver?: BotMeetBrowserDriver;
  readonly transcribe?: BotMeetTranscriber;
  readonly resolveExecutablePath?: () => Effect.Effect<string | undefined>;
  readonly resolveAvatar?: BotMeetAvatarResolver;
  readonly headless?: boolean;
  readonly avatar?: BotMeetAvatarConfig;
  readonly enableBrowserLaunch?: boolean;
  readonly formTimeoutMs?: number;
  readonly admitTimeoutMs?: number;
  readonly leaveDrainTimeoutMs?: number;
  readonly leaveConfirmTimeoutMs?: number;
}

export interface BotMeetCommandInput {
  readonly agentId: string;
  readonly text: string;
  readonly threadId?: string | null | undefined;
  readonly taskId?: string | null | undefined;
  readonly replyToMessageId?: string | null | undefined;
  readonly attachmentDraftIds?: readonly string[] | undefined;
  readonly voiceRecordingDraftId?: string | null | undefined;
  readonly guestName?: string | undefined;
  readonly senderId?: string | undefined;
  readonly recentMessages?: readonly MeetHistoryMessage[] | undefined;
  readonly hasActiveTurn?: boolean | undefined;
}

export interface BotMeetCommandResult {
  readonly handled: boolean;
  readonly action?: "join" | "leave" | "reconnect" | "retry" | "usage" | "busy" | "missing";
  readonly message?: string;
  readonly call?: OpenBotMeetCall;
}

interface StoredMeetState {
  version: 1;
  defaultModelId: string;
  serverModelName: string | null;
  availableModels: string[];
  calls: OpenBotMeetCall[];
  summaries?: Record<string, string>;
  savedHistories?: Record<string, MeetEntry[]>;
}

const defaultState = (): StoredMeetState => ({
  version: 1,
  defaultModelId: DEFAULT_MEET_MODEL_ID,
  serverModelName: null,
  availableModels: [...OPENBOT_MEET_DEFAULT_MODELS],
  calls: [],
  summaries: {},
  savedHistories: {},
});

const parseEntries = (value: unknown): MeetEntry[] => {
  if (!Array.isArray(value)) return [];
  const entries: MeetEntry[] = [];
  for (const item of value) {
    if (!isRecord(item)) continue;
    const source = item.source;
    if (
      (source === "speech" || source === "chat" || source === "reply") &&
      typeof item.name === "string" &&
      typeof item.text === "string"
    ) {
      entries.push({ source, name: item.name, text: item.text });
    }
  }
  return entries.slice(-MAX_TRANSCRIPT_ENTRIES);
};

const parseState = (raw: string): StoredMeetState => {
  const fallback = defaultState();
  try {
    const parsed = decodeUnknownJson(raw);
    if (!isRecord(parsed) || parsed.version !== 1) return fallback;
    const summaries: Record<string, string> = {};
    if (isRecord(parsed.summaries)) {
      for (const [key, value] of Object.entries(parsed.summaries)) {
        if (typeof value === "string") summaries[key] = value;
      }
    }
    const savedHistories: Record<string, MeetEntry[]> = {};
    if (isRecord(parsed.savedHistories)) {
      for (const [key, value] of Object.entries(parsed.savedHistories)) {
        const entries = parseEntries(value);
        if (entries.length > 0) savedHistories[key] = entries;
      }
    }
    return {
      version: 1,
      defaultModelId:
        typeof parsed.defaultModelId === "string" && parsed.defaultModelId.trim().length > 0
          ? parsed.defaultModelId.trim()
          : fallback.defaultModelId,
      serverModelName: typeof parsed.serverModelName === "string" ? parsed.serverModelName : null,
      availableModels: Array.isArray(parsed.availableModels)
        ? parsed.availableModels.filter((m): m is string => typeof m === "string" && m.length > 0)
        : fallback.availableModels,
      calls: Array.isArray(parsed.calls)
        ? (parsed.calls as unknown as OpenBotMeetCall[]).slice(0, MAX_STORED_CALLS)
        : [],
      summaries,
      savedHistories,
    };
  } catch {
    return fallback;
  }
};

// ── Guarded Page Evaluation (Origin + Pathname Invariant) ────────────────────

export interface GuardedPageLike {
  readonly url: () => string;
  readonly evaluate: (script: string) => Promise<unknown>;
  readonly isClosed?: () => boolean;
}

export function createGuardedPageEvaluator(
  page: GuardedPageLike,
  expectedOrigin: string,
  expectedPathname: string,
): (code: string) => Effect.Effect<unknown, OpenBotChannelError> {
  const originJson = JSON.stringify(expectedOrigin);
  const pathJson = JSON.stringify(expectedPathname);
  return (code: string) =>
    Effect.tryPromise({
      try: async () => {
        if (page.isClosed?.()) throw new Error("Meeting page closed.");
        const current = URL.parse(page.url());
        if (
          !current ||
          current.origin !== expectedOrigin ||
          current.pathname !== expectedPathname
        ) {
          throw new Error("Meeting page changed.");
        }
        return await page.evaluate(
          `(() => { if (location.origin !== ${originJson} || location.pathname !== ${pathJson}) throw new Error("Meeting page changed."); return (${code}); })()`,
        );
      },
      catch: (cause) =>
        failed(cause instanceof Error ? cause.message : "Meeting page evaluation failed."),
    });
}

// ── Init Script: Audio Capture + Bloub Avatar Stream + Chat Observer ─────────

export function buildMeetInitScript(params: {
  readonly origin: string;
  readonly pathname: string;
  readonly avatar: BotMeetAvatarConfig;
  readonly agentId?: string;
}): string {
  const originJson = JSON.stringify(params.origin);
  const pathJson = JSON.stringify(params.pathname);
  const resolvedAvatar = resolveMeetAvatar(params.avatar, params.agentId ?? params.avatar.label);
  const avatarJson = JSON.stringify(resolvedAvatar);

  return `(() => {
  const origin = ${originJson};
  const path = ${pathJson};
  const avatar = ${avatarJson};
  if (location.origin !== origin || location.pathname !== path || window !== window.top) return;

  const audio = new AudioContext({ sampleRate: 48000 });
  const camera = { deviceId: "openbot-avatar", groupId: "openbot-call", kind: "videoinput", label: "OpenBot" };
  if (avatar && navigator.permissions && navigator.permissions.query) {
    const origQuery = navigator.permissions.query.bind(navigator.permissions);
    const virtualCamera = Object.assign(new EventTarget(), { name: "camera", state: "granted", onchange: null });
    Object.defineProperty(navigator.permissions, "query", {
      value: async (request) => (request && request.name === "camera" ? virtualCamera : origQuery(request)),
    });
  }

  const signal = { level: 0, thinking: false };
  const cameraTracks = new Set();
  let avatarStreamPromise;

  async function createVirtualAvatarStream(face, sig) {
    const width = 960;
    const height = 540;
    const fps = Math.max(10, Math.min(30, face.fps || 30));
    const tick = 1000 / fps;
    const makeCanvas = (size) => {
      const element = document.createElement("canvas");
      element.width = element.height = size;
      const ctx = element.getContext("2d");
      if (!ctx) throw new DOMException("Device unavailable", "NotAllowedError");
      return { element, ctx };
    };
    const display = document.createElement("canvas");
    display.width = 640;
    display.height = 360;
    const context = display.getContext("2d");
    if (!context) throw new DOMException("Device unavailable", "NotAllowedError");
    const layer = makeCanvas(632);
    const eyeLayer = makeCanvas(632);
    const maskLayer = makeCanvas(632);
    const paint = layer.ctx;
    const bitmaps = [];
    const decodeBitmap = async (source, type = "image/png") => {
      const bytes = Uint8Array.from(atob(source), (c) => c.charCodeAt(0));
      const img = await createImageBitmap(new Blob([bytes], { type }));
      bitmaps.push(img);
      return img;
    };
    const picture =
      face.kind === "photo"
        ? await decodeBitmap(face.image)
        : face.kind === "plush" || face.kind === "bloub"
          ? await decodeBitmap(face.body)
          : null;
    const bloubEyes = face.kind === "bloub" && face.eyes ? await decodeBitmap(face.eyes) : null;
    const ball = face.kind === "plush" ? await decodeBitmap(face.ball) : null;
    const pads =
      face.kind === "plush"
        ? await Promise.all((face.pads || []).map((pad) => decodeBitmap(pad, "image/webp")))
        : [];
    const prepareFlat = (frames) =>
      (frames || []).map((frame) => ({
        body: new Path2D(frame.body),
        eyes: frame.eyes.map(([p, matrix, alpha]) => ({
          path: new Path2D(p),
          matrix: new DOMMatrix(matrix),
          alpha,
        })),
        dots: frame.dots.map(([p, alpha]) => ({ path: new Path2D(p), alpha })),
      }));
    const flatIdle = face.kind === "flat" ? prepareFlat(face.idle) : [];
    const flatThinking = face.kind === "flat" ? prepareFlat(face.thinking) : [];
    const idleCount = face.kind === "flat" || face.kind === "plush" ? (face.idle || []).length : 0;
    const thinkingCount =
      face.kind === "flat" || face.kind === "plush" ? (face.thinking || []).length : 0;

    const hex = /^#([\\da-f]{2})([\\da-f]{2})([\\da-f]{2})$/iu.exec(face.color || "#7882ff");
    const rgb = hex ? hex.slice(1).map((p) => Number.parseInt(p, 16)).join(",") : "120,130,255";
    const tint = (alpha) => "rgba(" + rgb + "," + Math.max(0, Math.min(1, alpha)).toFixed(3) + ")";
    let level = 0;
    let transition = 0;
    let time = 0;
    let last = performance.now();

    function clearLayer(target) {
      target.globalCompositeOperation = "source-over";
      target.globalAlpha = 1;
      target.setTransform(1, 0, 0, 1, 0, 0);
      target.clearRect(0, 0, 632, 632);
    }

    function placeTransform(target, values, offset) {
      target.setTransform(2, 0, 0, 2, 316, 316);
      target.transform(
        values[offset] ?? 1,
        values[offset + 1] ?? 0,
        values[offset + 2] ?? 0,
        values[offset + 3] ?? 1,
        values[offset + 4] ?? 0,
        values[offset + 5] ?? 0,
      );
    }

    function drawPlushEye(eye) {
      const target = eyeLayer.ctx;
      clearLayer(target);
      target.globalCompositeOperation = "lighter";
      for (const piece of eye.pieces) {
        const pad = pads[piece[0] ?? 0];
        if (!pad) continue;
        const [x = 0, y = 0, w = 0, h = 0, sx = 0, sy = 0, sw = 1, sh = 1] = piece.slice(7);
        placeTransform(target, piece, 1);
        target.drawImage(pad, sx * pad.width, sy * pad.height, sw * pad.width, sh * pad.height, x, y, w, h);
      }
      if (eye.mask) {
        const mask = maskLayer.ctx;
        clearLayer(mask);
        mask.fillStyle = "#fff";
        for (const band of eye.mask) {
          const [x = 0, y = 0, w = 0, h = 0, r = 0, alpha = 1] = band.slice(6);
          placeTransform(mask, band, 0);
          mask.globalAlpha = alpha;
          mask.beginPath();
          mask.roundRect(x, y, w, h, { x: Math.min(r, w / 2), y: Math.min(r, h / 2) });
          mask.fill();
        }
        target.globalCompositeOperation = "destination-in";
        target.setTransform(1, 0, 0, 1, 0, 0);
        target.drawImage(maskLayer.element, 0, 0);
      }
      paint.setTransform(1, 0, 0, 1, 0, 0);
      paint.globalAlpha = eye.alpha;
      paint.drawImage(eyeLayer.element, 0, 0);
    }

    function drawPlush(index, frameIndex, mood) {
      clearLayer(paint);
      paint.setTransform(2, 0, 0, 2, 0, 0);
      if (picture) paint.drawImage(picture, 0, 0, 316, 316);
      for (const eye of face.idle[index] || []) drawPlushEye(eye);
      if (!ball || mood <= 0) return;
      const frame = face.thinking[frameIndex];
      paint.setTransform(2, 0, 0, 2, 316, 316);
      for (const [x = 0, y = 0, size = 0, alpha = 0] of frame || []) {
        const grow = 0.5 + 0.5 * mood;
        const center = size / 2;
        paint.globalAlpha = alpha * mood;
        paint.drawImage(ball, x + center * (1 - grow), y + center * (1 - grow), size * grow, size * grow);
      }
    }

    function drawFlat(frames, index) {
      clearLayer(paint);
      const frame = frames[index];
      if (!frame) return;
      paint.setTransform(2, 0, 0, 2, 316, 316);
      paint.fillStyle = face.color;
      paint.fill(frame.body);
      paint.save();
      paint.clip(frame.body);
      paint.fillStyle = face.eye || "#f9f9f9";
      for (const eye of frame.eyes) {
        paint.save();
        paint.transform(eye.matrix.a, eye.matrix.b, eye.matrix.c, eye.matrix.d, eye.matrix.e, eye.matrix.f);
        paint.globalAlpha = eye.alpha;
        paint.fill(eye.path);
        paint.restore();
      }
      paint.restore();
      paint.fillStyle = face.color;
      for (const dot of frame.dots) {
        paint.globalAlpha = dot.alpha;
        paint.fill(dot.path);
      }
    }

    function drawBloub(seconds, mood) {
      clearLayer(paint);
      const bob = Math.sin(seconds * 1.9) * 5;
      const squash = 1 + Math.sin(seconds * 1.9) * 0.015 + level * 0.03;
      paint.setTransform(2, 0, 0, 2, 316, 316 + bob);
      paint.scale(1 / Math.sqrt(squash), squash);
      if (picture) paint.drawImage(picture, -158, -158, 316, 316);
      if (bloubEyes) {
        const lookX = Math.sin(seconds * 0.9) * 4;
        const lookY = mood > 0.1 ? -4 * mood : Math.cos(seconds * 1.1) * 2;
        paint.drawImage(bloubEyes, -158 + lookX, -158 + lookY, 316, 316);
      }
      if (mood > 0) {
        const offsets = [-34, 0, 34];
        for (let i = 0; i < 3; i++) {
          const pulse = 0.5 + 0.5 * Math.sin(seconds * 5.2 - i * 0.8);
          paint.fillStyle = tint(0.65 + 0.35 * pulse);
          paint.globalAlpha = mood * (0.55 + 0.45 * pulse);
          paint.beginPath();
          paint.arc(62 + offsets[i], -128 - pulse * 6, 8 + pulse * 3, 0, Math.PI * 2);
          paint.fill();
        }
      }
    }

    function drawPhoto() {
      clearLayer(paint);
      paint.setTransform(2, 0, 0, 2, 0, 0);
      if (picture) {
        paint.save();
        paint.beginPath();
        paint.arc(158, 158, 158, 0, Math.PI * 2);
        paint.clip();
        paint.drawImage(picture, 0, 0, 316, 316);
        paint.restore();
      }
    }

    function draw(now) {
      const elapsed = Math.max(0, Math.min(2 * tick, now - last));
      last = now;
      time += elapsed;
      const response = sig.level > level ? 280 : 720;
      level += (sig.level - level) * (1 - Math.exp(-elapsed / response));
      sig.level = 0;
      transition = Math.max(0, Math.min(1, transition + ((sig.thinking ? 1 : -1) * elapsed) / 400));
      const mood = transition * transition * (3 - 2 * transition);
      const seconds = time / 1000;
      const cx = width / 2;
      const cy = height / 2 - 6;

      context.setTransform(display.width / width, 0, 0, display.height / height, 0, 0);
      context.globalAlpha = 1;
      context.globalCompositeOperation = "source-over";
      context.fillStyle = "#0b0d12";
      context.fillRect(0, 0, width, height);

      const drift = [
        [cx + Math.sin(seconds / 6.1) * 150, cy + Math.cos(seconds / 7.3) * 70, 430, 0.34],
        [cx - Math.cos(seconds / 8.7) * 260, cy + Math.sin(seconds / 5.9) * 120, 320, 0.16],
        [cx + Math.cos(seconds / 9.4) * 280, cy - Math.sin(seconds / 6.8) * 110, 280, 0.12],
      ];
      for (const [x, y, radius, alpha] of drift) {
        const glow = context.createRadialGradient(x, y, 0, x, y, radius);
        glow.addColorStop(0, tint(alpha));
        glow.addColorStop(1, tint(0));
        context.fillStyle = glow;
        context.fillRect(0, 0, width, height);
      }

      const vignette = context.createRadialGradient(cx, cy, height * 0.35, cx, cy, width * 0.62);
      vignette.addColorStop(0, "rgba(0,0,0,0)");
      vignette.addColorStop(1, "rgba(0,0,0,0.6)");
      context.fillStyle = vignette;
      context.fillRect(0, 0, width, height);

      const shadow = context.createRadialGradient(cx, cy + 172, 0, cx, cy + 172, 120);
      shadow.addColorStop(0, "rgba(0,0,0,0.45)");
      shadow.addColorStop(1, "rgba(0,0,0,0)");
      context.save();
      context.translate(cx, cy + 172);
      context.scale(1, 0.14);
      context.translate(-cx, -(cy + 172));
      context.fillStyle = shadow;
      context.fillRect(cx - 140, cy + 32, 280, 280);
      context.restore();

      const ring = 176;
      const aura = context.createRadialGradient(cx, cy, ring - 24, cx, cy, ring + 70);
      const pulse = 0.5 + 0.5 * Math.sin((seconds * Math.PI * 2) / 1.5);
      aura.addColorStop(0, tint(0.1 + level * 0.24 + mood * pulse * 0.16));
      aura.addColorStop(1, tint(0));
      context.fillStyle = aura;
      context.fillRect(0, 0, width, height);

      context.lineCap = "round";
      context.lineWidth = 3;
      context.strokeStyle = tint(0.14 + level * 0.52);
      context.beginPath();
      context.arc(cx, cy, ring, 0, Math.PI * 2);
      context.stroke();

      if (mood > 0) {
        const turn = seconds * Math.PI;
        context.lineWidth = 4;
        context.strokeStyle = "rgba(255,255,255," + (0.75 * mood).toFixed(3) + ")";
        context.beginPath();
        context.arc(cx, cy, ring, turn, turn + Math.PI * 0.55);
        context.stroke();
      }

      const frame = Math.round(time / tick);
      const span = Math.max(1, idleCount * 2 - 2);
      const bounce = frame % span;
      const index = bounce < idleCount ? bounce : span - bounce;
      const unit = face.kind === "photo" ? 150 / 158 : face.kind === "plush" || face.kind === "bloub" ? 1.25 : 1.5;
      const scale = unit / 2;
      context.save();
      context.translate(cx, cy);
      context.scale(scale, scale);
      if (face.kind === "plush") {
        drawPlush(index, thinkingCount ? frame % thinkingCount : 0, mood);
        context.drawImage(layer.element, -316, -316);
      } else if (face.kind === "flat") {
        if (mood < 1 && flatIdle.length) {
          drawFlat(flatIdle, index);
          context.globalAlpha = 1 - mood;
          context.drawImage(layer.element, -316, -316);
        }
        if (mood > 0 && flatThinking.length) {
          drawFlat(flatThinking, frame % flatThinking.length);
          context.globalAlpha = mood;
          context.drawImage(layer.element, -316, -316);
        }
      } else if (face.kind === "bloub") {
        drawBloub(seconds, mood);
        context.drawImage(layer.element, -316, -316);
      } else {
        drawPhoto();
        context.drawImage(layer.element, -316, -316);
      }
      context.restore();
    }

    draw(last);
    const stream = display.captureStream(fps);
    let nextTick = last + tick;
    let timer = window.setTimeout(render, tick);
    function render() {
      const now = performance.now();
      draw(now);
      nextTick += tick;
      if (nextTick <= now) nextTick = now + tick;
      timer = window.setTimeout(render, Math.max(4, nextTick - performance.now()));
    }
    return {
      stream,
      stop: () => {
        window.clearTimeout(timer);
        for (const track of stream.getTracks()) track.stop();
        for (const img of bitmaps) img.close();
      },
    };
  }

  const hiddenDevice = (kind) => ({ deviceId: "", groupId: "", kind, label: "" });
  if (navigator.mediaDevices) {
    Object.defineProperties(navigator.mediaDevices, {
      enumerateDevices: {
        value: async () => [
          hiddenDevice("audioinput"),
          avatar ? { ...camera, toJSON: () => camera } : hiddenDevice("videoinput"),
          { deviceId: "default", groupId: "openbot-call", kind: "audiooutput", label: "OpenBot" },
        ],
      },
      getUserMedia: {
        value: async (constraints) => {
          if (!avatar || !constraints || !constraints.video) {
            throw new DOMException("Device unavailable", "NotAllowedError");
          }
          if (!avatarStreamPromise) {
            avatarStreamPromise = createVirtualAvatarStream(avatar, signal).then((created) => {
              window.addEventListener("pagehide", created.stop, { once: true });
              return created.stream;
            });
          }
          const copy = (await avatarStreamPromise).clone();
          for (const track of copy.getVideoTracks()) cameraTracks.add(track.id);
          return copy;
        },
      },
    });
  }

  const block = 1024;
  const segments = [];
  function sampleSpeakers(speakers) {
    const tiles = document.querySelectorAll("[data-participant-id][data-tile-media-id]");
    for (const tile of tiles) {
      const meter = tile.querySelector('[jsname="QgSmzd"]:is(.HX2H7,.OgVli,.Oaajhc,.wEsLMd)');
      if (!meter) continue;
      const id = tile.dataset.participantId;
      if (!id) continue;
      const nameNode = tile.querySelector("span.notranslate");
      const name = (nameNode && nameNode.textContent ? nameNode.textContent : "").trim();
      const previous = speakers.get(id);
      speakers.set(id, { name, samples: (previous ? previous.samples : 0) + 1 });
    }
  }

  let recording = false;
  let processing;
  const tracks = new Map();
  const sameSpeaker = (speaker, name) => !speaker || speaker.toLowerCase() === name.toLowerCase();
  const pendingSpeech = (name) =>
    (processing !== undefined && sameSpeaker(processing, name)) ||
    segments.some(({ speaker }) => sameSpeaker(speaker, name)) ||
    [...tracks.values()].some((track) => track.speaking(name));

  const players = new Set();
  function listen(track) {
    if (!track || track.kind !== "audio" || tracks.has(track)) return;
    const speakers = new Map();
    let chunks = [];
    let voiced = 0;
    let quiet = 0;
    function flush() {
      if (voiced >= 5) {
        const last = segments.at(-1);
        if (segments.length >= 8 && last) last.gap = true;
        else {
          const [only] = speakers.values();
          const speaker = speakers.size === 1 && only && only.samples >= 2 ? only.name : null;
          segments.push({ chunks, speaker });
        }
      }
      speakers.clear();
      chunks = [];
      voiced = 0;
      quiet = 0;
    }
    tracks.set(track, {
      flush,
      speaking: (name) =>
        voiced >= 3 && (!speakers.size || [...speakers.values()].some((s) => sameSpeaker(s.name, name))),
    });
    const playout = new Audio();
    playout.srcObject = new MediaStream([track]);
    players.add(playout);
    void playout.play().catch(() => undefined);
    const input = audio.createMediaStreamSource(new MediaStream([track]));
    const meter = audio.createScriptProcessor(block, 1, 1);
    meter.onaudioprocess = (event) => {
      if (!recording) return;
      const data = event.inputBuffer.getChannelData(0);
      let power = 0;
      for (const sample of data) power += sample * sample;
      chunks.push(data.slice());
      const loudness = Math.sqrt(power / data.length);
      signal.level = Math.max(signal.level, Math.min(1, loudness * 10));
      if (loudness > 0.01) {
        voiced++;
        quiet = 0;
      } else if (voiced === 0) {
        if (chunks.length > 10) chunks.shift();
      } else {
        quiet++;
      }
      if (meet && voiced > 0 && quiet < 12 && (voiced + quiet) % 4 === 0) sampleSpeakers(speakers);
      if (quiet >= 40 || chunks.length >= 450) flush();
    };
    input.connect(meter).connect(audio.destination);
    track.addEventListener(
      "ended",
      () => {
        flush();
        input.disconnect();
        players.delete(playout);
        playout.srcObject = null;
        meter.disconnect();
        tracks.delete(track);
      },
      { once: true },
    );
  }

  const meet = origin === "https://meet.google.com";
  const seenMessages = new Set();
  const chatButton = 'button[aria-label="Chat with everyone"],button[aria-label="In-call messages"]';
  function openChat() {
    const button = document.querySelector(chatButton);
    if (button && !button.disabled && button.getAttribute("aria-expanded") !== "true") button.click();
  }

  let selfId = "";
  let guestName = "";
  let sawOthers = false;
  const ambiguousNames = new Set();
  function tileCount() {
    const tiles = document.querySelectorAll("[data-participant-id][data-tile-media-id]");
    const ids = new Set();
    const named = new Set();
    const labels = new Map();
    ambiguousNames.clear();
    for (const tile of tiles) {
      const id = tile.dataset.participantId;
      if (!id) continue;
      ids.add(id);
      const labelNode = tile.querySelector("span.notranslate");
      const label = (labelNode && labelNode.textContent ? labelNode.textContent : "").trim();
      if (guestName && label === guestName) named.add(id);
      if (label && label.length <= 100) {
        const lower = label.toLowerCase();
        if (labels.has(lower) && labels.get(lower) !== id) ambiguousNames.add(lower);
        labels.set(lower, id);
      }
      const localCamera = [...tile.querySelectorAll("video")].some(
        ({ srcObject }) =>
          srcObject instanceof MediaStream && srcObject.getVideoTracks().some((t) => cameraTracks.has(t.id)),
      );
      if (
        localCamera ||
        tile.dataset.isSelf === "true" ||
        /^(?:You|.+ \\(You\\))$/iu.test(label) ||
        tile.querySelector('[aria-label="More options for your tile"]')
      ) {
        selfId = id;
      }
    }
    if (ids.size > 1) {
      sawOthers = true;
      if (!selfId && named.size === 1) selfId = [...named][0] ?? "";
    }
    if (ids.size === 1 && sawOthers && ids.has(selfId)) return 1;
    return ids.size > 1 ? ids.size : null;
  }

  function participantCount() {
    const fallback = tileCount();
    for (const button of document.querySelectorAll('[role="button"][aria-expanded],button[aria-label]')) {
      const count =
        /^People\\s*(\\d+)$/iu.exec((button.textContent || "").trim())?.[1] ??
        /^(?:People|Show everyone)\\s*\\(?(\\d+)\\)?$/iu.exec(button.ariaLabel || "")?.[1];
      if (count && button.clientHeight) {
        const people = Number(count);
        if (people > 1) sawOthers = true;
        return people;
      }
    }
    return fallback;
  }

  function* unreadMessages() {
    for (const row of document.querySelectorAll("div[data-message-id]")) {
      const id = row.dataset.messageId;
      if (!id || seenMessages.has(id) || id.length > 512) continue;
      const header = row.parentElement && row.parentElement.previousElementSibling;
      const nameEl = header && header.querySelector('[jsname="biJjHb"]');
      const name = (nameEl && nameEl.previousElementSibling && nameEl.previousElementSibling.textContent
        ? nameEl.previousElementSibling.textContent
        : "").trim();
      const textEl = row.querySelector('[jsname="dTKtvb"]');
      const text = (textEl && textEl.innerText ? textEl.innerText : "").trim();
      if (!text || !name) continue;
      yield { id, name: name.slice(0, 100), text: text.slice(0, 8000) };
    }
  }

  const dispatching = new Set();
  function pendingChat(name) {
    if (dispatching.has(name.toLowerCase())) return true;
    for (const message of unreadMessages()) {
      if (message.name.toLowerCase() === name.toLowerCase()) return true;
    }
    return false;
  }

  function room() {
    dispatching.clear();
    const messages = [];
    for (const message of unreadMessages()) {
      dispatching.add(message.name.toLowerCase());
      seenMessages.add(message.id);
      messages.push(message);
      if (messages.length === 50) break;
    }
    return {
      present: !!document.querySelector('[aria-label="Leave call"]'),
      people: participantCount(),
      ambiguousNames: [...ambiguousNames],
      messages,
    };
  }

  if (meet) {
    const outputs = new Map();
    const origConnect = AudioNode.prototype.connect;
    Object.defineProperty(AudioNode.prototype, "connect", {
      value: function (dest, outputIndex = 0, inputIndex = 0) {
        const send = origConnect.bind(this);
        if (dest instanceof AudioParam) return send(dest, outputIndex);
        const result = send(dest, outputIndex, inputIndex);
        if (dest instanceof AudioDestinationNode && this.context !== audio && this.context instanceof AudioContext) {
          let out = outputs.get(this.context);
          if (!out) {
            out = this.context.createMediaStreamDestination();
            outputs.set(this.context, out);
            for (const track of out.stream.getAudioTracks()) listen(track);
          }
          send(out, outputIndex);
        }
        return result;
      },
    });
  }

  const peers = new Set();
  const NativePeer = window.RTCPeerConnection;
  if (typeof NativePeer === "function") {
    window.RTCPeerConnection = class extends NativePeer {
      constructor(configuration) {
        super(configuration);
        peers.add(this);
        if (!meet) this.addEventListener("track", (event) => listen(event.track));
        this.addEventListener("connectionstatechange", () => {
          if (this.connectionState === "closed") peers.delete(this);
        });
      }
    };
  }

  function bytesToBase64(bytes) {
    let binary = "";
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      binary += String.fromCharCode(...bytes.subarray(i, i + step));
    }
    return btoa(binary);
  }

  async function next() {
    const segment = segments.shift();
    processing = segment ? segment.speaker : undefined;
    if (!segment) return null;
    const { chunks, speaker } = segment;
    const samples = chunks.length * block;
    const render = new OfflineAudioContext(1, Math.ceil(samples / 3), 16000);
    const input = render.createBuffer(1, samples, 48000);
    for (let i = 0; i < chunks.length; i += 1) input.getChannelData(0).set(chunks[i], i * block);
    const source = render.createBufferSource();
    source.buffer = input;
    source.connect(render.destination);
    source.start();
    const data = (await render.startRendering()).getChannelData(0);
    const pcm = Int16Array.from(data, (n) => Math.max(-32768, Math.min(32767, n * 32768)));
    return {
      pcmBase64: bytesToBase64(new Uint8Array(pcm.buffer)),
      speaker,
      gap: segment.gap === true,
    };
  }

  Object.defineProperty(window, "openbotListener", {
    value: {
      resume: async () => {
        await audio.resume();
        for (const player of players) void player.play().catch(() => undefined);
      },
      start: (name = "") => {
        guestName = name;
        recording = true;
        if (meet) openChat();
      },
      room,
      openChat,
      participantCount,
      thinking: (active) => {
        signal.thinking = active;
      },
      next,
      switchModel: () => {
        if (!recording) return null;
        for (const track of tracks.values()) track.flush();
        return segments.length;
      },
      pendingSpeech,
      pendingChat,
      stop: () => {
        recording = false;
        for (const track of tracks.values()) track.flush();
      },
      avatarVisible: async () => {
        for (const peer of peers) {
          const stats = await peer.getStats();
          for (const row of stats.values()) {
            if (row.type === "outbound-rtp" && row.kind === "video" && row.framesEncoded > 0 && row.bytesSent > 0) {
              return true;
            }
          }
        }
        return false;
      },
      silent: async () => {
        for (const peer of peers) {
          if (peer.getSenders().some(({ track }) => track && track.kind === "audio" && track.enabled)) return false;
          const stats = await peer.getStats();
          for (const stat of stats.values()) {
            if (stat.type === "outbound-rtp" && stat.kind === "audio" && stat.bytesSent > 0) return false;
          }
        }
        return true;
      },
      connected: () =>
        audio.state === "running" &&
        [...peers].some(
          (peer) =>
            peer.connectionState === "connected" &&
            peer
              .getReceivers()
              .some(({ track }) => track && track.kind === "audio" && track.enabled && track.readyState === "live"),
        ),
    },
  });
})();`;
}

// ── Browser Page Expressions (1:1 meet.ts) ───────────────────────────────────

const IN_CALL_EXPR = `!!document.querySelector('[aria-label="Leave call"]')`;
const WAITING_FOR_HOST_EXPR = `/wait until.{0,30}host|asking to join|let you in|waiting for (?:the |a )?host|request to join has been sent/is.test(document.body.innerText || "")`;
const CONNECTED_EXPR = `(${IN_CALL_EXPR}) && !(${WAITING_FOR_HOST_EXPR}) && !!(window.openbotListener && window.openbotListener.connected())`;
const DECLINED_EXPR = `[...document.querySelectorAll('h1,h2,[role="heading"]')].some((h) => h.clientHeight && /you can['’]t join (?:this )?(?:video call|meeting)|request to join was denied|you were denied entry/i.test(h.innerText || ""))`;

const GUEST_FORM_EXPR = `(() => {
  const buttons = [...document.querySelectorAll('button,[role="button"]')].filter((e) => e.clientHeight && !e.disabled);
  for (const label of ["Continue without microphone and camera", "Continue without microphone", "Continue without camera", "Continue as guest"]) {
    const button = buttons.find((e) => [e.ariaLabel, e.innerText].some((t) => (t || "").trim() === label));
    if (button) {
      button.click();
      return false;
    }
  }
  const name = document.querySelector('input[placeholder="Enter your name"]');
  return !!(name && name.clientHeight && !name.disabled);
})()`;

const CHAT_FIELD_EXPR = `document.querySelector('textarea[aria-label="Send a message"]:not([disabled]),[contenteditable="true"][role="textbox"][aria-label="Send a message"]')`;

interface BrowserRoomState {
  readonly present?: unknown;
  readonly people?: unknown;
  readonly ambiguousNames?: unknown;
  readonly messages?: unknown;
}

interface BrowserAudioSegmentResult {
  readonly pcmBase64?: unknown;
  readonly speaker?: unknown;
  readonly gap?: unknown;
}

function pendingInputExpr(speaker: string): string {
  const name = JSON.stringify(speaker);
  return `(!!window.openbotListener && (window.openbotListener.pendingSpeech(${name}) || window.openbotListener.pendingChat(${name})))`;
}

export function createPlaywrightMeetDriver(options?: {
  readonly headless?: boolean;
  readonly resolveExecutablePath?: () => Effect.Effect<string | undefined>;
  readonly formTimeoutMs?: number;
  readonly admitTimeoutMs?: number;
  readonly leaveDrainTimeoutMs?: number;
  readonly leaveConfirmTimeoutMs?: number;
}): BotMeetBrowserDriver {
  const formTimeoutMs = options?.formTimeoutMs ?? MEET_FORM_TIMEOUT_MS;
  const admitTimeoutMs = options?.admitTimeoutMs ?? MEET_ADMIT_TIMEOUT_MS;
  const leaveDrainTimeoutMs = options?.leaveDrainTimeoutMs ?? MEET_LEAVE_DRAIN_TIMEOUT_MS;
  const leaveConfirmTimeoutMs = options?.leaveConfirmTimeoutMs ?? MEET_LEAVE_CONFIRM_TIMEOUT_MS;

  return {
    join: Effect.fn("OpenBot.meetPlaywrightJoin")(function* (request, callbacks) {
      const targetUrl = URL.parse(request.url);
      if (!targetUrl || targetUrl.origin !== MEET_ORIGIN) {
        return yield* refused(`Invalid Google Meet URL: ${request.url}`);
      }
      if (!targetUrl.searchParams.has("hl")) {
        targetUrl.searchParams.set("hl", "en");
      }

      const playwright = yield* Effect.try({
        try: () => loadPlaywright(),
        catch: (cause) =>
          failed(
            cause instanceof Error
              ? `Playwright is unavailable for Google Meet: ${cause.message}`
              : "Playwright is unavailable for Google Meet.",
          ),
      });

      const executablePath = options?.resolveExecutablePath
        ? yield* options.resolveExecutablePath().pipe(Effect.orElseSucceed(() => undefined))
        : undefined;

      // Never pass fake media device flags or grant microphone permissions so outbound audio stays impossible.
      const browser: Browser = yield* Effect.tryPromise({
        try: () =>
          playwright.chromium.launch({
            headless: options?.headless ?? true,
            ...(executablePath ? { executablePath } : {}),
            args: [
              "--autoplay-policy=no-user-gesture-required",
              "--disable-blink-features=AutomationControlled",
              "--no-first-run",
            ],
          }),
        catch: (cause) =>
          failed(
            cause instanceof Error
              ? `Could not launch Chromium for Google Meet: ${cause.message}`
              : "Could not launch Chromium for Google Meet.",
          ),
      });

      let context: BrowserContext | null = null;
      let page: Page | null = null;
      let closed = false;
      let pollFiber: Fiber.Fiber<void, never> | null = null;
      let readingFiber: Fiber.Fiber<boolean, never> | null = null;
      let guardedEval: ((code: string) => Effect.Effect<unknown, OpenBotChannelError>) | null =
        null;

      const waitForCondition = Effect.fn("OpenBot.meetWaitForCondition")(function* (
        evalPage: (code: string) => Effect.Effect<unknown, OpenBotChannelError>,
        expr: string,
      ) {
        const check = `(${DECLINED_EXPR}) ? "declined" : (${expr})`;
        for (;;) {
          const result = yield* evalPage(check);
          if (result === "declined") return "declined" as const;
          if (result === true) return "ok" as const;
          yield* Effect.sleep(250);
        }
      });

      const pullAndDeliverAudio = Effect.fn("OpenBot.meetPullAudio")(function* (
        evalPage: (code: string) => Effect.Effect<unknown, OpenBotChannelError>,
      ): Effect.fn.Return<boolean> {
        const rawSegment = (yield* evalPage(
          `window.openbotListener && window.openbotListener.next ? window.openbotListener.next() : null`,
        ).pipe(Effect.orElseSucceed(() => null))) as BrowserAudioSegmentResult | null;
        if (!rawSegment || typeof rawSegment.pcmBase64 !== "string" || !rawSegment.pcmBase64) {
          return false;
        }
        const pcm16 = new Uint8Array(Buffer.from(rawSegment.pcmBase64, "base64"));
        yield* callbacks
          .onAudioSegment({
            pcm16,
            speaker: typeof rawSegment.speaker === "string" ? rawSegment.speaker : null,
            gap: rawSegment.gap === true,
          })
          .pipe(Effect.ignore);
        return true;
      });

      const teardown = Effect.fn("OpenBot.meetPlaywrightTeardown")(function* () {
        if (closed) return;
        closed = true;
        if (pollFiber) {
          yield* Fiber.interrupt(pollFiber).pipe(Effect.ignore);
          pollFiber = null;
        }
        const activePage = page;
        const evalPage = guardedEval;
        if (activePage && !activePage.isClosed() && evalPage) {
          // 1. Stop recording so tracks flush their final voiced buffers.
          yield* evalPage(
            `window.openbotListener && window.openbotListener.stop ? (window.openbotListener.stop(), true) : false`,
          ).pipe(Effect.ignore);

          // 2. Drain in-flight transcription and buffered audio segments (5s budget).
          const drain = Effect.gen(function* () {
            if (readingFiber) {
              const pending = readingFiber;
              readingFiber = null;
              yield* Fiber.join(pending).pipe(Effect.ignore);
            }
            while (!activePage.isClosed()) {
              const pulled = yield* pullAndDeliverAudio(evalPage);
              if (!pulled) break;
            }
          });
          const drained = yield* drain.pipe(
            Effect.timeoutOption(leaveDrainTimeoutMs),
            Effect.orElseSucceed(() => Option.none<void>()),
          );
          if (Option.isNone(drained)) {
            if (readingFiber) {
              yield* Fiber.interrupt(readingFiber).pipe(Effect.ignore);
              readingFiber = null;
            }
            if (callbacks.onGap) {
              yield* callbacks.onGap().pipe(Effect.ignore);
            }
          }

          // 3. Click Leave call and wait up to 3.5s for Google Meet to confirm departure.
          yield* Effect.gen(function* () {
            const clicked = yield* evalPage(
              `(() => {
                const button = document.querySelector('[aria-label="Leave call"]');
                if (!button) return false;
                button.click();
                return true;
              })()`,
            );
            if (clicked !== true) return;
            yield* waitForCondition(
              evalPage,
              `!(${IN_CALL_EXPR}) && (!(window.openbotListener && window.openbotListener.connected()) || /you left the meeting|rejoin|return to home screen/i.test(document.body.innerText || ""))`,
            );
          }).pipe(Effect.timeoutOption(leaveConfirmTimeoutMs), Effect.ignore);

          yield* Effect.tryPromise({
            try: () => activePage.close(),
            catch: () => undefined,
          }).pipe(Effect.ignore);
        }
        if (context) {
          yield* Effect.tryPromise({
            try: () => context!.close(),
            catch: () => undefined,
          }).pipe(Effect.ignore);
        }
        yield* Effect.tryPromise({
          try: () => browser.close(),
          catch: () => undefined,
        }).pipe(Effect.ignore);
      });

      const initResult = yield* Effect.tryPromise({
        try: async () => {
          context = await browser.newContext({
            viewport: { width: 1280, height: 720 },
          });
          await context.addInitScript(
            buildMeetInitScript({
              origin: targetUrl.origin,
              pathname: targetUrl.pathname,
              avatar: request.avatar,
              agentId: request.agentId,
            }),
          );
          page = await context.newPage();
          await page.goto(targetUrl.href, { waitUntil: "domcontentloaded", timeout: 30_000 });
        },
        catch: (cause) =>
          failed(
            cause instanceof Error
              ? `Could not open Google Meet page: ${cause.message}`
              : "Could not open Google Meet page.",
          ),
      }).pipe(Effect.result);

      if (initResult._tag === "Failure") {
        yield* teardown();
        return yield* initResult.failure;
      }

      const activePage = page!;
      const evalPage = createGuardedPageEvaluator(activePage, targetUrl.origin, targetUrl.pathname);
      guardedEval = evalPage;

      const postReplyToMeet = Effect.fn("OpenBot.meetPostReply")(function* (
        text: string,
        requester?: string,
      ): Effect.fn.Return<void, OpenBotChannelError> {
        const canSend = `(${IN_CALL_EXPR}) && (!window.openbotListener || window.openbotListener.participantCount() !== 1)`;
        const pending = requester ? pendingInputExpr(requester) : "false";
        const ready = yield* evalPage(
          `(() => {
            if (!(${canSend})) return false;
            const field = ${CHAT_FIELD_EXPR};
            if (!field || !field.clientHeight) {
              if (window.openbotListener && window.openbotListener.openChat) window.openbotListener.openChat();
            }
            return true;
          })()`,
        );
        if (ready !== true) return yield* failed("Meet composer unavailable");

        const opened = yield* waitForCondition(
          evalPage,
          `!!(${CHAT_FIELD_EXPR} && ${CHAT_FIELD_EXPR}.clientHeight)`,
        ).pipe(
          Effect.timeoutOption(5_000),
          Effect.mapError(() => failed("Meet composer unavailable")),
        );
        if (Option.isNone(opened) || opened.value !== "ok") {
          return yield* failed("Meet composer unavailable");
        }

        const textJson = encodeUnknownJson(text);
        const insert = evalPage(
          `(() => {
            const input = ${CHAT_FIELD_EXPR};
            if (!(${canSend}) || !input || ((input.value ?? input.innerText) || "").trim()) return false;
            input.focus();
            if (document.activeElement !== input) return false;
            return document.execCommand("insertText", false, ${textJson});
          })()`,
        );

        yield* Effect.acquireUseRelease(
          insert,
          (inserted) =>
            Effect.gen(function* () {
              if (inserted !== true) return yield* failed("Meet composer unavailable");
              let readySince = yield* Clock.currentTimeMillis;
              for (;;) {
                const sent = yield* evalPage(
                  `(() => {
                    const input = ${CHAT_FIELD_EXPR};
                    if (!(${canSend}) || !input || (input.value ?? input.innerText) !== ${textJson}) return false;
                    if (${pending}) return "pending";
                    const target = [...document.querySelectorAll('button,[role="button"]')].find(
                      (e) => e.clientHeight && !e.disabled && ["Send a message", "Send message", "Send"].includes(e.ariaLabel || ""),
                    );
                    if (target) target.click();
                    return !!target;
                  })()`,
                );
                if (sent === true) break;
                const nowMs = yield* Clock.currentTimeMillis;
                if (sent === "pending") readySince = nowMs;
                else if (nowMs - readySince >= 3_000)
                  return yield* failed("Meet composer unavailable");
                yield* Effect.sleep(150);
              }
              yield* waitForCondition(
                evalPage,
                `(${IN_CALL_EXPR}) && ((${CHAT_FIELD_EXPR} && (${CHAT_FIELD_EXPR}.value ?? ${CHAT_FIELD_EXPR}.innerText)) === "")`,
              ).pipe(Effect.timeoutOption(3_000), Effect.ignore);
            }),
          (inserted, exit) => {
            if (inserted !== true || exit._tag === "Success" || activePage.isClosed()) {
              return Effect.void;
            }
            return evalPage(
              `(() => {
                const input = ${CHAT_FIELD_EXPR};
                if (!input || (input.value ?? input.innerText) !== ${textJson}) return;
                input.focus();
                if (document.activeElement !== input) return;
                if (input instanceof HTMLTextAreaElement) input.select();
                else if (window.getSelection) window.getSelection().selectAllChildren(input);
                document.execCommand("delete");
              })()`,
            ).pipe(Effect.ignore);
          },
        );
      });

      const guestNameJson = encodeUnknownJson(request.guestName);

      const runLoop = Effect.gen(function* () {
        let step: "form" | "ask" = "form";

        // Phase 1: 45s timeout for guest form + join request confirmation.
        const formPhase = Effect.gen(function* () {
          yield* evalPage(
            `window.openbotListener && window.openbotListener.resume ? window.openbotListener.resume() : true`,
          );
          const formWait = yield* waitForCondition(evalPage, GUEST_FORM_EXPR);
          if (formWait === "declined") return "declined" as const;

          step = "ask";
          const fillWait = yield* waitForCondition(
            evalPage,
            `(() => {
              const name = document.querySelector('input[placeholder="Enter your name"]');
              if (!name || !name.clientHeight) return false;
              if (name.value === ${guestNameJson}) return true;
              name.focus();
              if (document.activeElement !== name) return false;
              name.select();
              document.execCommand("insertText", false, ${guestNameJson});
              return name.value === ${guestNameJson};
            })()`,
          );
          if (fillWait === "declined") return "declined" as const;

          yield* evalPage(`document.querySelector('[aria-label^="Turn on camera"]')?.click()`).pipe(
            Effect.ignore,
          );

          const clickWait = yield* waitForCondition(
            evalPage,
            `(() => {
              if (!(${GUEST_FORM_EXPR})) return false;
              const name = document.querySelector('input[placeholder="Enter your name"]');
              if (!name || name.value !== ${guestNameJson}) return false;
              const target = [...document.querySelectorAll('button,[role="button"]')].find(
                (e) =>
                  e.clientHeight &&
                  !e.disabled &&
                  [e.ariaLabel, e.innerText].some((t) => {
                    const trimmed = (t || "").trim();
                    return trimmed.startsWith("Ask to join") || trimmed === "Join now";
                  }),
              );
              if (target) target.click();
              return !!target;
            })()`,
          );
          if (clickWait === "declined") return "declined" as const;

          const confirmWait = yield* waitForCondition(
            evalPage,
            `(${WAITING_FOR_HOST_EXPR}) || (${CONNECTED_EXPR})`,
          );
          return confirmWait;
        }).pipe(Effect.timeoutOption(formTimeoutMs), Effect.result);

        const formResult = yield* formPhase;
        if (formResult._tag === "Failure") {
          yield* callbacks.onStatus("failed", formResult.failure.message);
          return;
        }
        if (Option.isNone(formResult.success)) {
          yield* callbacks.onStatus(
            "failed",
            step === "form"
              ? MEET_STATUS.formTimeout
              : MEET_STATUS.requestTimeout(request.guestName),
          );
          return;
        }
        if (formResult.success.value === "declined") {
          yield* callbacks.onStatus("declined", MEET_STATUS.declined);
          return;
        }

        // Phase 2: 180s timeout for host admission + WebRTC audio connected.
        const isWaiting = yield* evalPage(WAITING_FOR_HOST_EXPR).pipe(
          Effect.orElseSucceed(() => false),
        );
        if (isWaiting === true) {
          yield* callbacks.onStatus("waiting-admit");
        }

        const admitResult = yield* waitForCondition(evalPage, CONNECTED_EXPR).pipe(
          Effect.timeoutOption(admitTimeoutMs),
          Effect.result,
        );
        if (admitResult._tag === "Failure") {
          yield* callbacks.onStatus("failed", admitResult.failure.message);
          return;
        }
        if (Option.isNone(admitResult.success)) {
          yield* callbacks.onStatus("failed", MEET_STATUS.admitTimeout(request.guestName));
          return;
        }
        if (admitResult.success.value === "declined") {
          yield* callbacks.onStatus("declined", MEET_STATUS.declined);
          return;
        }

        // Security invariant: confirm zero outbound audio before recording starts.
        const isSilent = yield* evalPage(
          `window.openbotListener && window.openbotListener.silent ? window.openbotListener.silent() : false`,
        ).pipe(Effect.orElseSucceed(() => false));
        if (isSilent !== true) {
          yield* callbacks.onStatus("failed", "Unexpected audio sender");
          return;
        }

        yield* evalPage(
          `window.openbotListener && window.openbotListener.start ? (window.openbotListener.start(${guestNameJson}), true) : false`,
        ).pipe(Effect.ignore);
        yield* callbacks.onStatus("joined");

        // Phase 3: Active call loop — room polling + concurrent transcription fiber.
        let aloneSince: number | null = null;
        let nextRoomCheck = 0;

        while (!closed && !activePage.isClosed()) {
          const nowMillis = yield* Clock.currentTimeMillis;
          if (nowMillis >= nextRoomCheck) {
            nextRoomCheck = nowMillis + MEET_ROOM_POLL_INTERVAL_MS;
            const roomResult = yield* evalPage(
              `window.openbotListener && window.openbotListener.room ? window.openbotListener.room() : null`,
            ).pipe(Effect.result);

            if (roomResult._tag === "Failure") {
              yield* callbacks.onStatus("failed", roomResult.failure.message);
              return;
            }
            const roomState = roomResult.success as BrowserRoomState | null;
            if (roomState) {
              if (roomState.present === false) {
                yield* callbacks.onStatus("ended");
                return;
              }
              if (roomState.people === 1) {
                aloneSince ??= nowMillis;
                if (nowMillis - aloneSince >= MEET_ALONE_GRACE_MS) {
                  yield* callbacks.onStatus("ended", "All other participants left the meeting.");
                  return;
                }
              } else {
                aloneSince = null;
              }
              if (Array.isArray(roomState.ambiguousNames) && callbacks.onAmbiguousNames) {
                const names = roomState.ambiguousNames.filter(
                  (n): n is string => typeof n === "string" && n.length > 0,
                );
                if (names.length > 0) {
                  yield* callbacks.onAmbiguousNames(names).pipe(Effect.ignore);
                }
              }
              if (Array.isArray(roomState.messages)) {
                for (const msg of roomState.messages) {
                  if (isRecord(msg) && typeof msg.text === "string" && msg.text.trim().length > 0) {
                    yield* callbacks
                      .onTextEvent({
                        ...(typeof msg.id === "string" ? { id: msg.id } : {}),
                        speaker: typeof msg.name === "string" ? msg.name.trim() : "",
                        text: msg.text.trim(),
                        source: "chat",
                      })
                      .pipe(Effect.ignore);
                  }
                }
              }
            }
          }

          if (readingFiber && readingFiber.pollUnsafe() !== undefined) {
            const completed = readingFiber;
            readingFiber = null;
            yield* Fiber.join(completed).pipe(Effect.ignore);
          }
          if (!readingFiber) {
            readingFiber = yield* Effect.forkDetach(pullAndDeliverAudio(evalPage), {
              startImmediately: true,
            });
          }

          yield* Effect.sleep(MEET_POLL_INTERVAL_MS);
        }
      }).pipe(Effect.ensuring(teardown()));

      pollFiber = yield* Effect.forkDetach(runLoop);

      return {
        switchModel: () =>
          evalPage(
            `window.openbotListener && window.openbotListener.switchModel ? window.openbotListener.switchModel() : null`,
          ).pipe(
            Effect.map((value) => (typeof value === "number" ? value : null)),
            Effect.orElseSucceed(() => null),
          ),
        setThinking: (active: boolean) =>
          evalPage(
            `window.openbotListener && window.openbotListener.thinking ? (window.openbotListener.thinking(${encodeUnknownJson(active)}), true) : false`,
          ).pipe(Effect.asVoid, Effect.ignore),
        pendingInput: (speaker: string) =>
          evalPage(pendingInputExpr(speaker)).pipe(
            Effect.map((value) => value === true),
            Effect.orElseSucceed(() => false),
          ),
        postReply: postReplyToMeet,
        close: teardown,
      } satisfies BotMeetSessionHandle;
    }),
  };
}

// ── Core BotMeet Service ─────────────────────────────────────────────────────

interface ActiveMeetSession {
  readonly callId: string;
  readonly agentId: string;
  readonly code: string;
  readonly discussion: MeetDiscussion;
  readonly work: MeetWork;
  readonly replies: MeetChatReplies;
  fiber: Fiber.Fiber<void, never> | null;
  handle: BotMeetSessionHandle | null;
  queuedModels: string[];
  carry: boolean;
  summarized: boolean;
}

export const makeBotMeet = Effect.fn("OpenBot.meet")(function* (
  stateDir: string,
  changed: () => void,
  options?: BotMeetOptions,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const speechOpt = yield* Effect.serviceOption(SpeechService);
  const scopeOpt = yield* Effect.serviceOption(Scope.Scope);
  const lock = Semaphore.makeUnsafe(1);
  const audioLock = Semaphore.makeUnsafe(1);
  const filePath = path.join(stateDir, "openbot-meet.json");

  const clock = yield* Clock.Clock;
  const nowMs = (): Effect.Effect<number> =>
    options?.now ? Effect.sync(options.now) : clock.currentTimeMillis;

  const services = yield* Effect.context<never>();
  const runSync = Effect.runSyncWith(services);
  const nowMsSync = (): number => (options?.now ? options.now() : clock.currentTimeMillisUnsafe());
  const nextUuidSync = (): string => runSync(random.uuidV4());

  let state: StoredMeetState = defaultState();
  if (yield* fs.exists(filePath)) {
    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) state = parseState(raw);
  }
  state.summaries ??= {};
  state.savedHistories ??= {};

  const persist = Effect.fn("OpenBot.meetPersist")(function* () {
    yield* fs
      .makeDirectory(path.dirname(filePath), { recursive: true })
      .pipe(Effect.mapError(() => failed("Could not create Google Meet state directory.")));
    yield* writeFileStringAtomically({
      filePath,
      contents: encodeUnknownJson(state),
    }).pipe(
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
      Effect.mapError(() => failed("Could not save Google Meet state.")),
    );
  });

  // Boot crash recovery: mark any persisted in-flight calls interrupted/ended so they never block future joins.
  let recoveredCount = 0;
  const bootNowIso = isoFromMs(yield* nowMs());
  for (let index = 0; index < state.calls.length; index += 1) {
    const call = state.calls[index]!;
    if (isActiveCallStatus(call.status)) {
      state.calls[index] = {
        ...call,
        status: "ended",
        endedAt: call.endedAt ?? bootNowIso,
        error: call.error ?? MEET_STATUS.interrupted,
      };
      recoveredCount += 1;
    }
  }
  if (recoveredCount > 0) {
    yield* persist().pipe(Effect.ignore);
  }

  const activeSessions = new Map<string, ActiveMeetSession>();
  const summaryFibers = new Set<Fiber.Fiber<void, never>>();

  let boundTranscribe: BotMeetTranscriber | null = null;
  let boundResolveExecutablePath: (() => Effect.Effect<string | undefined>) | null = null;
  let boundModelCatalog: BotMeetModelCatalog | null = null;
  let boundAvatarResolver: BotMeetAvatarResolver | null = null;
  let boundAssistant: BotMeetAssistantHooks = {};

  const bindTranscribe = (transcriber: BotMeetTranscriber): void => {
    boundTranscribe = transcriber;
  };

  const bindExecutablePath = (resolver: () => Effect.Effect<string | undefined>): void => {
    boundResolveExecutablePath = resolver;
  };

  const bindModelCatalog = (catalog: BotMeetModelCatalog): void => {
    boundModelCatalog = catalog;
  };

  const bindAvatarResolver = (resolver: BotMeetAvatarResolver): void => {
    boundAvatarResolver = resolver;
  };

  const bindAssistant = (hooks: BotMeetAssistantHooks): void => {
    boundAssistant = { ...boundAssistant, ...hooks };
  };

  const getClean = (): ((text: string) => string) =>
    boundAssistant.clean ?? options?.clean ?? redactRoutineError;

  const emitStatusEvent = (callId: string, agentId: string, text: string): void => {
    (boundAssistant.onStatusEvent ?? options?.onStatusEvent)?.({ callId, agentId, text });
  };

  const resolveAvailableModels = Effect.fn("OpenBot.meetAvailableModels")(function* () {
    const provider = boundModelCatalog?.availableModels ?? options?.availableModels;
    if (provider) {
      const result = provider();
      const dynamic = Effect.isEffect(result)
        ? yield* result.pipe(Effect.orElseSucceed(() => [] as readonly string[]))
        : result;
      if (dynamic.length > 0) return [...dynamic];
    }
    return state.availableModels.length > 0
      ? [...state.availableModels]
      : [...OPENBOT_MEET_DEFAULT_MODELS];
  });

  const resolveAvailableModelsSync = (): string[] => {
    const provider = boundModelCatalog?.availableModels ?? options?.availableModels;
    if (provider) {
      const result = provider();
      if (!Effect.isEffect(result) && result.length > 0) return [...result];
    }
    return state.availableModels.length > 0
      ? [...state.availableModels]
      : [...OPENBOT_MEET_DEFAULT_MODELS];
  };

  const resolveServerModelName = (): string | null =>
    boundModelCatalog?.serverModelName?.() ?? options?.serverModelName?.() ?? state.serverModelName;

  const resolveDefaultModelId = (available: readonly string[]): string =>
    available.includes(state.defaultModelId)
      ? state.defaultModelId
      : (available[0] ?? DEFAULT_MEET_MODEL_ID);

  const transcribePcmRaw = Effect.fn("OpenBot.meetTranscribeRaw")(function* (
    pcm16: Uint8Array,
    modelId: string,
  ): Effect.fn.Return<string, OpenBotChannelError> {
    const activeTranscriber = boundTranscribe ?? options?.transcribe;
    if (activeTranscriber) {
      return yield* activeTranscriber(pcm16, modelId);
    }
    if (Option.isSome(speechOpt)) {
      return yield* speechOpt.value
        .transcribe(pcm16, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, "pcm16", modelId)
        .pipe(
          Effect.mapError((cause) =>
            failed(cause instanceof Error ? cause.message : String(cause)),
          ),
        );
    }
    return "";
  });

  const persistHistoryForCall = (
    call: OpenBotMeetCall,
    entries: readonly MeetEntry[],
    workThreadId?: string,
  ): void => {
    if (!entries.length) return;
    state.savedHistories ??= {};
    const snapshotEntries = entries.slice(-MAX_TRANSCRIPT_ENTRIES);
    state.savedHistories[call.id] = snapshotEntries;
    if (call.threadId) state.savedHistories[call.threadId] = snapshotEntries;
    if (workThreadId) state.savedHistories[workThreadId] = snapshotEntries;
    const keys = Object.keys(state.savedHistories);
    if (keys.length > MAX_STORED_HISTORIES * 2) {
      for (const oldKey of keys.slice(0, keys.length - MAX_STORED_HISTORIES * 2)) {
        delete state.savedHistories[oldKey];
      }
    }
  };

  const persistSummaryForCall = (
    call: OpenBotMeetCall,
    summary: string,
    workThreadId?: string,
  ): void => {
    state.summaries ??= {};
    state.summaries[call.id] = summary;
    if (call.threadId) state.summaries[call.threadId] = summary;
    if (workThreadId) state.summaries[workThreadId] = summary;
  };

  const finalizeCallSession = Effect.fn("OpenBot.meetFinalizeSession")(function* (
    call: OpenBotMeetCall,
    session: ActiveMeetSession | undefined,
  ) {
    if (session) {
      if (session.carry) {
        return;
      }
      if (session.summarized) return;
      session.summarized = true;
      yield* session.replies.stop().pipe(Effect.ignore);
    }

    const history: MeetEntry[] = session?.discussion.history.length
      ? [...session.discussion.history]
      : call.transcript.map((entry) => ({
          source: entry.isAgent ? ("reply" as const) : ("speech" as const),
          name: entry.speaker,
          text: entry.text,
        }));

    const hasContent = history.some((entry) => entry.source !== "reply");
    const work = session?.work;
    if (history.length > 0) {
      persistHistoryForCall(call, history, work?.taskId);
      yield* persist().pipe(Effect.ignore);
    }

    if (!hasContent) {
      if (work) yield* work.close().pipe(Effect.ignore);
      return;
    }

    const targetWork =
      work ??
      new MeetWork({
        agentId: call.agentId,
        callId: call.id,
        initialThreadId: call.threadId,
        clean: getClean(),
        nextUuid: nextUuidSync,
        ...(options?.now ? { now: options.now } : {}),
        ...((boundAssistant.generateReply ?? options?.generateReply)
          ? { generateReply: boundAssistant.generateReply ?? options?.generateReply }
          : {}),
        ...((boundAssistant.ensureThread ?? options?.ensureThread)
          ? { ensureThread: boundAssistant.ensureThread ?? options?.ensureThread }
          : {}),
        ...((boundAssistant.onThreadMessage ?? options?.onThreadMessage)
          ? { onMessage: boundAssistant.onThreadMessage ?? options?.onThreadMessage }
          : {}),
        ...((boundAssistant.summaryTimeoutMs ?? options?.summaryTimeoutMs)
          ? { summaryTimeoutMs: boundAssistant.summaryTimeoutMs ?? options?.summaryTimeoutMs }
          : {}),
      });

    const summaryTask = Effect.gen(function* () {
      const threadId =
        targetWork.taskId ?? call.threadId ?? (yield* targetWork.ensureThread(undefined, true));
      const summary = yield* targetWork.summarize(history);
      persistHistoryForCall(call, history, threadId);
      persistSummaryForCall(call, summary, threadId);
      yield* persist().pipe(Effect.ignore);
      const onSummary = boundAssistant.onSummary ?? options?.onSummary;
      if (onSummary) {
        const res = onSummary({
          callId: call.id,
          agentId: call.agentId,
          threadId,
          summary,
          itemType: "meet-summary",
        });
        if (Effect.isEffect(res)) yield* res.pipe(Effect.ignore);
      }
      changed();
    }).pipe(Effect.ensuring(targetWork.close().pipe(Effect.ignore)));

    const fiber = yield* Effect.forkDetach(summaryTask, { startImmediately: true });
    summaryFibers.add(fiber);
    fiber.addObserver(() => {
      summaryFibers.delete(fiber);
    });
  });

  const closeSession = Effect.fn("OpenBot.meetCloseSession")(function* (
    callId: string,
    opts?: { readonly carry?: boolean },
  ) {
    const session = activeSessions.get(callId);
    if (!session) return undefined;
    if (opts?.carry) {
      session.carry = true;
    }
    activeSessions.delete(callId);
    if (!session.carry) {
      yield* session.replies.stop().pipe(Effect.ignore);
    } else {
      const before = session.discussion.interrupted.size;
      yield* session.replies.interruptForReconnect().pipe(Effect.ignore);
      if (session.discussion.interrupted.size > before) {
        session.work.interrupted();
      }
    }
    if (session.handle) {
      yield* session.handle.close().pipe(Effect.ignore);
    }
    if (session.fiber) {
      yield* Fiber.interrupt(session.fiber).pipe(Effect.ignore);
    }
    return session;
  });

  const updateCallStatusLocked = Effect.fn("OpenBot.meetUpdateStatusLocked")(function* (
    callId: string,
    status: OpenBotMeetCallStatus,
    error?: string | null,
  ) {
    let finishedCall: OpenBotMeetCall | undefined;
    let finishedSession: ActiveMeetSession | undefined;

    yield* lock.withPermit(
      Effect.gen(function* () {
        const index = state.calls.findIndex((entry) => entry.id === callId);
        if (index < 0) return;
        const current = state.calls[index]!;
        if (
          (current.status === "ended" || current.status === "declined") &&
          status !== "ended" &&
          status !== "declined"
        ) {
          return;
        }
        const nowIso = isoFromMs(yield* nowMs());
        const terminal = isTerminalCallStatus(status);
        const updated: OpenBotMeetCall = {
          ...current,
          status,
          endedAt: terminal ? (current.endedAt ?? nowIso) : null,
          error: error !== undefined ? error : current.error,
        };
        state.calls[index] = updated;
        if (terminal) {
          finishedCall = updated;
          finishedSession = activeSessions.get(callId);
          activeSessions.delete(callId);
        }
        yield* persist().pipe(Effect.ignore);
        changed();
      }),
    );

    if (finishedCall) {
      yield* finalizeCallSession(finishedCall, finishedSession).pipe(Effect.ignore);
    }
  });

  const appendTranscriptLocked = Effect.fn("OpenBot.meetAppendTranscriptLocked")(function* (
    callId: string,
    speaker: string,
    text: string,
    isAgent = false,
  ) {
    const cleaned = text.trim();
    if (!cleaned) return;
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const index = state.calls.findIndex((entry) => entry.id === callId);
        if (index < 0) return;
        const current = state.calls[index]!;
        const last = current.transcript.at(-1);
        if (last && last.speaker === speaker && last.text === cleaned && last.isAgent === isAgent) {
          return;
        }
        const nowIso = isoFromMs(yield* nowMs());
        const entry = {
          id: yield* random.uuidV4(),
          speaker,
          text: cleaned.slice(0, 8_000),
          at: nowIso,
          isAgent,
        };
        state.calls[index] = {
          ...current,
          status:
            current.status === "joining" || current.status === "waiting-admit"
              ? "joined"
              : current.status,
          transcript: [...current.transcript, entry].slice(-MAX_TRANSCRIPT_ENTRIES),
        };
        yield* persist().pipe(Effect.ignore);
        changed();
      }),
    );
  });

  if (Option.isSome(scopeOpt)) {
    yield* Scope.addFinalizer(
      scopeOpt.value,
      Effect.gen(function* () {
        const ids = [...activeSessions.keys()];
        for (const id of ids) {
          yield* closeSession(id).pipe(Effect.ignore);
        }
        if (summaryFibers.size > 0) {
          yield* Fiber.interruptAll([...summaryFibers]).pipe(Effect.ignore);
        }
      }),
    );
  }

  const shouldLaunchBrowser =
    options?.driver !== undefined || (options?.enableBrowserLaunch ?? Option.isSome(scopeOpt));
  const resolvedDriver: BotMeetBrowserDriver | null = shouldLaunchBrowser
    ? (options?.driver ??
      createPlaywrightMeetDriver({
        ...(options?.headless !== undefined ? { headless: options.headless } : {}),
        ...(options?.formTimeoutMs !== undefined ? { formTimeoutMs: options.formTimeoutMs } : {}),
        ...(options?.admitTimeoutMs !== undefined
          ? { admitTimeoutMs: options.admitTimeoutMs }
          : {}),
        ...(options?.leaveDrainTimeoutMs !== undefined
          ? { leaveDrainTimeoutMs: options.leaveDrainTimeoutMs }
          : {}),
        ...(options?.leaveConfirmTimeoutMs !== undefined
          ? { leaveConfirmTimeoutMs: options.leaveConfirmTimeoutMs }
          : {}),
        resolveExecutablePath: () =>
          boundResolveExecutablePath
            ? boundResolveExecutablePath()
            : options?.resolveExecutablePath
              ? options.resolveExecutablePath()
              : Effect.undefined,
      }))
    : null;

  const resolveAvatarForAgent = Effect.fn("OpenBot.meetResolveAvatar")(function* (
    agentId: string,
    guestName: string,
  ): Effect.fn.Return<BotMeetAvatarConfig> {
    const resolver = boundAvatarResolver ?? options?.resolveAvatar;
    if (resolver) {
      const resolved = resolver(agentId);
      const config = Effect.isEffect(resolved)
        ? yield* resolved.pipe(Effect.orElseSucceed(() => null))
        : resolved;
      if (config) return config;
    }
    return options?.avatar ?? { label: guestName, seed: agentId };
  });

  const createSessionState = (
    call: OpenBotMeetCall,
    carried?: { readonly discussion: MeetDiscussion; readonly work: MeetWork },
  ): ActiveMeetSession => {
    const clean = getClean();
    const discussion = carried?.discussion ?? new MeetDiscussion();
    const work =
      carried?.work ??
      new MeetWork({
        agentId: call.agentId,
        callId: call.id,
        initialThreadId: call.threadId,
        clean,
        nextUuid: nextUuidSync,
        ...(options?.now ? { now: options.now } : {}),
        ...((boundAssistant.generateReply ?? options?.generateReply)
          ? { generateReply: boundAssistant.generateReply ?? options?.generateReply }
          : {}),
        ...((boundAssistant.searchWeb ?? options?.searchWeb)
          ? { searchWeb: boundAssistant.searchWeb ?? options?.searchWeb }
          : {}),
        ...((boundAssistant.saveAttachment ?? options?.saveAttachment)
          ? { saveAttachment: boundAssistant.saveAttachment ?? options?.saveAttachment }
          : {}),
        ...((boundAssistant.ensureThread ?? options?.ensureThread)
          ? { ensureThread: boundAssistant.ensureThread ?? options?.ensureThread }
          : {}),
        ...((boundAssistant.onThreadMessage ?? options?.onThreadMessage)
          ? { onMessage: boundAssistant.onThreadMessage ?? options?.onThreadMessage }
          : {}),
        ...((boundAssistant.summaryTimeoutMs ?? options?.summaryTimeoutMs)
          ? { summaryTimeoutMs: boundAssistant.summaryTimeoutMs ?? options?.summaryTimeoutMs }
          : {}),
      });

    const session: ActiveMeetSession = {
      callId: call.id,
      agentId: call.agentId,
      code: call.code,
      discussion,
      work,
      replies: undefined as unknown as MeetChatReplies,
      fiber: null,
      handle: null,
      queuedModels: [],
      carry: false,
      summarized: false,
    };

    const isStillWanted = () => activeSessions.get(call.id) === session;

    const beforeCommit = Effect.fn("OpenBot.meetBeforeCommit")(function* (
      speaker: string,
    ): Effect.fn.Return<void, OpenBotChannelError> {
      if (!speaker) return;
      const pendingFn = session.handle?.pendingInput;
      if (!pendingFn) return;
      while (isStillWanted()) {
        const busy = yield* pendingFn(speaker);
        if (!busy) return;
        yield* Effect.sleep(100);
      }
    });

    const postReply = Effect.fn("OpenBot.meetPostReplyCallback")(function* (
      text: string,
      requester?: string,
    ): Effect.fn.Return<void, OpenBotChannelError> {
      if (!isStillWanted()) return yield* failed("Meet chat unavailable");
      if (session.handle?.postReply) {
        yield* session.handle.postReply(text, requester);
      }
      yield* appendTranscriptLocked(call.id, call.guestName, text, true);
    });

    const thinkingDelayMs = boundAssistant.thinkingDelayMs ?? options?.thinkingDelayMs;
    const replies = new MeetChatReplies(
      {
        name: call.guestName,
        clean,
        now: nowMsSync,
        nextUuid: nextUuidSync,
        ...(thinkingDelayMs !== undefined ? { thinkingDelayMs } : {}),
        generate: work.answer,
        beforeCommit,
        active: isStillWanted,
        reconnecting: () => session.carry,
        record: (entries) => work.record(entries),
        sent: (text, sources) => work.sent(text, sources),
        progress: (text) => work.update(text),
        thinking: (active) =>
          session.handle?.setThinking ? session.handle.setThinking(active) : Effect.void,
        post: postReply,
        status: (text) => emitStatusEvent(call.id, call.agentId, text),
      },
      discussion,
    );

    (session as { replies: MeetChatReplies }).replies = replies;
    return session;
  };

  const startDriverSession = Effect.fn("OpenBot.meetStartDriverSession")(function* (
    call: OpenBotMeetCall,
    carried?: { readonly discussion: MeetDiscussion; readonly work: MeetWork },
  ) {
    const session = createSessionState(call, carried);
    activeSessions.set(call.id, session);

    if (!resolvedDriver) return;

    const onAudioSegment = Effect.fn("OpenBot.meetAudioSegment")(function* (
      segment: BotMeetAudioSegment,
    ) {
      const { activeCall, segmentModelId } = yield* audioLock.withPermit(
        Effect.sync(() => {
          const found = state.calls.find((entry) => entry.id === call.id);
          const dequeued =
            activeSessions.get(call.id)?.queuedModels.shift() ??
            found?.modelId ??
            state.defaultModelId;
          return { activeCall: found, segmentModelId: dequeued };
        }),
      );
      if (!activeCall) return;

      // Validate PCM16 bounds: non-empty, <= 400,000 bytes, even byte length (16-bit samples).
      const byteLength = segment.pcm16.byteLength;
      if (byteLength === 0 || byteLength > MAX_PCM_BYTES || byteLength % 2 !== 0) {
        emitStatusEvent(call.id, call.agentId, MEET_STATUS.gap);
        return;
      }

      const speaker =
        typeof segment.speaker === "string" &&
        segment.speaker.length <= 100 &&
        !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(segment.speaker)
          ? segment.speaker.trim()
          : "";

      const available = yield* resolveAvailableModels();
      const fallbackModelId = resolveDefaultModelId(available);

      const transcribedResult = yield* transcribePcmRaw(segment.pcm16, segmentModelId).pipe(
        Effect.catch((error) => {
          if (segmentModelId === fallbackModelId) {
            return Effect.fail(error);
          }
          return transcribePcmRaw(segment.pcm16, fallbackModelId).pipe(
            Effect.tap(() =>
              audioLock.withPermit(
                lock.withPermit(
                  Effect.gen(function* () {
                    const live = activeSessions.get(call.id);
                    if (live) {
                      live.queuedModels = live.queuedModels.map((queued) =>
                        queued === segmentModelId ? fallbackModelId : queued,
                      );
                    }
                    const idx = state.calls.findIndex((entry) => entry.id === call.id);
                    if (idx >= 0 && state.calls[idx]!.modelId === segmentModelId) {
                      state.calls[idx] = { ...state.calls[idx]!, modelId: fallbackModelId };
                      yield* persist().pipe(Effect.ignore);
                      changed();
                    }
                    emitStatusEvent(call.id, call.agentId, MEET_STATUS.modelFallback);
                  }),
                ),
              ),
            ),
          );
        }),
        Effect.result,
      );

      if (transcribedResult._tag === "Failure") {
        emitStatusEvent(call.id, call.agentId, MEET_STATUS.gap);
        return;
      }

      const cleaned = transcribedResult.success.trim();
      if (cleaned.length > 0) {
        yield* appendTranscriptLocked(call.id, speaker, cleaned, false);
        yield* session.replies.hear(cleaned, speaker).pipe(Effect.ignore);
      }
      if (cleaned.length === 0 || segment.gap === true) {
        emitStatusEvent(call.id, call.agentId, MEET_STATUS.gap);
      }
    });

    const onTextEvent = Effect.fn("OpenBot.meetTextEvent")(function* (event: BotMeetTextEvent) {
      // Upstream OpenBot does not scrape DOM captions (eliminating caption vs audio duplication).
      if (event.source === "caption") return;
      const queued = session.replies.queueChat(event.speaker, event.text, event.id);
      if (queued) {
        yield* appendTranscriptLocked(call.id, event.speaker, event.text, false);
        yield* session.replies.start().pipe(Effect.ignore);
      }
    });

    const onStatus = Effect.fn("OpenBot.meetDriverStatus")(function* (
      status: OpenBotMeetCallStatus,
      error?: string | null,
    ) {
      yield* updateCallStatusLocked(call.id, status, error);
      if (status === "joined") {
        yield* session.replies.resume().pipe(Effect.ignore);
      }
    });

    const callbacks: BotMeetDriverCallbacks = {
      onStatus,
      onAudioSegment,
      onTextEvent,
      onAmbiguousNames: (names) =>
        Effect.sync(() => {
          session.replies.observeNames(names);
        }),
      onGap: () =>
        Effect.sync(() => {
          emitStatusEvent(call.id, call.agentId, MEET_STATUS.gap);
        }),
    };

    const avatar = yield* resolveAvatarForAgent(call.agentId, call.guestName);
    const joinReq: BotMeetJoinRequest = {
      callId: call.id,
      agentId: call.agentId,
      code: call.code,
      url: call.url,
      guestName: call.guestName,
      modelId: call.modelId,
      avatar,
    };

    const launcher = Effect.gen(function* () {
      const joined = yield* resolvedDriver.join(joinReq, callbacks).pipe(Effect.result);
      if (joined._tag === "Failure") {
        yield* updateCallStatusLocked(call.id, "failed", joined.failure.message);
        return;
      }
      if (activeSessions.get(call.id) !== session) {
        yield* joined.success.close().pipe(Effect.ignore);
        return;
      }
      session.handle = joined.success;
    });

    session.fiber = yield* Effect.forkDetach(launcher);
  });

  const modelSettingsFor = Effect.fn("OpenBot.meetModelSettingsFor")(function* (
    callId: string | null,
  ): Effect.fn.Return<OpenBotMeetModelSettings, OpenBotChannelError> {
    const available = yield* resolveAvailableModels();
    const defaultModelId = resolveDefaultModelId(available);
    const serverModelName = resolveServerModelName();
    if (callId === null) {
      return {
        modelId: defaultModelId,
        defaultModelId,
        available,
        serverModelName,
      };
    }
    const call = state.calls.find((entry) => entry.id === callId);
    if (!call) {
      return yield* notFound(`Google Meet call ${callId} not found.`);
    }
    return {
      modelId: call.modelId,
      defaultModelId,
      available,
      serverModelName,
    };
  });

  const joinCallLocked = Effect.fn("OpenBot.meetJoinCallLocked")(function* (input: {
    readonly agentId: string;
    readonly code: string;
    readonly threadId?: string | null;
    readonly guestName?: string;
    readonly modelId?: string;
    readonly carried?: { readonly discussion: MeetDiscussion; readonly work: MeetWork };
  }) {
    const activeAny = state.calls.find((call) => isActiveCallStatus(call.status));
    if (activeAny) {
      return yield* refused(MEET_STATUS.busy);
    }
    const available = yield* resolveAvailableModels();
    const defaultModelId = resolveDefaultModelId(available);
    const modelId = input.modelId ?? defaultModelId;
    if (!available.includes(modelId)) {
      return yield* refused(`Transcription model "${modelId}" is not available.`);
    }
    const nowIso = isoFromMs(yield* nowMs());
    const guestName = sanitizeMeetGuestName(input.guestName, getClean());
    const call: OpenBotMeetCall = {
      id: yield* random.uuidV4(),
      agentId: input.agentId,
      threadId: input.carried?.work.taskId ?? input.threadId ?? null,
      code: input.code,
      url: `${MEET_ORIGIN}/${input.code}?hl=en`,
      guestName,
      status: "joining",
      modelId,
      transcript: [],
      joinedAt: nowIso,
      endedAt: null,
      error: null,
    };
    state.calls = [call, ...state.calls].slice(0, MAX_STORED_CALLS);
    yield* persist();
    changed();
    yield* startDriverSession(call, input.carried);
    return call;
  });

  const action = Effect.fn("OpenBot.meetAction")(function* (
    input: OpenBotMeetAction,
  ): Effect.fn.Return<OpenBotMeetResult, OpenBotChannelError> {
    let finalizeAfterLock:
      | { readonly call: OpenBotMeetCall; readonly session: ActiveMeetSession | undefined }
      | undefined;

    const result = yield* lock.withPermit(
      Effect.gen(function* () {
        const nowIso = isoFromMs(yield* nowMs());

        switch (input._tag) {
          case "getModelSettings": {
            const settings = yield* modelSettingsFor(input.callId);
            return { _tag: "modelSettings" as const, settings };
          }
          case "setModelSettings": {
            const available = yield* resolveAvailableModels();
            if (!available.includes(input.modelId)) {
              return yield* refused(`Transcription model "${input.modelId}" is not available.`);
            }
            if (input.callId === null) {
              state.defaultModelId = input.modelId;
            } else {
              const index = state.calls.findIndex((entry) => entry.id === input.callId);
              if (index < 0) return yield* notFound(`Google Meet call ${input.callId} not found.`);
              const current = state.calls[index]!;
              if (!isActiveCallStatus(current.status)) {
                return yield* refused(MEET_STATUS.missing);
              }
              if (input.modelId !== current.modelId) {
                const active = activeSessions.get(input.callId);
                if (active?.handle?.switchModel) {
                  const queuedResult = yield* audioLock.withPermit(
                    Effect.gen(function* () {
                      const queued = yield* active.handle!.switchModel!().pipe(
                        Effect.timeoutOption(MEET_SWITCH_MODEL_TIMEOUT_MS),
                      );
                      if (Option.isNone(queued)) return "timeout" as const;
                      if (queued.value === null) {
                        return current.status === "joined" ? ("invalid" as const) : ("ok" as const);
                      }
                      if (
                        !Number.isInteger(queued.value) ||
                        queued.value < active.queuedModels.length ||
                        queued.value > MAX_QUEUED_SEGMENTS
                      ) {
                        return "invalid" as const;
                      }
                      while (active.queuedModels.length < queued.value) {
                        active.queuedModels.push(current.modelId);
                      }
                      return "ok" as const;
                    }),
                  );
                  if (queuedResult === "timeout") {
                    return yield* refused(MEET_STATUS.missing);
                  }
                  if (queuedResult === "invalid") {
                    return yield* refused(MEET_STATUS.modelUnavailable);
                  }
                }
                state.calls[index] = { ...current, modelId: input.modelId };
                emitStatusEvent(current.id, current.agentId, MEET_STATUS.model(input.modelId));
              }
            }
            yield* persist();
            changed();
            const settings = yield* modelSettingsFor(input.callId);
            return { _tag: "modelSettings" as const, settings };
          }
          case "listCalls": {
            const includeEnded = input.includeEnded ?? true;
            const calls = state.calls.filter((call) => {
              if (input.agentId && call.agentId !== input.agentId) return false;
              if (!includeEnded && isTerminalCallStatus(call.status)) {
                return false;
              }
              return true;
            });
            const settings = yield* modelSettingsFor(null);
            return { _tag: "calls" as const, calls, modelSettings: settings };
          }
          case "getCall": {
            const call = state.calls.find((entry) => entry.id === input.callId);
            if (!call) return yield* notFound(`Google Meet call ${input.callId} not found.`);
            return { _tag: "call" as const, call };
          }
          case "join": {
            const code = extractGoogleMeetCode(input.codeOrUrl);
            if (!code) {
              return yield* refused(
                "Invalid Google Meet code or URL. Expected format: abc-defg-hij or https://meet.google.com/abc-defg-hij.",
              );
            }
            const call = yield* joinCallLocked({
              agentId: input.agentId,
              code,
              ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
              ...(input.guestName !== undefined ? { guestName: input.guestName } : {}),
              ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
            });
            return { _tag: "call" as const, call };
          }
          case "leave": {
            const index = state.calls.findIndex((entry) => entry.id === input.callId);
            if (index < 0) return yield* notFound(`Google Meet call ${input.callId} not found.`);
            const session = yield* closeSession(input.callId);
            const current = state.calls[index]!;
            const updated: OpenBotMeetCall = {
              ...current,
              status: "ended",
              endedAt: current.endedAt ?? nowIso,
              error: input.reason ?? current.error,
            };
            state.calls[index] = updated;
            yield* persist();
            changed();
            finalizeAfterLock = { call: updated, session };
            return { _tag: "call" as const, call: updated };
          }
          case "appendTranscript": {
            const index = state.calls.findIndex((entry) => entry.id === input.callId);
            if (index < 0) return yield* notFound(`Google Meet call ${input.callId} not found.`);
            const current = state.calls[index]!;
            const entry = {
              id: yield* random.uuidV4(),
              speaker: input.speaker,
              text: input.text,
              at: nowIso,
              isAgent: input.isAgent ?? false,
            };
            const updated: OpenBotMeetCall = {
              ...current,
              status:
                current.status === "joining" || current.status === "waiting-admit"
                  ? "joined"
                  : current.status,
              transcript: [...current.transcript, entry].slice(-MAX_TRANSCRIPT_ENTRIES),
            };
            state.calls[index] = updated;
            const session = activeSessions.get(input.callId);
            if (session) {
              session.discussion.history.push({
                source: entry.isAgent ? "reply" : "speech",
                name: entry.speaker,
                text: entry.text,
              });
            }
            yield* persist();
            changed();
            return { _tag: "call" as const, call: updated };
          }
          case "updateStatus": {
            const index = state.calls.findIndex((entry) => entry.id === input.callId);
            if (index < 0) return yield* notFound(`Google Meet call ${input.callId} not found.`);
            const current = state.calls[index]!;
            const terminal = isTerminalCallStatus(input.status);
            let session: ActiveMeetSession | undefined;
            if (terminal) {
              session = yield* closeSession(input.callId);
            }
            const updated: OpenBotMeetCall = {
              ...current,
              status: input.status,
              endedAt: terminal ? (current.endedAt ?? nowIso) : null,
              error: input.error !== undefined ? input.error : current.error,
            };
            state.calls[index] = updated;
            yield* persist();
            changed();
            if (terminal) {
              finalizeAfterLock = { call: updated, session };
            }
            return { _tag: "call" as const, call: updated };
          }
        }
      }),
    );

    if (finalizeAfterLock) {
      yield* finalizeCallSession(finalizeAfterLock.call, finalizeAfterLock.session).pipe(
        Effect.ignore,
      );
    }

    return result;
  });

  const reconnect = Effect.fn("OpenBot.meetReconnect")(function* (input: {
    readonly agentId: string;
    readonly callId?: string;
    readonly codeOrUrl?: string;
    readonly threadId?: string | null;
    readonly guestName?: string;
  }): Effect.fn.Return<OpenBotMeetCall, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const nowIso = isoFromMs(yield* nowMs());
        const active = state.calls.find((call) => isActiveCallStatus(call.status));
        if (active && active.agentId !== input.agentId) {
          return yield* refused(MEET_STATUS.busy);
        }
        if (active && input.callId && active.id !== input.callId) {
          return yield* refused(MEET_STATUS.busy);
        }

        const prior =
          (input.callId ? state.calls.find((call) => call.id === input.callId) : undefined) ??
          active ??
          state.calls.find((call) => call.agentId === input.agentId);

        const nextCode = input.codeOrUrl
          ? extractGoogleMeetCode(input.codeOrUrl)
          : (prior?.code ?? null);
        if (!nextCode) {
          return yield* notFound(MEET_STATUS.missing);
        }

        let carried: { readonly discussion: MeetDiscussion; readonly work: MeetWork } | undefined;
        let carriedModelId: string | undefined;

        if (active) {
          const sameCode = active.code === nextCode;
          const oldSession = yield* closeSession(active.id, { carry: sameCode });
          const idx = state.calls.findIndex((entry) => entry.id === active.id);
          if (idx >= 0) {
            state.calls[idx] = {
              ...state.calls[idx]!,
              status: "ended",
              endedAt: state.calls[idx]!.endedAt ?? nowIso,
            };
          }
          if (sameCode && oldSession) {
            carried = { discussion: oldSession.discussion, work: oldSession.work };
            carriedModelId = active.modelId;
          }
        }

        return yield* joinCallLocked({
          agentId: input.agentId,
          code: nextCode,
          ...(input.threadId !== undefined
            ? { threadId: input.threadId }
            : prior?.threadId !== undefined
              ? { threadId: prior.threadId }
              : {}),
          guestName: input.guestName ?? prior?.guestName ?? "OpenBot",
          ...(carriedModelId ? { modelId: carriedModelId } : {}),
          ...(carried ? { carried } : {}),
        });
      }),
    );
  });

  const retryRequest = Effect.fn("OpenBot.meetRetryRequest")(function* (
    callId: string,
    requestId: string,
  ): Effect.fn.Return<void, OpenBotChannelError> {
    const session = activeSessions.get(callId);
    if (!session) {
      return yield* refused(MEET_STATUS.missing);
    }
    yield* session.replies.retry(requestId);
  });

  const handleCommand = Effect.fn("OpenBot.meetHandleCommand")(function* (
    input: BotMeetCommandInput,
  ): Effect.fn.Return<BotMeetCommandResult, OpenBotChannelError> {
    const text = input.text.trim();
    const isCommand = meetCommand(input);
    const isRetryPhrase = isMeetRetryMessage(input);
    if (!isCommand && !isRetryPhrase) {
      return { handled: false };
    }
    if (removedMeetCommand(text)) {
      return yield* refused(MEET_STATUS.unavailable);
    }

    const parsedAction = meetAction(text);
    const active = state.calls.find((call) => isActiveCallStatus(call.status));

    if (parsedAction === "leave") {
      if (!active || active.agentId !== input.agentId) {
        return { handled: true, action: "missing", message: MEET_STATUS.missing };
      }
      const res = yield* action({ _tag: "leave", callId: active.id });
      return {
        handled: true,
        action: "leave",
        message: MEET_STATUS.ended,
        ...(res._tag === "call" ? { call: res.call } : {}),
      };
    }

    if (parsedAction === "reconnect") {
      const call = yield* reconnect({
        agentId: input.agentId,
        ...(input.replyToMessageId ? { callId: input.replyToMessageId } : {}),
        ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
        ...(input.guestName !== undefined ? { guestName: input.guestName } : {}),
      }).pipe(Effect.result);
      if (call._tag === "Failure") {
        const isBusy = call.failure.message === MEET_STATUS.busy;
        return {
          handled: true,
          action: isBusy ? "busy" : "missing",
          message: call.failure.message,
        };
      }
      return {
        handled: true,
        action: "reconnect",
        message: MEET_STATUS.joining(call.success.guestName),
        call: call.success,
      };
    }

    if (parsedAction?.startsWith("retry ")) {
      if (!active || active.agentId !== input.agentId) {
        return yield* refused(MEET_STATUS.missing);
      }
      const requestId = parsedAction.slice("retry ".length);
      yield* retryRequest(active.id, requestId);
      return {
        handled: true,
        action: "retry",
        message: MEET_STATUS.workRetried(requestId),
        call: active,
      };
    }

    let code = meetCode(text);
    if (!code && isRetryPhrase) {
      const now = yield* nowMs();
      const invite = findRetryInvite(input.recentMessages ?? [], {
        ...(input.senderId !== undefined ? { senderId: input.senderId } : {}),
        nowMs: now,
        ...(input.hasActiveTurn !== undefined ? { hasActiveTurn: input.hasActiveTurn } : {}),
      });
      if (!invite) {
        return { handled: false };
      }
      code = invite.code;
    }

    if (!code) {
      return { handled: true, action: "usage", message: MEET_STATUS.usage };
    }

    if (active) {
      return { handled: true, action: "busy", message: MEET_STATUS.busy };
    }

    const joined = yield* action({
      _tag: "join",
      agentId: input.agentId,
      codeOrUrl: code,
      ...(input.threadId !== undefined ? { threadId: input.threadId } : {}),
      ...(input.guestName !== undefined ? { guestName: input.guestName } : {}),
    });
    return {
      handled: true,
      action: "join",
      ...(joined._tag === "call"
        ? { call: joined.call, message: MEET_STATUS.joining(joined.call.guestName) }
        : {}),
    };
  });

  const getSummary = (callIdOrThreadId: string): string | null =>
    state.summaries?.[callIdOrThreadId] ?? null;

  const savedMeetingContext = (threadIdOrCallId: string, question: string): string | undefined => {
    for (const session of activeSessions.values()) {
      if (session.callId === threadIdOrCallId || session.work.taskId === threadIdOrCallId) {
        return buildSavedMeetingContext(session.discussion.history, question, getClean());
      }
    }
    const saved = state.savedHistories?.[threadIdOrCallId];
    if (saved && saved.length > 0) {
      return buildSavedMeetingContext(saved, question, getClean());
    }
    const call = state.calls.find(
      (entry) => entry.id === threadIdOrCallId || entry.threadId === threadIdOrCallId,
    );
    if (!call || call.transcript.length === 0) return undefined;
    const entries: MeetEntry[] = call.transcript.map((entry) => ({
      source: entry.isAgent ? "reply" : "speech",
      name: entry.speaker,
      text: entry.text,
    }));
    return buildSavedMeetingContext(entries, question, getClean());
  };

  const taskProgress = (taskId: string): string | undefined => {
    for (const session of activeSessions.values()) {
      if (session.work.taskId === taskId) return session.work.progress;
    }
    return undefined;
  };

  const hasWorkThread = (taskId: string): boolean => {
    for (const session of activeSessions.values()) {
      if (session.work.taskId === taskId) return true;
    }
    return false;
  };

  const hasTranscript = (threadId: string): boolean =>
    hasWorkThread(threadId) ||
    Boolean(state.savedHistories?.[threadId]?.length) ||
    Boolean(state.summaries?.[threadId]) ||
    state.calls.some((call) => call.threadId === threadId && call.transcript.length > 0);

  const stopTask = Effect.fn("OpenBot.meetStopTask")(function* (taskId: string) {
    for (const session of activeSessions.values()) {
      if (session.work.taskId === taskId && session.work.progress) {
        yield* session.replies.stop();
        session.work.stopped();
      }
    }
  });

  const getInterruptedRequests = (
    callId: string,
  ): ReadonlyArray<{ readonly id: string; readonly text: string }> => {
    const session = activeSessions.get(callId);
    if (!session) return [];
    return [...session.discussion.interrupted.entries()].map(([id, q]) => ({
      id,
      text: q.request,
    }));
  };

  const waitForReplies = Effect.fn("OpenBot.meetWaitForReplies")(function* (callId?: string) {
    const sessions = callId
      ? [activeSessions.get(callId)].filter((s): s is ActiveMeetSession => Boolean(s))
      : [...activeSessions.values()];
    for (const session of sessions) {
      yield* session.replies.waitIdle();
    }
  });

  const waitForSummaries = Effect.fn("OpenBot.meetWaitForSummaries")(function* () {
    while (summaryFibers.size > 0) {
      const current = [...summaryFibers];
      yield* Fiber.awaitAll(current).pipe(Effect.ignore);
    }
  });

  const snapshot = (): OpenBotMeetSnapshot => {
    const available = resolveAvailableModelsSync();
    const defaultModelId = resolveDefaultModelId(available);
    return {
      calls: [...state.calls],
      modelSettings: {
        modelId: defaultModelId,
        defaultModelId,
        available,
        serverModelName: resolveServerModelName(),
      },
    };
  };

  return {
    snapshot,
    action,
    reconnect,
    retryRequest,
    handleCommand,
    getSummary,
    savedMeetingContext,
    taskProgress,
    hasWorkThread,
    hasTranscript,
    stopTask,
    getInterruptedRequests,
    waitForReplies,
    waitForSummaries,
    bindTranscribe,
    bindExecutablePath,
    bindModelCatalog,
    bindAvatarResolver,
    bindAssistant,
  };
});

export type BotMeet = Effect.Success<ReturnType<typeof makeBotMeet>>;

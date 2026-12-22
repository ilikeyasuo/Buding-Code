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
const MEET_POLL_INTERVAL_MS = 350;
const MEET_JOIN_TIMEOUT_MS = 90_000;
const MEET_ALONE_GRACE_MS = 10_000;

const MEET_CODE_PATTERN = /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/u;
const MEET_URL_PATTERN =
  /^https?:\/\/meet\.google\.com\/([a-z]{3}-[a-z]{4}-[a-z]{3})(?:[/?#].*)?$/iu;

const refused = (message: string) => new OpenBotChannelError({ reason: "refused", message });
const notFound = (message: string) => new OpenBotChannelError({ reason: "not-found", message });
const failed = (message: string) => new OpenBotChannelError({ reason: "failed", message });

const isoFromMs = (ms: number): string => DateTime.formatIso(DateTime.makeUnsafe(ms));
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function extractGoogleMeetCode(codeOrUrl: string): string | null {
  const trimmed = codeOrUrl.trim().toLowerCase();
  if (MEET_CODE_PATTERN.test(trimmed)) return trimmed;
  const match = MEET_URL_PATTERN.exec(codeOrUrl.trim());
  return match?.[1]?.toLowerCase() ?? null;
}

export interface BotMeetAvatarConfig {
  readonly label: string;
  readonly color?: string;
  readonly photoBase64?: string;
  readonly fps?: number;
}

export interface BotMeetAudioSegment {
  readonly pcm16: Uint8Array;
  readonly speaker: string | null;
  readonly gap?: boolean;
}

export interface BotMeetTextEvent {
  readonly speaker: string;
  readonly text: string;
  readonly source: "caption" | "chat";
}

export interface BotMeetDriverCallbacks {
  readonly onStatus: (status: OpenBotMeetCallStatus, error?: string | null) => Effect.Effect<void>;
  readonly onAudioSegment: (segment: BotMeetAudioSegment) => Effect.Effect<void>;
  readonly onTextEvent: (event: BotMeetTextEvent) => Effect.Effect<void>;
}

export interface BotMeetSessionHandle {
  readonly switchModel?: () => Effect.Effect<number | null>;
  readonly setThinking?: (active: boolean) => Effect.Effect<void>;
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
  modelId: string,
) => Effect.Effect<string, OpenBotChannelError>;

export interface BotMeetOptions {
  readonly availableModels?: () => readonly string[];
  readonly serverModelName?: () => string | null;
  readonly now?: () => number;
  readonly driver?: BotMeetBrowserDriver;
  readonly transcribe?: BotMeetTranscriber;
  readonly resolveExecutablePath?: () => Effect.Effect<string | undefined>;
  readonly headless?: boolean;
  readonly avatar?: BotMeetAvatarConfig;
  readonly enableBrowserLaunch?: boolean;
}

interface StoredMeetState {
  version: 1;
  defaultModelId: string;
  serverModelName: string | null;
  availableModels: string[];
  calls: OpenBotMeetCall[];
}

const defaultState = (): StoredMeetState => ({
  version: 1,
  defaultModelId: DEFAULT_MEET_MODEL_ID,
  serverModelName: null,
  availableModels: [...OPENBOT_MEET_DEFAULT_MODELS],
  calls: [],
});

const parseState = (raw: string): StoredMeetState => {
  const fallback = defaultState();
  try {
    const parsed = decodeUnknownJson(raw);
    if (!isRecord(parsed) || parsed.version !== 1) return fallback;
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
    };
  } catch {
    return fallback;
  }
};

// Generates the OpenBot meet-audio + meet-avatar-stream + caption/chat observer script injected
// before Google Meet initializes its WebRTC/AudioContext graph.
export function buildMeetInitScript(params: {
  readonly origin: string;
  readonly pathname: string;
  readonly avatar: BotMeetAvatarConfig;
}): string {
  const originJson = JSON.stringify(params.origin);
  const pathJson = JSON.stringify(params.pathname);
  const avatarJson = JSON.stringify({
    label: params.avatar.label,
    color: params.avatar.color ?? "#7882ff",
    photoBase64: params.avatar.photoBase64 ?? null,
    fps: params.avatar.fps ?? 30,
  });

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
    const display = document.createElement("canvas");
    display.width = 640;
    display.height = 360;
    const context = display.getContext("2d");
    if (!context) throw new DOMException("Device unavailable", "NotAllowedError");
    let photoBitmap = null;
    if (face.photoBase64) {
      try {
        const bytes = Uint8Array.from(atob(face.photoBase64), (c) => c.charCodeAt(0));
        photoBitmap = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
      } catch {}
    }
    const hex = /^#([\\da-f]{2})([\\da-f]{2})([\\da-f]{2})$/iu.exec(face.color || "#7882ff");
    const rgb = hex ? hex.slice(1).map((p) => Number.parseInt(p, 16)).join(",") : "120,130,255";
    const tint = (alpha) => "rgba(" + rgb + "," + Math.max(0, Math.min(1, alpha)).toFixed(3) + ")";
    let level = 0;
    let transition = 0;
    let time = 0;
    let last = performance.now();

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

      const glow = context.createRadialGradient(cx, cy, 0, cx, cy, 420);
      glow.addColorStop(0, tint(0.32 + level * 0.25));
      glow.addColorStop(1, tint(0));
      context.fillStyle = glow;
      context.fillRect(0, 0, width, height);

      const ring = 156;
      context.lineCap = "round";
      context.lineWidth = 4;
      context.strokeStyle = tint(0.22 + level * 0.6);
      context.beginPath();
      context.arc(cx, cy, ring, 0, Math.PI * 2);
      context.stroke();

      if (mood > 0) {
        const turn = seconds * Math.PI;
        context.lineWidth = 5;
        context.strokeStyle = "rgba(255,255,255," + (0.75 * mood).toFixed(3) + ")";
        context.beginPath();
        context.arc(cx, cy, ring, turn, turn + Math.PI * 0.55);
        context.stroke();
      }

      if (photoBitmap) {
        context.save();
        context.beginPath();
        context.arc(cx, cy, 128, 0, Math.PI * 2);
        context.clip();
        context.drawImage(photoBitmap, cx - 128, cy - 128, 256, 256);
        context.restore();
      } else {
        context.fillStyle = tint(0.85);
        context.beginPath();
        context.arc(cx, cy, 118, 0, Math.PI * 2);
        context.fill();
        context.fillStyle = "#ffffff";
        context.font = "600 72px system-ui, sans-serif";
        context.textAlign = "center";
        context.textBaseline = "middle";
        const initial = (face.label || "B").trim().slice(0, 2).toUpperCase();
        context.fillText(initial, cx, cy + 4);
      }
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
        if (photoBitmap) photoBitmap.close();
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
  const seenCaptions = new Set();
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

  function unreadMessages() {
    const list = [];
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
      seenMessages.add(id);
      list.push({ id, name: name.slice(0, 100), text: text.slice(0, 8000) });
      if (list.length >= 50) break;
    }
    return list;
  }

  function readCaptions() {
    const list = [];
    const blocks = document.querySelectorAll('.a4cQT [jsname="tgaKEf"], .nMcdL, [aria-live="polite"] [jsname="tgaKEf"]');
    for (const blockEl of blocks) {
      const container = blockEl.closest(".nMcdL") || blockEl.parentElement;
      const speakerEl = container ? container.querySelector(".zs7s8d, .NWpY1d, [jsname='r4nke']") : null;
      const speaker = (speakerEl && speakerEl.textContent ? speakerEl.textContent : "").trim();
      const text = (blockEl.textContent || "").trim();
      if (!text || text.length < 2) continue;
      const key = speaker + "::" + text;
      if (seenCaptions.has(key)) continue;
      seenCaptions.add(key);
      if (seenCaptions.size > 500) {
        const first = seenCaptions.values().next().value;
        if (first) seenCaptions.delete(first);
      }
      list.push({ speaker: speaker.slice(0, 100), text: text.slice(0, 2000) });
    }
    return list;
  }

  function room() {
    return {
      present: !!document.querySelector('[aria-label="Leave call"]'),
      people: participantCount(),
      ambiguousNames: [...ambiguousNames],
      messages: unreadMessages(),
      captions: readCaptions(),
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
      stop: () => {
        recording = false;
        for (const track of tracks.values()) track.flush();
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

const PRE_JOIN_DISMISS_AND_CHECK_SCRIPT = `(() => {
  const declined = [...document.querySelectorAll('h1,h2,[role="heading"]')].some(
    (h) => h.clientHeight && /you can['’]t join (?:this )?(?:video call|meeting)|request to join was denied|you were denied entry/i.test(h.innerText || "")
  );
  if (declined) return "declined";
  const inCall = !!document.querySelector('[aria-label="Leave call"]');
  const waiting = /wait until.{0,30}host|asking to join|let you in|waiting for (?:the |a )?host|request to join has been sent/is.test(document.body.innerText || "");
  if (inCall && !waiting) return "joined";
  if (waiting) return "waiting-admit";
  const buttons = [...document.querySelectorAll('button,[role="button"]')].filter((e) => e.clientHeight && !e.disabled);
  for (const label of ["Continue without microphone and camera", "Continue without microphone", "Continue without camera", "Continue as guest"]) {
    const button = buttons.find((e) => [e.ariaLabel, e.innerText].some((t) => (t || "").trim() === label));
    if (button) {
      button.click();
      return "dismissed";
    }
  }
  const name = document.querySelector('input[placeholder="Enter your name"]');
  return name && name.clientHeight && !name.disabled ? "form" : "loading";
})()`;

interface BrowserRoomState {
  readonly present?: unknown;
  readonly people?: unknown;
  readonly messages?: unknown;
  readonly captions?: unknown;
}

interface BrowserAudioSegmentResult {
  readonly pcmBase64?: unknown;
  readonly speaker?: unknown;
  readonly gap?: unknown;
}

function createPlaywrightMeetDriver(options?: {
  readonly headless?: boolean;
  readonly resolveExecutablePath?: () => Effect.Effect<string | undefined>;
}): BotMeetBrowserDriver {
  return {
    join: Effect.fn("OpenBot.meetPlaywrightJoin")(function* (request, callbacks) {
      const targetUrl = URL.parse(request.url);
      if (!targetUrl || targetUrl.origin !== "https://meet.google.com") {
        return yield* refused(`Invalid Google Meet URL: ${request.url}`);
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

      const browser: Browser = yield* Effect.tryPromise({
        try: () =>
          playwright.chromium.launch({
            headless: options?.headless ?? true,
            ...(executablePath ? { executablePath } : {}),
            args: [
              "--use-fake-ui-for-media-stream",
              "--use-fake-device-for-media-stream",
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

      const teardown = Effect.fn("OpenBot.meetPlaywrightTeardown")(function* () {
        if (closed) return;
        closed = true;
        if (pollFiber) {
          yield* Fiber.interrupt(pollFiber).pipe(Effect.ignore);
          pollFiber = null;
        }
        if (page && !page.isClosed()) {
          yield* Effect.tryPromise({
            try: async () => {
              await page!
                .evaluate(
                  `(() => {
                    if (window.openbotListener && window.openbotListener.stop) window.openbotListener.stop();
                    const leaveBtn = document.querySelector('[aria-label="Leave call"]');
                    if (leaveBtn) leaveBtn.click();
                  })()`,
                )
                .catch(() => undefined);
              await page!.close();
            },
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
            permissions: ["microphone", "camera"],
            viewport: { width: 1280, height: 720 },
          });
          await context.addInitScript(
            buildMeetInitScript({
              origin: targetUrl.origin,
              pathname: targetUrl.pathname,
              avatar: request.avatar,
            }),
          );
          page = await context.newPage();
          await page.goto(request.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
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

      const runLoop = Effect.gen(function* () {
        let joined = false;
        let submittedForm = false;
        let lastStatus: OpenBotMeetCallStatus = "joining";
        let aloneSince: number | null = null;
        const joinDeadline = (yield* Clock.currentTimeMillis) + MEET_JOIN_TIMEOUT_MS;

        while (!closed && !activePage.isClosed()) {
          if (!joined) {
            const state = yield* Effect.tryPromise({
              try: () => activePage.evaluate(PRE_JOIN_DISMISS_AND_CHECK_SCRIPT) as Promise<string>,
              catch: () => "error",
            }).pipe(Effect.orElseSucceed(() => "error"));

            if (state === "declined") {
              yield* callbacks.onStatus("declined", "Entry to Google Meet was denied.");
              return;
            }
            if (state === "form" && !submittedForm) {
              submittedForm = true;
              yield* Effect.tryPromise({
                try: async () => {
                  const nameInput = activePage.locator('input[placeholder="Enter your name"]');
                  if (await nameInput.isVisible()) {
                    await nameInput.fill(request.guestName);
                  }
                  await activePage
                    .evaluate(
                      `(() => {
                        const camBtn = document.querySelector('[aria-label^="Turn on camera"]');
                        if (camBtn) camBtn.click();
                        const joinBtn = [...document.querySelectorAll('button,[role="button"]')].find(
                          (el) =>
                            el.clientHeight > 0 &&
                            !el.disabled &&
                            [el.getAttribute("aria-label"), el.innerText].some((text) => {
                              const t = (text || "").trim();
                              return t.startsWith("Ask to join") || t === "Join now";
                            }),
                        );
                        if (joinBtn) joinBtn.click();
                      })()`,
                    )
                    .catch(() => undefined);
                },
                catch: () => undefined,
              }).pipe(Effect.ignore);
            } else if (state === "waiting-admit" && lastStatus !== "waiting-admit") {
              lastStatus = "waiting-admit";
              yield* callbacks.onStatus("waiting-admit");
            } else if (state === "joined") {
              joined = true;
              lastStatus = "joined";
              yield* Effect.tryPromise({
                try: () =>
                  activePage.evaluate(
                    `(() => {
                      const listener = window.openbotListener;
                      if (listener && listener.resume) void listener.resume();
                      if (listener && listener.start) listener.start(${encodeUnknownJson(request.guestName)});
                    })()`,
                  ),
                catch: () => undefined,
              }).pipe(Effect.ignore);
              yield* callbacks.onStatus("joined");
            } else if ((yield* Clock.currentTimeMillis) > joinDeadline) {
              yield* callbacks.onStatus("failed", "Timed out waiting to join Google Meet.");
              return;
            }
          } else {
            // Pull next audio segment from meet-audio listener
            const rawSegment = yield* Effect.tryPromise({
              try: () =>
                activePage.evaluate(
                  `window.openbotListener && window.openbotListener.next ? window.openbotListener.next() : null`,
                ) as Promise<BrowserAudioSegmentResult | null>,
              catch: () => null,
            }).pipe(Effect.orElseSucceed(() => null));

            if (rawSegment && typeof rawSegment.pcmBase64 === "string" && rawSegment.pcmBase64) {
              const pcm16 = new Uint8Array(Buffer.from(rawSegment.pcmBase64, "base64"));
              if (pcm16.byteLength > 0) {
                yield* callbacks.onAudioSegment({
                  pcm16,
                  speaker: typeof rawSegment.speaker === "string" ? rawSegment.speaker : null,
                  gap: rawSegment.gap === true,
                });
              }
            }

            // Poll in-call room state (presence, participants, chat messages, live captions)
            const roomState = yield* Effect.tryPromise({
              try: () =>
                activePage.evaluate(
                  `window.openbotListener && window.openbotListener.room ? window.openbotListener.room() : null`,
                ) as Promise<BrowserRoomState | null>,
              catch: () => null,
            }).pipe(Effect.orElseSucceed(() => null));

            if (roomState) {
              if (Array.isArray(roomState.messages)) {
                for (const msg of roomState.messages) {
                  if (isRecord(msg) && typeof msg.text === "string" && msg.text.trim().length > 0) {
                    yield* callbacks.onTextEvent({
                      speaker: typeof msg.name === "string" ? msg.name.trim() : "",
                      text: msg.text.trim(),
                      source: "chat",
                    });
                  }
                }
              }
              if (Array.isArray(roomState.captions)) {
                for (const cap of roomState.captions) {
                  if (isRecord(cap) && typeof cap.text === "string" && cap.text.trim().length > 0) {
                    yield* callbacks.onTextEvent({
                      speaker: typeof cap.speaker === "string" ? cap.speaker.trim() : "",
                      text: cap.text.trim(),
                      source: "caption",
                    });
                  }
                }
              }
              if (roomState.present === false) {
                yield* callbacks.onStatus("ended");
                return;
              }
              if (roomState.people === 1) {
                const nowMillis = yield* Clock.currentTimeMillis;
                aloneSince ??= nowMillis;
                if (nowMillis - aloneSince >= MEET_ALONE_GRACE_MS) {
                  yield* callbacks.onStatus("ended", "All other participants left the meeting.");
                  return;
                }
              } else {
                aloneSince = null;
              }
            }
          }

          yield* Effect.sleep(MEET_POLL_INTERVAL_MS);
        }
      }).pipe(Effect.ensuring(teardown()));

      pollFiber = yield* Effect.forkDetach(runLoop);

      return {
        switchModel: () =>
          Effect.tryPromise({
            try: () =>
              activePage.evaluate(
                `window.openbotListener && window.openbotListener.switchModel ? window.openbotListener.switchModel() : null`,
              ) as Promise<number | null>,
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null)),
        setThinking: (active: boolean) =>
          Effect.tryPromise({
            try: () =>
              activePage.evaluate(
                `if (window.openbotListener && window.openbotListener.thinking) window.openbotListener.thinking(${encodeUnknownJson(active)});`,
              ),
            catch: () => undefined,
          }).pipe(Effect.asVoid, Effect.ignore),
        close: teardown,
      } satisfies BotMeetSessionHandle;
    }),
  };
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
  const filePath = path.join(stateDir, "openbot-meet.json");

  const nowMs = (): Effect.Effect<number> =>
    options?.now ? Effect.sync(options.now) : Clock.currentTimeMillis;

  let state: StoredMeetState = defaultState();
  if (yield* fs.exists(filePath)) {
    const raw = yield* fs.readFileString(filePath).pipe(Effect.orElseSucceed(() => ""));
    if (raw) state = parseState(raw);
  }

  const activeSessions = new Map<
    string,
    { readonly fiber: Fiber.Fiber<void, never> | null; handle: BotMeetSessionHandle | null }
  >();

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

  let boundTranscribe: BotMeetTranscriber | null = null;
  let boundResolveExecutablePath: (() => Effect.Effect<string | undefined>) | null = null;

  const bindTranscribe = (transcriber: BotMeetTranscriber): void => {
    boundTranscribe = transcriber;
  };

  const bindExecutablePath = (resolver: () => Effect.Effect<string | undefined>): void => {
    boundResolveExecutablePath = resolver;
  };

  const transcribePcm = Effect.fn("OpenBot.meetTranscribe")(function* (
    pcm16: Uint8Array,
    modelId: string,
  ): Effect.fn.Return<string | null> {
    const activeTranscriber = boundTranscribe ?? options?.transcribe;
    if (activeTranscriber) {
      const text = yield* activeTranscriber(pcm16, modelId).pipe(Effect.orElseSucceed(() => ""));
      const cleaned = text.trim();
      return cleaned.length > 0 ? cleaned : null;
    }
    if (Option.isSome(speechOpt)) {
      const text = yield* speechOpt.value
        .transcribe(pcm16, DEFAULT_SPEECH_TRANSCRIPTION_OPTIONS, "pcm16")
        .pipe(Effect.orElseSucceed(() => ""));
      const cleaned = text.trim();
      return cleaned.length > 0 ? cleaned : null;
    }
    return null;
  });

  const updateCallStatusLocked = Effect.fn("OpenBot.meetUpdateStatusLocked")(function* (
    callId: string,
    status: OpenBotMeetCallStatus,
    error?: string | null,
  ) {
    return yield* lock.withPermit(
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
        const isTerminal = status === "ended" || status === "declined" || status === "failed";
        state.calls[index] = {
          ...current,
          status,
          endedAt: isTerminal ? (current.endedAt ?? nowIso) : null,
          error: error !== undefined ? error : current.error,
        };
        if (isTerminal) {
          activeSessions.delete(callId);
        }
        yield* persist().pipe(Effect.ignore);
        changed();
      }),
    );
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
        if (last && last.speaker === speaker && last.text === cleaned) {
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

  const closeSession = Effect.fn("OpenBot.meetCloseSession")(function* (callId: string) {
    const session = activeSessions.get(callId);
    if (!session) return;
    activeSessions.delete(callId);
    if (session.handle) {
      yield* session.handle.close().pipe(Effect.ignore);
    }
    if (session.fiber) {
      yield* Fiber.interrupt(session.fiber).pipe(Effect.ignore);
    }
  });

  if (Option.isSome(scopeOpt)) {
    yield* Scope.addFinalizer(
      scopeOpt.value,
      Effect.gen(function* () {
        const ids = [...activeSessions.keys()];
        for (const id of ids) {
          yield* closeSession(id).pipe(Effect.ignore);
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
        resolveExecutablePath: () =>
          boundResolveExecutablePath
            ? boundResolveExecutablePath()
            : options?.resolveExecutablePath
              ? options.resolveExecutablePath()
              : Effect.undefined,
      }))
    : null;

  const startDriverSession = Effect.fn("OpenBot.meetStartDriverSession")(function* (
    call: OpenBotMeetCall,
  ) {
    if (!resolvedDriver) return;
    const sessionRecord: {
      fiber: Fiber.Fiber<void, never> | null;
      handle: BotMeetSessionHandle | null;
    } = {
      fiber: null,
      handle: null,
    };
    activeSessions.set(call.id, sessionRecord);

    const onAudioSegment = Effect.fn("OpenBot.meetAudioSegment")(function* (
      segment: BotMeetAudioSegment,
    ) {
      const activeCall = state.calls.find((entry) => entry.id === call.id);
      if (!activeCall) return;
      const transcribed = yield* transcribePcm(segment.pcm16, activeCall.modelId);
      if (transcribed) {
        yield* appendTranscriptLocked(call.id, segment.speaker ?? "", transcribed, false);
      }
    });

    const callbacks: BotMeetDriverCallbacks = {
      onStatus: (status, error) => updateCallStatusLocked(call.id, status, error),
      onAudioSegment,
      onTextEvent: (event) => appendTranscriptLocked(call.id, event.speaker, event.text, false),
    };

    const joinReq: BotMeetJoinRequest = {
      callId: call.id,
      agentId: call.agentId,
      code: call.code,
      url: call.url,
      guestName: call.guestName,
      modelId: call.modelId,
      avatar: options?.avatar ?? { label: call.guestName },
    };

    const launcher = Effect.gen(function* () {
      const joined = yield* resolvedDriver.join(joinReq, callbacks).pipe(Effect.result);
      if (joined._tag === "Failure") {
        yield* updateCallStatusLocked(call.id, "failed", joined.failure.message);
        return;
      }
      if (!activeSessions.has(call.id)) {
        yield* joined.success.close().pipe(Effect.ignore);
        return;
      }
      sessionRecord.handle = joined.success;
    });

    sessionRecord.fiber = yield* Effect.forkDetach(launcher);
  });

  const availableModels = (): string[] => {
    const dynamic = options?.availableModels?.();
    const list = dynamic && dynamic.length > 0 ? [...dynamic] : state.availableModels;
    return list.length > 0 ? list : [...OPENBOT_MEET_DEFAULT_MODELS];
  };

  const modelSettingsFor = (
    callId: string | null,
  ): Effect.Effect<OpenBotMeetModelSettings, OpenBotChannelError> => {
    const available = availableModels();
    const serverModelName = options?.serverModelName?.() ?? state.serverModelName;
    if (callId === null) {
      return Effect.succeed({
        modelId: state.defaultModelId,
        defaultModelId: state.defaultModelId,
        available,
        serverModelName,
      });
    }
    const call = state.calls.find((entry) => entry.id === callId);
    if (!call) {
      return Effect.fail(notFound(`Google Meet call ${callId} not found.`));
    }
    return Effect.succeed({
      modelId: call.modelId,
      defaultModelId: state.defaultModelId,
      available,
      serverModelName,
    });
  };

  const action = Effect.fn("OpenBot.meetAction")(function* (
    input: OpenBotMeetAction,
  ): Effect.fn.Return<OpenBotMeetResult, OpenBotChannelError> {
    return yield* lock.withPermit(
      Effect.gen(function* () {
        const nowIso = isoFromMs(yield* nowMs());

        switch (input._tag) {
          case "getModelSettings": {
            const settings = yield* modelSettingsFor(input.callId);
            return { _tag: "modelSettings" as const, settings };
          }
          case "setModelSettings": {
            const available = availableModels();
            if (!available.includes(input.modelId)) {
              return yield* refused(`Transcription model "${input.modelId}" is not available.`);
            }
            if (input.callId === null) {
              state.defaultModelId = input.modelId;
            } else {
              const index = state.calls.findIndex((entry) => entry.id === input.callId);
              if (index < 0) return yield* notFound(`Google Meet call ${input.callId} not found.`);
              state.calls[index] = { ...state.calls[index]!, modelId: input.modelId };
              const active = activeSessions.get(input.callId);
              if (active?.handle?.switchModel) {
                yield* active.handle.switchModel().pipe(Effect.ignore);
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
              if (
                !includeEnded &&
                (call.status === "ended" || call.status === "declined" || call.status === "failed")
              ) {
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
            const activeForAgent = state.calls.find(
              (call) =>
                call.agentId === input.agentId &&
                (call.status === "joining" ||
                  call.status === "waiting-admit" ||
                  call.status === "joined"),
            );
            if (activeForAgent) {
              return yield* refused(
                `Agent ${input.agentId} is already in an active Google Meet call (${activeForAgent.code}).`,
              );
            }
            const available = availableModels();
            const modelId = input.modelId ?? state.defaultModelId;
            if (!available.includes(modelId)) {
              return yield* refused(`Transcription model "${modelId}" is not available.`);
            }
            const call: OpenBotMeetCall = {
              id: yield* random.uuidV4(),
              agentId: input.agentId,
              threadId: input.threadId ?? null,
              code,
              url: `https://meet.google.com/${code}`,
              guestName: input.guestName ?? "OpenBot Guest",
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
            yield* startDriverSession(call);
            return { _tag: "call" as const, call };
          }
          case "leave": {
            const index = state.calls.findIndex((entry) => entry.id === input.callId);
            if (index < 0) return yield* notFound(`Google Meet call ${input.callId} not found.`);
            yield* closeSession(input.callId);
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
              status: current.status === "joining" ? "joined" : current.status,
              transcript: [...current.transcript, entry].slice(-MAX_TRANSCRIPT_ENTRIES),
            };
            state.calls[index] = updated;
            yield* persist();
            changed();
            return { _tag: "call" as const, call: updated };
          }
          case "updateStatus": {
            const index = state.calls.findIndex((entry) => entry.id === input.callId);
            if (index < 0) return yield* notFound(`Google Meet call ${input.callId} not found.`);
            const current = state.calls[index]!;
            const isTerminal =
              input.status === "ended" || input.status === "declined" || input.status === "failed";
            if (isTerminal) {
              yield* closeSession(input.callId);
            }
            const updated: OpenBotMeetCall = {
              ...current,
              status: input.status,
              endedAt: isTerminal ? (current.endedAt ?? nowIso) : null,
              error: input.error !== undefined ? input.error : current.error,
            };
            state.calls[index] = updated;
            yield* persist();
            changed();
            return { _tag: "call" as const, call: updated };
          }
        }
      }),
    );
  });

  const snapshot = (): OpenBotMeetSnapshot => ({
    calls: [...state.calls],
    modelSettings: {
      modelId: state.defaultModelId,
      defaultModelId: state.defaultModelId,
      available: availableModels(),
      serverModelName: options?.serverModelName?.() ?? state.serverModelName,
    },
  });

  return { snapshot, action, bindTranscribe, bindExecutablePath };
});

export type BotMeet = Effect.Success<ReturnType<typeof makeBotMeet>>;

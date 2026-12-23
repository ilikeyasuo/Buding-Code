import { useSyncExternalStore } from "react";

import { clearChatVisualBackdrop, setChatVisualBackdrop } from "./chatVisualBackdrop";
import { getOpenBotPreference, setOpenBotPreference } from "./openbotPreferencesStore";
import { randomUUID } from "./utils";

export const CHAT_BACKDROP_SCENES = [
  "pond",
  "jellyfish",
  "sunset",
  "snowfall",
  "fireflies",
  "coast",
] as const;

export type ChatBackdropScene = (typeof CHAT_BACKDROP_SCENES)[number];

const CUSTOM_PREFIX = "custom:";

export type ChatBackdropChoice = ChatBackdropScene | `custom:${string}`;

export function isChatBackdropScene(value: unknown): value is ChatBackdropScene {
  return CHAT_BACKDROP_SCENES.some((scene) => scene === value);
}

export function isChatBackdropChoice(value: unknown): value is ChatBackdropChoice {
  if (isChatBackdropScene(value)) return true;
  return (
    typeof value === "string" &&
    value.startsWith(CUSTOM_PREFIX) &&
    value.length > CUSTOM_PREFIX.length
  );
}

export function customBackdropChoice(id: string): ChatBackdropChoice {
  return `${CUSTOM_PREFIX}${id}`;
}

export function customBackdropId(choice: string | null): string | null {
  return choice !== null && choice.startsWith(CUSTOM_PREFIX)
    ? choice.slice(CUSTOM_PREFIX.length)
    : null;
}

export const CHAT_BACKDROP_BASE: Readonly<
  Record<ChatBackdropScene, { readonly light: string; readonly dark: string }>
> = {
  pond: { light: "#e8f6f3", dark: "#0f2426" },
  jellyfish: { light: "#ebf3fa", dark: "#0e1a2b" },
  sunset: { light: "#fbf0f3", dark: "#1d1528" },
  snowfall: { light: "#eef3f7", dark: "#111a26" },
  fireflies: { light: "#f2f5ea", dark: "#121a14" },
  coast: { light: "#fdf0ec", dark: "#1a1030" },
};

export type CustomBackdropKind = "image" | "video" | "page";

export interface CustomBackdropSummary {
  readonly id: string;
  readonly name: string;
  readonly kind: CustomBackdropKind;
  readonly createdAt: number;
}

export interface CustomBackdrop extends CustomBackdropSummary {
  readonly mimeType: string;
  readonly blob: Blob;
}

const CUSTOM_BACKDROP_IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/avif",
] as const;
const CUSTOM_BACKDROP_VIDEO_TYPES = ["video/mp4", "video/webm"] as const;
export const CUSTOM_BACKDROP_UPLOAD_TYPES = [
  ...CUSTOM_BACKDROP_IMAGE_TYPES,
  ...CUSTOM_BACKDROP_VIDEO_TYPES,
] as const;

const IMAGE_MIME_TYPES = new Set<string>(CUSTOM_BACKDROP_IMAGE_TYPES);
const VIDEO_MIME_TYPES = new Set<string>(CUSTOM_BACKDROP_VIDEO_TYPES);
const CUSTOM_BACKDROP_IMAGE_LIMIT = 20 * 1_024 * 1_024;
const CUSTOM_BACKDROP_VIDEO_LIMIT = 100 * 1_024 * 1_024;
const CUSTOM_BACKDROP_CAPACITY = 12;
const NAME_LIMIT = 80;
const INLINE_DATA_URL_LIMIT = 1_500_000;

const DATABASE = "openbot-backdrops";
const STORE = "backdrops";
const CHANGED_CHANNEL = "openbot:custom-backdrops";

export function customBackdropKind(mimeType: string, size: number): CustomBackdropKind | null {
  const type = (mimeType.split(";", 1)[0] ?? "").trim().toLowerCase();
  if (IMAGE_MIME_TYPES.has(type)) return size <= CUSTOM_BACKDROP_IMAGE_LIMIT ? "image" : null;
  if (VIDEO_MIME_TYPES.has(type)) return size <= CUSTOM_BACKDROP_VIDEO_LIMIT ? "video" : null;
  return null;
}

function idbRequest<T>(value: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    value.onsuccess = () => resolve(value.result);
    value.onerror = () => reject(value.error);
  });
}

let databasePromise: Promise<IDBDatabase> | undefined;

function openDatabase(): Promise<IDBDatabase> {
  databasePromise ??= new Promise<IDBDatabase>((resolve, reject) => {
    const open = window.indexedDB.open(DATABASE, 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains(STORE)) {
        open.result.createObjectStore(STORE, { keyPath: "id" });
      }
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
  databasePromise.catch(() => {
    databasePromise = undefined;
  });
  return databasePromise;
}

async function openStore(mode: IDBTransactionMode): Promise<IDBObjectStore> {
  return (await openDatabase()).transaction(STORE, mode).objectStore(STORE);
}

function isCustomBackdrop(value: unknown): value is CustomBackdrop {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.id === "string" &&
    typeof record.name === "string" &&
    (record.kind === "image" || record.kind === "video" || record.kind === "page") &&
    typeof record.mimeType === "string" &&
    record.blob instanceof Blob &&
    typeof record.createdAt === "number"
  );
}

const EMPTY_SUMMARIES: readonly CustomBackdropSummary[] = [];
let summaries: readonly CustomBackdropSummary[] = EMPTY_SUMMARIES;
const listeners = new Set<() => void>();

function summariesEqual(
  a: readonly CustomBackdropSummary[],
  b: readonly CustomBackdropSummary[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (item, index) =>
        item.id === b[index]?.id &&
        item.name === b[index]?.name &&
        item.kind === b[index]?.kind &&
        item.createdAt === b[index]?.createdAt,
    )
  );
}

function emit(): void {
  for (const listener of listeners) listener();
}

async function readAll(): Promise<CustomBackdrop[]> {
  const values: unknown[] = await idbRequest((await openStore("readonly")).getAll());
  return values.filter(isCustomBackdrop).toSorted((a, b) => a.createdAt - b.createdAt);
}

async function refresh(): Promise<void> {
  try {
    const all = await readAll();
    const next = all.map(({ id, name, kind, createdAt }) => ({ id, name, kind, createdAt }));
    if (!summariesEqual(summaries, next)) {
      summaries = next;
      emit();
    }
  } catch {
    // IndexedDB can be unavailable in restricted contexts.
  }
}

let channel: BroadcastChannel | undefined;

function announce(): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel is scoped to the origin
  channel?.postMessage("changed");
}

if (typeof window !== "undefined" && "indexedDB" in window) {
  void refresh();
  if ("BroadcastChannel" in window) {
    channel = new BroadcastChannel(CHANGED_CHANNEL);
    channel.onmessage = () => void refresh();
    import.meta.hot?.dispose(() => channel?.close());
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useCustomBackdrops(): readonly CustomBackdropSummary[] {
  return useSyncExternalStore(
    subscribe,
    () => summaries,
    () => EMPTY_SUMMARIES,
  );
}

export async function readCustomBackdrop(id: string): Promise<CustomBackdrop | null> {
  const record = await idbRequest<unknown>((await openStore("readonly")).get(id));
  return isCustomBackdrop(record) ? record : null;
}

export async function addCustomBackdrop(input: {
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly id?: string;
}): Promise<string> {
  const kind = customBackdropKind(input.mimeType, input.bytes.byteLength);
  if (kind === null) throw new Error("This file cannot be a backdrop.");
  const backdrop: CustomBackdrop = {
    id: input.id ?? randomUUID(),
    name: input.name.trim().slice(0, NAME_LIMIT) || input.mimeType,
    kind,
    mimeType: input.mimeType,
    blob: new Blob([new Uint8Array(input.bytes)], { type: input.mimeType }),
    createdAt: Date.now(),
  };
  const shownId = customBackdropId(getOpenBotPreference("chatBackdrop"));
  const others = (await readAll()).filter(({ id }) => id !== backdrop.id);
  const overflow = Math.max(0, others.length + 1 - CUSTOM_BACKDROP_CAPACITY);
  const oldest = others.filter(({ id }) => id !== shownId).slice(0, overflow);
  const writable = await openStore("readwrite");
  for (const old of oldest) writable.delete(old.id);
  await idbRequest(writable.put(backdrop));
  await refresh();
  announce();
  return backdrop.id;
}

export async function removeCustomBackdrop(id: string): Promise<void> {
  await idbRequest((await openStore("readwrite")).delete(id));
  await refresh();
  announce();
}

function hash(value: number): number {
  const x = Math.sin(value * 127.1 + 311.7) * 43_758.545_3;
  return x - Math.floor(x);
}

function wrap(value: number, size: number): number {
  return ((value % size) + size) % size;
}

function buildStaticSceneSvgDataUrl(scene: ChatBackdropScene, dark: boolean): string {
  const w = 160;
  const h = 90;
  const base = CHAT_BACKDROP_BASE[scene][dark ? "dark" : "light"];
  const rects: string[] = [`<rect width="${w}" height="${h}" fill="${base}"/>`];
  const pushRect = (x: number, y: number, rw: number, rh: number, fill: string, opacity = 1) => {
    const op = opacity >= 0.99 ? "" : ` fill-opacity="${opacity.toFixed(2)}"`;
    rects.push(
      `<rect x="${Math.round(x)}" y="${Math.round(y)}" width="${Math.max(1, Math.round(rw))}" height="${Math.max(1, Math.round(rh))}" fill="${fill}"${op}/>`,
    );
  };
  const t = 4.2;

  if (scene === "pond") {
    const water = dark ? "#1c4245" : "#bfe6e0";
    const pad = dark ? "#2d6847" : "#7cc48a";
    const flower = dark ? "#e7a3c4" : "#f39ac0";
    const orange = dark ? "#e8823a" : "#f28a3c";
    for (let i = 0; i < 42; i += 1) {
      pushRect(hash(i + 2) * w, hash(i + 3) * h, 3, 1, water, 0.65);
    }
    for (let i = 0; i < 5; i += 1) {
      const fx = hash(i + 30) * (w - 16) + 6;
      const fy = hash(i + 40) * (h - 10) + 4;
      pushRect(fx, fy, 9, 3, orange, 0.95);
      pushRect(fx + 2, fy + 1, 3, 2, dark ? "#e9eef0" : "#ffffff", 0.95);
    }
    const pads = [
      [0.08, 0.18, 9],
      [0.9, 0.8, 11],
      [0.14, 0.84, 7],
      [0.87, 0.22, 7],
    ] as const;
    for (const [px, py, r] of pads) {
      pushRect(px * w - r / 2, py * h - r / 2, r, r, pad, 0.92);
    }
    pushRect(0.9 * w - 2, 0.8 * h - 2, 3, 3, flower, 0.95);
  } else if (scene === "jellyfish") {
    const kelp = dark ? "#1f5a47" : "#86c9a1";
    const bubble = dark ? "#35598a" : "#a9cbe8";
    const tones = dark ? ["#ff8fc6", "#a493ff", "#6fd3ff"] : ["#f29cc3", "#ad97ee", "#79c3ea"];
    for (let i = 0; i < 36; i += 1) {
      pushRect(hash(i + 2) * w, hash(i) * h, 2, 2, bubble, 0.7);
    }
    for (let i = 0; i < 6; i += 1) {
      const side = i % 2 === 0;
      const bx = side ? hash(i + 60) * w * 0.16 : w - 4 - hash(i + 60) * w * 0.16;
      const kh = h * (0.25 + hash(i + 61) * 0.25);
      pushRect(bx, h - kh, 2, kh, kelp, 0.85);
    }
    for (let i = 0; i < 5; i += 1) {
      const tone = tones[i % tones.length]!;
      const jx = hash(i + 71) * (w - 14) + 6;
      const jy = hash(i + 70) * (h - 24) + 8;
      pushRect(jx, jy, 7, 4, tone, 0.9);
      pushRect(jx + 1, jy + 4, 1, 7, tone, 0.65);
      pushRect(jx + 3, jy + 4, 1, 9, tone, 0.65);
      pushRect(jx + 5, jy + 4, 1, 7, tone, 0.65);
    }
  } else if (scene === "sunset") {
    const horizon = Math.floor(h * 0.68);
    const grid = dark ? "#ff4fb8" : "#f4bdd9";
    const ridge = dark ? "#3b2160" : "#ecc9e2";
    const sunColor = dark ? "#ff8b6e" : "#ff9b8e";
    if (dark) {
      for (let i = 0; i < 28; i += 1) {
        pushRect(hash(i + 400) * w, hash(i + 500) * horizon * 0.75, 1, 1, "#ffffff", 0.75);
      }
    }
    pushRect(w * 0.74 - 14, horizon - 16, 28, 16, sunColor, 0.92);
    for (let x = 0; x < w; x += 2) {
      const mh = Math.max(
        2,
        Math.round((Math.sin(x * 0.09 + 2) + Math.sin(x * 0.033) + 2) * h * 0.045),
      );
      pushRect(x, horizon - mh, 2, mh, ridge, 0.9);
    }
    pushRect(0, horizon, w, 1, grid, 0.75);
    for (let row = 1; row <= 6; row += 1) {
      const z = (row / 6) * (row / 6);
      pushRect(0, horizon + (h - horizon) * z, w, 1, grid, 0.25 + 0.3 * z);
    }
  } else if (scene === "snowfall") {
    const tree = dark ? "#1f3b35" : "#8db7a6";
    const snow = dark ? "#dfe8f5" : "#ffffff";
    const flake = dark ? "#dfe8f5" : "#a7bed3";
    pushRect(0, h - 4, w, 4, snow, 1);
    for (let i = 0; i < 8; i += 1) {
      const side = i % 2 === 0;
      const tx = side ? hash(i + 80) * w * 0.2 : w - 8 - hash(i + 80) * w * 0.2;
      const th = 14 + Math.round(hash(i + 81) * 14);
      pushRect(tx, h - 4 - th, 6, th, tree, 0.9);
      pushRect(tx + 1, h - 5 - th, 4, 2, snow, 0.95);
    }
    for (let i = 0; i < 70; i += 1) {
      pushRect(
        wrap(hash(i + 92) * w + t, w),
        hash(i + 91) * (h - 4),
        1,
        1,
        flake,
        0.45 + hash(i + 90) * 0.5,
      );
    }
  } else if (scene === "fireflies") {
    const grass = dark ? "#1f3a22" : "#a6cf88";
    const glow = dark ? "#e9ff8a" : "#e3b23c";
    for (let x = 0; x < w; x += 2) {
      const gh = Math.round(4 + hash(x + 700) * 8);
      pushRect(x, h - gh, 2, gh, grass, 0.9);
    }
    for (let i = 0; i < 20; i += 1) {
      const fx = hash(i + 710) * w;
      const fy = h * 0.25 + hash(i + 712) * h * 0.6;
      pushRect(fx - 2, fy - 2, 5, 5, glow, 0.2);
      pushRect(fx, fy, 1, 1, glow, 0.95);
    }
  } else {
    const horizon = Math.floor(h * 0.45);
    const shore = Math.floor(h * 0.6);
    const glow = dark ? "#ff5c8c" : "#ffbaa0";
    const water = dark ? "#1d2c4f" : "#9bd4d2";
    const sand = dark ? "#3a2440" : "#f6dcb4";
    const road = dark ? "#16101f" : "#c4b4c8";
    const curb = dark ? "#ff4fb8" : "#f39ac0";
    pushRect(0, Math.floor(horizon * 0.45), w, horizon - Math.floor(horizon * 0.45), glow, 0.55);
    pushRect(w * 0.2 - 10, horizon - 10, 20, 10, dark ? "#ff8b6e" : "#ffb58a", 0.95);
    pushRect(0, horizon, w, shore - horizon, water, 1);
    pushRect(0, shore, w, h - shore, sand, 1);
    pushRect(0, shore + 3, w, 12, road, 1);
    pushRect(0, shore + 3, w, 1, curb, 0.85);
    pushRect(0, shore + 15, w, 1, curb, 0.85);
    for (let x = 2; x < w; x += 10) {
      pushRect(x, shore + 9, 4, 1, dark ? "#ffd27a" : "#fff6e0", 0.75);
    }
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid slice" shape-rendering="crispEdges">${rects.join("")}</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Could not encode backdrop."));
    };
    reader.onerror = () => reject(reader.error ?? new Error("Could not encode backdrop."));
    reader.readAsDataURL(blob);
  });
}

async function compressImageBlobToDataUrl(blob: Blob): Promise<string> {
  if (blob.size <= INLINE_DATA_URL_LIMIT) {
    return await blobToDataUrl(blob);
  }
  const objectUrl = URL.createObjectURL(blob);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error("Could not decode image."));
      element.src = objectUrl;
    });
    const maxEdge = 1600;
    const scale = Math.min(1, maxEdge / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return await blobToDataUrl(blob);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.82);
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function captureVideoPosterDataUrl(blob: Blob): Promise<string | null> {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const video = document.createElement("video");
    video.muted = true;
    video.playsInline = true;
    video.preload = "metadata";
    video.src = objectUrl;
    await new Promise<void>((resolve, reject) => {
      video.onloadeddata = () => resolve();
      video.onerror = () => reject(new Error("Could not decode video."));
    });
    const maxEdge = 1280;
    const width = video.videoWidth || 1280;
    const height = video.videoHeight || 720;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/jpeg", 0.8);
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export async function applyChatBackdropSelection(options: {
  readonly choice: ChatBackdropChoice | null;
  readonly dark: boolean;
  readonly label: string;
}): Promise<boolean> {
  setOpenBotPreference("chatBackdrop", options.choice);
  if (options.choice === null) {
    clearChatVisualBackdrop();
    return true;
  }
  const updatedAt = new Date().toISOString();
  if (isChatBackdropScene(options.choice)) {
    const src = buildStaticSceneSvgDataUrl(options.choice, options.dark);
    return setChatVisualBackdrop({
      title: options.label,
      src,
      updatedAt,
    });
  }
  const id = customBackdropId(options.choice);
  if (!id) return false;
  const record = await readCustomBackdrop(id);
  if (!record) return false;
  if (record.kind === "image") {
    const src = await compressImageBlobToDataUrl(record.blob);
    return setChatVisualBackdrop({ title: record.name, src, updatedAt });
  }
  if (record.kind === "video") {
    const poster = await captureVideoPosterDataUrl(record.blob);
    if (poster) {
      return setChatVisualBackdrop({ title: record.name, src: poster, updatedAt });
    }
    return false;
  }
  const html = await record.blob.text();
  return setChatVisualBackdrop({ title: record.name, html, updatedAt });
}

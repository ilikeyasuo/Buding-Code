// oxlint-disable effecttsgo/node-builtin-import -- Unique ephemeral Electron partition names use crypto.randomUUID.
import * as NodeCrypto from "node:crypto";
import { normalizePreviewUrl } from "@t3tools/shared/preview";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";
import {
  BrowserWindow,
  type Cookie,
  session as electronSession,
  type Session,
  type WebContents,
  type WebPreferences,
} from "electron";

const COOKIE_LIMIT = 150;
const COOKIE_TEXT_LIMIT = 4096;
const COOKIE_DOMAIN_LIMIT = 253;
const COOKIE_PATH_LIMIT = 1024;
const ADDRESS_BOUND_COOKIE = /^(?:__cf|cf_)/u;
const STORAGE_ENTRY_LIMIT = 200;
const STORAGE_TEXT_LIMIT = 256 * 1024;
const WINDOW_WIDTH = 520;
const WINDOW_HEIGHT = 760;
const STORAGE_READ_DELAY_MS = 1_000;
const SCRIPT_WORLD = 1_018;
const STORAGE_SCRIPT = `({ origin: location.origin, entries: Object.keys(localStorage).map((name) => ({ name, value: localStorage.getItem(name) ?? "" })) })`;
const STORAGE_READ_TIMEOUT_MS = 2_000;
const ERR_ABORTED = -3;

export class LocalSignInFailed extends Schema.TaggedError<LocalSignInFailed>()(
  "LocalSignInFailed",
  { cause: Schema.Defect() },
) {}

export interface LocalSignInTarget {
  readonly serverId: string;
  readonly tabId: string;
}

export interface BrowserSignInStorageEntry {
  readonly name: string;
  readonly value: string;
}

export interface BrowserSignInStorage {
  readonly origin: string;
  readonly entries: readonly BrowserSignInStorageEntry[];
}

export interface BrowserSignInCookie {
  readonly name: string;
  readonly value: string;
  readonly domain: string;
  readonly path: string;
  readonly secure: boolean;
  readonly httpOnly: boolean;
  readonly sameSite: Cookie["sameSite"];
  readonly expirationDate: number | null;
}

export interface LocalSignInCapture {
  readonly target: LocalSignInTarget & { readonly host: string };
  readonly cookies: readonly BrowserSignInCookie[];
  readonly storage: BrowserSignInStorage | null;
  readonly pageUrl: string | null;
  readonly siteAsksForSignIn: boolean;
}

interface PendingSignIn extends LocalSignInTarget {
  readonly host: string;
  readonly session: Session;
  window: BrowserWindow | null;
  readonly ended: Deferred.Deferred<void, LocalSignInFailed>;
  storageTimer: ReturnType<typeof setTimeout> | null;
  storage: BrowserSignInStorage | null;
  storageReads: number;
  storageRead: number;
  mainFrameRequestUrl: string | null;
  siteAsksForSignIn: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isWebUrl(value: string): boolean {
  return /^https?:\/\//iu.test(value);
}

function withoutFragment(url: string): string {
  const hash = url.indexOf("#");
  return hash >= 0 ? url.slice(0, hash) : url;
}

function isBrowserSignInOrigin(origin: string): boolean {
  if (!URL.canParse(origin)) return false;
  const parsed = new URL(origin);
  return (parsed.protocol === "https:" || parsed.protocol === "http:") && parsed.origin === origin;
}

export function browserSignInCookieFitsHost(cookieDomain: string, host: string): boolean {
  const normalizedHost = host.toLowerCase();
  const normalizedDomain = cookieDomain.replace(/^\./u, "").toLowerCase();
  if (!normalizedDomain || !normalizedHost) return false;
  return normalizedHost === normalizedDomain || normalizedHost.endsWith(`.${normalizedDomain}`);
}

export function signInStorage(value: unknown): BrowserSignInStorage | null {
  if (
    !isRecord(value) ||
    typeof value.origin !== "string" ||
    !isBrowserSignInOrigin(value.origin)
  ) {
    return null;
  }
  if (!Array.isArray(value.entries)) return null;
  const entries: BrowserSignInStorageEntry[] = [];
  let text = 0;
  for (const item of value.entries) {
    if (!isRecord(item) || typeof item.name !== "string" || typeof item.value !== "string") {
      continue;
    }
    const size = Buffer.byteLength(JSON.stringify(item.name) + JSON.stringify(item.value));
    if (entries.length >= STORAGE_ENTRY_LIMIT || text + size > STORAGE_TEXT_LIMIT) continue;
    text += size;
    entries.push({ name: item.name, value: item.value });
  }
  return { origin: value.origin, entries };
}

export function signInCookie(cookie: Cookie): BrowserSignInCookie | null {
  const domain = cookie.domain ?? "";
  const path = cookie.path ?? "/";
  if (ADDRESS_BOUND_COOKIE.test(cookie.name)) return null;
  if (cookie.name.length + cookie.value.length > COOKIE_TEXT_LIMIT) return null;
  if (domain.length > COOKIE_DOMAIN_LIMIT || path.length > COOKIE_PATH_LIMIT) return null;
  const bare = domain.replace(/^\./u, "");
  return {
    name: cookie.name,
    value: cookie.value,
    domain: cookie.hostOnly ? bare : `.${bare}`,
    path,
    secure: cookie.secure === true,
    httpOnly: cookie.httpOnly === true,
    sameSite: cookie.sameSite,
    expirationDate:
      cookie.session || cookie.expirationDate === undefined
        ? null
        : Math.max(0, Math.floor(cookie.expirationDate)),
  };
}

export class LocalSignInWindows {
  #pending: PendingSignIn | null = null;

  target(): (LocalSignInTarget & { readonly host: string }) | null {
    const pending = this.#pending;
    return pending
      ? { serverId: pending.serverId, tabId: pending.tabId, host: pending.host }
      : null;
  }

  page(): string | null {
    const contents = this.#pending?.window?.webContents;
    return contents && !contents.isDestroyed() ? contents.getURL() : null;
  }

  readonly open = Effect.fn("LocalSignInWindows.open")(function* (
    this: LocalSignInWindows,
    target: LocalSignInTarget,
    address: string,
  ): Effect.fn.Return<void, LocalSignInFailed> {
    const url = yield* Effect.try({
      try: () => normalizePreviewUrl(address),
      catch: (cause) => new LocalSignInFailed({ cause }),
    });
    const pending = this.#pending;
    if (pending && (pending.serverId !== target.serverId || pending.tabId !== target.tabId)) {
      yield* this.discard();
    }
    const current = this.#pending ?? this.#start(target, new URL(url).hostname);
    this.#openWindow(current, url);
    yield* Deferred.await(current.ended);
  }).bind(this);

  readonly collect = Effect.fn("LocalSignInWindows.collect")(function* (
    this: LocalSignInWindows,
  ): Effect.fn.Return<LocalSignInCapture | null, LocalSignInFailed> {
    const pending = this.#pending;
    if (!pending) return null;
    yield* this.#readStorage(pending);
    const rawCookies = yield* Effect.tryPromise({
      try: () => pending.session.cookies.get({}),
      catch: (cause) => new LocalSignInFailed({ cause }),
    });
    const cookies: BrowserSignInCookie[] = [];
    for (const raw of rawCookies) {
      const cookie = signInCookie(raw);
      if (!cookie || !browserSignInCookieFitsHost(cookie.domain, pending.host)) continue;
      cookies.push(cookie);
      if (cookies.length >= COOKIE_LIMIT) break;
    }
    return {
      target: { serverId: pending.serverId, tabId: pending.tabId, host: pending.host },
      cookies,
      storage: pending.storage,
      pageUrl: this.page(),
      siteAsksForSignIn: pending.siteAsksForSignIn,
    };
  }).bind(this);

  readonly discard = Effect.fn("LocalSignInWindows.discard")(function* (
    this: LocalSignInWindows,
  ): Effect.fn.Return<void> {
    const pending = this.#pending;
    if (!pending) return;
    this.#pending = null;
    if (pending.storageTimer !== null) {
      clearTimeout(pending.storageTimer);
      pending.storageTimer = null;
    }
    const window = pending.window;
    pending.window = null;
    if (window && !window.isDestroyed()) window.destroy();
    if (!Deferred.isDoneUnsafe(pending.ended)) {
      Deferred.doneUnsafe(pending.ended, Exit.void);
    }
    yield* Effect.tryPromise({
      try: () => pending.session.clearStorageData(),
      catch: () => undefined,
    }).pipe(Effect.ignore);
  }).bind(this);

  #start(target: LocalSignInTarget, host: string): PendingSignIn {
    const session = electronSession.fromPartition(
      `openbot-local-sign-in-${NodeCrypto.randomUUID()}`,
      { cache: false },
    );
    session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    const pending: PendingSignIn = {
      ...target,
      host,
      session,
      window: null,
      ended: Deferred.makeUnsafe<void, LocalSignInFailed>(),
      storageTimer: null,
      storage: null,
      storageReads: 0,
      storageRead: 0,
      mainFrameRequestUrl: null,
      siteAsksForSignIn: false,
    };
    this.#pending = pending;
    return pending;
  }

  #scheduleStorageRead(pending: PendingSignIn): void {
    if (this.#pending !== pending) return;
    if (pending.storageTimer !== null) clearTimeout(pending.storageTimer);
    // oxlint-disable-next-line effecttsgo/global-timers -- Debounced localStorage snapshot capture during local sign-in.
    pending.storageTimer = setTimeout(() => {
      pending.storageTimer = null;
      Effect.runFork(this.#readStorage(pending).pipe(Effect.ignore));
    }, STORAGE_READ_DELAY_MS);
    pending.storageTimer.unref?.();
  }

  readonly #readStorage = Effect.fn("LocalSignInWindows.readStorage")(function* (
    this: LocalSignInWindows,
    pending: PendingSignIn,
  ) {
    const contents = pending.window?.webContents;
    if (!contents || contents.isDestroyed()) return;
    const readId = ++pending.storageReads;
    const value = yield* Effect.tryPromise({
      try: () =>
        contents.executeJavaScriptInIsolatedWorld(SCRIPT_WORLD, [{ code: STORAGE_SCRIPT }]),
      catch: () => null,
    }).pipe(
      Effect.timeoutOption(STORAGE_READ_TIMEOUT_MS),
      Effect.orElseSucceed(() => null),
    );
    if (this.#pending !== pending || readId < pending.storageRead) return;
    pending.storageRead = readId;
    const parsed = value && "_tag" in value ? (value._tag === "Some" ? value.value : null) : value;
    const captured = signInStorage(parsed);
    if (captured) pending.storage = captured;
  }).bind(this);

  #openWindow(pending: PendingSignIn, url: string): void {
    if (pending.window && !pending.window.isDestroyed()) {
      pending.window.show();
      pending.window.focus();
      void pending.window.loadURL(url).catch(() => undefined);
      return;
    }
    const webPreferences: WebPreferences = {
      session: pending.session,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
    };
    const window = new BrowserWindow({
      width: WINDOW_WIDTH,
      height: WINDOW_HEIGHT,
      autoHideMenuBar: true,
      webPreferences,
    });
    pending.window = window;
    window.once("closed", () => {
      if (pending.window === window) pending.window = null;
      if (this.#pending === pending && !Deferred.isDoneUnsafe(pending.ended)) {
        Deferred.doneUnsafe(pending.ended, Exit.void);
      }
    });
    const contents = window.webContents;
    contents.on("did-start-navigation", (details) => {
      if (!details.isMainFrame || details.isSameDocument) return;
      pending.mainFrameRequestUrl = withoutFragment(details.url);
      pending.siteAsksForSignIn = false;
    });
    contents.on("did-redirect-navigation", (details) => {
      if (details.isMainFrame) pending.mainFrameRequestUrl = withoutFragment(details.url);
    });
    contents.on("login", (_event, details, authInfo) => {
      const scheme = authInfo.scheme.toLowerCase();
      if (
        !authInfo.isProxy &&
        (scheme === "basic" || scheme === "digest") &&
        details.isRequestForNavigation &&
        details.url === pending.mainFrameRequestUrl
      ) {
        pending.siteAsksForSignIn = true;
      }
    });
    contents.on("did-navigate", () => this.#scheduleStorageRead(pending));
    contents.on("did-navigate-in-page", (_event, _url, isMainFrame) => {
      if (isMainFrame) this.#scheduleStorageRead(pending);
    });
    contents.on("did-stop-loading", () => this.#scheduleStorageRead(pending));
    contents.on("did-fail-load", (_event, code, _description, _url, isMainFrame) => {
      if (isMainFrame && code !== ERR_ABORTED) this.#fail(pending, window);
    });
    contents.on("render-process-gone", (_event, details) => {
      if (details.reason !== "clean-exit") this.#fail(pending, window);
    });
    this.#guard(contents, webPreferences);
    void window.loadURL(url).catch(() => undefined);
  }

  #fail(pending: PendingSignIn, window: BrowserWindow): void {
    if (
      this.#pending !== pending ||
      pending.window !== window ||
      Deferred.isDoneUnsafe(pending.ended)
    ) {
      return;
    }
    const cause = new Error("Failed to load the sign-in page.");
    Deferred.doneUnsafe(pending.ended, Exit.fail(new LocalSignInFailed({ cause })));
    if (!window.isDestroyed()) window.destroy();
  }

  #guard(contents: WebContents, webPreferences: WebPreferences): void {
    contents.on("will-navigate", (event) => {
      if (!isWebUrl(event.url)) event.preventDefault();
    });
    contents.on("will-redirect", (event) => {
      if (!isWebUrl(event.url)) event.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) =>
      isWebUrl(url)
        ? {
            action: "allow",
            overrideBrowserWindowOptions: { autoHideMenuBar: true, webPreferences },
          }
        : { action: "deny" },
    );
    contents.on("did-create-window", (child) => this.#guard(child.webContents, webPreferences));
  }
}

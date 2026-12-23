import {
  ASSET_HASH_PATTERN,
  assetKey,
  CHANNEL_PATTERN,
  decodeStoredUpdate,
  decodeUpdatePointer,
  isUpdatePlatform,
  pointerKey,
  RUNTIME_VERSION_PATTERN,
  rolloutBucket,
  type StoredDirective,
  type StoredUpdate,
  UPDATE_ID_PATTERN,
  updateKey,
} from "./protocol.ts";

export interface UpdateObject {
  readonly body: ReadableStream;
  readonly size: number;
  readonly httpEtag: string;
  readonly httpMetadata?: { readonly contentType?: string } | undefined;
  text(): Promise<string>;
}

export interface UpdateBucket {
  get(key: string): Promise<UpdateObject | null>;
}

export interface MobileUpdatesEnv {
  readonly UPDATES: UpdateBucket;
}

export interface UpdateCacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
}

export interface MobileUpdatesRuntime {
  readonly cache: UpdateCacheLike;
  schedule(work: Promise<void>): void;
  readonly onLog?: ((entry: Readonly<Record<string, unknown>>) => void) | undefined;
}

export interface WorkerExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
}

const POINTER_CACHE_SECONDS = 30;
const UPDATE_CACHE_SECONDS = 24 * 60 * 60;
const ASSET_CACHE_CONTROL = "public, max-age=31536000, immutable";

export default {
  async fetch(
    request: Request,
    env: MobileUpdatesEnv,
    ctx: WorkerExecutionContext,
  ): Promise<Response> {
    try {
      const cache = await openCache();
      return await routeRequest(
        request,
        env,
        cache ? { cache, schedule: (work) => ctx.waitUntil(work) } : undefined,
      );
    } catch {
      return textResponse(500, "The update server failed.");
    }
  },
};

function emitLog(
  runtime: MobileUpdatesRuntime | undefined,
  entry: Readonly<Record<string, unknown>>,
): void {
  runtime?.onLog?.(entry);
}

function randomBoundary(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return `openbot-${hex}`;
}

async function openCache(): Promise<UpdateCacheLike | undefined> {
  if (typeof caches === "undefined" || typeof caches.open !== "function") {
    return undefined;
  }
  try {
    return await caches.open("openbot-mobile-updates-v1");
  } catch {
    return undefined;
  }
}

export async function routeRequest(
  request: Request,
  env: MobileUpdatesEnv,
  runtime?: MobileUpdatesRuntime,
): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    const response = textResponse(405, "Use GET.");
    response.headers.set("Allow", "GET, HEAD");
    return response;
  }
  const url = new URL(request.url);
  const response = await routeGet(request, url, env.UPDATES, runtime);
  return request.method === "HEAD" ? new Response(null, response) : response;
}

async function routeGet(
  request: Request,
  url: URL,
  bucket: UpdateBucket,
  runtime: MobileUpdatesRuntime | undefined,
): Promise<Response> {
  if (url.pathname === "/manifest") return manifestResponse(request, url, bucket, runtime);
  if (url.pathname.startsWith("/assets/")) {
    return assetResponse(url, url.pathname.slice("/assets/".length), bucket, runtime);
  }
  if (url.pathname === "/") return textResponse(200, "OpenBot mobile updates.");
  return textResponse(404, "Not found.");
}

async function manifestResponse(
  request: Request,
  url: URL,
  bucket: UpdateBucket,
  runtime: MobileUpdatesRuntime | undefined,
): Promise<Response> {
  const headers = request.headers;
  const platform = headers.get("expo-platform");
  const runtimeVersion = headers.get("expo-runtime-version") ?? "";
  const channel = headers.get("expo-channel-name") ?? "";
  if (!isUpdatePlatform(platform)) {
    return textResponse(400, "The expo-platform header must be ios or android.");
  }
  if (!RUNTIME_VERSION_PATTERN.test(runtimeVersion)) {
    return textResponse(400, "The expo-runtime-version header is missing or not valid.");
  }
  if (!CHANNEL_PATTERN.test(channel)) {
    return textResponse(400, "The expo-channel-name header is missing or not valid.");
  }
  if (headers.get("expo-protocol-version") !== "1") {
    return textResponse(400, "Use expo-protocol-version 1.");
  }

  const pointer = await readJson(
    url,
    pointerKey(channel, platform, runtimeVersion),
    POINTER_CACHE_SECONDS,
    decodeUpdatePointer,
    bucket,
    runtime,
  );
  if (!pointer) return noUpdateResponse();

  const signed = headers.has("expo-expect-signature");
  const currentId = headers.get("expo-current-update-id")?.toLowerCase() ?? null;
  const target = pointer.target;
  if (target.kind === "embedded") {
    const embeddedId = headers.get("expo-embedded-update-id")?.toLowerCase() ?? null;
    if (!embeddedId || embeddedId === currentId) return noUpdateResponse();
    return (
      partResponse("directive", target.directive, signed) ??
      unsignedResponse("directive", channel, platform, runtime)
    );
  }

  const inRollout =
    target.rollout === 100 ||
    (await isInRollout(headers.get("eas-client-id"), target.id, target.rollout));
  const id = inRollout ? target.id : target.baseId;
  if (
    !id ||
    id === currentId ||
    failedUpdateIds(headers.get("expo-recent-failed-update-ids")).has(id)
  ) {
    return noUpdateResponse();
  }
  const update = await readJson(
    url,
    updateKey(id),
    UPDATE_CACHE_SECONDS,
    decodeStoredUpdate,
    bucket,
    runtime,
  );
  if (!update || !matches(update, channel, platform, runtimeVersion)) {
    emitLog(runtime, {
      event: "mobile_updates_update_missing",
      id,
      channel,
      platform,
      runtimeVersion,
    });
    return noUpdateResponse();
  }
  return (
    partResponse("manifest", { body: update.manifest, signature: update.signature }, signed) ??
    unsignedResponse("manifest", channel, platform, runtime)
  );
}

function matches(
  update: StoredUpdate,
  channel: string,
  platform: string,
  runtimeVersion: string,
): boolean {
  return (
    update.channel === channel &&
    update.platform === platform &&
    update.runtimeVersion === runtimeVersion
  );
}

async function isInRollout(
  clientId: string | null,
  updateId: string,
  rollout: number,
): Promise<boolean> {
  if (!clientId) return false;
  const bucket = await rolloutBucket(clientId.toLowerCase(), updateId);
  return bucket < rollout;
}

function failedUpdateIds(header: string | null): Set<string> {
  const ids = new Set<string>();
  for (const part of header?.toLowerCase().split(",") ?? []) {
    const id = part.trim().replace(/^"|"$/gu, "");
    if (UPDATE_ID_PATTERN.test(id)) ids.add(id);
  }
  return ids;
}

async function readJson<A>(
  url: URL,
  key: string,
  cacheSeconds: number,
  decode: (text: string) => A | null,
  bucket: UpdateBucket,
  runtime: MobileUpdatesRuntime | undefined,
): Promise<A | null> {
  const cacheRequest = new Request(new URL(`/_cache/${key}`, url.origin), { method: "GET" });
  if (runtime) {
    const cached = await readCache(runtime, cacheRequest);
    if (cached !== undefined) return decode(cached);
  }
  const object = await bucket.get(key);
  const text = object ? await object.text() : "null";
  if (runtime) {
    const cacheResponse = new Response(text, {
      headers: {
        "Content-Type": "application/json",
        "Cache-Control": `public, max-age=${cacheSeconds}`,
      },
    });
    runtime.schedule(writeCache(runtime, cacheRequest, cacheResponse));
  }
  return decode(text);
}

async function readCache(
  runtime: MobileUpdatesRuntime,
  request: Request,
): Promise<string | undefined> {
  try {
    const cached = await runtime.cache.match(request);
    return cached?.status === 200 ? await cached.text() : undefined;
  } catch (error) {
    emitLog(runtime, { event: "mobile_updates_cache_read_error", message: errorMessage(error) });
    return undefined;
  }
}

async function writeCache(
  runtime: MobileUpdatesRuntime,
  request: Request,
  response: Response,
): Promise<void> {
  try {
    await runtime.cache.put(request, response);
  } catch (error) {
    emitLog(runtime, { event: "mobile_updates_cache_write_error", message: errorMessage(error) });
  }
}

async function assetResponse(
  url: URL,
  hash: string,
  bucket: UpdateBucket,
  runtime: MobileUpdatesRuntime | undefined,
): Promise<Response> {
  if (!ASSET_HASH_PATTERN.test(hash)) return textResponse(404, "Not found.");
  const cacheRequest = new Request(new URL(`/assets/${hash}`, url.origin), { method: "GET" });
  if (runtime) {
    try {
      const cached = await runtime.cache.match(cacheRequest);
      if (cached?.status === 200) return cached;
    } catch {
      // Cache read failures fall through to bucket storage.
    }
  }
  const object = await bucket.get(assetKey(hash));
  if (!object) return textResponse(404, "Not found.");
  const response = new Response(object.body, {
    headers: {
      "Content-Type": object.httpMetadata?.contentType ?? "application/octet-stream",
      "Content-Length": String(object.size),
      "Cache-Control": ASSET_CACHE_CONTROL,
      ETag: object.httpEtag,
      "X-Content-Type-Options": "nosniff",
    },
  });
  if (runtime) runtime.schedule(writeCache(runtime, cacheRequest, response.clone()));
  return response;
}

function protocolHeaders(): Headers {
  return new Headers({
    "expo-protocol-version": "1",
    "expo-sfv-version": "0",
    "Cache-Control": "private, max-age=0",
    "X-Content-Type-Options": "nosniff",
  });
}

function noUpdateResponse(): Response {
  return new Response(null, { status: 204, headers: protocolHeaders() });
}

function partResponse(
  name: "manifest" | "directive",
  part: StoredDirective,
  signed: boolean,
): Response | null {
  if (signed && part.signature === null) return null;
  const boundary = randomBoundary();
  const lines = [
    `--${boundary}`,
    `Content-Disposition: form-data; name="${name}"`,
    "Content-Type: application/json; charset=utf-8",
    ...(signed && part.signature !== null ? [`expo-signature: ${part.signature}`] : []),
    "",
    part.body,
  ];
  if (name === "manifest") {
    lines.push(
      `--${boundary}`,
      'Content-Disposition: form-data; name="extensions"',
      "Content-Type: application/json",
      "",
      '{"assetRequestHeaders":{}}',
    );
  }
  lines.push(`--${boundary}--`, "");
  const headers = protocolHeaders();
  headers.set("Content-Type", `multipart/mixed; boundary=${boundary}`);
  return new Response(lines.join("\r\n"), { status: 200, headers });
}

function unsignedResponse(
  name: string,
  channel: string,
  platform: string,
  runtime: MobileUpdatesRuntime | undefined,
): Response {
  emitLog(runtime, { event: "mobile_updates_unsigned_part", part: name, channel, platform });
  return noUpdateResponse();
}

function textResponse(status: number, text: string): Response {
  return new Response(`${text}\n`, {
    status,
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 500) : String(error).slice(0, 500);
}

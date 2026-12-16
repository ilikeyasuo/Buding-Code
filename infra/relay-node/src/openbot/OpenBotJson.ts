import * as ByteSize from "effect/ByteSize";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as HttpIncomingMessage from "effect/http/HttpIncomingMessage";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import * as Multipart from "effect/http/Multipart";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

const UnknownJsonString = Schema.fromJsonString(Schema.Unknown);
const encodeUnknownJson = Schema.encodeSync(UnknownJsonString);
const decodeUnknownJson = Schema.decodeUnknownEffect(UnknownJsonString);
const decodeJsonSync = Schema.decodeSync(UnknownJsonString);

export const JsonRecordSchema = Schema.Record(Schema.String, Schema.Unknown);
export type JsonRecord = Readonly<Record<string, unknown>>;

export const encodeJson = (value: unknown): string => encodeUnknownJson(value);

export const decodeJson = (text: string) => decodeUnknownJson(text);

export const sha256HexWith = (digest: Digest.Digest["Service"], input: string | Uint8Array) => {
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : input;
  return digest.digestHex(Digest.sha256, bytes);
};

export function constantTimeEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let index = 0; index < left.length; index++) {
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index);
  }
  return diff === 0;
}

export const jsonResponse = (
  body: unknown,
  status = 200,
  headers?: Readonly<Record<string, string>>,
) =>
  HttpServerResponse.jsonUnsafe(body, {
    status,
    ...(headers ? { headers } : {}),
  });

export const errorResponse = (status: number, error: string, message?: string) =>
  jsonResponse({ error, ...(message ? { message } : {}) }, status);

export const readJsonBody = Effect.fn("OpenBot.readJsonBody")(function* (
  request: HttpServerRequest.HttpServerRequest,
  maxBytes = 2 * 1024 * 1024,
) {
  const declared = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return yield* Effect.fail("payload_too_large" as const);
  }
  return yield* request.json.pipe(
    Effect.provideService(HttpIncomingMessage.MaxBodySize, ByteSize.bytes(maxBytes)),
    Effect.mapError(() => "invalid_json" as const),
  );
});

export interface UploadedMultipartFile {
  readonly name: string;
  readonly contentType: string;
  readonly bytes: Uint8Array;
}

export interface ParsedMultipartForm {
  readonly fields: Readonly<Record<string, string>>;
  readonly files: Readonly<Record<string, UploadedMultipartFile>>;
}

export const readMultipartBody = Effect.fn("OpenBot.readMultipartBody")(function* (
  request: HttpServerRequest.HttpServerRequest,
  maxBytes = 12 * 1024 * 1024,
) {
  const declared = Number(request.headers["content-length"] ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return yield* Effect.fail("payload_too_large" as const);
  }
  const fields: Record<string, string> = {};
  const files: Record<string, UploadedMultipartFile> = {};
  let totalBytes = 0;
  yield* request.multipartStream.pipe(
    Stream.runForEach((part) =>
      Effect.gen(function* () {
        if (Multipart.isField(part)) {
          totalBytes += part.value.length;
          if (totalBytes > maxBytes) return yield* Effect.fail("payload_too_large" as const);
          fields[part.key] = part.value;
          return;
        }
        if (Multipart.isFile(part)) {
          const bytes = yield* part.contentEffect.pipe(
            Effect.mapError(() => "invalid_multipart" as const),
          );
          totalBytes += bytes.byteLength;
          if (totalBytes > maxBytes) return yield* Effect.fail("payload_too_large" as const);
          files[part.key] = {
            name: part.name,
            contentType: part.contentType,
            bytes,
          };
        }
      }),
    ),
    Effect.mapError((error) =>
      error === "payload_too_large"
        ? ("payload_too_large" as const)
        : ("invalid_multipart" as const),
    ),
  );
  return { fields, files } satisfies ParsedMultipartForm;
});

export function requestSearchParams(request: HttpServerRequest.HttpServerRequest): URLSearchParams {
  const queryIndex = request.originalUrl.indexOf("?");
  return new URLSearchParams(queryIndex === -1 ? "" : request.originalUrl.slice(queryIndex + 1));
}

export function requestedOrgId(request: HttpServerRequest.HttpServerRequest): string | null {
  const fromQuery = requestSearchParams(request).get("orgId")?.trim();
  if (fromQuery) return fromQuery;
  const fromHeader = request.headers["x-openbot-org-id"]?.trim();
  return fromHeader ? fromHeader : null;
}

export function slugifyValue(value: string, fallback = "item"): string {
  const normalized = value
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 64);
  return normalized.length > 0 ? normalized : fallback;
}

export function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asJsonRecord(value: unknown): JsonRecord {
  if (isRecord(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = decodeJsonSync(value);
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  return {};
}

// oxlint-disable effecttsgo/global-fetch -- Standalone Chrome MV3 side panel uploads attachments via browser fetch.
import { isDynamicRecord, isNumber, isString } from "./protocol.ts";

export const MAX_COMPOSER_ATTACHMENTS = 10;
export const MAX_IMAGE_ATTACHMENT_BYTES = 10 * 1024 * 1024;
export const MAX_FILE_ATTACHMENT_BYTES = 50 * 1024 * 1024;

const SUPPORTED_IMAGE_MIME_TYPES: ReadonlySet<string> = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

const IMAGE_EXTENSION_BY_MIME: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp",
};

export interface ChatAttachmentPayload {
  readonly type: "image" | "file";
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
}

export interface ComposerAttachment {
  readonly localId: string;
  readonly id: string | null;
  readonly type: "image" | "file";
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly previewUrl: string | null;
  readonly status: "uploading" | "ready" | "error";
  readonly error: string | null;
}

export interface AttachmentUploadUrlResponse {
  readonly attachmentId: string;
  readonly relativeUrl: string;
  readonly expiresAt: number;
}

export interface AttachmentFileLike {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

export type AttachmentValidationResult =
  | {
      readonly ok: true;
      readonly type: "image" | "file";
      readonly name: string;
      readonly mimeType: string;
      readonly sizeBytes: number;
    }
  | {
      readonly ok: false;
      readonly error: string;
    };

export function normalizeAttachmentFileName(name: string, mimeType: string): string {
  const trimmed = name.trim().slice(0, 255);
  if (trimmed.length > 0) return trimmed;
  const ext = IMAGE_EXTENSION_BY_MIME[mimeType.toLowerCase()];
  return ext ? `image.${ext}` : "attachment.bin";
}

export function extractClipboardFiles(clipboard: DataTransfer | null): File[] {
  if (!clipboard) return [];
  const rawFiles =
    clipboard.files.length > 0
      ? Array.from(clipboard.files)
      : Array.from(clipboard.items).flatMap((item) => {
          const file = item.kind === "file" ? item.getAsFile() : null;
          return file ? [file] : [];
        });
  return rawFiles.map((file) => {
    const ext = IMAGE_EXTENSION_BY_MIME[file.type.toLowerCase()];
    if (!ext) return file;
    const hasImageExt = /\.(?:png|jpe?g|gif|webp)$/iu.test(file.name);
    return hasImageExt ? file : new File([file], `image.${ext}`, { type: file.type });
  });
}

export function validateComposerAttachment(
  file: AttachmentFileLike,
  existingCount: number,
): AttachmentValidationResult {
  if (existingCount >= MAX_COMPOSER_ATTACHMENTS) {
    return {
      ok: false,
      error: `You can attach up to ${MAX_COMPOSER_ATTACHMENTS} files per message.`,
    };
  }
  if (!Number.isFinite(file.size) || file.size <= 0) {
    return {
      ok: false,
      error: `"${file.name || "File"}" is empty and cannot be attached.`,
    };
  }
  const normalizedMime = file.type.split(";")[0]?.trim().toLowerCase() ?? "";
  const isImage = SUPPORTED_IMAGE_MIME_TYPES.has(normalizedMime);
  const name = normalizeAttachmentFileName(file.name, normalizedMime);
  if (isImage) {
    if (file.size > MAX_IMAGE_ATTACHMENT_BYTES) {
      return {
        ok: false,
        error: `"${name}" exceeds the ${formatAttachmentSize(MAX_IMAGE_ATTACHMENT_BYTES)} image limit.`,
      };
    }
    return {
      ok: true,
      type: "image",
      name,
      mimeType: normalizedMime,
      sizeBytes: Math.trunc(file.size),
    };
  }
  if (file.size > MAX_FILE_ATTACHMENT_BYTES) {
    return {
      ok: false,
      error: `"${name}" exceeds the ${formatAttachmentSize(MAX_FILE_ATTACHMENT_BYTES)} file limit.`,
    };
  }
  const mimeType = (normalizedMime || "application/octet-stream").slice(0, 100);
  return {
    ok: true,
    type: "file",
    name,
    mimeType,
    sizeBytes: Math.trunc(file.size),
  };
}

export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${Math.max(0, Math.round(bytes))} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function decodeAttachmentUploadUrlResponse(
  value: unknown,
): AttachmentUploadUrlResponse | null {
  if (!isDynamicRecord(value)) return null;
  if (
    !isString(value.attachmentId) ||
    !value.attachmentId.trim() ||
    !isString(value.relativeUrl) ||
    !value.relativeUrl.startsWith("/api/attachments/upload/") ||
    !isNumber(value.expiresAt)
  ) {
    return null;
  }
  return {
    attachmentId: value.attachmentId,
    relativeUrl: value.relativeUrl,
    expiresAt: value.expiresAt,
  };
}

export function toChatAttachmentPayload(
  attachment: Pick<ComposerAttachment, "id" | "type" | "name" | "mimeType" | "sizeBytes">,
): ChatAttachmentPayload | null {
  if (!attachment.id) return null;
  return {
    type: attachment.type,
    id: attachment.id,
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.sizeBytes,
  };
}

export async function uploadComposerAttachment(input: {
  readonly file: Blob & AttachmentFileLike;
  readonly validated: Extract<AttachmentValidationResult, { readonly ok: true }>;
  readonly serverUrl: string;
  readonly rpcCall: (tag: string, payload: unknown) => Promise<unknown>;
  readonly fetchImpl?: typeof fetch;
}): Promise<ChatAttachmentPayload> {
  const minted = await input.rpcCall("attachments.createUploadUrl", {
    type: input.validated.type,
    name: input.validated.name,
    mimeType: input.validated.mimeType,
    sizeBytes: input.validated.sizeBytes,
  });
  const upload = decodeAttachmentUploadUrlResponse(minted);
  if (!upload) {
    throw new Error("Server returned an invalid attachment upload URL.");
  }
  const base = input.serverUrl.trim().replace(/\/+$/u, "");
  if (!base) {
    throw new Error("Server URL is not configured.");
  }
  const fetcher = input.fetchImpl ?? ((url, init) => fetch(url, init));
  const response = await fetcher(`${base}${upload.relativeUrl}`, {
    method: "POST",
    headers: {
      "content-type": input.validated.mimeType,
    },
    body: input.file,
  });
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(
      detail
        ? `Upload rejected (${response.status}): ${detail}`
        : `Upload rejected (${response.status}).`,
    );
  }
  return {
    type: input.validated.type,
    id: upload.attachmentId,
    name: input.validated.name,
    mimeType: input.validated.mimeType,
    sizeBytes: input.validated.sizeBytes,
  };
}

export function discardPendingAttachment(
  attachmentId: string,
  rpcCall: (tag: string, payload: unknown) => Promise<unknown>,
): void {
  void rpcCall("attachments.delete", { attachmentId }).catch(() => undefined);
}

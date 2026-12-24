import type { AttachmentCreateUploadUrlInput } from "@t3tools/contracts/assets";
import {
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES,
} from "@t3tools/contracts/chatAttachment";
import type { OpenBotWorkflowFileResult } from "@t3tools/contracts/openbotWorkflowFiles";
import type { WorkflowCommand } from "@t3tools/shared/openbotWorkflowDraft";
import {
  decodeWorkflowFile,
  matchWorkflowFileReferences,
  serializeWorkflowFile,
  workflowAssetType,
  workflowFileName,
  workflowFromFile,
  type WorkflowFile,
  type WorkflowFileCandidate,
  type WorkflowFileExportProblem,
} from "@t3tools/shared/openbotWorkflows";
import * as Base64 from "effect/encoding/Base64";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import { msg, type M } from "gt-i18n";
import { deletePendingAttachmentUpload, runAttachmentUploadCycle } from "./attachments.ts";
import { attachmentUploadError } from "./attachmentUploads.ts";

export const fileMessages = {
  open: msg("Import workflow"),
  share: msg("Export workflow"),
  importing: msg("Importing…"),
  invalid: msg("This workflow file is invalid or too large."),
  cannotRead: msg("Could not read the workflow file."),
  cannotImport: msg("Could not import this workflow."),
  cannotExport: msg("Could not export this workflow."),
  unavailable: msg("Saving and sharing files is unavailable on this device."),
  paused: msg("The workflow starts paused. Review its steps before resuming it."),
  later: msg("Choose later"),
  links: msg("Reconnect after import"),
  files: msg("Files to upload"),
};

export function readWorkflowFile(text: string, m: M) {
  const result = decodeWorkflowFile(text);
  if (result.ok) return result.file;
  const { problem } = result;
  if (problem.kind == "not-file") throw new Error(m(msg("Choose an OpenBot workflow file.")));
  if (problem.kind == "invalid") throw new Error(m(fileMessages.invalid));
  const version = problem.minAppVersion;
  const message = version
    ? m(msg`This workflow requires version ${{ version }} or later.`)
    : m(msg("Update the app to open this workflow."));
  throw new Error(
    problem.steps.length
      ? message +
          " " +
          m(msg`Unsupported steps include ${{ names: problem.steps.slice(0, 6).join(", ") }}.`)
      : message,
  );
}

export function workflowReferences(
  file: WorkflowFile,
  candidates: Readonly<Record<"agent" | "channel", readonly WorkflowFileCandidate[]>>,
  choices: ReadonlyMap<string, string>,
) {
  const matches = matchWorkflowFileReferences(file, candidates);
  for (const [key, value] of choices) {
    if (value) matches.set(key, value);
    else matches.delete(key);
  }
  return matches;
}

export function workflowReferenceLabel(candidate: Pick<WorkflowFileCandidate, "name" | "title">) {
  return candidate.title ? candidate.name + " · " + candidate.title : candidate.name;
}

type Upload<E, RE> = Omit<
  Parameters<typeof runAttachmentUploadCycle<E, RE, unknown>>[0],
  "upload" | "transport"
>;
export type WorkflowUploadedFiles = Map<string, { id: string; name: string }>;

export async function importWorkflowFile<E, RE>(
  options: Upload<E, RE> & {
    file: WorkflowFile;
    references: ReadonlyMap<string, string>;
    /** A retry after a rejected graph save reuses assets already kept on this environment. */
    uploaded: WorkflowUploadedFiles;
    act: WorkflowCommand;
    request: typeof fetch;
    m: M;
  },
) {
  const { file, references, uploaded, act, m, request, ...uploadOptions } = options;
  for (const [key, asset] of Object.entries(file.assets)) {
    if (uploaded.has(key)) continue;
    const mimeType = workflowAssetType(asset, true);
    const bytes = Base64.decode(asset.data);
    if (!mimeType || Result.isFailure(bytes)) throw new Error(m(fileMessages.invalid));
    const { name } = asset;
    const sizeBytes = bytes.success.byteLength;
    const image = PROVIDER_SEND_TURN_SUPPORTED_IMAGE_MIME_TYPES.find((type) => type == mimeType);
    const upload = (
      image && sizeBytes <= PROVIDER_SEND_TURN_MAX_IMAGE_BYTES
        ? { type: "image", name, mimeType: image, sizeBytes }
        : { type: "file", name, mimeType, sizeBytes }
    ) satisfies AttachmentCreateUploadUrlInput;
    const outcome = await Effect.runPromise(
      runAttachmentUploadCycle({
        ...uploadOptions,
        upload,
        transport: (url) =>
          Effect.tryPromise({
            try: async (signal) => {
              const reply = await request(url, {
                method: "POST",
                headers: { "Content-Type": mimeType },
                body: new Uint8Array(bytes.success),
                signal,
              });
              if (!reply.ok) throw new Error(m(msg`Could not upload ${{ name }}.`));
            },
            catch: attachmentUploadError,
          }),
      }),
    );
    if (outcome.status == "failed") {
      if (outcome.attachmentId)
        deletePendingAttachmentUpload({ ...uploadOptions, attachmentId: outcome.attachmentId });
      throw new Error(m(msg`Could not upload ${{ name }}.`), { cause: outcome.error });
    }
    const attachment = { ...upload, id: outcome.attachmentId };
    const result = await act({ _tag: "file", input: { _tag: "asset", attachment } });
    if (result?._tag != "file" || result.result._tag != "asset") {
      deletePendingAttachmentUpload({ ...uploadOptions, attachmentId: outcome.attachmentId });
      return null;
    }
    uploaded.set(key, { id: result.result.id, name: result.result.name });
  }
  const result = await act({
    _tag: "create",
    ...workflowFromFile(file, { references, assets: uploaded }),
    paused: true,
  });
  return result?._tag == "created" ? result.workflowId : null;
}

function exportProblem(problem: WorkflowFileExportProblem, m: M) {
  switch (problem.kind) {
    case "secret": {
      const names = problem.fields
        .map(({ step, field }) => (step ? step + " · " + field : field))
        .join(", ");
      return m(msg`Remove possible secrets from ${{ names }} before exporting.`);
    }
    case "asset-missing":
      return m(msg`The file for ${{ step: problem.step }} is unavailable.`);
    case "asset-too-large":
      return m(msg`The file for ${{ step: problem.step }} is too large to export.`);
    case "too-large":
      return m(msg("This workflow is too large to export."));
  }
}

// Hermes does not provide the browser codec's atob/btoa. Revalidate the completed
// file with OpenBot's decoder before handing it to the native share sheet.
export async function exportWorkflowFile(
  source: Extract<OpenBotWorkflowFileResult, { _tag: "export" }>,
  readAsset: (id: string) => Promise<Uint8Array | null>,
  m: M,
) {
  if (source.problem) throw new Error(exportProblem(source.problem, m));
  if (source.text == null) throw new Error(m(fileMessages.cannotExport));
  const file: WorkflowFile = JSON.parse(source.text);
  for (const { key, fileId, node, step } of source.assets) {
    const asset = file.assets[key];
    if (!asset) throw new Error(m(fileMessages.cannotExport));
    const bytes = await readAsset(fileId);
    if (!bytes) throw new Error(exportProblem({ kind: "asset-missing", node, step }, m));
    asset.data = Base64.encode(bytes);
  }
  const text = serializeWorkflowFile(file);
  readWorkflowFile(text, m);
  return { name: workflowFileName(file.title), bytes: new TextEncoder().encode(text) };
}

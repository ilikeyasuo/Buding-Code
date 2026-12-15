import { useAtomValue } from "@effect/atom-react";
import {
  AuthFilesystemReadScope,
  type EnvironmentId,
  type OpenBotWorkflowFileAction,
  type OpenBotWorkflowFileResult,
} from "@t3tools/contracts";
import {
  WORKFLOW_ASSET_TYPES,
  WORKFLOW_PICTURE_TYPES,
  workflowAssetClipMedia,
  workflowAssetType,
  type WorkflowAssetClipMedia,
  type WorkflowNode,
} from "@t3tools/shared/openbotWorkflows";
import { T, useGT } from "gt-react";
import {
  AudioLinesIcon,
  DownloadIcon,
  FilmIcon,
  ImageIcon,
  ImagesIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { useAssetUrls, useAssetUrlState } from "../../assets/assetUrls";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseDraftAttachment,
  startAttachmentUpload,
} from "../../lib/attachmentUploadQueue";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { stageAttachment } from "../channels/channelDraftStore";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import { InlineAudioPreview } from "../files/InlineAudioPreview";
import { downloadMedia } from "../media/mediaContent";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

type Asset = Extract<OpenBotWorkflowFileResult, { _tag: "gallery" }>["files"][number];
const accept = [
  ...WORKFLOW_ASSET_TYPES,
  ".mp4",
  ".mov",
  ".mp3",
  ".m4a",
  ".wav",
  ".aac",
  ".ogg",
  ".oga",
  ".opus",
  ".flac",
].join(",");

async function uploadWorkflowAsset(
  environmentId: EnvironmentId,
  file: File,
  mimeType: string,
  error: string,
  run: (input: OpenBotWorkflowFileAction) => Promise<OpenBotWorkflowFileResult | null>,
) {
  const image = stageAttachment(
    file.type == mimeType ? file : new File([file], file.name, { type: mimeType }),
  );
  try {
    startAttachmentUpload({ environmentId, image });
    await awaitAttachmentUploads([image.id]);
    const attachment = getUploadedAttachments({ environmentId, images: [image] })?.[0];
    if (!attachment) {
      toastManager.add({ type: "error", title: error });
      return null;
    }
    const result = await run({ _tag: "asset", attachment });
    return result?._tag == "asset" ? result : null;
  } finally {
    releaseDraftAttachment(image);
    if (image.type == "image") URL.revokeObjectURL(image.previewUrl);
  }
}

export function useWorkflowFiles(environmentId: EnvironmentId) {
  const gt = useGT();
  const allowed = useAtomValue(
    serverEnvironment.openbotWorkflowAction.permissionAtom(environmentId),
  );
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const act = useAtomCommand(serverEnvironment.openbotWorkflowAction);
  const run = async (input: OpenBotWorkflowFileAction) => {
    const result = await act({ environmentId, input: { _tag: "file", input } });
    return result._tag == "Success" && result.value._tag == "file" ? result.value.result : null;
  };
  const upload = async (file: File) => {
    const mimeType = workflowAssetType(file, true);
    if (!mimeType) {
      toastManager.add({
        type: "error",
        title: gt`Choose a PNG, JPEG, WebP, video or audio file.`,
      });
      return null;
    }
    return uploadWorkflowAsset(
      environmentId,
      file,
      mimeType,
      gt`Could not upload ${{ name: file.name }}.`,
      run,
    );
  };
  return { allowed: allowed && canRead, run, upload, act };
}

function AssetPreview({
  environmentId,
  id,
  name,
  media,
}: {
  environmentId: EnvironmentId;
  id: string;
  name: string;
  media: WorkflowNode["fields"][string] | undefined;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const resource = {
    _tag: "attachment",
    attachmentId: id,
    fileName: name,
    disposition: "inline",
  } as const;
  const asset = useAssetUrlState(environmentId, resource);
  if (asset._tag == "Failure")
    return (
      <p className="text-xs text-muted-foreground">
        <T>File unavailable</T>
      </p>
    );
  if (asset._tag != "Success")
    return (
      <span className="text-xs">
        <T>Loading…</T>
      </span>
    );
  const src = asset.url;
  const download = async () => {
    try {
      await downloadMedia(src, name);
    } catch {
      toastManager.add({ type: "error", title: gt`Could not download this file.` });
    }
  };
  return (
    <>
      <div className="w-full min-w-0">
        {media == "audio" ? (
          <InlineAudioPreview name={name} src={src} />
        ) : (
          <button
            type="button"
            aria-label={gt`Preview ${{ name }}`}
            onClick={() => setOpen(true)}
            className="grid w-full cursor-zoom-in place-items-center overflow-hidden rounded-lg bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            {media == "video" ? (
              <video src={src} className="max-h-40" preload="metadata" muted playsInline />
            ) : (
              <img src={src} alt={name} className="max-h-40 object-contain" />
            )}
          </button>
        )}
      </div>
      <Button size="xs" variant="outline" type="button" onClick={() => void download()}>
        <DownloadIcon aria-hidden /> <T>Download</T>
      </Button>
      {open && (
        <ExpandedImageDialog
          onClose={() => setOpen(false)}
          preview={{
            index: 0,
            images: [{ name, src, ...(media == "video" ? { type: "video" as const } : {}) }],
          }}
        />
      )}
    </>
  );
}

export function WorkflowAssetPicker({
  environmentId,
  selected,
  onClear,
  onPicked,
}: {
  environmentId: EnvironmentId;
  selected: WorkflowNode["fields"];
  onClear: () => void;
  onPicked: (id: string, name: string, media?: WorkflowAssetClipMedia) => void;
}) {
  const gt = useGT();
  const { allowed, run, upload } = useWorkflowFiles(environmentId);
  const [busy, setBusy] = useState(false);
  const [library, setLibrary] = useState<readonly Asset[] | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const choose = useStableCallback((file: Asset) => {
    setLibrary(null);
    if (!input.current || input.current.matches(":disabled")) return;
    const media = workflowAssetClipMedia(file.mimeType);
    onPicked(file.id, file.name, media == null ? undefined : media);
  });
  if (!allowed) return null;
  const open = async () => {
    setBusy(true);
    const result = await run({ _tag: "gallery" });
    if (result?._tag == "gallery") setLibrary(result.files);
    setBusy(false);
  };
  const pick = async (file: File) => {
    if (busy) return;
    setBusy(true);
    const asset = await upload(file);
    if (asset) choose(asset);
    setBusy(false);
  };
  return (
    <div
      className="flex flex-wrap gap-2"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) event.preventDefault();
      }}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (input.current?.matches(":disabled")) return;
        const file = event.dataTransfer.files[0];
        if (file) void pick(file);
      }}
    >
      <input
        type="file"
        hidden
        accept={accept}
        ref={input}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void pick(file);
        }}
      />
      {typeof selected.fileId == "string" && selected.fileId && (
        <>
          {typeof selected.file == "string" && selected.file && (
            <AssetPreview
              key={selected.fileId}
              environmentId={environmentId}
              id={selected.fileId}
              name={selected.file}
              media={selected.media}
            />
          )}
          <Button size="xs" variant="ghost" type="button" disabled={busy} onClick={onClear}>
            <XIcon aria-hidden /> <T>Clear</T>
          </Button>
        </>
      )}
      <Button
        size="xs"
        variant="outline"
        type="button"
        disabled={busy}
        onClick={() => input.current?.click()}
      >
        <UploadIcon aria-hidden /> <T>Upload</T>
      </Button>
      <Button size="xs" variant="outline" type="button" disabled={busy} onClick={() => void open()}>
        <ImagesIcon aria-hidden /> <T>Library</T>
      </Button>
      {library && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setLibrary(null);
          }}
        >
          <DialogPopup>
            <DialogHeader>
              <DialogTitle>{gt`Workflow library`}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <AssetList environmentId={environmentId} files={library} choose={choose} />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      )}
    </div>
  );
}

function AssetList({
  environmentId,
  files,
  choose,
}: {
  environmentId: EnvironmentId;
  files: readonly Asset[];
  choose: (file: Asset) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("recent");
  const [limit, setLimit] = useState(24);
  const needle = query.trim().toLowerCase();
  const pool = filter == "recent" && !needle ? files.slice(0, 9) : files;
  const matches = pool.filter(
    (file) =>
      (filter == "recent" || (filter == "images") == WORKFLOW_PICTURE_TYPES.has(file.mimeType)) &&
      file.name.toLowerCase().includes(needle),
  );
  const shown = matches.slice(0, limit);
  const pictures = shown.filter((file) => WORKFLOW_PICTURE_TYPES.has(file.mimeType));
  const urls = useAssetUrls(
    environmentId,
    pictures.map((file) => ({
      _tag: "attachment",
      attachmentId: file.id,
      fileName: file.name,
      mimeType: file.mimeType,
      disposition: "inline",
    })),
  );
  const previews = new Map(pictures.map((item, index) => [item.id, urls[index]]));
  return (
    <>
      <Input
        value={query}
        placeholder={gt`Search files`}
        aria-label={gt`Search files`}
        onChange={(event) => {
          setQuery(event.target.value);
          setLimit(24);
        }}
      />
      <ToggleGroup
        aria-label={gt`Files`}
        value={[filter]}
        onValueChange={([next]) => {
          if (next) setFilter(next);
          setLimit(24);
        }}
      >
        <ToggleGroupItem value="recent">
          <T>Recent</T>
        </ToggleGroupItem>
        <ToggleGroupItem value="images">
          <T>Images</T>
        </ToggleGroupItem>
        <ToggleGroupItem value="files">
          <T>Files</T>
        </ToggleGroupItem>
      </ToggleGroup>
      {!shown.length && (
        <p className="text-sm text-muted-foreground">
          <T>No matching files.</T>
        </p>
      )}
      <div className="grid grid-cols-3 gap-2">
        {shown.map((file) => {
          const src = previews.get(file.id);
          const media = workflowAssetClipMedia(file.mimeType);
          const Icon = media == "audio" ? AudioLinesIcon : media == "video" ? FilmIcon : ImageIcon;
          return (
            <button
              key={file.id}
              type="button"
              onClick={() => choose(file)}
              className="min-w-0 cursor-pointer rounded-lg border p-1 text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <span className="grid aspect-video place-items-center overflow-hidden rounded-md bg-muted">
                {src ? (
                  <img className="size-full object-cover" alt="" src={src} loading="lazy" />
                ) : (
                  <Icon aria-hidden className="size-5" />
                )}
              </span>
              <span className="mt-1 block truncate">{file.name}</span>
            </button>
          );
        })}
      </div>
      {shown.length < matches.length && (
        <Button size="sm" type="button" variant="outline" onClick={() => setLimit(limit + 24)}>
          <T>Show more</T>
        </Button>
      )}
    </>
  );
}

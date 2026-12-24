import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type ChatAttachment,
  type ChatFileAttachment,
  ChatAttachmentId,
} from "@t3tools/contracts/chatAttachment";
import type { OpenBotAttachment } from "@t3tools/contracts/openbotChannels";
import { useState } from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import { isImageAttachment, isVideoAttachment } from "../../types";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import {
  buildAttachmentVideoPreview,
  type ExpandedImagePreview,
} from "../chat/ExpandedImagePreview";
import { GuestMessageAttachments } from "../chat/GuestMessageAttachments";
import { AttachmentFilePreview } from "../files/AttachmentFilePreview";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";

/** A channel message's files, drawn like a sent chat message's and served from the environment. */
export function ChannelAttachments(props: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<OpenBotAttachment>;
}) {
  const [expandedMedia, setExpandedMedia] = useState<ExpandedImagePreview | null>(null);
  const [previewFile, setPreviewFile] = useState<ChatFileAttachment | null>(null);
  const attachments = props.attachments.map((attachment): ChatAttachment => ({
    type: attachment.kind,
    id: ChatAttachmentId.make(attachment.id),
    name: attachment.name,
    mimeType: attachment.mimeType,
    sizeBytes: attachment.size,
  }));
  const urls = useAssetUrls(
    props.environmentId,
    attachments.map((attachment) => ({
      _tag: "attachment",
      attachmentId: attachment.id,
      fileName: attachment.name,
      mimeType: attachment.mimeType,
      disposition: "inline",
    })),
  );
  const urlOf = (attachment: ChatAttachment) => urls[attachments.indexOf(attachment)] ?? undefined;
  const images = attachments.filter(isImageAttachment);

  const openImage = (attachment: ChatAttachment) => {
    const gallery = images.flatMap((image) => {
      const src = urlOf(image);
      if (!src) return [];
      return [
        {
          id: image.id,
          src,
          name: image.name,
          mimeType: image.mimeType,
          actionsSource: {
            kind: "image" as const,
            name: image.name,
            src,
            asset: {
              environmentId: props.environmentId,
              resource: {
                _tag: "attachment" as const,
                attachmentId: image.id,
                fileName: image.name,
                mimeType: image.mimeType,
              },
            },
          },
        },
      ];
    });
    const index = gallery.findIndex((item) => item.id === attachment.id);
    if (index < 0) return;
    setExpandedMedia({ images: gallery, index });
  };

  const openFile = (attachment: ChatFileAttachment) => {
    if (isVideoAttachment(attachment)) {
      const url = urlOf(attachment);
      const preview = buildAttachmentVideoPreview(props.environmentId, {
        ...attachment,
        ...(url ? { previewUrl: url } : {}),
      });
      if (preview) {
        setExpandedMedia(preview);
        return;
      }
    }
    setPreviewFile(attachment);
  };

  return (
    <>
      <GuestMessageAttachments
        attachments={attachments}
        imageUrl={urlOf}
        onOpenImage={openImage}
        onOpenFile={openFile}
      />
      {expandedMedia ? (
        <ExpandedImageDialog preview={expandedMedia} onClose={() => setExpandedMedia(null)} />
      ) : null}
      {previewFile ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setPreviewFile(null);
          }}
        >
          <DialogPopup
            className="h-[min(85vh,52rem)] max-w-4xl overflow-hidden"
            showCloseButton={false}
          >
            <DialogTitle className="sr-only">{previewFile.name}</DialogTitle>
            <AttachmentFilePreview
              key={previewFile.id}
              name={previewFile.name}
              mimeType={previewFile.mimeType}
              sizeBytes={previewFile.sizeBytes}
              asset={{ environmentId: props.environmentId, attachmentId: previewFile.id }}
              onClose={() => setPreviewFile(null)}
            />
          </DialogPopup>
        </Dialog>
      ) : null}
    </>
  );
}

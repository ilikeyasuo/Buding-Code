import {
  type ChatAttachment,
  ChatAttachmentId,
  type EnvironmentId,
  type OpenBotAttachment,
} from "@t3tools/contracts";

import { useAssetUrls } from "../../assets/assetUrls";
import { GuestMessageAttachments } from "../chat/GuestMessageAttachments";

const openInNewTab = (url: string) => window.open(url, "_blank", "noopener,noreferrer");

/** A channel message's files, drawn like a sent chat message's and served from the environment. */
export function ChannelAttachments(props: {
  readonly environmentId: EnvironmentId;
  readonly attachments: ReadonlyArray<OpenBotAttachment>;
}) {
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
  return (
    <GuestMessageAttachments
      attachments={attachments}
      imageUrl={urlOf}
      onOpenImage={(attachment) => {
        const url = urlOf(attachment);
        if (url) openInNewTab(url);
      }}
      onOpenFile={(attachment) => {
        const url = urlOf(attachment);
        if (url) openInNewTab(url);
      }}
    />
  );
}

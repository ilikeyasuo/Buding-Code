import { createThreadDialog } from "./threadOverlayRetention";

export const shareSessionDialog = createThreadDialog("share-session:dialog-thread");
export const openShareSessionDialog = shareSessionDialog.open;

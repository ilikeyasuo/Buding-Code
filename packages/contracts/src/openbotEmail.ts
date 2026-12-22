import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

export const OpenBotEmailSecurity = Schema.Literals(["tls", "starttls"]);
export type OpenBotEmailSecurity = typeof OpenBotEmailSecurity.Type;

export const OpenBotEmailAuthKind = Schema.Literals(["password", "app-password", "oauth-only"]);
export type OpenBotEmailAuthKind = typeof OpenBotEmailAuthKind.Type;

export const OpenBotEmailErrorCode = Schema.Literals([
  "auth",
  "app-password",
  "oauth-only",
  "network",
  "tls",
  "timeout",
  "server",
  "keywords",
  "duplicate",
  "limit",
  "missing",
  "too-large",
  "files-gone",
]);
export type OpenBotEmailErrorCode = typeof OpenBotEmailErrorCode.Type;

export const OpenBotEmailFolderRole = Schema.Literals([
  "inbox",
  "sent",
  "drafts",
  "archive",
  "trash",
  "junk",
  "all",
  "flagged",
]);
export type OpenBotEmailFolderRole = typeof OpenBotEmailFolderRole.Type;

export const OpenBotEmailServer = Schema.Struct({
  host: Schema.String,
  port: Schema.Int,
  security: OpenBotEmailSecurity,
});
export type OpenBotEmailServer = typeof OpenBotEmailServer.Type;

export const OpenBotEmailAccount = Schema.Struct({
  id: Id,
  address: Schema.String,
  name: Schema.String,
  hue: Schema.Int,
  username: Schema.String,
  imap: OpenBotEmailServer,
  smtp: OpenBotEmailServer,
  providerId: Schema.NullOr(Schema.String),
  savesSent: Schema.Boolean,
  aliases: Schema.Array(Schema.String),
  catchAll: Schema.Boolean,
  state: Schema.Literals(["ok", "error"]),
  errorCode: Schema.NullOr(OpenBotEmailErrorCode),
});
export type OpenBotEmailAccount = typeof OpenBotEmailAccount.Type;

export const OpenBotEmailFolder = Schema.Struct({
  accountId: Id,
  path: Schema.String,
  name: Schema.String,
  parentPath: Schema.NullOr(Schema.String),
  role: Schema.NullOr(OpenBotEmailFolderRole),
  unread: Schema.Int,
  total: Schema.Int,
  selectable: Schema.Boolean,
  icon: Schema.NullOr(Schema.String),
});
export type OpenBotEmailFolder = typeof OpenBotEmailFolder.Type;

export const OpenBotEmailTag = Schema.Struct({
  id: Id,
  name: Schema.String,
  hue: Schema.Int,
});
export type OpenBotEmailTag = typeof OpenBotEmailTag.Type;

export const OpenBotEmailRule = Schema.Struct({
  accountId: Id,
  address: Schema.String,
  folderPath: Schema.String,
});
export type OpenBotEmailRule = typeof OpenBotEmailRule.Type;

export const OpenBotEmailDomainRule = Schema.Struct({
  accountId: Id,
  domain: Schema.String,
  folderPath: Schema.String,
});
export type OpenBotEmailDomainRule = typeof OpenBotEmailDomainRule.Type;

export const OpenBotEmailSyncStatus = Schema.Struct({
  accountId: Id,
  loaded: Schema.Int,
  total: Schema.Int,
  retryAt: Schema.NullOr(Schema.String),
});
export type OpenBotEmailSyncStatus = typeof OpenBotEmailSyncStatus.Type;

export const OpenBotEmailFolderPlace = Schema.Struct({
  accountId: Id,
  path: Schema.String,
});
export type OpenBotEmailFolderPlace = typeof OpenBotEmailFolderPlace.Type;

export const OpenBotEmailOrder = Schema.Struct({
  tags: Schema.Array(Schema.String),
  folders: Schema.Array(OpenBotEmailFolderPlace),
});
export type OpenBotEmailOrder = typeof OpenBotEmailOrder.Type;

export const OpenBotEmailOverview = Schema.Struct({
  accounts: Schema.Array(OpenBotEmailAccount),
  defaultAccountId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  folders: Schema.Array(OpenBotEmailFolder),
  tags: Schema.Array(OpenBotEmailTag),
  rules: Schema.Array(OpenBotEmailRule),
  domainRules: Schema.optionalKey(Schema.Array(OpenBotEmailDomainRule)),
  order: Schema.optionalKey(OpenBotEmailOrder),
  sync: Schema.optionalKey(Schema.Array(OpenBotEmailSyncStatus)),
});
export type OpenBotEmailOverview = typeof OpenBotEmailOverview.Type;

export const OpenBotEmailPerson = Schema.Struct({
  name: Schema.String,
  address: Schema.String,
});
export type OpenBotEmailPerson = typeof OpenBotEmailPerson.Type;

export const OpenBotEmailMessageRef = Schema.Struct({
  folderPath: Schema.String,
  uid: Schema.Int,
});
export type OpenBotEmailMessageRef = typeof OpenBotEmailMessageRef.Type;

export const OpenBotEmailThreadSummary = Schema.Struct({
  id: Schema.String,
  accountId: Id,
  folderPath: Schema.String,
  subject: Schema.String,
  from: OpenBotEmailPerson,
  preview: Schema.String,
  at: Schema.String,
  unread: Schema.Boolean,
  starred: Schema.Boolean,
  attachments: Schema.Boolean,
  noReply: Schema.Boolean,
  tagIds: Schema.Array(Schema.String),
  count: Schema.Int,
  refs: Schema.Array(OpenBotEmailMessageRef),
});
export type OpenBotEmailThreadSummary = typeof OpenBotEmailThreadSummary.Type;

export const OpenBotEmailAttachment = Schema.Struct({
  name: Schema.String,
  size: Schema.Int,
  type: Schema.String,
  part: Schema.optionalKey(Schema.String),
});
export type OpenBotEmailAttachment = typeof OpenBotEmailAttachment.Type;

export const OpenBotEmailInlinePart = Schema.Struct({
  contentId: Schema.String,
  part: Schema.String,
  size: Schema.Int,
});
export type OpenBotEmailInlinePart = typeof OpenBotEmailInlinePart.Type;

export const OpenBotEmailTemplateDesign = Schema.Literals([
  "banner",
  "card",
  "letter",
  "editorial",
]);
export type OpenBotEmailTemplateDesign = typeof OpenBotEmailTemplateDesign.Type;

export const OpenBotEmailPictureType = Schema.Literals(["image/png", "image/jpeg", "image/gif"]);
export type OpenBotEmailPictureType = typeof OpenBotEmailPictureType.Type;

export const OpenBotEmailTemplatePicture = Schema.Struct({
  id: Id,
  width: Schema.Int,
  height: Schema.Int,
});
export type OpenBotEmailTemplatePicture = typeof OpenBotEmailTemplatePicture.Type;

export const OpenBotEmailTemplateStyle = Schema.Struct({
  design: OpenBotEmailTemplateDesign,
  color: Schema.String,
  logo: Schema.NullOr(OpenBotEmailTemplatePicture),
  picture: Schema.NullOr(OpenBotEmailTemplatePicture),
});
export type OpenBotEmailTemplateStyle = typeof OpenBotEmailTemplateStyle.Type;

export const OpenBotEmailSendMode = Schema.Literals(["ask", "auto"]);
export type OpenBotEmailSendMode = typeof OpenBotEmailSendMode.Type;

export const OpenBotEmailSendConfirmationDecision = Schema.Literals([
  "send",
  "always_send",
  "cancel",
]);
export type OpenBotEmailSendConfirmationDecision = typeof OpenBotEmailSendConfirmationDecision.Type;

export const OpenBotEmailPendingConfirmation = Schema.Struct({
  id: Id,
  agentId: Schema.String,
  accountId: Schema.String,
  to: Schema.Array(Schema.String),
  cc: Schema.Array(Schema.String),
  bcc: Schema.Array(Schema.String),
  subject: Schema.String,
  body: Schema.String,
  html: Schema.optionalKey(Schema.NullOr(Schema.String)),
  replyTo: Schema.optionalKey(Schema.NullOr(OpenBotEmailMessageRef)),
  threadId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  mode: Schema.optionalKey(OpenBotEmailSendMode),
  autoSendAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  createdAt: Schema.String,
});
export type OpenBotEmailPendingConfirmation = typeof OpenBotEmailPendingConfirmation.Type;

export const OpenBotEmailMessage = Schema.Struct({
  ref: OpenBotEmailMessageRef,
  from: OpenBotEmailPerson,
  to: Schema.Array(OpenBotEmailPerson),
  cc: Schema.Array(OpenBotEmailPerson),
  bcc: Schema.optionalKey(Schema.Array(OpenBotEmailPerson)),
  subject: Schema.String,
  at: Schema.String,
  text: Schema.String,
  truncated: Schema.Boolean,
  unread: Schema.Boolean,
  starred: Schema.Boolean,
  outgoing: Schema.Boolean,
  attachments: Schema.Array(OpenBotEmailAttachment),
  html: Schema.optionalKey(Schema.String),
  inline: Schema.optionalKey(Schema.Array(OpenBotEmailInlinePart)),
  template: Schema.optionalKey(OpenBotEmailTemplateStyle),
  draft: Schema.optionalKey(Schema.Boolean),
});
export type OpenBotEmailMessage = typeof OpenBotEmailMessage.Type;

export const OpenBotEmailTemplate = Schema.Struct({
  id: Id,
  name: Schema.String,
  subject: Schema.String,
  text: Schema.String,
  design: OpenBotEmailTemplateDesign,
  color: Schema.String,
  logo: Schema.NullOr(OpenBotEmailTemplatePicture),
  picture: Schema.NullOr(OpenBotEmailTemplatePicture),
  updatedAt: Schema.Finite,
});
export type OpenBotEmailTemplate = typeof OpenBotEmailTemplate.Type;

export const OpenBotEmailSignature = Schema.Struct({
  id: Id,
  name: Schema.String,
  text: Schema.String,
  updatedAt: Schema.Finite,
});
export type OpenBotEmailSignature = typeof OpenBotEmailSignature.Type;

export const OpenBotEmailSignatureLink = Schema.Struct({
  label: Schema.String,
  url: Schema.String,
});
export type OpenBotEmailSignatureLink = typeof OpenBotEmailSignatureLink.Type;

export const OpenBotEmailSignatureCard = Schema.Struct({
  color: Schema.String,
  logo: Schema.NullOr(OpenBotEmailTemplatePicture),
  fullName: Schema.String,
  jobTitle: Schema.String,
  lines: Schema.Array(Schema.String),
  links: Schema.Array(OpenBotEmailSignatureLink),
});
export type OpenBotEmailSignatureCard = typeof OpenBotEmailSignatureCard.Type;

export const OpenBotEmailSignatureCardEntry = Schema.Struct({
  signatureId: Id,
  card: OpenBotEmailSignatureCard,
});
export type OpenBotEmailSignatureCardEntry = typeof OpenBotEmailSignatureCardEntry.Type;

export const OpenBotEmailSignatureDefault = Schema.Struct({
  accountId: Id,
  signatureId: Schema.NullOr(Schema.String),
});

export const OpenBotEmailTemplateLibrary = Schema.Struct({
  templates: Schema.Array(OpenBotEmailTemplate),
  signatures: Schema.Array(OpenBotEmailSignature),
  defaults: Schema.Array(OpenBotEmailSignatureDefault),
});
export type OpenBotEmailTemplateLibrary = typeof OpenBotEmailTemplateLibrary.Type;

export const OpenBotEmailSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  overview: OpenBotEmailOverview,
  templates: OpenBotEmailTemplateLibrary,
  signatureCards: Schema.optionalKey(Schema.Array(OpenBotEmailSignatureCardEntry)),
  agentSendModes: Schema.optionalKey(Schema.Record(Schema.String, OpenBotEmailSendMode)),
  pendingConfirmations: Schema.optionalKey(Schema.Array(OpenBotEmailPendingConfirmation)),
});
export type OpenBotEmailSnapshot = typeof OpenBotEmailSnapshot.Type;

export const OpenBotEmailRewrite = Schema.Literals([
  "improve",
  "shorter",
  "friendlier",
  "formal",
  "custom",
]);
export type OpenBotEmailRewrite = typeof OpenBotEmailRewrite.Type;

export const OpenBotEmailSuggestedReply = Schema.Struct({
  label: Schema.String,
  text: Schema.String,
});
export type OpenBotEmailSuggestedReply = typeof OpenBotEmailSuggestedReply.Type;

export const OpenBotEmailAttachmentUpload = Schema.Struct({
  name: Schema.NonEmptyString.check(Schema.isMaxLength(255)),
  type: Schema.NonEmptyString.check(Schema.isMaxLength(255)),
  dataBase64: Schema.NonEmptyString,
});
export type OpenBotEmailAttachmentUpload = typeof OpenBotEmailAttachmentUpload.Type;

export const OpenBotEmailAction = Schema.Union([
  Schema.TaggedStruct("setSettings", {
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("setAgentSendMode", {
    agentId: Id,
    mode: OpenBotEmailSendMode,
  }),
  Schema.TaggedStruct("detect", {
    address: Schema.NonEmptyString.check(Schema.isMaxLength(320)),
  }),
  Schema.TaggedStruct("addAccount", {
    address: Schema.NonEmptyString.check(Schema.isMaxLength(320)),
    name: Schema.String.check(Schema.isMaxLength(200)),
    username: Schema.NonEmptyString.check(Schema.isMaxLength(320)),
    password: Schema.NonEmptyString.check(Schema.isMaxLength(1024)),
    imap: OpenBotEmailServer,
    smtp: OpenBotEmailServer,
  }),
  Schema.TaggedStruct("updateAccount", {
    accountId: Id,
    name: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
    hue: Schema.optionalKey(Schema.Int),
    username: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(320))),
    password: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1024))),
    imap: Schema.optionalKey(OpenBotEmailServer),
    smtp: Schema.optionalKey(OpenBotEmailServer),
    aliases: Schema.optionalKey(Schema.Array(Schema.String)),
    catchAll: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("removeAccount", {
    accountId: Id,
  }),
  Schema.TaggedStruct("list", {
    accountId: Id,
    folderPath: Schema.String,
    query: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200))),
    before: Schema.optionalKey(Schema.Int),
    tagId: Schema.optionalKey(Schema.String),
    flag: Schema.optionalKey(Schema.Literals(["starred", "unread"])),
  }),
  Schema.TaggedStruct("thread", {
    accountId: Id,
    refs: Schema.Array(OpenBotEmailMessageRef),
    drafts: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("apply", {
    change: Schema.Unknown,
  }),
  Schema.TaggedStruct("send", {
    accountId: Id,
    from: Schema.String,
    to: Schema.Array(Schema.String),
    cc: Schema.Array(Schema.String),
    bcc: Schema.optionalKey(Schema.Array(Schema.String)),
    subject: Schema.String.check(Schema.isMaxLength(1000)),
    text: Schema.String.check(Schema.isMaxLength(200_000)),
    replyTo: Schema.NullOr(OpenBotEmailMessageRef),
    template: Schema.optionalKey(OpenBotEmailTemplateStyle),
    signature: Schema.optionalKey(Schema.String),
    attachments: Schema.optionalKey(Schema.Array(OpenBotEmailAttachmentUpload)),
    draft: Schema.optionalKey(OpenBotEmailMessageRef),
  }),
  Schema.TaggedStruct("saveDraft", {
    accountId: Id,
    from: Schema.String,
    to: Schema.Array(Schema.String),
    cc: Schema.Array(Schema.String),
    bcc: Schema.optionalKey(Schema.Array(Schema.String)),
    subject: Schema.String.check(Schema.isMaxLength(1000)),
    text: Schema.String.check(Schema.isMaxLength(200_000)),
    replyTo: Schema.NullOr(OpenBotEmailMessageRef),
    replaces: Schema.NullOr(OpenBotEmailMessageRef),
  }),
  Schema.TaggedStruct("deleteDraft", {
    accountId: Id,
    ref: OpenBotEmailMessageRef,
  }),
  Schema.TaggedStruct("saveTemplate", {
    id: Schema.NullOr(Schema.String),
    name: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
    subject: Schema.String.check(Schema.isMaxLength(1000)),
    text: Schema.String.check(Schema.isMaxLength(200_000)),
    design: OpenBotEmailTemplateDesign,
    color: Schema.String,
    logo: Schema.optionalKey(Schema.NullOr(OpenBotEmailTemplatePicture)),
    picture: Schema.optionalKey(Schema.NullOr(OpenBotEmailTemplatePicture)),
  }),
  Schema.TaggedStruct("removeTemplate", {
    id: Id,
  }),
  Schema.TaggedStruct("saveSignature", {
    id: Schema.NullOr(Schema.String),
    name: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
    text: Schema.String.check(Schema.isMaxLength(2000)),
  }),
  Schema.TaggedStruct("saveSignatureCard", {
    id: Schema.NullOr(Schema.String),
    name: Schema.NonEmptyString.check(Schema.isMaxLength(100)),
    card: OpenBotEmailSignatureCard,
  }),
  Schema.TaggedStruct("removeSignature", {
    id: Id,
  }),
  Schema.TaggedStruct("setDefaultSignature", {
    accountId: Id,
    signatureId: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("addPicture", {
    type: OpenBotEmailPictureType,
    data: Schema.NonEmptyString,
  }),
  Schema.TaggedStruct("picture", {
    id: Id,
  }),
  Schema.TaggedStruct("enhance", {
    text: Schema.NonEmptyString.check(Schema.isMaxLength(20_000)),
  }),
  Schema.TaggedStruct("suggest", {
    accountId: Id,
    refs: Schema.Array(OpenBotEmailMessageRef),
    from: Schema.String,
    instruction: Schema.String.check(Schema.isMaxLength(2_000)),
    draft: Schema.String.check(Schema.isMaxLength(20_000)),
    rewrite: Schema.NullOr(OpenBotEmailRewrite),
  }),
  Schema.TaggedStruct("attachment", {
    accountId: Id,
    ref: OpenBotEmailMessageRef,
    part: Schema.NonEmptyString.check(Schema.isMaxLength(64)),
  }),
  Schema.TaggedStruct("respondSendConfirmation", {
    confirmationId: Id,
    decision: OpenBotEmailSendConfirmationDecision,
    editedSubject: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(1000))),
    editedBody: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(200_000))),
  }),
  Schema.TaggedStruct("messageLink", {
    accountId: Id,
    ref: OpenBotEmailMessageRef,
    webOrigin: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(512))),
  }),
  Schema.TaggedStruct("resolveDeepLink", {
    url: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(2048))),
    accountId: Schema.optionalKey(Id),
    messageId: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(1024))),
  }),
  Schema.TaggedStruct("saveAttachmentToWorkspace", {
    agentId: Id,
    accountId: Schema.optionalKey(Id),
    ref: Schema.optionalKey(OpenBotEmailMessageRef),
    part: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(64))),
    gmailId: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(256))),
    subdir: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(256))),
  }),
]);
export type OpenBotEmailAction = typeof OpenBotEmailAction.Type;

export const OpenBotEmailResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotEmailSnapshot,
  }),
  Schema.TaggedStruct("detected", {
    providerId: Schema.NullOr(Schema.String),
    auth: OpenBotEmailAuthKind,
    imap: Schema.NullOr(OpenBotEmailServer),
    smtp: Schema.NullOr(OpenBotEmailServer),
    helpUrl: Schema.NullOr(Schema.String),
  }),
  Schema.TaggedStruct("account", {
    ok: Schema.Boolean,
    account: Schema.optionalKey(OpenBotEmailAccount),
    error: Schema.optionalKey(OpenBotEmailErrorCode),
  }),
  Schema.TaggedStruct("listed", {
    threads: Schema.Array(OpenBotEmailThreadSummary),
    next: Schema.NullOr(Schema.Int),
  }),
  Schema.TaggedStruct("thread", {
    messages: Schema.Array(OpenBotEmailMessage),
  }),
  Schema.TaggedStruct("applied", {
    ok: Schema.Boolean,
    id: Schema.optionalKey(Schema.NullOr(Schema.String)),
    refs: Schema.optionalKey(Schema.Array(OpenBotEmailMessageRef)),
    error: Schema.optionalKey(OpenBotEmailErrorCode),
  }),
  Schema.TaggedStruct("sent", {
    ok: Schema.Boolean,
    error: Schema.optionalKey(OpenBotEmailErrorCode),
  }),
  Schema.TaggedStruct("draft", {
    ok: Schema.Boolean,
    ref: Schema.optionalKey(OpenBotEmailMessageRef),
    error: Schema.optionalKey(OpenBotEmailErrorCode),
  }),
  Schema.TaggedStruct("picture", {
    ok: Schema.Boolean,
    picture: Schema.optionalKey(OpenBotEmailTemplatePicture),
    error: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("pictureData", {
    ok: Schema.Boolean,
    type: Schema.optionalKey(OpenBotEmailPictureType),
    dataBase64: Schema.optionalKey(Schema.String),
    error: Schema.optionalKey(OpenBotEmailErrorCode),
  }),
  Schema.TaggedStruct("enhanced", {
    text: Schema.String,
  }),
  Schema.TaggedStruct("suggested", {
    replies: Schema.Array(OpenBotEmailSuggestedReply),
  }),
  Schema.TaggedStruct("attachment", {
    name: Schema.String,
    type: Schema.String,
    dataBase64: Schema.String,
  }),
  Schema.TaggedStruct("messageLink", {
    ok: Schema.Boolean,
    serverId: Schema.optionalKey(Schema.String),
    accountId: Schema.optionalKey(Schema.String),
    messageId: Schema.optionalKey(Schema.String),
    openbotUrl: Schema.optionalKey(Schema.String),
    webUrl: Schema.optionalKey(Schema.String),
    error: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("deepLink", {
    ok: Schema.Boolean,
    serverId: Schema.optionalKey(Schema.String),
    accountId: Schema.optionalKey(Schema.String),
    messageId: Schema.optionalKey(Schema.String),
    ref: Schema.optionalKey(OpenBotEmailMessageRef),
    threadRefs: Schema.optionalKey(Schema.Array(OpenBotEmailMessageRef)),
    error: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("savedAttachments", {
    ok: Schema.Boolean,
    saved: Schema.Array(Schema.String),
    notSaved: Schema.Array(Schema.String),
    error: Schema.optionalKey(Schema.String),
  }),
]);
export type OpenBotEmailResult = typeof OpenBotEmailResult.Type;

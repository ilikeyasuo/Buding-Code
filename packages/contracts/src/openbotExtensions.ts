import * as Schema from "effect/Schema";

const Id = Schema.NonEmptyString.check(Schema.isMaxLength(256));

// ─── Plugins ─────────────────────────────────────────────────────────────────

export const OpenBotPluginSource = Schema.Literals(["local", "relay", "url"]);
export type OpenBotPluginSource = typeof OpenBotPluginSource.Type;

export const OpenBotPluginEntry = Schema.Struct({
  id: Id,
  slug: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  description: Schema.String,
  category: Schema.String,
  version: Schema.String,
  enabled: Schema.Boolean,
  installedAt: Schema.String,
  source: OpenBotPluginSource,
  manifestJson: Schema.NullOr(Schema.String),
  orgId: Schema.NullOr(Schema.String),
  syncedMcpServers: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type OpenBotPluginEntry = typeof OpenBotPluginEntry.Type;

export const OpenBotCatalogPlugin = Schema.Struct({
  id: Id,
  slug: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  description: Schema.String,
  category: Schema.String,
  version: Schema.String,
  enabled: Schema.Boolean,
  installed: Schema.Boolean,
  installedAt: Schema.NullOr(Schema.String),
  source: OpenBotPluginSource,
  manifestJson: Schema.NullOr(Schema.String),
  orgId: Schema.NullOr(Schema.String),
  syncedMcpServers: Schema.optionalKey(Schema.Array(Schema.String)),
});
export type OpenBotCatalogPlugin = typeof OpenBotCatalogPlugin.Type;

// ─── Hosted Sites ────────────────────────────────────────────────────────────

export const OpenBotHostedSiteVisibility = Schema.Literals(["public", "org", "private"]);
export type OpenBotHostedSiteVisibility = typeof OpenBotHostedSiteVisibility.Type;

export const OpenBotHostedSiteFile = Schema.Struct({
  path: Schema.NonEmptyString,
  content: Schema.String,
  encoding: Schema.optionalKey(Schema.Literals(["utf8", "base64"])),
});
export type OpenBotHostedSiteFile = typeof OpenBotHostedSiteFile.Type;

export const OpenBotHostedSiteSummary = Schema.Struct({
  id: Id,
  slug: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  description: Schema.String,
  botId: Schema.NullOr(Schema.String),
  visibility: OpenBotHostedSiteVisibility,
  url: Schema.String,
  fileCount: Schema.Int,
  updatedAt: Schema.String,
  remoteSynced: Schema.Boolean,
  spaFallback: Schema.optionalKey(Schema.Boolean),
  framework: Schema.optionalKey(Schema.Literals(["vanilla", "astro"])),
});
export type OpenBotHostedSiteSummary = typeof OpenBotHostedSiteSummary.Type;

export const OpenBotHostedSiteApprovalAction = Schema.Literals(["publish", "replace", "delete"]);
export type OpenBotHostedSiteApprovalAction = typeof OpenBotHostedSiteApprovalAction.Type;

export const OpenBotHostedSiteApprovalRequest = Schema.Struct({
  id: Id,
  action: OpenBotHostedSiteApprovalAction,
  slug: Schema.NonEmptyString,
  title: Schema.String,
  botId: Schema.NullOr(Schema.String),
});
export type OpenBotHostedSiteApprovalRequest = typeof OpenBotHostedSiteApprovalRequest.Type;

// ─── NEAR Wallet ─────────────────────────────────────────────────────────────

export const OpenBotNearNetwork = Schema.Literals(["mainnet", "testnet"]);
export type OpenBotNearNetwork = typeof OpenBotNearNetwork.Type;

export const OpenBotNearSignRequestKind = Schema.Literals([
  "signMessage",
  "transfer",
  "functionCall",
]);
export type OpenBotNearSignRequestKind = typeof OpenBotNearSignRequestKind.Type;

export const OpenBotNearSignRequestStatus = Schema.Literals(["pending", "approved", "rejected"]);
export type OpenBotNearSignRequestStatus = typeof OpenBotNearSignRequestStatus.Type;

export const OpenBotNearSignRequest = Schema.Struct({
  id: Id,
  kind: OpenBotNearSignRequestKind,
  receiverId: Schema.NullOr(Schema.String),
  amountNear: Schema.NullOr(Schema.String),
  methodName: Schema.NullOr(Schema.String),
  reason: Schema.String,
  status: OpenBotNearSignRequestStatus,
  createdAt: Schema.String,
  botId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  message: Schema.optionalKey(Schema.NullOr(Schema.String)),
  argsJson: Schema.optionalKey(Schema.NullOr(Schema.String)),
  respondedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  signature: Schema.optionalKey(Schema.NullOr(Schema.String)),
  txHash: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type OpenBotNearSignRequest = typeof OpenBotNearSignRequest.Type;

export const OpenBotNearWalletSnapshot = Schema.Struct({
  connected: Schema.Boolean,
  network: OpenBotNearNetwork,
  accountId: Schema.NullOr(Schema.String),
  publicKey: Schema.NullOr(Schema.String),
  balanceNear: Schema.NullOr(Schema.String),
  hasPrivateKey: Schema.Boolean,
  pendingRequests: Schema.Array(OpenBotNearSignRequest),
  intentsState: Schema.optionalKey(Schema.Literals(["signed-out", "no-wallet", "ready", "frozen"])),
  dailyBudgetUsd: Schema.optionalKey(Schema.NullOr(Schema.String)),
  spentTodayUsd: Schema.optionalKey(Schema.NullOr(Schema.String)),
  ownerApproval: Schema.optionalKey(Schema.Boolean),
  frozen: Schema.optionalKey(Schema.Boolean),
  grantExpiresAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  policyChangeAvailableAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  allAgents: Schema.optionalKey(Schema.Boolean),
  agentIds: Schema.optionalKey(Schema.Array(Schema.String)),
  balances: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  depositAssets: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  rules: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  payments: Schema.optionalKey(Schema.Array(Schema.Unknown)),
  signing: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        action: Schema.String,
        requestId: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  ownerBackupState: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["synced", "notSynced", "deviceOnly"])),
  ),
  ownerBackupCheckedAt: Schema.optionalKey(Schema.NullOr(Schema.String)),
  signingPageUrl: Schema.optionalKey(Schema.NullOr(Schema.String)),
  signingNonce: Schema.optionalKey(Schema.NullOr(Schema.String)),
  lastTxHash: Schema.optionalKey(Schema.NullOr(Schema.String)),
  error: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type OpenBotNearWalletSnapshot = typeof OpenBotNearWalletSnapshot.Type;

// ─── Remote Desktop ──────────────────────────────────────────────────────────

export const OpenBotRemoteDesktopProvider = Schema.Literals(["sunshine", "vnc", "screen-gateway"]);
export type OpenBotRemoteDesktopProvider = typeof OpenBotRemoteDesktopProvider.Type;

export const OpenBotRemoteDesktopPairedClient = Schema.Struct({
  id: Id,
  name: Schema.NonEmptyString,
  pairedAt: Schema.String,
});
export type OpenBotRemoteDesktopPairedClient = typeof OpenBotRemoteDesktopPairedClient.Type;

export const OpenBotRemoteDesktopDisplay = Schema.Struct({
  id: Id,
  label: Schema.NonEmptyString,
  width: Schema.Int,
  height: Schema.Int,
  primary: Schema.Boolean,
});
export type OpenBotRemoteDesktopDisplay = typeof OpenBotRemoteDesktopDisplay.Type;

export const OpenBotRemoteDesktopSession = Schema.Struct({
  id: Id,
  serverId: Schema.NonEmptyString,
  viewerUrl: Schema.String,
  viewerGrant: Schema.optionalKey(Schema.NullOr(Schema.String)),
  streamerSlot: Schema.optionalKey(Schema.Int),
  selectedDisplayId: Schema.NullOr(Schema.String),
  phase: Schema.Literals(["starting_host", "connecting", "connected", "disconnecting", "error"]),
  transport: Schema.Literals(["unknown", "p2p", "relay"]),
  createdAt: Schema.String,
  grantExpiresAt: Schema.String,
  displays: Schema.Array(OpenBotRemoteDesktopDisplay),
});
export type OpenBotRemoteDesktopSession = typeof OpenBotRemoteDesktopSession.Type;

export const OpenBotRemoteDesktopCapabilities = Schema.Struct({
  runtimeResolved: Schema.Boolean,
  runtimePath: Schema.NullOr(Schema.String),
  minimumMacosOk: Schema.Boolean,
  activeSessions: Schema.Int,
  maxSessions: Schema.optionalKey(Schema.Int),
  needsX11Session: Schema.optionalKey(Schema.Boolean),
  screenRecordingDenied: Schema.optionalKey(Schema.Boolean),
  keyboardScriptReady: Schema.Boolean,
});
export type OpenBotRemoteDesktopCapabilities = typeof OpenBotRemoteDesktopCapabilities.Type;

export const OpenBotRemoteDesktopCheckState = Schema.Literals([
  "not-checked",
  "checking",
  "allowed",
  "blocked",
  "unavailable",
  "failed",
]);
export type OpenBotRemoteDesktopCheckState = typeof OpenBotRemoteDesktopCheckState.Type;

export const OpenBotRemoteDesktopSetupStatus = Schema.Struct({
  platform: Schema.Literals(["darwin", "win32", "linux"]),
  hostName: Schema.String,
  username: Schema.String,
  checkedAt: Schema.NullOr(Schema.String),
  screenRecording: OpenBotRemoteDesktopCheckState,
  accessibility: OpenBotRemoteDesktopCheckState,
  service: OpenBotRemoteDesktopCheckState,
  displays: OpenBotRemoteDesktopCheckState,
  guiSession: OpenBotRemoteDesktopCheckState,
  restartRequired: Schema.Boolean,
  activeSessions: Schema.Int,
  message: Schema.NullOr(Schema.String),
});
export type OpenBotRemoteDesktopSetupStatus = typeof OpenBotRemoteDesktopSetupStatus.Type;

export const OpenBotRemoteDesktopTestStatus = Schema.Struct({
  active: Schema.Boolean,
  mouse: Schema.Boolean,
  keyboard: Schema.Boolean,
  code: Schema.String,
});
export type OpenBotRemoteDesktopTestStatus = typeof OpenBotRemoteDesktopTestStatus.Type;

export const OpenBotRemoteDesktopSetupTarget = Schema.Literals([
  "screen-recording",
  "accessibility",
  "reveal",
]);
export type OpenBotRemoteDesktopSetupTarget = typeof OpenBotRemoteDesktopSetupTarget.Type;

export const OpenBotRemoteDesktopSnapshot = Schema.Struct({
  enabled: Schema.Boolean,
  running: Schema.Boolean,
  provider: OpenBotRemoteDesktopProvider,
  sunshineInstalled: Schema.Boolean,
  hostAddress: Schema.String,
  port: Schema.Int,
  fps: Schema.Int,
  bitrateKbps: Schema.Int,
  pairedClients: Schema.Array(OpenBotRemoteDesktopPairedClient),
  lastError: Schema.NullOr(Schema.String),
  remoteDesktopCapabilities: Schema.optionalKey(OpenBotRemoteDesktopCapabilities),
  sessions: Schema.optionalKey(Schema.Array(OpenBotRemoteDesktopSession)),
  displays: Schema.optionalKey(Schema.Array(OpenBotRemoteDesktopDisplay)),
  selectedDisplayId: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type OpenBotRemoteDesktopSnapshot = typeof OpenBotRemoteDesktopSnapshot.Type;

// ─── Background Processes ────────────────────────────────────────────────────

export const OpenBotBackgroundProcessStatus = Schema.Literals([
  "running",
  "stopped",
  "exited",
  "failed",
]);
export type OpenBotBackgroundProcessStatus = typeof OpenBotBackgroundProcessStatus.Type;

export const OpenBotBackgroundProcess = Schema.Struct({
  id: Id,
  name: Schema.NonEmptyString,
  command: Schema.NonEmptyString,
  args: Schema.Array(Schema.String),
  cwd: Schema.NullOr(Schema.String),
  botId: Schema.NullOr(Schema.String),
  pid: Schema.NullOr(Schema.Int),
  status: OpenBotBackgroundProcessStatus,
  exitCode: Schema.NullOr(Schema.Int),
  startedAt: Schema.String,
  stoppedAt: Schema.NullOr(Schema.String),
  recentLogs: Schema.Array(Schema.String),
});
export type OpenBotBackgroundProcess = typeof OpenBotBackgroundProcess.Type;

export const OpenBotOrphanedBackgroundProcess = Schema.Struct({
  id: Id,
  pid: Schema.Int,
  command: Schema.String,
  startedAt: Schema.Number,
  ports: Schema.Array(Schema.Int),
  agentId: Schema.NullOr(Schema.String),
});
export type OpenBotOrphanedBackgroundProcess = typeof OpenBotOrphanedBackgroundProcess.Type;

// ─── Organizations ───────────────────────────────────────────────────────────

export const OpenBotOrgEdition = Schema.Literals(["personal", "team", "enterprise"]);
export type OpenBotOrgEdition = typeof OpenBotOrgEdition.Type;

export const OpenBotOrgRole = Schema.Literals(["owner", "admin", "member", "viewer"]);
export type OpenBotOrgRole = typeof OpenBotOrgRole.Type;

export const OpenBotOrgQuotas = Schema.Struct({
  maxBots: Schema.Int,
  maxHostedSites: Schema.Int,
  maxBackgroundProcesses: Schema.Int,
  maxStorageMb: Schema.Int,
});
export type OpenBotOrgQuotas = typeof OpenBotOrgQuotas.Type;

export const OpenBotOrgMember = Schema.Struct({
  id: Id,
  email: Schema.NonEmptyString,
  displayName: Schema.String,
  role: OpenBotOrgRole,
  joinedAt: Schema.String,
  disabled: Schema.optionalKey(Schema.Boolean),
});
export type OpenBotOrgMember = typeof OpenBotOrgMember.Type;

export const OpenBotOrganizationSummary = Schema.Struct({
  id: Id,
  slug: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  edition: OpenBotOrgEdition,
  seatLimit: Schema.Int,
  memberCount: Schema.Int,
  role: OpenBotOrgRole,
  quotas: OpenBotOrgQuotas,
  relayUrl: Schema.NullOr(Schema.String),
  members: Schema.Array(OpenBotOrgMember),
});
export type OpenBotOrganizationSummary = typeof OpenBotOrganizationSummary.Type;

// ─── Extensions Platform Bundle ──────────────────────────────────────────────

export const OpenBotExtensionsSnapshot = Schema.Struct({
  plugins: Schema.Array(OpenBotPluginEntry),
  sites: Schema.Array(OpenBotHostedSiteSummary),
  pendingSiteApprovals: Schema.optionalKey(Schema.Array(OpenBotHostedSiteApprovalRequest)),
  nearWallet: OpenBotNearWalletSnapshot,
  remoteDesktop: OpenBotRemoteDesktopSnapshot,
  processes: Schema.Array(OpenBotBackgroundProcess),
  orgs: Schema.Array(OpenBotOrganizationSummary),
  relayUrl: Schema.NullOr(Schema.String),
});
export type OpenBotExtensionsSnapshot = typeof OpenBotExtensionsSnapshot.Type;

export const OpenBotExtensionsAction = Schema.Union([
  Schema.TaggedStruct("getSnapshot", {}),
  // Plugins
  Schema.TaggedStruct("listCatalog", {
    query: Schema.optionalKey(Schema.String),
    category: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("installPlugin", {
    slug: Schema.NonEmptyString,
    name: Schema.NonEmptyString,
    description: Schema.optionalKey(Schema.String),
    category: Schema.optionalKey(Schema.String),
    version: Schema.optionalKey(Schema.String),
    source: Schema.optionalKey(OpenBotPluginSource),
    manifestJson: Schema.optionalKey(Schema.NullOr(Schema.String)),
    orgId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("setPluginEnabled", {
    id: Id,
    enabled: Schema.Boolean,
  }),
  Schema.TaggedStruct("uninstallPlugin", {
    id: Id,
  }),
  Schema.TaggedStruct("publishPlugin", {
    slug: Schema.NonEmptyString,
    name: Schema.NonEmptyString,
    description: Schema.optionalKey(Schema.String),
    category: Schema.optionalKey(Schema.String),
    version: Schema.optionalKey(Schema.String),
    manifestJson: Schema.optionalKey(Schema.NullOr(Schema.String)),
    orgId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    authToken: Schema.optionalKey(Schema.String),
  }),
  // Hosted Sites
  Schema.TaggedStruct("publishSite", {
    slug: Schema.NonEmptyString,
    title: Schema.NonEmptyString,
    description: Schema.optionalKey(Schema.String),
    botId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    visibility: Schema.optionalKey(OpenBotHostedSiteVisibility),
    spaFallback: Schema.optionalKey(Schema.Boolean),
    files: Schema.Array(OpenBotHostedSiteFile),
    authToken: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("deleteSite", {
    slug: Schema.NonEmptyString,
    authToken: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("respondHostedSiteApproval", {
    id: Id,
    approved: Schema.Boolean,
  }),
  // NEAR Wallet
  Schema.TaggedStruct("configureNearWallet", {
    network: OpenBotNearNetwork,
    accountId: Schema.NonEmptyString,
    publicKey: Schema.optionalKey(Schema.NullOr(Schema.String)),
    privateKey: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("refreshNearBalance", {}),
  Schema.TaggedStruct("requestNearSign", {
    kind: OpenBotNearSignRequestKind,
    receiverId: Schema.optionalKey(Schema.NullOr(Schema.String)),
    amountNear: Schema.optionalKey(Schema.NullOr(Schema.String)),
    methodName: Schema.optionalKey(Schema.NullOr(Schema.String)),
    message: Schema.optionalKey(Schema.NullOr(Schema.String)),
    argsJson: Schema.optionalKey(Schema.NullOr(Schema.String)),
    reason: Schema.String,
    botId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("respondNearSignRequest", {
    requestId: Id,
    approved: Schema.Boolean,
  }),
  Schema.TaggedStruct("nearIntentsQuote", {
    originAsset: Schema.NonEmptyString,
    destinationAsset: Schema.NonEmptyString,
    amount: Schema.NonEmptyString,
    recipient: Schema.optionalKey(Schema.NullOr(Schema.String)),
    dryRun: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.TaggedStruct("nearWalletCreate", {
    dailyBudgetUsd: Schema.NonEmptyString,
    passkey: Schema.optionalKey(Schema.Literals(["keep", "replace"])),
  }),
  Schema.TaggedStruct("nearWalletBackup", {}),
  Schema.TaggedStruct("nearWalletRefresh", {}),
  Schema.TaggedStruct("nearWalletSetBudget", {
    dailyBudgetUsd: Schema.NonEmptyString,
  }),
  Schema.TaggedStruct("nearWalletSetAgents", {
    allAgents: Schema.Boolean,
    agentIds: Schema.Array(Schema.NonEmptyString),
  }),
  Schema.TaggedStruct("nearWalletRenewGrant", {}),
  Schema.TaggedStruct("nearWalletFreeze", {}),
  Schema.TaggedStruct("nearWalletUnfreeze", {}),
  Schema.TaggedStruct("nearWalletDeposit", {
    assetId: Schema.NonEmptyString,
  }),
  Schema.TaggedStruct("nearWalletSaveRule", {
    domain: Schema.NonEmptyString,
    recipients: Schema.Array(Schema.NonEmptyString),
    dailyUsd: Schema.Literals([5, 10, 25, 50, 100]),
  }),
  Schema.TaggedStruct("nearWalletRemoveRule", {
    domain: Schema.NonEmptyString,
  }),
  Schema.TaggedStruct("nearWalletAllowPayment", {
    requestId: Schema.NonEmptyString,
    dailyUsd: Schema.Literals([5, 10, 25, 50, 100]),
  }),
  Schema.TaggedStruct("nearWalletOpenSigning", {}),
  Schema.TaggedStruct("nearWalletCancelSigning", {}),
  Schema.TaggedStruct("submitNearSignature", {
    nonce: Schema.NonEmptyString,
    data: Schema.NonEmptyString,
  }),
  Schema.TaggedStruct("disconnectNearWallet", {}),
  // Remote Desktop
  Schema.TaggedStruct("configureRemoteDesktop", {
    enabled: Schema.optionalKey(Schema.Boolean),
    provider: Schema.optionalKey(OpenBotRemoteDesktopProvider),
    hostAddress: Schema.optionalKey(Schema.String),
    port: Schema.optionalKey(Schema.Int),
    fps: Schema.optionalKey(Schema.Int),
    bitrateKbps: Schema.optionalKey(Schema.Int),
  }),
  Schema.TaggedStruct("startRemoteDesktop", {}),
  Schema.TaggedStruct("stopRemoteDesktop", {}),
  Schema.TaggedStruct("installSunshine", {}),
  Schema.TaggedStruct("refreshRemoteDesktop", {}),
  Schema.TaggedStruct("pairRemoteDesktop", {
    pin: Schema.NonEmptyString,
    clientName: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("createRemoteSession", {
    serverId: Schema.optionalKey(Schema.NonEmptyString),
    publicHttpBaseUrl: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("closeRemoteSession", {
    sessionId: Id,
  }),
  Schema.TaggedStruct("selectRemoteDisplay", {
    serverId: Schema.optionalKey(Schema.NonEmptyString),
    displayId: Id,
  }),
  Schema.TaggedStruct("checkRemoteDesktopSetup", {}),
  Schema.TaggedStruct("recheckRemoteDesktopScreenRecording", {}),
  Schema.TaggedStruct("openRemoteDesktopSetup", {
    target: OpenBotRemoteDesktopSetupTarget,
  }),
  Schema.TaggedStruct("testRemoteDesktop", {
    sessionId: Id,
    action: Schema.Literals(["start", "status", "stop"]),
  }),
  // Background Processes
  Schema.TaggedStruct("startProcess", {
    name: Schema.NonEmptyString,
    command: Schema.NonEmptyString,
    args: Schema.optionalKey(Schema.Array(Schema.String)),
    cwd: Schema.optionalKey(Schema.NullOr(Schema.String)),
    botId: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  Schema.TaggedStruct("stopProcess", {
    id: Id,
  }),
  Schema.TaggedStruct("readProcessLogs", {
    id: Id,
    tail: Schema.optionalKey(Schema.Int),
  }),
  Schema.TaggedStruct("removeProcess", {
    id: Id,
  }),
  Schema.TaggedStruct("listOrphanedProcesses", {}),
  Schema.TaggedStruct("stopOrphanedProcess", {
    id: Id,
  }),
  // Organizations
  Schema.TaggedStruct("listOrgs", {
    authToken: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("createOrg", {
    name: Schema.NonEmptyString,
    slug: Schema.optionalKey(Schema.String),
    edition: Schema.optionalKey(OpenBotOrgEdition),
    seatLimit: Schema.optionalKey(Schema.Int),
    ownerEmail: Schema.optionalKey(Schema.String),
    ownerName: Schema.optionalKey(Schema.String),
    quotas: Schema.optionalKey(OpenBotOrgQuotas),
    authToken: Schema.optionalKey(Schema.String),
  }),
  Schema.TaggedStruct("updateOrg", {
    id: Id,
    name: Schema.optionalKey(Schema.NonEmptyString),
    edition: Schema.optionalKey(OpenBotOrgEdition),
    seatLimit: Schema.optionalKey(Schema.Int),
    quotas: Schema.optionalKey(OpenBotOrgQuotas),
    authToken: Schema.optionalKey(Schema.String),
    actorRole: Schema.optionalKey(OpenBotOrgRole),
    actorMemberId: Schema.optionalKey(Id),
  }),
  Schema.TaggedStruct("addOrgMember", {
    orgId: Id,
    email: Schema.NonEmptyString,
    displayName: Schema.optionalKey(Schema.String),
    role: Schema.optionalKey(OpenBotOrgRole),
    authToken: Schema.optionalKey(Schema.String),
    actorRole: Schema.optionalKey(OpenBotOrgRole),
    actorMemberId: Schema.optionalKey(Id),
  }),
  Schema.TaggedStruct("updateOrgMemberRole", {
    orgId: Id,
    memberId: Id,
    role: OpenBotOrgRole,
    authToken: Schema.optionalKey(Schema.String),
    actorRole: Schema.optionalKey(OpenBotOrgRole),
    actorMemberId: Schema.optionalKey(Id),
  }),
  Schema.TaggedStruct("updateOrgMemberDisabled", {
    orgId: Id,
    memberId: Id,
    disabled: Schema.Boolean,
    authToken: Schema.optionalKey(Schema.String),
    actorRole: Schema.optionalKey(OpenBotOrgRole),
    actorMemberId: Schema.optionalKey(Id),
  }),
  Schema.TaggedStruct("removeOrgMember", {
    orgId: Id,
    memberId: Id,
    authToken: Schema.optionalKey(Schema.String),
    actorRole: Schema.optionalKey(OpenBotOrgRole),
    actorMemberId: Schema.optionalKey(Id),
  }),
]);
export type OpenBotExtensionsAction = typeof OpenBotExtensionsAction.Type;

export const OpenBotExtensionsResult = Schema.Union([
  Schema.TaggedStruct("snapshot", {
    snapshot: OpenBotExtensionsSnapshot,
  }),
  Schema.TaggedStruct("catalog", {
    plugins: Schema.Array(OpenBotCatalogPlugin),
    relayConnected: Schema.Boolean,
  }),
  Schema.TaggedStruct("sitePublished", {
    site: OpenBotHostedSiteSummary,
    snapshot: OpenBotExtensionsSnapshot,
  }),
  Schema.TaggedStruct("nearSigned", {
    request: OpenBotNearSignRequest,
    signature: Schema.NullOr(Schema.String),
    txHash: Schema.optionalKey(Schema.NullOr(Schema.String)),
    snapshot: OpenBotExtensionsSnapshot,
  }),
  Schema.TaggedStruct("nearQuote", {
    originAsset: Schema.String,
    destinationAsset: Schema.String,
    amountIn: Schema.String,
    amountOut: Schema.NullOr(Schema.String),
    amountOutUsd: Schema.NullOr(Schema.String),
    depositAddress: Schema.NullOr(Schema.String),
    deadline: Schema.NullOr(Schema.String),
    dryRun: Schema.Boolean,
    txHash: Schema.NullOr(Schema.String),
    snapshot: OpenBotExtensionsSnapshot,
  }),
  Schema.TaggedStruct("nearDeposit", {
    address: Schema.String,
    memo: Schema.NullOr(Schema.String),
    minAmount: Schema.NullOr(Schema.String),
    expiresAt: Schema.NullOr(Schema.String),
    snapshot: OpenBotExtensionsSnapshot,
  }),
  Schema.TaggedStruct("processLogs", {
    id: Id,
    status: OpenBotBackgroundProcessStatus,
    logs: Schema.Array(Schema.String),
  }),
  Schema.TaggedStruct("orphanedProcesses", {
    supported: Schema.Boolean,
    processes: Schema.Array(OpenBotOrphanedBackgroundProcess),
  }),
  Schema.TaggedStruct("remoteDesktopSetup", {
    status: OpenBotRemoteDesktopSetupStatus,
    snapshot: OpenBotExtensionsSnapshot,
  }),
  Schema.TaggedStruct("remoteDesktopTest", {
    status: OpenBotRemoteDesktopTestStatus,
    snapshot: OpenBotExtensionsSnapshot,
  }),
  Schema.TaggedStruct("remoteSessionCreated", {
    session: OpenBotRemoteDesktopSession,
    snapshot: OpenBotExtensionsSnapshot,
  }),
  Schema.TaggedStruct("orgs", {
    orgs: Schema.Array(OpenBotOrganizationSummary),
    relayConnected: Schema.Boolean,
  }),
  Schema.TaggedStruct("ok", {
    ok: Schema.Boolean,
    message: Schema.optionalKey(Schema.String),
    snapshot: Schema.optionalKey(OpenBotExtensionsSnapshot),
  }),
]);
export type OpenBotExtensionsResult = typeof OpenBotExtensionsResult.Type;

import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotMessagingAttachment,
  OpenBotMessagingConnection,
  OpenBotMessagingLiveStatus,
  OpenBotMessagingPlatform,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  CopyIcon,
  GitBranchIcon,
  MessageCircleIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  SendIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

const PLATFORMS = [
  { value: "telegram", label: msg("Telegram") },
  { value: "discord", label: msg("Discord") },
  { value: "slack", label: msg("Slack") },
  { value: "whatsapp", label: msg("WhatsApp") },
] as const;

const LIVE_STATUS_LABELS = {
  idle: msg("idle"),
  connecting: msg("connecting"),
  connected: msg("connected"),
  reconnecting: msg("reconnecting"),
  disconnected: msg("disconnected"),
  error: msg("error"),
} as const satisfies Record<OpenBotMessagingLiveStatus, string>;

interface PickedAttachment {
  readonly id: string;
  readonly attachment: OpenBotMessagingAttachment;
}

let nextAttachmentSeq = 0;

async function fileToAttachment(file: File): Promise<PickedAttachment> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  nextAttachmentSeq += 1;
  return {
    id: `${file.name}-${file.size}-${file.lastModified}-${nextAttachmentSeq}`,
    attachment: {
      name: file.name || "attachment",
      mimeType: file.type || "application/octet-stream",
      dataBase64: btoa(binary),
      sizeBytes: file.size,
    },
  };
}

export default function BotIntegrations({
  environments,
  close,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            <T>Connectors & External Channels</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Connect GitHub for workflow triggers and actions, or link Telegram, Discord, Slack,
              and WhatsApp bots.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => (
              <BotIntegrationsPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
                label={environments.length > 1 ? environment.label : null}
              />
            ))}
          </div>
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

export function BotIntegrationsPanel({
  environmentId,
  label = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const githubResult = useAtomValue(serverEnvironment.openbotGitHub({ environmentId, input: {} }));
  const messagingResult = useAtomValue(
    serverEnvironment.openbotMessaging({ environmentId, input: {} }),
  );
  const channelsResult = useAtomValue(
    serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManageGitHub = useAtomValue(
    serverEnvironment.openbotGitHubAction.permissionAtom(environmentId),
  );
  const canManageMessaging = useAtomValue(
    serverEnvironment.openbotMessagingAction.permissionAtom(environmentId),
  );
  const runGitHub = useAtomCommand(serverEnvironment.openbotGitHubAction);
  const runMessaging = useAtomCommand(serverEnvironment.openbotMessagingAction);

  const [tab, setTab] = useState<"github" | "messaging">("github");
  const [ghToken, setGhToken] = useState("");
  const [ghWebhookSecret, setGhWebhookSecret] = useState("");
  const [busy, setBusy] = useState(false);

  const [adding, setAdding] = useState(false);
  const [platform, setPlatform] = useState<OpenBotMessagingPlatform>("telegram");
  const [connName, setConnName] = useState("");
  const [connToken, setConnToken] = useState("");
  const [connAppToken, setConnAppToken] = useState("");
  const [connGatewayEnabled, setConnGatewayEnabled] = useState(true);
  const [connSecret, setConnSecret] = useState("");
  const [connPhoneId, setConnPhoneId] = useState("");
  const [connVerifyToken, setConnVerifyToken] = useState("");
  const [connDefaultChat, setConnDefaultChat] = useState("");
  const [connChannelId, setConnChannelId] = useState("");
  const [connBotId, setConnBotId] = useState("");

  const [editing, setEditing] = useState<OpenBotMessagingConnection | null>(null);
  const [editName, setEditName] = useState("");
  const [editToken, setEditToken] = useState("");
  const [editAppToken, setEditAppToken] = useState("");
  const [editClearAppToken, setEditClearAppToken] = useState(false);
  const [editGatewayEnabled, setEditGatewayEnabled] = useState(true);
  const [editDefaultChat, setEditDefaultChat] = useState("");
  const [editChannelId, setEditChannelId] = useState("");
  const [editBotId, setEditBotId] = useState("");

  const [testTarget, setTestTarget] = useState<OpenBotMessagingConnection | null>(null);
  const [testPlaceId, setTestPlaceId] = useState("");
  const [testText, setTestText] = useState("");
  const [testAttachments, setTestAttachments] = useState<PickedAttachment[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const channels = (AsyncResult.getOrElse(channelsResult, () => null)?.channels ?? []).filter(
    (ch) => !ch.archived,
  );

  const copyPath = (path: string) => {
    void navigator.clipboard.writeText(`${window.location.origin}${path}`);
    toastManager.add({ type: "success", title: gt`Webhook URL copied` });
  };

  const handleConnectGitHub = () => {
    if (!ghToken.trim()) return;
    setBusy(true);
    void runGitHub({
      environmentId,
      input: {
        _tag: "connect",
        token: ghToken.trim(),
        ...(ghWebhookSecret.trim() ? { webhookSecret: ghWebhookSecret.trim() } : {}),
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setGhToken("");
          setGhWebhookSecret("");
          toastManager.add({ type: "success", title: gt`GitHub connected` });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleConnectMessaging = () => {
    if (!connName.trim() || !connToken.trim()) return;
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "connect",
        platform,
        name: connName.trim(),
        token: connToken.trim(),
        ...(platform === "slack" && connAppToken.trim() ? { appToken: connAppToken.trim() } : {}),
        ...(platform === "discord" ? { gatewayEnabled: connGatewayEnabled } : {}),
        ...(connSecret.trim() ? { signingSecret: connSecret.trim() } : {}),
        ...(connPhoneId.trim() ? { phoneNumberId: connPhoneId.trim() } : {}),
        ...(connVerifyToken.trim() ? { verifyToken: connVerifyToken.trim() } : {}),
        ...(connDefaultChat.trim() ? { defaultChatId: connDefaultChat.trim() } : {}),
        ...(connChannelId ? { channelId: connChannelId } : {}),
        ...(connBotId ? { botId: connBotId } : {}),
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setAdding(false);
          setConnName("");
          setConnToken("");
          setConnAppToken("");
          setConnGatewayEnabled(true);
          setConnSecret("");
          setConnPhoneId("");
          setConnVerifyToken("");
          setConnDefaultChat("");
          toastManager.add({ type: "success", title: gt`Channel connected` });
        }
      })
      .finally(() => setBusy(false));
  };

  const openEditDialog = (conn: OpenBotMessagingConnection) => {
    setEditing(conn);
    setEditName(conn.name);
    setEditToken("");
    setEditAppToken("");
    setEditClearAppToken(false);
    setEditGatewayEnabled(conn.gatewayEnabled !== false);
    setEditDefaultChat(conn.defaultChatId ?? "");
    setEditChannelId(conn.channelId ?? "");
    setEditBotId(conn.botId ?? "");
  };

  const handleSaveEdit = () => {
    if (!editing || !editName.trim()) return;
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "update",
        id: editing.id,
        name: editName.trim(),
        ...(editToken.trim() ? { token: editToken.trim() } : {}),
        ...(editing.platform === "discord" ? { gatewayEnabled: editGatewayEnabled } : {}),
        ...(editing.platform === "slack"
          ? editClearAppToken
            ? { appToken: null }
            : editAppToken.trim()
              ? { appToken: editAppToken.trim() }
              : {}
          : {}),
        defaultChatId: editDefaultChat.trim() || null,
        channelId: editChannelId || null,
        botId: editBotId || null,
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setEditing(null);
          toastManager.add({ type: "success", title: gt`Channel updated` });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleDisconnectMessaging = (conn: OpenBotMessagingConnection) => {
    void Promise.resolve(
      requestConfirmDialog(gt`Disconnect "${{ name: conn.name }}"?`, {
        variant: "destructive",
      }),
    ).then((confirmed) => {
      if (!confirmed) return;
      void runMessaging({ environmentId, input: { _tag: "disconnect", id: conn.id } });
    });
  };

  const handlePickFiles = (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files).slice(0, 10 - testAttachments.length);
    void Promise.all(list.map(fileToAttachment)).then((encoded) => {
      setTestAttachments((prev) => [...prev, ...encoded].slice(0, 10));
    });
  };

  const handleTestSend = () => {
    if (!testTarget || (!testText.trim() && testAttachments.length === 0)) return;
    const placeId = testPlaceId.trim() || testTarget.defaultChatId || "";
    if (!placeId) return;
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "send",
        connectionId: testTarget.id,
        placeId,
        text: testText.trim(),
        ...(testAttachments.length > 0
          ? { attachments: testAttachments.map((entry) => entry.attachment) }
          : {}),
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setTestTarget(null);
          setTestText("");
          setTestAttachments([]);
          toastManager.add({ type: "success", title: gt`Message sent` });
        }
      })
      .finally(() => setBusy(false));
  };

  return (
    <div className="space-y-4">
      {label ? <h3 className="text-sm font-semibold">{label}</h3> : null}

      <div className="flex items-center gap-1">
        <Button
          size="xs"
          variant={tab === "github" ? "secondary" : "ghost"}
          onClick={() => setTab("github")}
        >
          <GitBranchIcon className="size-3" aria-hidden />
          <T>GitHub</T>
        </Button>
        <Button
          size="xs"
          variant={tab === "messaging" ? "secondary" : "ghost"}
          onClick={() => setTab("messaging")}
        >
          <MessageCircleIcon className="size-3" aria-hidden />
          <T>External messaging</T>
        </Button>
      </div>

      {tab === "github" ? (
        AsyncResult.isFailure(githubResult) ? (
          <p role="alert" className="text-sm text-destructive">
            {formatEnvironmentQueryError(githubResult.cause, messages)}
          </p>
        ) : !AsyncResult.isSuccess(githubResult) ? (
          <p className="text-sm text-muted-foreground">
            <T>Loading GitHub status…</T>
          </p>
        ) : (
          <div className="space-y-3 rounded-lg border p-3">
            {githubResult.value.connected ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-medium">
                      <span>@{githubResult.value.login}</span>
                      <Badge variant="secondary">
                        <T>Connected</T>
                      </Badge>
                    </div>
                    <p className="text-xs text-muted-foreground">
                      <T>
                        <Var>{githubResult.value.repositories.length}</Var> accessible repositories
                      </T>
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={!canManageGitHub || busy}
                      onClick={() => void runGitHub({ environmentId, input: { _tag: "refresh" } })}
                    >
                      <RefreshCwIcon className="size-3" aria-hidden />
                      <T>Refresh</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!canManageGitHub || busy}
                      onClick={() =>
                        void runGitHub({ environmentId, input: { _tag: "disconnect" } })
                      }
                    >
                      <T>Disconnect</T>
                    </Button>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted/50 px-2.5 py-2 text-xs">
                  <span className="font-mono break-all">{githubResult.value.webhookPath}</span>
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={() => copyPath(githubResult.value.webhookPath)}
                  >
                    <CopyIcon className="size-3" aria-hidden />
                    <T>Copy URL</T>
                  </Button>
                </div>
                <div className="flex gap-2">
                  <Input
                    type="password"
                    value={ghWebhookSecret}
                    onChange={(event) => setGhWebhookSecret(event.target.value)}
                    placeholder={
                      githubResult.value.webhookSecretSet
                        ? gt`Update GitHub webhook secret`
                        : gt`Set GitHub webhook secret (X-Hub-Signature-256)`
                    }
                  />
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={!canManageGitHub || busy}
                    onClick={() =>
                      void runGitHub({
                        environmentId,
                        input: { _tag: "setWebhookSecret", secret: ghWebhookSecret },
                      }).then((res) => {
                        if (res._tag === "Success") {
                          setGhWebhookSecret("");
                          toastManager.add({ type: "success", title: gt`Webhook secret updated` });
                        }
                      })
                    }
                  >
                    <T>Save secret</T>
                  </Button>
                </div>
              </>
            ) : (
              <div className="space-y-2.5">
                <p className="text-sm font-medium">
                  <T>Connect GitHub</T>
                </p>
                <p className="text-xs text-muted-foreground">
                  <T>
                    Provide a GitHub personal access token to power GitHub workflow triggers, PR
                    comments, reviews, labels, and issues.
                  </T>
                </p>
                <Input
                  type="password"
                  value={ghToken}
                  onChange={(event) => setGhToken(event.target.value)}
                  placeholder={gt`GitHub token (ghp_… or github_pat_…)`}
                />
                <Input
                  type="password"
                  value={ghWebhookSecret}
                  onChange={(event) => setGhWebhookSecret(event.target.value)}
                  placeholder={gt`Webhook signing secret (optional)`}
                />
                <Button
                  size="sm"
                  disabled={!canManageGitHub || busy || !ghToken.trim()}
                  onClick={handleConnectGitHub}
                >
                  <T>Connect GitHub</T>
                </Button>
              </div>
            )}
          </div>
        )
      ) : null}

      {tab === "messaging" ? (
        AsyncResult.isFailure(messagingResult) ? (
          <p role="alert" className="text-sm text-destructive">
            {formatEnvironmentQueryError(messagingResult.cause, messages)}
          </p>
        ) : !AsyncResult.isSuccess(messagingResult) ? (
          <p className="text-sm text-muted-foreground">
            <T>Loading messaging connections…</T>
          </p>
        ) : (
          <div className="space-y-3">
            <div className="flex justify-end">
              <Button size="xs" disabled={!canManageMessaging} onClick={() => setAdding(true)}>
                <PlusIcon className="size-3" aria-hidden />
                <T>Connect channel</T>
              </Button>
            </div>
            {messagingResult.value.connections.length === 0 ? (
              <div className="rounded-lg border p-6 text-center text-sm text-muted-foreground">
                <T>No external messaging bots connected yet.</T>
              </div>
            ) : (
              <div className="divide-y rounded-lg border">
                {messagingResult.value.connections.map((conn) => (
                  <div key={conn.id} className="space-y-2 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5 text-sm font-medium">
                          <span>{conn.name}</span>
                          <Badge variant="outline">{conn.platform}</Badge>
                          <Badge variant={conn.enabled ? "secondary" : "outline"}>
                            {conn.state}
                          </Badge>
                          {conn.platform === "discord" && conn.gatewayStatus ? (
                            <Badge
                              variant={conn.gatewayStatus === "connected" ? "secondary" : "outline"}
                            >
                              <T>
                                Gateway:{" "}
                                <Var>{messages(LIVE_STATUS_LABELS[conn.gatewayStatus])}</Var>
                              </T>
                            </Badge>
                          ) : null}
                          {conn.platform === "slack" &&
                          conn.socketModeEnabled &&
                          conn.socketModeStatus ? (
                            <Badge
                              variant={
                                conn.socketModeStatus === "connected" ? "secondary" : "outline"
                              }
                            >
                              <T>
                                Socket Mode:{" "}
                                <Var>{messages(LIVE_STATUS_LABELS[conn.socketModeStatus])}</Var>
                              </T>
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {[conn.accountLabel, conn.defaultChatId].filter(Boolean).join(" · ")}
                        </p>
                      </div>
                      <div className="flex items-center gap-1.5">
                        {conn.platform === "discord" ? (
                          <div className="flex items-center gap-1.5 pr-1 text-xs text-muted-foreground">
                            <span>
                              <T>Gateway</T>
                            </span>
                            <Switch
                              checked={conn.gatewayEnabled !== false}
                              disabled={!canManageMessaging}
                              onCheckedChange={(gatewayEnabled) =>
                                void runMessaging({
                                  environmentId,
                                  input: { _tag: "update", id: conn.id, gatewayEnabled },
                                })
                              }
                            />
                          </div>
                        ) : null}
                        <Switch
                          checked={conn.enabled}
                          disabled={!canManageMessaging}
                          onCheckedChange={(enabled) =>
                            void runMessaging({
                              environmentId,
                              input: { _tag: "update", id: conn.id, enabled },
                            })
                          }
                        />
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={!canManageMessaging}
                          aria-label={gt`Edit channel`}
                          onClick={() => openEditDialog(conn)}
                        >
                          <PencilIcon className="size-3.5" aria-hidden />
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={!canManageMessaging}
                          aria-label={gt`Send test message`}
                          onClick={() => {
                            setTestTarget(conn);
                            setTestPlaceId(conn.defaultChatId ?? "");
                            setTestAttachments([]);
                          }}
                        >
                          <SendIcon className="size-3.5" aria-hidden />
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          disabled={!canManageMessaging}
                          aria-label={gt`Disconnect channel`}
                          onClick={() => handleDisconnectMessaging(conn)}
                        >
                          <Trash2Icon className="size-3.5" aria-hidden />
                        </Button>
                      </div>
                    </div>
                    {conn.webhookPath ? (
                      <div className="flex items-center justify-between gap-2 rounded bg-muted/50 px-2 py-1 text-xs">
                        <span className="font-mono break-all">{conn.webhookPath}</span>
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => copyPath(conn.webhookPath!)}
                        >
                          <CopyIcon className="size-3" aria-hidden />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        )
      ) : null}

      {adding ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setAdding(false);
          }}
        >
          <DialogPopup className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                <T>Connect external messaging</T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-2.5">
                <div className="flex flex-wrap gap-1">
                  {PLATFORMS.map((entry) => (
                    <Button
                      key={entry.value}
                      size="xs"
                      variant={platform === entry.value ? "secondary" : "outline"}
                      onClick={() => setPlatform(entry.value)}
                    >
                      {messages(entry.label)}
                    </Button>
                  ))}
                </div>
                <Input
                  value={connName}
                  onChange={(event) => setConnName(event.target.value)}
                  placeholder={gt`Connection name`}
                />
                <Input
                  type="password"
                  value={connToken}
                  onChange={(event) => setConnToken(event.target.value)}
                  placeholder={
                    platform === "whatsapp" ? gt`WhatsApp Cloud API access token` : gt`Bot token`
                  }
                />
                {platform === "discord" ? (
                  <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                    <div>
                      <p className="text-sm font-medium">
                        <T>Discord Gateway (WebSocket)</T>
                      </p>
                      <p className="text-xs text-muted-foreground">
                        <T>Listen for inbound messages and mentions in real time.</T>
                      </p>
                    </div>
                    <Switch checked={connGatewayEnabled} onCheckedChange={setConnGatewayEnabled} />
                  </div>
                ) : null}
                {platform === "slack" ? (
                  <Input
                    type="password"
                    value={connAppToken}
                    onChange={(event) => setConnAppToken(event.target.value)}
                    placeholder={gt`Socket Mode App-Level Token (xapp-…, optional)`}
                  />
                ) : null}
                {platform === "whatsapp" ? (
                  <>
                    <Input
                      value={connPhoneId}
                      onChange={(event) => setConnPhoneId(event.target.value)}
                      placeholder={gt`WhatsApp Phone Number ID`}
                    />
                    <Input
                      value={connVerifyToken}
                      onChange={(event) => setConnVerifyToken(event.target.value)}
                      placeholder={gt`Webhook verify token`}
                    />
                  </>
                ) : null}
                {platform !== "discord" ? (
                  <Input
                    type="password"
                    value={connSecret}
                    onChange={(event) => setConnSecret(event.target.value)}
                    placeholder={gt`Webhook signing secret (optional)`}
                  />
                ) : null}
                <Input
                  value={connDefaultChat}
                  onChange={(event) => setConnDefaultChat(event.target.value)}
                  placeholder={gt`Default chat / channel ID (optional)`}
                />
                {channels.length > 0 ? (
                  <select
                    className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                    value={connChannelId}
                    onChange={(event) => setConnChannelId(event.target.value)}
                  >
                    <option value="">{gt`Route inbound messages to OpenBot channel (optional)`}</option>
                    {channels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        #{ch.name}
                      </option>
                    ))}
                  </select>
                ) : null}
                {bots.length > 0 ? (
                  <select
                    className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                    value={connBotId}
                    onChange={(event) => setConnBotId(event.target.value)}
                  >
                    <option value="">{gt`Default recipient bot (optional)`}</option>
                    {bots.map((bot) => (
                      <option key={bot.id} value={bot.id}>
                        {bot.name}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setAdding(false)}>
                <T>Cancel</T>
              </Button>
              <Button
                disabled={busy || !connName.trim() || !connToken.trim()}
                onClick={handleConnectMessaging}
              >
                <T>Connect</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {editing ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setEditing(null);
          }}
        >
          <DialogPopup className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                <T>
                  Edit <Var>{editing.name}</Var>
                </T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-2.5">
                <Input
                  value={editName}
                  onChange={(event) => setEditName(event.target.value)}
                  placeholder={gt`Connection name`}
                />
                <Input
                  type="password"
                  value={editToken}
                  onChange={(event) => setEditToken(event.target.value)}
                  placeholder={gt`Rotate bot / access token (leave blank to keep current)`}
                />
                {editing.platform === "discord" ? (
                  <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                    <span className="text-sm">
                      <T>Discord Gateway (WebSocket)</T>
                    </span>
                    <Switch checked={editGatewayEnabled} onCheckedChange={setEditGatewayEnabled} />
                  </div>
                ) : null}
                {editing.platform === "slack" ? (
                  <div className="space-y-2">
                    <Input
                      type="password"
                      value={editAppToken}
                      onChange={(event) => {
                        setEditAppToken(event.target.value);
                        if (event.target.value) setEditClearAppToken(false);
                      }}
                      placeholder={
                        editing.socketModeEnabled
                          ? gt`Update Socket Mode App-Level Token (xapp-…)`
                          : gt`Set Socket Mode App-Level Token (xapp-…, optional)`
                      }
                    />
                    {editing.socketModeEnabled ? (
                      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                        <span>
                          <T>Disable Socket Mode (clear App-Level Token)</T>
                        </span>
                        <Switch
                          checked={editClearAppToken}
                          onCheckedChange={setEditClearAppToken}
                        />
                      </div>
                    ) : null}
                  </div>
                ) : null}
                <Input
                  value={editDefaultChat}
                  onChange={(event) => setEditDefaultChat(event.target.value)}
                  placeholder={gt`Default chat / channel ID (optional)`}
                />
                {channels.length > 0 ? (
                  <select
                    className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                    value={editChannelId}
                    onChange={(event) => setEditChannelId(event.target.value)}
                  >
                    <option value="">{gt`Route inbound messages to OpenBot channel (optional)`}</option>
                    {channels.map((ch) => (
                      <option key={ch.id} value={ch.id}>
                        #{ch.name}
                      </option>
                    ))}
                  </select>
                ) : null}
                {bots.length > 0 ? (
                  <select
                    className="h-9 w-full rounded-md border bg-background px-2 text-sm"
                    value={editBotId}
                    onChange={(event) => setEditBotId(event.target.value)}
                  >
                    <option value="">{gt`Default recipient bot (optional)`}</option>
                    {bots.map((bot) => (
                      <option key={bot.id} value={bot.id}>
                        {bot.name}
                      </option>
                    ))}
                  </select>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setEditing(null)}>
                <T>Cancel</T>
              </Button>
              <Button disabled={busy || !editName.trim()} onClick={handleSaveEdit}>
                <T>Save</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {testTarget ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) {
              setTestTarget(null);
              setTestAttachments([]);
            }
          }}
        >
          <DialogPopup className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                <T>
                  Send test message via <Var>{testTarget.name}</Var>
                </T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-2.5">
                <Input
                  value={testPlaceId}
                  onChange={(event) => setTestPlaceId(event.target.value)}
                  placeholder={gt`Chat / channel / recipient ID`}
                />
                <Input
                  value={testText}
                  onChange={(event) => setTestText(event.target.value)}
                  placeholder={gt`Message text`}
                />
                <div className="space-y-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(event) => {
                      handlePickFiles(event.target.files);
                      event.target.value = "";
                    }}
                  />
                  <Button size="xs" variant="outline" onClick={() => fileInputRef.current?.click()}>
                    <PaperclipIcon className="size-3" aria-hidden />
                    <T>Attach files</T>
                  </Button>
                  {testAttachments.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {testAttachments.map((entry) => (
                        <Badge key={entry.id} variant="secondary">
                          <span className="max-w-44 truncate">{entry.attachment.name}</span>
                          <button
                            type="button"
                            aria-label={gt`Remove attachment`}
                            className="ml-1 inline-flex items-center"
                            onClick={() =>
                              setTestAttachments((prev) =>
                                prev.filter((item) => item.id !== entry.id),
                              )
                            }
                          >
                            <XIcon className="size-3" aria-hidden />
                          </button>
                        </Badge>
                      ))}
                    </div>
                  ) : null}
                </div>
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button
                variant="ghost"
                onClick={() => {
                  setTestTarget(null);
                  setTestAttachments([]);
                }}
              >
                <T>Cancel</T>
              </Button>
              <Button
                disabled={busy || (!testText.trim() && testAttachments.length === 0)}
                onClick={handleTestSend}
              >
                <T>Send</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </div>
  );
}

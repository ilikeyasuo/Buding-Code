import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotDiscordRole,
  OpenBotMessagingAttachment,
  OpenBotMessagingConnection,
  OpenBotMessagingHistoryEntry,
  OpenBotMessagingLiveStatus,
  OpenBotMessagingPlatform,
  OpenBotWhatsAppGroup,
  OpenBotWhatsAppMode,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  CheckIcon,
  CopyIcon,
  ExternalLinkIcon,
  GitBranchIcon,
  HistoryIcon,
  MessageCircleIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
  QrCodeIcon,
  RefreshCwIcon,
  SendIcon,
  ShieldIcon,
  Trash2Icon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { useEnvironment, useEnvironmentHttpBaseUrl } from "../../state/environments";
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
import { QRCodeSvg } from "../ui/qr-code";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

const PLATFORMS = [
  { value: "telegram", label: msg("Telegram") },
  { value: "discord", label: msg("Discord") },
  { value: "slack", label: msg("Slack") },
  { value: "whatsapp", label: msg("WhatsApp") },
  { value: "whatsapp-agent", label: msg("WhatsApp Agent") },
] as const;

const LIVE_STATUS_LABELS = {
  idle: msg("idle"),
  connecting: msg("connecting"),
  connected: msg("connected"),
  reconnecting: msg("reconnecting"),
  disconnected: msg("disconnected"),
  error: msg("error"),
} as const satisfies Record<OpenBotMessagingLiveStatus, string>;

const NONE_SELECT_VALUE = "__none__";

function resolveWebhookUrl(baseUrl: string | null, path: string): string {
  if (/^https?:\/\//i.test(path)) return path;
  const normalizedBase = baseUrl?.trim() || window.location.origin;
  const parsed = URL.parse(path, normalizedBase);
  if (parsed) return parsed.href;
  const trimmedBase = normalizedBase.replace(/\/+$/, "");
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  return `${trimmedBase}${normalizedPath}`;
}

function needsConnectionReconnect(conn: OpenBotMessagingConnection): boolean {
  const hasRowError =
    conn.state === "error" || conn.state === "disconnected" || Boolean(conn.error);
  if (conn.platform === "slack") {
    if (!conn.socketModeEnabled) return false;
    return (
      hasRowError || conn.socketModeStatus === "disconnected" || conn.socketModeStatus === "error"
    );
  }
  if (conn.platform === "discord") {
    if (conn.gatewayEnabled === false) return false;
    return hasRowError || conn.gatewayStatus === "disconnected" || conn.gatewayStatus === "error";
  }
  if (conn.platform === "whatsapp-agent") {
    return (
      hasRowError ||
      conn.whatsappAgentStatus === "disconnected" ||
      conn.whatsappAgentStatus === "error"
    );
  }
  if (conn.platform === "telegram") {
    return hasRowError;
  }
  return false;
}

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
  const environmentHttpBaseUrl = useEnvironmentHttpBaseUrl(environmentId);
  const environment = useEnvironment(environmentId);
  const webhookBaseUrl = environmentHttpBaseUrl ?? environment?.displayUrl ?? null;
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
  const [ghClientId, setGhClientId] = useState("");
  const [ghRepoFilter, setGhRepoFilter] = useState("");
  const [busy, setBusy] = useState(false);

  const [adding, setAdding] = useState(false);
  const [platform, setPlatform] = useState<OpenBotMessagingPlatform>("telegram");
  const [connName, setConnName] = useState("");
  const [connToken, setConnToken] = useState("");
  const [connAppToken, setConnAppToken] = useState("");
  const [connGatewayEnabled, setConnGatewayEnabled] = useState(true);
  const [connDiscordGuildId, setConnDiscordGuildId] = useState("");
  const [connSecret, setConnSecret] = useState("");
  const [connPhoneId, setConnPhoneId] = useState("");
  const [connVerifyToken, setConnVerifyToken] = useState("");
  const [connWhatsAppMode, setConnWhatsAppMode] = useState<OpenBotWhatsAppMode>("personal");
  const [connWhatsAppOwnNumber, setConnWhatsAppOwnNumber] = useState(true);
  const [connEveryMessage, setConnEveryMessage] = useState(false);
  const [connReadOnly, setConnReadOnly] = useState(false);
  const [connStatusReactions, setConnStatusReactions] = useState(true);
  const [connWorkingMessage, setConnWorkingMessage] = useState(true);
  const [connDefaultChat, setConnDefaultChat] = useState("");
  const [connChannelId, setConnChannelId] = useState("");
  const [connBotId, setConnBotId] = useState("");

  const [editing, setEditing] = useState<OpenBotMessagingConnection | null>(null);
  const [editName, setEditName] = useState("");
  const [editToken, setEditToken] = useState("");
  const [editAppToken, setEditAppToken] = useState("");
  const [editClearAppToken, setEditClearAppToken] = useState(false);
  const [editGatewayEnabled, setEditGatewayEnabled] = useState(true);
  const [editDiscordGuildId, setEditDiscordGuildId] = useState("");
  const [editSecret, setEditSecret] = useState("");
  const [editPhoneId, setEditPhoneId] = useState("");
  const [editVerifyToken, setEditVerifyToken] = useState("");
  const [editWhatsAppMode, setEditWhatsAppMode] = useState<OpenBotWhatsAppMode>("cloud");
  const [editEveryMessage, setEditEveryMessage] = useState(false);
  const [editReadOnly, setEditReadOnly] = useState(false);
  const [editStatusReactions, setEditStatusReactions] = useState(true);
  const [editWorkingMessage, setEditWorkingMessage] = useState(true);
  const [editDefaultChat, setEditDefaultChat] = useState("");
  const [editChannelId, setEditChannelId] = useState("");
  const [editBotId, setEditBotId] = useState("");
  const [pairingPhones, setPairingPhones] = useState<Record<string, string>>({});
  const [newSenderKind, setNewSenderKind] = useState<Record<string, "contact" | "group">>({});
  const [newSenderId, setNewSenderId] = useState<Record<string, string>>({});
  const [newSenderName, setNewSenderName] = useState<Record<string, string>>({});
  const [loadedGroups, setLoadedGroups] = useState<Record<string, readonly OpenBotWhatsAppGroup[]>>(
    {},
  );
  const [loadedDiscordRoles, setLoadedDiscordRoles] = useState<
    Record<string, readonly OpenBotDiscordRole[]>
  >({});
  const [manualRoleId, setManualRoleId] = useState<Record<string, string>>({});
  const [manualRoleName, setManualRoleName] = useState<Record<string, string>>({});

  const [historyTarget, setHistoryTarget] = useState<OpenBotMessagingConnection | null>(null);
  const [historyChatId, setHistoryChatId] = useState("");
  const [historyEntries, setHistoryEntries] = useState<readonly OpenBotMessagingHistoryEntry[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyError, setHistoryError] = useState<string | null>(null);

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
    void navigator.clipboard.writeText(resolveWebhookUrl(webhookBaseUrl, path));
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

  const handleStartGitHubDeviceFlow = () => {
    setBusy(true);
    void runGitHub({
      environmentId,
      input: {
        _tag: "startDeviceFlow",
        ...(ghClientId.trim() ? { clientId: ghClientId.trim() } : {}),
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          toastManager.add({ type: "info", title: gt`GitHub device authorization started` });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleCancelGitHubDeviceFlow = () => {
    setBusy(true);
    void runGitHub({
      environmentId,
      input: { _tag: "cancelDeviceFlow" },
    }).finally(() => setBusy(false));
  };

  const handleToggleBotGitHubRepo = (
    agentId: string,
    currentRepos: readonly string[],
    repoFullName: string,
  ) => {
    const exists = currentRepos.includes(repoFullName);
    const nextRepos = exists
      ? currentRepos.filter((item) => item !== repoFullName)
      : [...currentRepos, repoFullName];
    setBusy(true);
    void runGitHub({
      environmentId,
      input: {
        _tag: "setAgentRepos",
        agentId,
        repositories: nextRepos,
      },
    }).finally(() => setBusy(false));
  };

  const isAddingPersonalWhatsApp = platform === "whatsapp" && connWhatsAppMode === "personal";

  const handleConnectMessaging = () => {
    if (!connName.trim() || (!isAddingPersonalWhatsApp && !connToken.trim())) return;
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "connect",
        platform,
        name: connName.trim(),
        ...(!isAddingPersonalWhatsApp ? { token: connToken.trim() } : {}),
        ...(platform === "slack" && connAppToken.trim() ? { appToken: connAppToken.trim() } : {}),
        ...(platform === "discord"
          ? {
              gatewayEnabled: connGatewayEnabled,
              ...(connDiscordGuildId.trim() ? { discordGuildId: connDiscordGuildId.trim() } : {}),
            }
          : {}),
        ...(platform === "whatsapp"
          ? {
              whatsappMode: connWhatsAppMode,
              whatsappOwnNumber: connWhatsAppOwnNumber,
              everyMessage: connEveryMessage,
              readOnly: connReadOnly,
              statusReactions: connStatusReactions,
              workingMessage: connWorkingMessage,
            }
          : {}),
        ...(!isAddingPersonalWhatsApp &&
        platform !== "whatsapp-agent" &&
        platform !== "discord" &&
        connSecret.trim()
          ? { signingSecret: connSecret.trim() }
          : {}),
        ...(platform === "whatsapp" && connWhatsAppMode === "cloud" && connPhoneId.trim()
          ? { phoneNumberId: connPhoneId.trim() }
          : {}),
        ...(platform === "whatsapp" && connWhatsAppMode === "cloud" && connVerifyToken.trim()
          ? { verifyToken: connVerifyToken.trim() }
          : {}),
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
          setConnDiscordGuildId("");
          setConnSecret("");
          setConnPhoneId("");
          setConnVerifyToken("");
          setConnWhatsAppMode("personal");
          setConnWhatsAppOwnNumber(true);
          setConnEveryMessage(false);
          setConnReadOnly(false);
          setConnStatusReactions(true);
          setConnWorkingMessage(true);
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
    setEditDiscordGuildId(conn.discordGuildId ?? "");
    setEditSecret("");
    setEditPhoneId("");
    setEditVerifyToken("");
    setEditWhatsAppMode(conn.whatsappMode ?? "cloud");
    setEditEveryMessage(conn.everyMessage ?? false);
    setEditReadOnly(conn.readOnly ?? false);
    setEditStatusReactions(conn.statusReactions !== false);
    setEditWorkingMessage(conn.workingMessage !== false);
    setEditDefaultChat(conn.defaultChatId ?? "");
    setEditChannelId(conn.channelId ?? "");
    setEditBotId(conn.botId ?? "");
  };

  const handleSaveEdit = () => {
    if (!editing || !editName.trim()) return;
    const isEditingPersonalWhatsApp =
      editing.platform === "whatsapp" && editWhatsAppMode === "personal";
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "update",
        id: editing.id,
        name: editName.trim(),
        ...(editToken.trim() ? { token: editToken.trim() } : {}),
        ...(editing.platform === "discord"
          ? {
              gatewayEnabled: editGatewayEnabled,
              discordGuildId: editDiscordGuildId.trim() || null,
            }
          : {}),
        ...(editing.platform === "slack"
          ? editClearAppToken
            ? { appToken: null }
            : editAppToken.trim()
              ? { appToken: editAppToken.trim() }
              : {}
          : {}),
        ...(editing.platform === "whatsapp"
          ? {
              whatsappMode: editWhatsAppMode,
              everyMessage: editEveryMessage,
              readOnly: editReadOnly,
              statusReactions: editStatusReactions,
              workingMessage: editWorkingMessage,
            }
          : {}),
        ...(editing.platform !== "discord" &&
        editing.platform !== "whatsapp-agent" &&
        !isEditingPersonalWhatsApp &&
        editSecret.trim()
          ? { signingSecret: editSecret.trim() }
          : {}),
        ...(editing.platform === "whatsapp" && editWhatsAppMode === "cloud" && editPhoneId.trim()
          ? { phoneNumberId: editPhoneId.trim() }
          : {}),
        ...(editing.platform === "whatsapp" &&
        editWhatsAppMode === "cloud" &&
        editVerifyToken.trim()
          ? { verifyToken: editVerifyToken.trim() }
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

  const handleReconnect = async (conn: OpenBotMessagingConnection) => {
    setBusy(true);
    if (conn.enabled) {
      const disabled = await runMessaging({
        environmentId,
        input: { _tag: "update", id: conn.id, enabled: false },
      });
      if (disabled._tag !== "Success") {
        setBusy(false);
        return;
      }
    }
    const res = await runMessaging({
      environmentId,
      input: { _tag: "update", id: conn.id, enabled: true },
    });
    setBusy(false);
    if (res._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Reconnecting ${{ name: conn.name }}` });
    }
  };

  const loadWhatsAppHistory = async (conn: OpenBotMessagingConnection, chatId: string) => {
    setHistoryLoading(true);
    setHistoryError(null);
    const trimmedChat = chatId.trim();
    const res = await runMessaging({
      environmentId,
      input: {
        _tag: "whatsappListHistory",
        connectionId: conn.id,
        ...(trimmedChat ? { chatId: trimmedChat } : {}),
        limit: 50,
      },
    });
    setHistoryLoading(false);
    if (res._tag === "Success" && res.value._tag === "whatsappHistory") {
      setHistoryEntries(res.value.messages);
    } else if (res._tag !== "Success") {
      setHistoryError(gt`Could not load WhatsApp message history.`);
    }
  };

  const openWhatsAppHistory = (conn: OpenBotMessagingConnection) => {
    setHistoryTarget(conn);
    setHistoryChatId("");
    setHistoryEntries([]);
    setHistoryError(null);
    void loadWhatsAppHistory(conn, "");
  };

  const handleStartWhatsAppPairing = (conn: OpenBotMessagingConnection) => {
    const phone = pairingPhones[conn.id]?.trim() ?? "";
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "whatsappStartPairing",
        connectionId: conn.id,
        ...(phone ? { phoneNumber: phone } : {}),
      },
    }).finally(() => setBusy(false));
  };

  const handleStopWhatsAppPairing = (conn: OpenBotMessagingConnection) => {
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "whatsappStopPairing",
        connectionId: conn.id,
      },
    }).finally(() => setBusy(false));
  };

  const handleAnswerWhatsAppRequest = (
    conn: OpenBotMessagingConnection,
    code: string,
    approve: boolean,
  ) => {
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "whatsappAnswerRequest",
        connectionId: conn.id,
        code,
        approve,
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          toastManager.add({
            type: "success",
            title: approve ? gt`Pairing request approved` : gt`Pairing request denied`,
          });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleAddWhatsAppSender = (conn: OpenBotMessagingConnection) => {
    const kind = newSenderKind[conn.id] ?? "contact";
    const id = newSenderId[conn.id]?.trim() ?? "";
    if (!id) return;
    const name = newSenderName[conn.id]?.trim() || id;
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "whatsappAddSender",
        connectionId: conn.id,
        sender: { id, kind, name, readOnly: false },
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setNewSenderId((prev) => ({ ...prev, [conn.id]: "" }));
          setNewSenderName((prev) => ({ ...prev, [conn.id]: "" }));
          toastManager.add({ type: "success", title: gt`Allowed sender added` });
        }
      })
      .finally(() => setBusy(false));
  };

  const handleLoadWhatsAppGroups = (conn: OpenBotMessagingConnection) => {
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "whatsappListGroups",
        connectionId: conn.id,
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          const result = res.value;
          if (result._tag === "whatsappGroups") {
            setLoadedGroups((prev) => ({ ...prev, [conn.id]: result.groups }));
          }
        }
      })
      .finally(() => setBusy(false));
  };

  const handleLoadDiscordRoles = (conn: OpenBotMessagingConnection) => {
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "discordListRoles",
        connectionId: conn.id,
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          const result = res.value;
          if (result._tag === "discordRoles") {
            setLoadedDiscordRoles((prev) => ({ ...prev, [conn.id]: result.roles }));
          }
        }
      })
      .finally(() => setBusy(false));
  };

  const handleToggleDiscordRole = (conn: OpenBotMessagingConnection, role: OpenBotDiscordRole) => {
    const current = conn.discordAllowedRoles ?? [];
    const exists = current.some((r) => r.id === role.id);
    const next = exists ? current.filter((r) => r.id !== role.id) : [...current, role];
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "discordSetAccess",
        connectionId: conn.id,
        allowedRoles: next,
      },
    }).finally(() => setBusy(false));
  };

  const handleAddManualDiscordRole = (conn: OpenBotMessagingConnection) => {
    const id = manualRoleId[conn.id]?.trim() ?? "";
    if (!id) return;
    const name = manualRoleName[conn.id]?.trim() || id;
    const current = conn.discordAllowedRoles ?? [];
    if (current.some((r) => r.id === id)) return;
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "discordSetAccess",
        connectionId: conn.id,
        allowedRoles: [...current, { id, name }],
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          setManualRoleId((prev) => ({ ...prev, [conn.id]: "" }));
          setManualRoleName((prev) => ({ ...prev, [conn.id]: "" }));
        }
      })
      .finally(() => setBusy(false));
  };

  const handleAddOrchestratorBot = (conn: OpenBotMessagingConnection) => {
    setBusy(true);
    void runMessaging({
      environmentId,
      input: {
        _tag: "addPlatformOrchestrator",
        connectionId: conn.id,
      },
    })
      .then((res) => {
        if (res._tag === "Success") {
          toastManager.add({ type: "success", title: gt`Orchestrator bot created` });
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
            {githubResult.value.state === "expired" ? (
              <div
                role="alert"
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs"
              >
                <span className="font-medium text-foreground">
                  <T>
                    GitHub authorization has expired. Re-authorize to resume triggers and MCP
                    access.
                  </T>
                </span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={!canManageGitHub || busy}
                  onClick={handleStartGitHubDeviceFlow}
                >
                  <T>Reconnect with GitHub</T>
                </Button>
              </div>
            ) : null}

            {githubResult.value.state === "pending" &&
            (githubResult.value.userCode || githubResult.value.verificationUri) ? (
              <div className="space-y-2 rounded-md border border-info/50 bg-info/8 p-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-foreground">
                    <T>Complete GitHub device authorization</T>
                  </span>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={!canManageGitHub || busy}
                    onClick={handleCancelGitHubDeviceFlow}
                  >
                    <XIcon className="size-3" aria-hidden />
                    <T>Cancel</T>
                  </Button>
                </div>
                {githubResult.value.userCode ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded bg-background px-2.5 py-1 font-mono text-sm font-semibold tracking-wider">
                      {githubResult.value.userCode}
                    </span>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => {
                        void navigator.clipboard.writeText(githubResult.value.userCode ?? "");
                        toastManager.add({ type: "success", title: gt`Verification code copied` });
                      }}
                    >
                      <CopyIcon className="size-3" aria-hidden />
                      <T>Copy code</T>
                    </Button>
                  </div>
                ) : null}
                {githubResult.value.verificationUri ? (
                  <a
                    href={githubResult.value.verificationUri}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-primary hover:underline"
                  >
                    <span>{githubResult.value.verificationUri}</span>
                    <ExternalLinkIcon className="size-3" aria-hidden />
                  </a>
                ) : null}
              </div>
            ) : null}

            {githubResult.value.error ? (
              <p role="alert" className="text-xs text-destructive">
                {githubResult.value.error}
              </p>
            ) : null}

            {githubResult.value.connected ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-1.5 text-sm font-medium">
                      <span>@{githubResult.value.login}</span>
                      <Badge
                        variant={githubResult.value.state === "expired" ? "warning" : "secondary"}
                      >
                        {githubResult.value.state === "expired" ? <T>Expired</T> : <T>Connected</T>}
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
                  <span className="font-mono break-all">
                    {resolveWebhookUrl(webhookBaseUrl, githubResult.value.webhookPath)}
                  </span>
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

                {bots.length > 0 && githubResult.value.repositories.length > 0 ? (
                  <div className="space-y-2.5 border-t border-border/60 pt-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <div className="text-xs font-medium">
                          <T>Per-bot repository access</T>
                        </div>
                        <p className="text-2xs text-muted-foreground">
                          <T>
                            Restrict which repositories each bot can access via GitHub MCP and CLI.
                            Empty list means no repository restriction.
                          </T>
                        </p>
                      </div>
                      <Input
                        size="sm"
                        value={ghRepoFilter}
                        onChange={(event) => setGhRepoFilter(event.target.value)}
                        placeholder={gt`Filter repositories…`}
                      />
                    </div>
                    <div className="space-y-2">
                      {bots.map((bot) => {
                        const allowed = githubResult.value.botRepos?.[bot.id] ?? [];
                        const needle = ghRepoFilter.trim().toLowerCase();
                        const filteredRepos = needle
                          ? githubResult.value.repositories.filter((repo) =>
                              repo.fullName.toLowerCase().includes(needle),
                            )
                          : githubResult.value.repositories.slice(0, 24);
                        return (
                          <div
                            key={bot.id}
                            className="space-y-2 rounded-md border border-border/70 p-2.5 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 font-medium">
                                <BotIcon className="size-3.5 text-muted-foreground" aria-hidden />
                                <span>{bot.name}</span>
                                <Badge size="sm" variant="secondary">
                                  {allowed.length === 0 ? (
                                    <T>All repos</T>
                                  ) : (
                                    <T>
                                      <Var>{allowed.length}</Var> selected
                                    </T>
                                  )}
                                </Badge>
                              </div>
                              {allowed.length > 0 ? (
                                <Button
                                  size="xs"
                                  variant="ghost"
                                  disabled={!canManageGitHub || busy}
                                  onClick={() => {
                                    setBusy(true);
                                    void runGitHub({
                                      environmentId,
                                      input: {
                                        _tag: "setAgentRepos",
                                        agentId: bot.id,
                                        repositories: [],
                                      },
                                    }).finally(() => setBusy(false));
                                  }}
                                >
                                  <T>Clear restrictions</T>
                                </Button>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                              {filteredRepos.map((repo) => {
                                const selected = allowed.includes(repo.fullName);
                                return (
                                  <Button
                                    key={repo.fullName}
                                    size="xs"
                                    variant={selected ? "secondary" : "outline"}
                                    disabled={!canManageGitHub || busy}
                                    onClick={() =>
                                      handleToggleBotGitHubRepo(bot.id, allowed, repo.fullName)
                                    }
                                  >
                                    {selected ? <CheckIcon className="size-3" aria-hidden /> : null}
                                    <span className="font-mono">{repo.fullName}</span>
                                  </Button>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ) : null}
              </>
            ) : (
              <div className="space-y-3">
                <div className="space-y-2">
                  <p className="text-sm font-medium">
                    <T>Connect GitHub</T>
                  </p>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Sign in with GitHub Device Flow or provide a personal access token to power
                      GitHub workflow triggers, MCP tools, and CLI credentials.
                    </T>
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      size="sm"
                      disabled={!canManageGitHub || busy}
                      onClick={handleStartGitHubDeviceFlow}
                    >
                      <GitBranchIcon className="size-3.5" aria-hidden />
                      <T>Sign in with GitHub</T>
                    </Button>
                    <Input
                      size="sm"
                      value={ghClientId}
                      disabled={!canManageGitHub || busy}
                      onChange={(event) => setGhClientId(event.target.value)}
                      placeholder={gt`OAuth App Client ID (optional)`}
                    />
                  </div>
                </div>

                <details className="rounded-md border border-border/70 px-3 py-2">
                  <summary className="cursor-pointer text-xs font-medium text-muted-foreground">
                    <T>Or connect with a personal access token</T>
                  </summary>
                  <div className="mt-2.5 space-y-2">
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
                      variant="outline"
                      disabled={!canManageGitHub || busy || !ghToken.trim()}
                      onClick={handleConnectGitHub}
                    >
                      <T>Connect with token</T>
                    </Button>
                  </div>
                </details>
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
                          {conn.platform === "whatsapp" ? (
                            <Badge variant="outline">
                              {conn.whatsappMode === "personal" ? (
                                <T>Personal</T>
                              ) : (
                                <T>Cloud API</T>
                              )}
                            </Badge>
                          ) : null}
                          {conn.platform === "whatsapp" &&
                          conn.whatsappMode === "personal" &&
                          conn.whatsappStatus ? (
                            <Badge
                              variant={
                                conn.whatsappStatus === "connected" ? "secondary" : "outline"
                              }
                            >
                              <T>
                                WhatsApp:{" "}
                                <Var>{messages(LIVE_STATUS_LABELS[conn.whatsappStatus])}</Var>
                              </T>
                            </Badge>
                          ) : null}
                          {conn.platform === "whatsapp" && conn.everyMessage ? (
                            <Badge variant="outline">
                              <T>Every message</T>
                            </Badge>
                          ) : null}
                          {conn.platform === "whatsapp" && conn.readOnly ? (
                            <Badge variant="outline">
                              <T>Read-only</T>
                            </Badge>
                          ) : null}
                          {conn.platform === "whatsapp-agent" && conn.whatsappAgentStatus ? (
                            <Badge
                              variant={
                                conn.whatsappAgentStatus === "connected" ? "secondary" : "outline"
                              }
                            >
                              <T>
                                Agent:{" "}
                                <Var>{messages(LIVE_STATUS_LABELS[conn.whatsappAgentStatus])}</Var>
                              </T>
                            </Badge>
                          ) : null}
                          {conn.twoWayAutoReply ? (
                            <Badge variant="secondary">
                              <T>Two-way auto-reply</T>
                            </Badge>
                          ) : null}
                        </div>
                        <p className="text-xs text-muted-foreground">
                          {[
                            conn.accountLabel ??
                              conn.whatsappPhoneNumber ??
                              conn.whatsappAgentOwnerId,
                            conn.defaultChatId,
                          ]
                            .filter(Boolean)
                            .join(" · ")}
                        </p>
                        {conn.error ? (
                          <p className="text-xs text-destructive">{conn.error}</p>
                        ) : null}
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        {needsConnectionReconnect(conn) ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={!canManageMessaging || busy}
                            onClick={() => void handleReconnect(conn)}
                          >
                            <RefreshCwIcon className="size-3" aria-hidden />
                            <T>Reconnect</T>
                          </Button>
                        ) : null}
                        {conn.platform === "whatsapp" || conn.platform === "whatsapp-agent" ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={!canManageMessaging || busy}
                            onClick={() => openWhatsAppHistory(conn)}
                          >
                            <HistoryIcon className="size-3" aria-hidden />
                            <T>View history</T>
                          </Button>
                        ) : null}
                        {!conn.botId ? (
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={!canManageMessaging || busy}
                            onClick={() => handleAddOrchestratorBot(conn)}
                          >
                            <BotIcon className="size-3" aria-hidden />
                            <T>Create orchestrator bot</T>
                          </Button>
                        ) : null}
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
                            setTestPlaceId(conn.defaultChatId ?? conn.whatsappAgentOwnerId ?? "");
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
                    {conn.platform === "whatsapp" && conn.whatsappMode === "personal" ? (
                      <div className="space-y-3 rounded-md border bg-muted/30 p-2.5">
                        <div className="flex flex-wrap items-center gap-2">
                          {conn.whatsappStatus === "connected" ||
                          conn.whatsappStatus === "connecting" ||
                          conn.whatsappStatus === "reconnecting" ? (
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={!canManageMessaging || busy}
                              onClick={() => handleStopWhatsAppPairing(conn)}
                            >
                              <T>Disconnect session</T>
                            </Button>
                          ) : (
                            <>
                              <Input
                                value={pairingPhones[conn.id] ?? ""}
                                onChange={(event) =>
                                  setPairingPhones((prev) => ({
                                    ...prev,
                                    [conn.id]: event.target.value,
                                  }))
                                }
                                placeholder={gt`Phone number for pairing code (optional, leave blank for QR)`}
                              />
                              <Button
                                size="xs"
                                disabled={!canManageMessaging || busy}
                                onClick={() => handleStartWhatsAppPairing(conn)}
                              >
                                <QrCodeIcon className="size-3" aria-hidden />
                                <T>Start Pairing</T>
                              </Button>
                            </>
                          )}
                        </div>
                        {conn.whatsappPairingCode ? (
                          <div className="flex items-center justify-between gap-2 rounded bg-background px-2.5 py-2">
                            <div>
                              <p className="text-xs text-muted-foreground">
                                <T>Enter this code in WhatsApp → Linked Devices</T>
                              </p>
                              <p className="font-mono text-base font-semibold tracking-widest">
                                {conn.whatsappPairingCode}
                              </p>
                            </div>
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => {
                                void navigator.clipboard.writeText(conn.whatsappPairingCode ?? "");
                                toastManager.add({
                                  type: "success",
                                  title: gt`Pairing code copied`,
                                });
                              }}
                            >
                              <CopyIcon className="size-3" aria-hidden />
                              <T>Copy</T>
                            </Button>
                          </div>
                        ) : null}
                        {conn.whatsappQr ? (
                          <div className="flex flex-wrap items-center gap-3">
                            <div className="inline-flex rounded-md bg-white p-2">
                              <QRCodeSvg
                                value={conn.whatsappQr}
                                size={168}
                                marginSize={2}
                                title={gt`WhatsApp pairing QR code`}
                              />
                            </div>
                            <p className="max-w-xs text-xs text-muted-foreground">
                              <T>
                                Open WhatsApp on your phone → Linked Devices → Link a Device, then
                                scan this QR code.
                              </T>
                            </p>
                          </div>
                        ) : null}

                        <div className="flex items-center justify-between gap-2 border-t pt-2">
                          <div>
                            <p className="text-xs font-medium">
                              <T>Own personal number</T>
                            </p>
                            <p className="text-xs text-muted-foreground">
                              <T>
                                When disabled, unknown direct messages request a 6-character pairing
                                code for approval.
                              </T>
                            </p>
                          </div>
                          <Switch
                            checked={conn.whatsappOwnNumber !== false}
                            disabled={!canManageMessaging || busy}
                            onCheckedChange={(ownNumber) =>
                              void runMessaging({
                                environmentId,
                                input: {
                                  _tag: "whatsappSetOwnNumber",
                                  connectionId: conn.id,
                                  ownNumber,
                                },
                              })
                            }
                          />
                        </div>

                        {(conn.whatsappPendingRequests?.length ?? 0) > 0 ? (
                          <div className="space-y-1.5 border-t pt-2">
                            <p className="text-xs font-medium">
                              <T>Pending pairing requests</T>
                            </p>
                            <div className="space-y-1.5">
                              {conn.whatsappPendingRequests!.map((req) => (
                                <div
                                  key={req.code}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded bg-background px-2.5 py-1.5 text-xs"
                                >
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-medium">{req.name}</span>
                                    <span className="text-muted-foreground">{req.senderId}</span>
                                    <Badge variant="outline">{req.code}</Badge>
                                  </div>
                                  <div className="flex items-center gap-1">
                                    <Button
                                      size="xs"
                                      variant="secondary"
                                      disabled={!canManageMessaging || busy}
                                      onClick={() =>
                                        handleAnswerWhatsAppRequest(conn, req.code, true)
                                      }
                                    >
                                      <CheckIcon className="size-3" aria-hidden />
                                      <T>Approve</T>
                                    </Button>
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      disabled={!canManageMessaging || busy}
                                      onClick={() =>
                                        handleAnswerWhatsAppRequest(conn, req.code, false)
                                      }
                                    >
                                      <XIcon className="size-3" aria-hidden />
                                      <T>Deny</T>
                                    </Button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        ) : null}

                        <div className="space-y-2 border-t pt-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-xs font-medium">
                              <T>Allowed senders & groups</T>
                            </p>
                            <Button
                              size="xs"
                              variant="outline"
                              disabled={!canManageMessaging || busy}
                              onClick={() => handleLoadWhatsAppGroups(conn)}
                            >
                              <UsersIcon className="size-3" aria-hidden />
                              <T>Load groups</T>
                            </Button>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <div className="w-28 shrink-0">
                              <Select
                                value={newSenderKind[conn.id] ?? "contact"}
                                onValueChange={(value) => {
                                  if (value !== "contact" && value !== "group") return;
                                  setNewSenderKind((prev) => ({
                                    ...prev,
                                    [conn.id]: value,
                                  }));
                                }}
                              >
                                <SelectTrigger size="xs" aria-label={gt`Allowed sender type`}>
                                  <SelectValue>
                                    {(value: string) =>
                                      value === "group" ? gt`Group` : gt`Contact`
                                    }
                                  </SelectValue>
                                </SelectTrigger>
                                <SelectPopup>
                                  <SelectItem value="contact">
                                    <T>Contact</T>
                                  </SelectItem>
                                  <SelectItem value="group">
                                    <T>Group</T>
                                  </SelectItem>
                                </SelectPopup>
                              </Select>
                            </div>
                            <Input
                              value={newSenderId[conn.id] ?? ""}
                              onChange={(event) =>
                                setNewSenderId((prev) => ({
                                  ...prev,
                                  [conn.id]: event.target.value,
                                }))
                              }
                              placeholder={
                                (newSenderKind[conn.id] ?? "contact") === "group"
                                  ? gt`Group JID (…@g.us)`
                                  : gt`Phone number (with country code)`
                              }
                            />
                            <Input
                              value={newSenderName[conn.id] ?? ""}
                              onChange={(event) =>
                                setNewSenderName((prev) => ({
                                  ...prev,
                                  [conn.id]: event.target.value,
                                }))
                              }
                              placeholder={gt`Label (optional)`}
                            />
                            <Button
                              size="xs"
                              disabled={
                                !canManageMessaging || busy || !(newSenderId[conn.id]?.trim() ?? "")
                              }
                              onClick={() => handleAddWhatsAppSender(conn)}
                            >
                              <PlusIcon className="size-3" aria-hidden />
                              <T>Add</T>
                            </Button>
                          </div>

                          {(conn.whatsappAllowedSenders?.length ?? 0) > 0 ? (
                            <div className="space-y-1">
                              {conn.whatsappAllowedSenders!.map((sender) => (
                                <div
                                  key={sender.id}
                                  className="flex flex-wrap items-center justify-between gap-2 rounded bg-background px-2.5 py-1.5 text-xs"
                                >
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="font-medium">{sender.name}</span>
                                    <span className="font-mono text-muted-foreground">
                                      {sender.id}
                                    </span>
                                    <Badge variant="outline">
                                      {sender.kind === "group" ? <T>Group</T> : <T>Contact</T>}
                                    </Badge>
                                  </div>
                                  <div className="flex flex-wrap items-center gap-2">
                                    {sender.kind === "group" ? (
                                      <div className="flex items-center gap-1 text-muted-foreground">
                                        <span>
                                          <T>Every message</T>
                                        </span>
                                        <Switch
                                          checked={Boolean(sender.everyMessage)}
                                          disabled={!canManageMessaging || busy}
                                          onCheckedChange={(everyMessage) =>
                                            void runMessaging({
                                              environmentId,
                                              input: {
                                                _tag: "whatsappSetGroupEveryMessage",
                                                connectionId: conn.id,
                                                groupId: sender.id,
                                                everyMessage,
                                              },
                                            })
                                          }
                                        />
                                      </div>
                                    ) : null}
                                    <div className="flex items-center gap-1 text-muted-foreground">
                                      <span>
                                        <T>Read-only</T>
                                      </span>
                                      <Switch
                                        checked={Boolean(sender.readOnly)}
                                        disabled={!canManageMessaging || busy}
                                        onCheckedChange={(readOnly) =>
                                          void runMessaging({
                                            environmentId,
                                            input: {
                                              _tag: "whatsappSetSenderReadOnly",
                                              connectionId: conn.id,
                                              senderId: sender.id,
                                              readOnly,
                                            },
                                          })
                                        }
                                      />
                                    </div>
                                    <Button
                                      size="icon-xs"
                                      variant="ghost"
                                      disabled={!canManageMessaging || busy}
                                      aria-label={gt`Remove sender`}
                                      onClick={() =>
                                        void runMessaging({
                                          environmentId,
                                          input: {
                                            _tag: "whatsappRemoveSender",
                                            connectionId: conn.id,
                                            senderId: sender.id,
                                          },
                                        })
                                      }
                                    >
                                      <Trash2Icon className="size-3" aria-hidden />
                                    </Button>
                                  </div>
                                </div>
                              ))}
                            </div>
                          ) : null}

                          {(loadedGroups[conn.id]?.length ?? 0) > 0 ? (
                            <div className="space-y-1 pt-1">
                              <p className="text-xs text-muted-foreground">
                                <T>Discovered WhatsApp groups</T>
                              </p>
                              {loadedGroups[conn.id]!.map((group) => {
                                const allowed = conn.whatsappAllowedSenders?.find(
                                  (s) => s.kind === "group" && s.id === group.id,
                                );
                                return (
                                  <div
                                    key={group.id}
                                    className="flex flex-wrap items-center justify-between gap-2 rounded bg-background px-2.5 py-1.5 text-xs"
                                  >
                                    <div>
                                      <span className="font-medium">{group.name}</span>{" "}
                                      <span className="font-mono text-muted-foreground">
                                        {group.id}
                                      </span>
                                    </div>
                                    <div className="flex items-center gap-2">
                                      <span className="text-muted-foreground">
                                        <T>Every message</T>
                                      </span>
                                      <Switch
                                        checked={Boolean(allowed?.everyMessage)}
                                        disabled={!canManageMessaging || busy}
                                        onCheckedChange={(everyMessage) =>
                                          void runMessaging({
                                            environmentId,
                                            input: {
                                              _tag: "whatsappSetGroupEveryMessage",
                                              connectionId: conn.id,
                                              groupId: group.id,
                                              everyMessage,
                                            },
                                          })
                                        }
                                      />
                                    </div>
                                  </div>
                                );
                              })}
                            </div>
                          ) : null}
                        </div>
                      </div>
                    ) : null}

                    {conn.platform === "discord" ? (
                      <div className="space-y-2 rounded-md border bg-muted/30 p-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-medium">
                            <ShieldIcon className="size-3.5" aria-hidden />
                            <T>Discord role allowlist</T>
                          </div>
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={!canManageMessaging || busy}
                            onClick={() => handleLoadDiscordRoles(conn)}
                          >
                            <RefreshCwIcon className="size-3" aria-hidden />
                            <T>Load server roles</T>
                          </Button>
                        </div>
                        {(conn.discordAllowedRoles?.length ?? 0) > 0 ? (
                          <div className="flex flex-wrap gap-1.5">
                            {conn.discordAllowedRoles!.map((role) => (
                              <Badge key={role.id} variant="secondary">
                                <span>{role.name}</span>
                                <button
                                  type="button"
                                  aria-label={gt`Remove allowed role`}
                                  className="ml-1 inline-flex items-center"
                                  disabled={!canManageMessaging || busy}
                                  onClick={() => handleToggleDiscordRole(conn, role)}
                                >
                                  <XIcon className="size-3" aria-hidden />
                                </button>
                              </Badge>
                            ))}
                          </div>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            <T>All server members can trigger this bot (no role restrictions).</T>
                          </p>
                        )}
                        {(loadedDiscordRoles[conn.id]?.length ?? 0) > 0 ? (
                          <div className="flex flex-wrap gap-1">
                            {loadedDiscordRoles[conn.id]!.map((role) => {
                              const selected = (conn.discordAllowedRoles ?? []).some(
                                (r) => r.id === role.id,
                              );
                              return (
                                <Button
                                  key={role.id}
                                  size="xs"
                                  variant={selected ? "secondary" : "outline"}
                                  disabled={!canManageMessaging || busy}
                                  onClick={() => handleToggleDiscordRole(conn, role)}
                                >
                                  {selected ? <CheckIcon className="size-3" aria-hidden /> : null}
                                  {role.name}
                                </Button>
                              );
                            })}
                          </div>
                        ) : null}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Input
                            value={manualRoleId[conn.id] ?? ""}
                            onChange={(event) =>
                              setManualRoleId((prev) => ({
                                ...prev,
                                [conn.id]: event.target.value,
                              }))
                            }
                            placeholder={gt`Role ID`}
                          />
                          <Input
                            value={manualRoleName[conn.id] ?? ""}
                            onChange={(event) =>
                              setManualRoleName((prev) => ({
                                ...prev,
                                [conn.id]: event.target.value,
                              }))
                            }
                            placeholder={gt`Role name (optional)`}
                          />
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={
                              !canManageMessaging || busy || !(manualRoleId[conn.id]?.trim() ?? "")
                            }
                            onClick={() => handleAddManualDiscordRole(conn)}
                          >
                            <PlusIcon className="size-3" aria-hidden />
                            <T>Add role</T>
                          </Button>
                        </div>
                      </div>
                    ) : null}
                    {conn.webhookPath ? (
                      <div className="flex items-center justify-between gap-2 rounded bg-muted/50 px-2 py-1 text-xs">
                        <span className="font-mono break-all">
                          {resolveWebhookUrl(webhookBaseUrl, conn.webhookPath)}
                        </span>
                        <Button
                          size="xs"
                          variant="ghost"
                          aria-label={gt`Copy webhook URL`}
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
                {platform === "whatsapp" ? (
                  <div className="flex flex-wrap gap-1">
                    <Button
                      size="xs"
                      variant={connWhatsAppMode === "personal" ? "secondary" : "outline"}
                      onClick={() => setConnWhatsAppMode("personal")}
                    >
                      <QrCodeIcon className="size-3" aria-hidden />
                      <T>Personal (QR Pairing)</T>
                    </Button>
                    <Button
                      size="xs"
                      variant={connWhatsAppMode === "cloud" ? "secondary" : "outline"}
                      onClick={() => setConnWhatsAppMode("cloud")}
                    >
                      <T>Cloud API</T>
                    </Button>
                  </div>
                ) : null}
                {!isAddingPersonalWhatsApp ? (
                  <Input
                    type="password"
                    value={connToken}
                    onChange={(event) => setConnToken(event.target.value)}
                    placeholder={
                      platform === "whatsapp"
                        ? gt`WhatsApp Cloud API access token`
                        : platform === "whatsapp-agent"
                          ? gt`WhatsApp Agent API token`
                          : gt`Bot token`
                    }
                  />
                ) : (
                  <p className="text-xs text-muted-foreground">
                    <T>
                      No API token required. After connecting, start pairing to scan a QR code or
                      enter a pairing code from WhatsApp.
                    </T>
                  </p>
                )}
                {platform === "whatsapp-agent" ? (
                  <p className="text-xs text-muted-foreground">
                    <T>
                      Connects to WhatsApp Agent via long-polling. The owner chat appears after
                      sending a first message to the agent in WhatsApp.
                    </T>
                  </p>
                ) : null}
                {platform === "discord" ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                      <div>
                        <p className="text-sm font-medium">
                          <T>Discord Gateway (WebSocket)</T>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          <T>Listen for inbound messages and mentions in real time.</T>
                        </p>
                      </div>
                      <Switch
                        checked={connGatewayEnabled}
                        onCheckedChange={setConnGatewayEnabled}
                      />
                    </div>
                    <Input
                      value={connDiscordGuildId}
                      onChange={(event) => setConnDiscordGuildId(event.target.value)}
                      placeholder={gt`Discord server (guild) ID (optional)`}
                    />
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
                {platform === "whatsapp" && connWhatsAppMode === "cloud" ? (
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
                {platform === "whatsapp" ? (
                  <div className="space-y-2 rounded-md border p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium">
                          <T>Every Message</T>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          <T>Respond to every message in bound group chats, not just mentions.</T>
                        </p>
                      </div>
                      <Switch checked={connEveryMessage} onCheckedChange={setConnEveryMessage} />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium">
                          <T>Read-Only</T>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          <T>Archive and ingest messages without sending outbound replies.</T>
                        </p>
                      </div>
                      <Switch checked={connReadOnly} onCheckedChange={setConnReadOnly} />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium">
                          <T>Status Reactions</T>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          <T>React with 👀 and ✅ on incoming messages while processing.</T>
                        </p>
                      </div>
                      <Switch
                        checked={connStatusReactions}
                        onCheckedChange={setConnStatusReactions}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <p className="text-sm font-medium">
                          <T>Working Message</T>
                        </p>
                        <p className="text-xs text-muted-foreground">
                          <T>Send a temporary “Working on it…” reply while the bot runs.</T>
                        </p>
                      </div>
                      <Switch
                        checked={connWorkingMessage}
                        onCheckedChange={setConnWorkingMessage}
                      />
                    </div>
                  </div>
                ) : null}
                {platform !== "discord" &&
                platform !== "whatsapp-agent" &&
                !isAddingPersonalWhatsApp ? (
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
                  <Select
                    value={connChannelId || NONE_SELECT_VALUE}
                    onValueChange={(value) => {
                      if (typeof value !== "string") return;
                      setConnChannelId(value === NONE_SELECT_VALUE ? "" : value);
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label={gt`Route inbound messages to OpenBot channel`}
                    >
                      <SelectValue>
                        {(value: string) => {
                          if (value === NONE_SELECT_VALUE) {
                            return gt`Route inbound messages to OpenBot channel (optional)`;
                          }
                          const matched = channels.find((ch) => ch.id === value);
                          return matched ? `#${matched.name}` : value;
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={NONE_SELECT_VALUE}>
                        <T>Route inbound messages to OpenBot channel (optional)</T>
                      </SelectItem>
                      {channels.map((ch) => (
                        <SelectItem key={ch.id} value={ch.id}>
                          #{ch.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : null}
                {bots.length > 0 ? (
                  <Select
                    value={connBotId || NONE_SELECT_VALUE}
                    onValueChange={(value) => {
                      if (typeof value !== "string") return;
                      setConnBotId(value === NONE_SELECT_VALUE ? "" : value);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Default recipient bot`}>
                      <SelectValue>
                        {(value: string) => {
                          if (value === NONE_SELECT_VALUE) {
                            return gt`Default recipient bot (optional)`;
                          }
                          return bots.find((bot) => bot.id === value)?.name ?? value;
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={NONE_SELECT_VALUE}>
                        <T>Default recipient bot (optional)</T>
                      </SelectItem>
                      {bots.map((bot) => (
                        <SelectItem key={bot.id} value={bot.id}>
                          {bot.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setAdding(false)}>
                <T>Cancel</T>
              </Button>
              <Button
                disabled={
                  busy || !connName.trim() || (!isAddingPersonalWhatsApp && !connToken.trim())
                }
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
                {editing.platform === "whatsapp" && editWhatsAppMode === "cloud" ? (
                  <>
                    <Input
                      value={editPhoneId}
                      onChange={(event) => setEditPhoneId(event.target.value)}
                      placeholder={gt`New Phone Number ID (leave blank to keep current)`}
                    />
                    <Input
                      value={editVerifyToken}
                      onChange={(event) => setEditVerifyToken(event.target.value)}
                      placeholder={gt`New webhook verify token (leave blank to keep current)`}
                    />
                  </>
                ) : null}
                {editing.platform === "whatsapp" ? (
                  <div className="flex flex-wrap gap-1">
                    <Button
                      size="xs"
                      variant={editWhatsAppMode === "personal" ? "secondary" : "outline"}
                      onClick={() => setEditWhatsAppMode("personal")}
                    >
                      <QrCodeIcon className="size-3" aria-hidden />
                      <T>Personal (QR Pairing)</T>
                    </Button>
                    <Button
                      size="xs"
                      variant={editWhatsAppMode === "cloud" ? "secondary" : "outline"}
                      onClick={() => setEditWhatsAppMode("cloud")}
                    >
                      <T>Cloud API</T>
                    </Button>
                  </div>
                ) : null}
                {!(editing.platform === "whatsapp" && editWhatsAppMode === "personal") ? (
                  <Input
                    type="password"
                    value={editToken}
                    onChange={(event) => setEditToken(event.target.value)}
                    placeholder={gt`Rotate bot / access token (leave blank to keep current)`}
                  />
                ) : null}
                {editing.platform === "whatsapp" && editWhatsAppMode === "cloud" ? (
                  <>
                    <Input
                      value={editPhoneId}
                      onChange={(event) => setEditPhoneId(event.target.value)}
                      placeholder={gt`New Phone Number ID (leave blank to keep current)`}
                    />
                    <Input
                      value={editVerifyToken}
                      onChange={(event) => setEditVerifyToken(event.target.value)}
                      placeholder={gt`New webhook verify token (leave blank to keep current)`}
                    />
                  </>
                ) : null}
                {editing.platform === "whatsapp" ? (
                  <div className="space-y-2 rounded-md border p-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm">
                        <T>Every Message</T>
                      </span>
                      <Switch checked={editEveryMessage} onCheckedChange={setEditEveryMessage} />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm">
                        <T>Read-Only</T>
                      </span>
                      <Switch checked={editReadOnly} onCheckedChange={setEditReadOnly} />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm">
                        <T>Status Reactions</T>
                      </span>
                      <Switch
                        checked={editStatusReactions}
                        onCheckedChange={setEditStatusReactions}
                      />
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm">
                        <T>Working Message</T>
                      </span>
                      <Switch
                        checked={editWorkingMessage}
                        onCheckedChange={setEditWorkingMessage}
                      />
                    </div>
                  </div>
                ) : null}
                {editing.platform === "discord" ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2 rounded-md border px-3 py-2">
                      <span className="text-sm">
                        <T>Discord Gateway (WebSocket)</T>
                      </span>
                      <Switch
                        checked={editGatewayEnabled}
                        onCheckedChange={setEditGatewayEnabled}
                      />
                    </div>
                    <Input
                      value={editDiscordGuildId}
                      onChange={(event) => setEditDiscordGuildId(event.target.value)}
                      placeholder={gt`Discord server (guild) ID (optional)`}
                    />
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
                {editing.platform !== "discord" &&
                editing.platform !== "whatsapp-agent" &&
                !(editing.platform === "whatsapp" && editWhatsAppMode === "personal") ? (
                  <Input
                    type="password"
                    value={editSecret}
                    onChange={(event) => setEditSecret(event.target.value)}
                    placeholder={gt`New webhook signing secret (leave blank to keep current)`}
                  />
                ) : null}
                <Input
                  value={editDefaultChat}
                  onChange={(event) => setEditDefaultChat(event.target.value)}
                  placeholder={gt`Default chat / channel ID (optional)`}
                />
                {channels.length > 0 ? (
                  <Select
                    value={editChannelId || NONE_SELECT_VALUE}
                    onValueChange={(value) => {
                      if (typeof value !== "string") return;
                      setEditChannelId(value === NONE_SELECT_VALUE ? "" : value);
                    }}
                  >
                    <SelectTrigger
                      size="sm"
                      aria-label={gt`Route inbound messages to OpenBot channel`}
                    >
                      <SelectValue>
                        {(value: string) => {
                          if (value === NONE_SELECT_VALUE) {
                            return gt`Route inbound messages to OpenBot channel (optional)`;
                          }
                          const matched = channels.find((ch) => ch.id === value);
                          return matched ? `#${matched.name}` : value;
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={NONE_SELECT_VALUE}>
                        <T>Route inbound messages to OpenBot channel (optional)</T>
                      </SelectItem>
                      {channels.map((ch) => (
                        <SelectItem key={ch.id} value={ch.id}>
                          #{ch.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                ) : null}
                {bots.length > 0 ? (
                  <Select
                    value={editBotId || NONE_SELECT_VALUE}
                    onValueChange={(value) => {
                      if (typeof value !== "string") return;
                      setEditBotId(value === NONE_SELECT_VALUE ? "" : value);
                    }}
                  >
                    <SelectTrigger size="sm" aria-label={gt`Default recipient bot`}>
                      <SelectValue>
                        {(value: string) => {
                          if (value === NONE_SELECT_VALUE) {
                            return gt`Default recipient bot (optional)`;
                          }
                          return bots.find((bot) => bot.id === value)?.name ?? value;
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={NONE_SELECT_VALUE}>
                        <T>Default recipient bot (optional)</T>
                      </SelectItem>
                      {bots.map((bot) => (
                        <SelectItem key={bot.id} value={bot.id}>
                          {bot.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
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

      {historyTarget ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setHistoryTarget(null);
          }}
        >
          <DialogPopup className="sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>
                <T>
                  WhatsApp history: <Var>{historyTarget.name}</Var>
                </T>
              </DialogTitle>
              <DialogDescription>
                <T>Inspect recent incoming and outgoing messages archived for this connection.</T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3">
                <form
                  className="flex flex-wrap items-center gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void loadWhatsAppHistory(historyTarget, historyChatId);
                  }}
                >
                  <div className="min-w-48 flex-1">
                    <Input
                      size="compact"
                      value={historyChatId}
                      onChange={(event) => setHistoryChatId(event.target.value)}
                      placeholder={gt`Filter by chat JID or phone number (optional)`}
                      aria-label={gt`Filter by chat ID`}
                    />
                  </div>
                  <Button size="xs" variant="outline" type="submit" disabled={historyLoading}>
                    <RefreshCwIcon className="size-3" aria-hidden />
                    <T>Refresh</T>
                  </Button>
                </form>

                {historyError ? (
                  <p role="alert" className="text-xs text-destructive">
                    {historyError}
                  </p>
                ) : historyLoading && historyEntries.length === 0 ? (
                  <p className="text-xs text-muted-foreground">
                    <T>Loading WhatsApp history…</T>
                  </p>
                ) : historyEntries.length === 0 ? (
                  <div className="rounded-lg border p-4 text-center text-xs text-muted-foreground">
                    <T>No archived WhatsApp messages found for this filter.</T>
                  </div>
                ) : (
                  <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
                    {historyEntries.map((entry) => (
                      <div
                        key={`${entry.chatId}:${entry.id}:${entry.sentAt}`}
                        className="space-y-1 rounded-md border bg-muted/20 px-3 py-2 text-xs"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                              size="sm"
                              variant={entry.direction === "outgoing" ? "secondary" : "outline"}
                            >
                              {entry.direction === "outgoing" ? <T>Outgoing</T> : <T>Incoming</T>}
                            </Badge>
                            <span className="font-medium text-foreground">
                              {entry.authorName || entry.authorId}
                            </span>
                            <span className="font-mono text-muted-foreground">{entry.chatId}</span>
                          </div>
                          <span className="text-muted-foreground tabular-nums">
                            {Number.isFinite(Date.parse(entry.sentAt))
                              ? new Date(entry.sentAt).toLocaleString()
                              : entry.sentAt}
                          </span>
                        </div>
                        <p className="whitespace-pre-wrap break-words text-foreground">
                          {entry.text}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="ghost" onClick={() => setHistoryTarget(null)}>
                <T>Close</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </div>
  );
}

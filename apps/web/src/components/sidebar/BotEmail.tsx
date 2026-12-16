import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotEmailAccount,
  OpenBotEmailMessage,
  OpenBotEmailMessageRef,
  OpenBotEmailSecurity,
  OpenBotEmailThreadSummary,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  ArchiveIcon,
  FileTextIcon,
  FolderPlusIcon,
  MailIcon,
  PaperclipIcon,
  PlusIcon,
  RefreshCwIcon,
  ReplyIcon,
  SearchIcon,
  SendIcon,
  StarIcon,
  TagIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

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
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

const SECURITY_OPTIONS = [
  { value: "tls", label: msg("TLS") },
  { value: "starttls", label: msg("STARTTLS") },
] as const;

const TEMPLATE_DESIGNS = [
  { value: "banner", label: msg("Banner") },
  { value: "card", label: msg("Card") },
  { value: "letter", label: msg("Letter") },
  { value: "editorial", label: msg("Editorial") },
] as const;

export default function BotEmail({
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
      <DialogPopup className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            <T>Email Center</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Connect IMAP/SMTP mailboxes, organize folders, tags, and rules, and manage templates
              and signatures.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((env) => (
              <BotEmailPanel
                key={env.environmentId}
                environmentId={env.environmentId}
                label={environments.length > 1 ? env.label : null}
              />
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function BotEmailPanel({
  environmentId,
  label = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const emailResult = useAtomValue(serverEnvironment.openbotEmail({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotEmailAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotEmailAction);

  const [tab, setTab] = useState<"mail" | "rules" | "templates">("mail");
  const [selectedAccountId, setSelectedAccountId] = useState<string>("");
  const [selectedFolder, setSelectedFolder] = useState<string>("INBOX");
  const [filterFlag, setFilterFlag] = useState<"starred" | "unread" | undefined>(undefined);
  const [filterTagId, setFilterTagId] = useState<string | undefined>(undefined);
  const [searchQuery, setSearchQuery] = useState("");
  const [threads, setThreads] = useState<readonly OpenBotEmailThreadSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [selectedThread, setSelectedThread] = useState<OpenBotEmailThreadSummary | null>(null);
  const [threadMessages, setThreadMessages] = useState<readonly OpenBotEmailMessage[]>([]);
  const [busy, setBusy] = useState(false);

  // Add account modal state
  const [addingAccount, setAddingAccount] = useState(false);
  const [accAddress, setAccAddress] = useState("");
  const [accName, setAccName] = useState("");
  const [accUsername, setAccUsername] = useState("");
  const [accPassword, setAccPassword] = useState("");
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [imapSec, setImapSec] = useState<OpenBotEmailSecurity>("tls");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("465");
  const [smtpSec, setSmtpSec] = useState<OpenBotEmailSecurity>("tls");
  const [detectHint, setDetectHint] = useState<string | null>(null);

  // Compose modal state
  const [composing, setComposing] = useState(false);
  const [composeFrom, setComposeFrom] = useState("");
  const [composeTo, setComposeTo] = useState("");
  const [composeCc, setComposeCc] = useState("");
  const [composeSubject, setComposeSubject] = useState("");
  const [composeText, setComposeText] = useState("");
  const [composeReplyTo, setComposeReplyTo] = useState<OpenBotEmailMessageRef | null>(null);
  const [composeSignature, setComposeSignature] = useState("");

  // Rules & Tags form state
  const [newTagName, setNewTagName] = useState("");
  const [newRuleAddress, setNewRuleAddress] = useState("");
  const [newRuleFolder, setNewRuleFolder] = useState("");
  const [newFolderName, setNewFolderName] = useState("");

  // Templates & Signatures form state
  const [tplName, setTplName] = useState("");
  const [tplSubject, setTplSubject] = useState("");
  const [tplText, setTplText] = useState("");
  const [tplDesign, setTplDesign] = useState<"banner" | "card" | "letter" | "editorial">("letter");
  const [tplColor, setTplColor] = useState("#7c5cbf");
  const [sigName, setSigName] = useState("");
  const [sigText, setSigText] = useState("");

  const snapshot = AsyncResult.getOrElse(emailResult, () => null);
  const accounts = snapshot?.overview.accounts ?? [];
  const activeAccount: OpenBotEmailAccount | null =
    accounts.find((a) => a.id === selectedAccountId) ??
    accounts.find((a) => a.id === snapshot?.overview.defaultAccountId) ??
    accounts[0] ??
    null;

  const accountFolders = (snapshot?.overview.folders ?? []).filter(
    (f) => activeAccount && f.accountId === activeAccount.id && f.selectable,
  );

  const loadFolder = async (
    accountId: string,
    folderPath: string,
    opts?: {
      query?: string | undefined;
      before?: number | undefined;
      flag?: "starred" | "unread" | undefined;
      tagId?: string | undefined;
    },
  ) => {
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "list",
        accountId,
        folderPath,
        ...(opts?.query ? { query: opts.query } : {}),
        ...(opts?.before !== undefined ? { before: opts.before } : {}),
        ...(opts?.flag ? { flag: opts.flag } : {}),
        ...(opts?.tagId ? { tagId: opts.tagId } : {}),
      },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "listed") {
      const incoming = res.value.threads;
      setThreads((prev) => (opts?.before !== undefined ? [...prev, ...incoming] : incoming));
      setNextCursor(res.value.next);
    }
  };

  const openThread = async (thread: OpenBotEmailThreadSummary) => {
    setSelectedThread(thread);
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "thread", accountId: thread.accountId, refs: [...thread.refs] },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "thread") {
      setThreadMessages(res.value.messages);
      if (thread.unread) {
        await runAction({
          environmentId,
          input: {
            _tag: "apply",
            change: {
              kind: "flags",
              accountId: thread.accountId,
              refs: [...thread.refs],
              seen: true,
            },
          },
        });
      }
    }
  };

  const detectSettings = async () => {
    if (!accAddress.trim()) return;
    setBusy(true);
    setDetectHint(null);
    const res = await runAction({
      environmentId,
      input: { _tag: "detect", address: accAddress.trim() },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "detected") {
      const detected = res.value;
      if (!accUsername.trim()) setAccUsername(accAddress.trim());
      if (detected.imap) {
        setImapHost(detected.imap.host);
        setImapPort(String(detected.imap.port));
        setImapSec(detected.imap.security);
      }
      if (detected.smtp) {
        setSmtpHost(detected.smtp.host);
        setSmtpPort(String(detected.smtp.port));
        setSmtpSec(detected.smtp.security);
      }
      if (detected.auth === "oauth-only") {
        setDetectHint(gt`This provider requires OAuth and does not accept password sign-in.`);
      } else if (detected.auth === "app-password") {
        setDetectHint(
          detected.helpUrl
            ? gt`App password required: ${detected.helpUrl}`
            : gt`This provider requires an app-specific password.`,
        );
      } else if (detected.imap) {
        setDetectHint(gt`Server settings detected automatically.`);
      } else {
        setDetectHint(
          gt`Could not detect settings automatically. Enter IMAP and SMTP hosts below.`,
        );
      }
    }
  };

  const saveAccount = async () => {
    if (!accAddress.trim() || !accPassword || !imapHost.trim() || !smtpHost.trim()) return;
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "addAccount",
        address: accAddress.trim(),
        name: accName.trim(),
        username: accUsername.trim() || accAddress.trim(),
        password: accPassword,
        imap: { host: imapHost.trim(), port: Number(imapPort) || 993, security: imapSec },
        smtp: { host: smtpHost.trim(), port: Number(smtpPort) || 465, security: smtpSec },
      },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "account") {
      if (res.value.ok && res.value.account) {
        setAddingAccount(false);
        setSelectedAccountId(res.value.account.id);
        setAccAddress("");
        setAccName("");
        setAccUsername("");
        setAccPassword("");
        setImapHost("");
        setSmtpHost("");
        setDetectHint(null);
        toastManager.add({ type: "success", title: gt`Mailbox connected` });
      } else {
        toastManager.add({
          type: "error",
          title: gt`Connection failed (${res.value.error ?? "server"})`,
        });
      }
    }
  };

  const removeAccount = async (account: OpenBotEmailAccount) => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Disconnect "${account.address}"? Your emails stay on the mail server.`,
      ),
    );
    if (!confirmed) return;
    await runAction({
      environmentId,
      input: { _tag: "removeAccount", accountId: account.id },
    });
    setThreads([]);
    setSelectedThread(null);
    setThreadMessages([]);
  };

  const openComposer = (replyTo?: OpenBotEmailMessage) => {
    if (!activeAccount) return;
    setComposeFrom(activeAccount.address);
    if (replyTo) {
      setComposeTo(replyTo.from.address);
      setComposeCc("");
      setComposeSubject(
        replyTo.subject.toLowerCase().startsWith("re:")
          ? replyTo.subject
          : `Re: ${replyTo.subject}`,
      );
      setComposeReplyTo(replyTo.ref);
    } else {
      setComposeTo("");
      setComposeCc("");
      setComposeSubject("");
      setComposeReplyTo(null);
    }
    setComposeText("");
    const defSigId = snapshot?.templates.defaults.find(
      (d) => d.accountId === activeAccount.id,
    )?.signatureId;
    const defSig = snapshot?.templates.signatures.find((s) => s.id === defSigId);
    setComposeSignature(defSig?.text ?? "");
    setComposing(true);
  };

  const sendOrDraft = async (asDraft: boolean) => {
    if (!activeAccount) return;
    const to = composeTo
      .split(/[,;\s]+/u)
      .map((s) => s.trim())
      .filter(Boolean);
    const cc = composeCc
      .split(/[,;\s]+/u)
      .map((s) => s.trim())
      .filter(Boolean);
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: asDraft
        ? {
            _tag: "saveDraft",
            accountId: activeAccount.id,
            from: composeFrom || activeAccount.address,
            to,
            cc,
            subject: composeSubject,
            text: composeText,
            replyTo: composeReplyTo,
            replaces: null,
          }
        : {
            _tag: "send",
            accountId: activeAccount.id,
            from: composeFrom || activeAccount.address,
            to,
            cc,
            subject: composeSubject,
            text: composeText,
            replyTo: composeReplyTo,
            ...(composeSignature ? { signature: composeSignature } : {}),
          },
    });
    setBusy(false);
    if (res._tag === "Success") {
      if ((res.value._tag === "sent" || res.value._tag === "draft") && res.value.ok) {
        setComposing(false);
        toastManager.add({
          type: "success",
          title: asDraft ? gt`Draft saved` : gt`Email sent`,
        });
      } else if ("error" in res.value && res.value.error) {
        toastManager.add({
          type: "error",
          title: gt`Email error (${res.value.error})`,
        });
      }
    }
  };

  const downloadAttachment = async (
    accountId: string,
    ref: OpenBotEmailMessageRef,
    part: string,
  ) => {
    const res = await runAction({
      environmentId,
      input: { _tag: "attachment", accountId, ref, part },
    });
    if (res._tag === "Success" && res.value._tag === "attachment") {
      const binary = atob(res.value.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: res.value.type });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = res.value.name;
      anchor.click();
      URL.revokeObjectURL(url);
    }
  };

  if (AsyncResult.isFailure(emailResult)) {
    return (
      <p className="text-sm text-destructive">
        {formatEnvironmentQueryError(emailResult.cause, messages) ??
          gt`Could not load Email Center.`}
      </p>
    );
  }

  if (!snapshot) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading Email Center…</T>
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MailIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">{label ?? gt`Email Center`}</span>
          <Badge variant={snapshot.enabled ? "secondary" : "outline"}>
            {snapshot.enabled ? <T>Enabled</T> : <T>Disabled</T>}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Switch
            checked={snapshot.enabled}
            disabled={!canManage}
            onCheckedChange={(checked) => {
              void runAction({
                environmentId,
                input: { _tag: "setSettings", enabled: checked },
              });
            }}
          />
          {snapshot.enabled && canManage ? (
            <Button size="xs" onClick={() => setAddingAccount(true)}>
              <PlusIcon className="size-3.5" />
              <T>Add mailbox</T>
            </Button>
          ) : null}
        </div>
      </div>

      {!snapshot.enabled ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
          <T>
            Turn on Email Center to connect IMAP/SMTP mailboxes, sync folders, organize with tags
            and sender rules, and let bots read or draft email.
          </T>
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="xs"
                variant={tab === "mail" ? "secondary" : "ghost"}
                onClick={() => setTab("mail")}
              >
                <MailIcon className="size-3.5" />
                <T>Inbox</T>
              </Button>
              <Button
                size="xs"
                variant={tab === "rules" ? "secondary" : "ghost"}
                onClick={() => setTab("rules")}
              >
                <TagIcon className="size-3.5" />
                <T>Tags & Rules</T>
              </Button>
              <Button
                size="xs"
                variant={tab === "templates" ? "secondary" : "ghost"}
                onClick={() => setTab("templates")}
              >
                <FileTextIcon className="size-3.5" />
                <T>Templates & Signatures</T>
              </Button>
            </div>
            {accounts.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {accounts.map((acc) => (
                  <Button
                    key={acc.id}
                    size="xs"
                    variant={activeAccount?.id === acc.id ? "secondary" : "outline"}
                    onClick={() => {
                      setSelectedAccountId(acc.id);
                      setThreads([]);
                      setSelectedThread(null);
                      setThreadMessages([]);
                    }}
                  >
                    {acc.address}
                  </Button>
                ))}
                {activeAccount && canManage ? (
                  <>
                    <Button size="xs" onClick={() => openComposer()}>
                      <SendIcon className="size-3.5" />
                      <T>Compose</T>
                    </Button>
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={gt`Disconnect mailbox`}
                      onClick={() => void removeAccount(activeAccount)}
                    >
                      <Trash2Icon className="size-3.5" />
                    </Button>
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

          {tab === "mail" ? (
            !activeAccount ? (
              <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
                <T>No mailboxes connected yet. Add an IMAP/SMTP account to begin syncing.</T>
              </p>
            ) : (
              <div className="grid gap-3 md:grid-cols-[180px_260px_1fr]">
                {/* Folders & Tags */}
                <div className="space-y-2 rounded-lg border border-border p-2">
                  <div className="space-y-0.5">
                    <Button
                      size="xs"
                      variant={
                        !filterFlag && !filterTagId && selectedFolder === "INBOX"
                          ? "secondary"
                          : "ghost"
                      }
                      className="w-full justify-start"
                      onClick={() => {
                        setFilterFlag(undefined);
                        setFilterTagId(undefined);
                        setSelectedFolder("INBOX");
                        void loadFolder(activeAccount.id, "INBOX");
                      }}
                    >
                      <T>Inbox</T>
                    </Button>
                    <Button
                      size="xs"
                      variant={filterFlag === "unread" ? "secondary" : "ghost"}
                      className="w-full justify-start"
                      onClick={() => {
                        setFilterFlag("unread");
                        setFilterTagId(undefined);
                        void loadFolder(activeAccount.id, "INBOX", { flag: "unread" });
                      }}
                    >
                      <T>Unread</T>
                    </Button>
                    <Button
                      size="xs"
                      variant={filterFlag === "starred" ? "secondary" : "ghost"}
                      className="w-full justify-start"
                      onClick={() => {
                        setFilterFlag("starred");
                        setFilterTagId(undefined);
                        void loadFolder(activeAccount.id, "INBOX", { flag: "starred" });
                      }}
                    >
                      <T>Starred</T>
                    </Button>
                    {accountFolders
                      .filter((f) => f.path !== "INBOX")
                      .map((folder) => (
                        <Button
                          key={folder.path}
                          size="xs"
                          variant={
                            !filterFlag && !filterTagId && selectedFolder === folder.path
                              ? "secondary"
                              : "ghost"
                          }
                          className="w-full justify-between"
                          onClick={() => {
                            setFilterFlag(undefined);
                            setFilterTagId(undefined);
                            setSelectedFolder(folder.path);
                            void loadFolder(activeAccount.id, folder.path);
                          }}
                        >
                          <span className="truncate">{folder.name}</span>
                          {folder.unread > 0 ? (
                            <span className="text-3xs text-muted-foreground">{folder.unread}</span>
                          ) : null}
                        </Button>
                      ))}
                  </div>
                  {snapshot.overview.tags.length > 0 ? (
                    <div className="space-y-0.5 border-t border-border pt-2">
                      {snapshot.overview.tags.map((tag) => (
                        <Button
                          key={tag.id}
                          size="xs"
                          variant={filterTagId === tag.id ? "secondary" : "ghost"}
                          className="w-full justify-start"
                          onClick={() => {
                            setFilterFlag(undefined);
                            setFilterTagId(tag.id);
                            void loadFolder(activeAccount.id, "INBOX", { tagId: tag.id });
                          }}
                        >
                          <TagIcon className="size-3" />
                          <span className="truncate">{tag.name}</span>
                        </Button>
                      ))}
                    </div>
                  ) : null}
                  {canManage ? (
                    <div className="flex gap-1 border-t border-border pt-2">
                      <Input
                        value={newFolderName}
                        onChange={(e) => setNewFolderName(e.target.value)}
                        placeholder={gt`New folder`}
                        className="h-7"
                      />
                      <Button
                        size="icon-xs"
                        variant="outline"
                        aria-label={gt`Create folder`}
                        disabled={!newFolderName.trim()}
                        onClick={async () => {
                          await runAction({
                            environmentId,
                            input: {
                              _tag: "apply",
                              change: {
                                kind: "folder-create",
                                accountId: activeAccount.id,
                                parentPath: null,
                                name: newFolderName.trim(),
                              },
                            },
                          });
                          setNewFolderName("");
                        }}
                      >
                        <FolderPlusIcon className="size-3.5" />
                      </Button>
                    </div>
                  ) : null}
                </div>

                {/* Thread list */}
                <div className="space-y-2 rounded-lg border border-border p-2">
                  <div className="flex gap-1">
                    <Input
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                      placeholder={gt`Search mail…`}
                      className="h-7"
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          void loadFolder(activeAccount.id, selectedFolder, {
                            query: searchQuery.trim() || undefined,
                            flag: filterFlag,
                            tagId: filterTagId,
                          });
                        }
                      }}
                    />
                    <Button
                      size="icon-xs"
                      variant="outline"
                      aria-label={gt`Refresh mail`}
                      disabled={busy}
                      onClick={() =>
                        void loadFolder(activeAccount.id, selectedFolder, {
                          query: searchQuery.trim() || undefined,
                          flag: filterFlag,
                          tagId: filterTagId,
                        })
                      }
                    >
                      {searchQuery.trim() ? (
                        <SearchIcon className="size-3.5" />
                      ) : (
                        <RefreshCwIcon className="size-3.5" />
                      )}
                    </Button>
                  </div>
                  <div className="max-h-96 space-y-1 overflow-y-auto">
                    {threads.length === 0 ? (
                      <p className="p-2 text-xs text-muted-foreground">
                        <T>Select a folder or click refresh to load messages.</T>
                      </p>
                    ) : (
                      threads.map((thread) => (
                        <button
                          key={thread.id}
                          type="button"
                          onClick={() => void openThread(thread)}
                          className={`w-full rounded-md border p-2 text-left text-xs transition ${
                            selectedThread?.id === thread.id
                              ? "border-primary bg-accent/60"
                              : "border-transparent hover:bg-accent/30"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-1">
                            <span className={`truncate ${thread.unread ? "font-semibold" : ""}`}>
                              {thread.from.name || thread.from.address}
                            </span>
                            {thread.starred ? <StarIcon className="size-3 shrink-0" /> : null}
                          </div>
                          <div className={`truncate ${thread.unread ? "font-medium" : ""}`}>
                            {thread.subject || gt`(No subject)`}
                          </div>
                          <div className="truncate text-2xs text-muted-foreground">
                            {thread.preview}
                          </div>
                        </button>
                      ))
                    )}
                    {nextCursor !== null ? (
                      <Button
                        size="xs"
                        variant="ghost"
                        className="w-full"
                        disabled={busy}
                        onClick={() =>
                          void loadFolder(activeAccount.id, selectedFolder, {
                            before: nextCursor,
                            query: searchQuery.trim() || undefined,
                            flag: filterFlag,
                            tagId: filterTagId,
                          })
                        }
                      >
                        <T>Load more</T>
                      </Button>
                    ) : null}
                  </div>
                </div>

                {/* Thread reader */}
                <div className="space-y-3 rounded-lg border border-border p-3">
                  {!selectedThread ? (
                    <p className="text-xs text-muted-foreground">
                      <T>Select a thread to read messages.</T>
                    </p>
                  ) : (
                    <>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
                        <h4 className="text-sm font-semibold">
                          {selectedThread.subject || gt`(No subject)`}
                        </h4>
                        {canManage ? (
                          <div className="flex items-center gap-1">
                            <Button
                              size="xs"
                              variant="outline"
                              onClick={() => {
                                const last = threadMessages[threadMessages.length - 1];
                                if (last) openComposer(last);
                              }}
                            >
                              <ReplyIcon className="size-3.5" />
                              <T>Reply</T>
                            </Button>
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt`Toggle star`}
                              onClick={() =>
                                void runAction({
                                  environmentId,
                                  input: {
                                    _tag: "apply",
                                    change: {
                                      kind: "flags",
                                      accountId: selectedThread.accountId,
                                      refs: [...selectedThread.refs],
                                      flagged: !selectedThread.starred,
                                    },
                                  },
                                })
                              }
                            >
                              <StarIcon className="size-3.5" />
                            </Button>
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt`Archive`}
                              onClick={() =>
                                void runAction({
                                  environmentId,
                                  input: {
                                    _tag: "apply",
                                    change: {
                                      kind: "archive",
                                      accountId: selectedThread.accountId,
                                      refs: [...selectedThread.refs],
                                    },
                                  },
                                })
                              }
                            >
                              <ArchiveIcon className="size-3.5" />
                            </Button>
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt`Move to trash`}
                              onClick={() =>
                                void runAction({
                                  environmentId,
                                  input: {
                                    _tag: "apply",
                                    change: {
                                      kind: "trash",
                                      accountId: selectedThread.accountId,
                                      refs: [...selectedThread.refs],
                                    },
                                  },
                                })
                              }
                            >
                              <Trash2Icon className="size-3.5" />
                            </Button>
                          </div>
                        ) : null}
                      </div>
                      <div className="max-h-80 space-y-3 overflow-y-auto">
                        {threadMessages.map((entry) => (
                          <div
                            key={`${entry.ref.folderPath}:${entry.ref.uid}`}
                            className="space-y-1.5 rounded-md border border-border/60 p-2.5 text-xs"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-1 text-muted-foreground">
                              <span className="font-medium text-foreground">
                                {entry.from.name
                                  ? `${entry.from.name} <${entry.from.address}>`
                                  : entry.from.address}
                              </span>
                              <span>{entry.at}</span>
                            </div>
                            <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed">
                              {entry.text}
                            </pre>
                            {entry.attachments.length > 0 ? (
                              <div className="flex flex-wrap gap-1 pt-1">
                                {entry.attachments.map((att) => (
                                  <Button
                                    key={`${att.part ?? att.name}-${att.size}`}
                                    size="xs"
                                    variant="outline"
                                    disabled={!att.part}
                                    onClick={() => {
                                      if (att.part) {
                                        void downloadAttachment(
                                          selectedThread.accountId,
                                          entry.ref,
                                          att.part,
                                        );
                                      }
                                    }}
                                  >
                                    <PaperclipIcon className="size-3" />
                                    {att.name}
                                  </Button>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    </>
                  )}
                </div>
              </div>
            )
          ) : tab === "rules" ? (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2 rounded-lg border border-border p-3">
                <h4 className="text-xs font-medium uppercase text-muted-foreground">
                  <T>Tags</T>
                </h4>
                {canManage ? (
                  <div className="flex gap-1.5">
                    <Input
                      value={newTagName}
                      onChange={(e) => setNewTagName(e.target.value)}
                      placeholder={gt`New tag name`}
                    />
                    <Button
                      size="xs"
                      disabled={!newTagName.trim()}
                      onClick={async () => {
                        await runAction({
                          environmentId,
                          input: {
                            _tag: "apply",
                            change: { kind: "tag-create", name: newTagName.trim(), hue: 210 },
                          },
                        });
                        setNewTagName("");
                      }}
                    >
                      <T>Add</T>
                    </Button>
                  </div>
                ) : null}
                {snapshot.overview.tags.map((tag) => (
                  <div
                    key={tag.id}
                    className="flex items-center justify-between rounded border border-border/60 px-2.5 py-1.5 text-xs"
                  >
                    <span>{tag.name}</span>
                    {canManage ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Delete tag`}
                        onClick={() =>
                          void runAction({
                            environmentId,
                            input: {
                              _tag: "apply",
                              change: { kind: "tag-delete", tagId: tag.id },
                            },
                          })
                        }
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
              <div className="space-y-2 rounded-lg border border-border p-3">
                <h4 className="text-xs font-medium uppercase text-muted-foreground">
                  <T>Sender & Domain Rules</T>
                </h4>
                {activeAccount && canManage ? (
                  <div className="space-y-1.5">
                    <Input
                      value={newRuleAddress}
                      onChange={(e) => setNewRuleAddress(e.target.value)}
                      placeholder={gt`Sender email or @domain.com`}
                    />
                    <div className="flex gap-1.5">
                      <Input
                        value={newRuleFolder}
                        onChange={(e) => setNewRuleFolder(e.target.value)}
                        placeholder={gt`Target folder path`}
                      />
                      <Button
                        size="xs"
                        disabled={!newRuleAddress.trim() || !newRuleFolder.trim()}
                        onClick={async () => {
                          const raw = newRuleAddress.trim().toLowerCase();
                          const change = raw.startsWith("@")
                            ? {
                                kind: "domain-rule-set",
                                accountId: activeAccount.id,
                                domain: raw.slice(1),
                                folderPath: newRuleFolder.trim(),
                              }
                            : {
                                kind: "rule-set",
                                accountId: activeAccount.id,
                                address: raw,
                                folderPath: newRuleFolder.trim(),
                              };
                          await runAction({
                            environmentId,
                            input: { _tag: "apply", change },
                          });
                          setNewRuleAddress("");
                          setNewRuleFolder("");
                        }}
                      >
                        <T>Save rule</T>
                      </Button>
                    </div>
                  </div>
                ) : null}
                {snapshot.overview.rules.map((rule) => (
                  <div
                    key={`${rule.accountId}:${rule.address}`}
                    className="flex items-center justify-between rounded border border-border/60 px-2.5 py-1.5 text-xs"
                  >
                    <span>
                      {rule.address} → {rule.folderPath}
                    </span>
                    {canManage ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Delete rule`}
                        onClick={() =>
                          void runAction({
                            environmentId,
                            input: {
                              _tag: "apply",
                              change: {
                                kind: "rule-set",
                                accountId: rule.accountId,
                                address: rule.address,
                                folderPath: null,
                              },
                            },
                          })
                        }
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                ))}
                {(snapshot.overview.domainRules ?? []).map((rule) => (
                  <div
                    key={`${rule.accountId}:@${rule.domain}`}
                    className="flex items-center justify-between rounded border border-border/60 px-2.5 py-1.5 text-xs"
                  >
                    <span>
                      @{rule.domain} → {rule.folderPath}
                    </span>
                    {canManage ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Delete domain rule`}
                        onClick={() =>
                          void runAction({
                            environmentId,
                            input: {
                              _tag: "apply",
                              change: {
                                kind: "domain-rule-set",
                                accountId: rule.accountId,
                                domain: rule.domain,
                                folderPath: null,
                              },
                            },
                          })
                        }
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2 rounded-lg border border-border p-3">
                <h4 className="text-xs font-medium uppercase text-muted-foreground">
                  <T>Templates</T>
                </h4>
                {canManage ? (
                  <div className="space-y-1.5">
                    <Input
                      value={tplName}
                      onChange={(e) => setTplName(e.target.value)}
                      placeholder={gt`Template name`}
                    />
                    <Input
                      value={tplSubject}
                      onChange={(e) => setTplSubject(e.target.value)}
                      placeholder={gt`Default subject`}
                    />
                    <Textarea
                      value={tplText}
                      onChange={(e) => setTplText(e.target.value)}
                      placeholder={gt`Template body`}
                      rows={3}
                    />
                    <div className="flex flex-wrap items-center gap-1">
                      {TEMPLATE_DESIGNS.map((entry) => (
                        <Button
                          key={entry.value}
                          size="xs"
                          variant={tplDesign === entry.value ? "secondary" : "outline"}
                          onClick={() => setTplDesign(entry.value)}
                        >
                          {messages(entry.label)}
                        </Button>
                      ))}
                      <Input
                        value={tplColor}
                        onChange={(e) => setTplColor(e.target.value)}
                        className="h-7 w-24"
                      />
                    </div>
                    <Button
                      size="xs"
                      disabled={!tplName.trim()}
                      onClick={async () => {
                        await runAction({
                          environmentId,
                          input: {
                            _tag: "saveTemplate",
                            id: null,
                            name: tplName.trim(),
                            subject: tplSubject,
                            text: tplText,
                            design: tplDesign,
                            color: tplColor.trim() || "#7c5cbf",
                          },
                        });
                        setTplName("");
                        setTplSubject("");
                        setTplText("");
                      }}
                    >
                      <T>Save template</T>
                    </Button>
                  </div>
                ) : null}
                {snapshot.templates.templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="flex items-center justify-between rounded border border-border/60 px-2.5 py-1.5 text-xs"
                  >
                    <div>
                      <div className="font-medium">{tpl.name}</div>
                      <div className="text-muted-foreground">{tpl.subject}</div>
                    </div>
                    {canManage ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Delete template`}
                        onClick={() =>
                          void runAction({
                            environmentId,
                            input: { _tag: "removeTemplate", id: tpl.id },
                          })
                        }
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>

              <div className="space-y-2 rounded-lg border border-border p-3">
                <h4 className="text-xs font-medium uppercase text-muted-foreground">
                  <T>Signatures</T>
                </h4>
                {canManage ? (
                  <div className="space-y-1.5">
                    <Input
                      value={sigName}
                      onChange={(e) => setSigName(e.target.value)}
                      placeholder={gt`Signature name`}
                    />
                    <Textarea
                      value={sigText}
                      onChange={(e) => setSigText(e.target.value)}
                      placeholder={gt`Signature text`}
                      rows={3}
                    />
                    <Button
                      size="xs"
                      disabled={!sigName.trim()}
                      onClick={async () => {
                        await runAction({
                          environmentId,
                          input: {
                            _tag: "saveSignature",
                            id: null,
                            name: sigName.trim(),
                            text: sigText,
                          },
                        });
                        setSigName("");
                        setSigText("");
                      }}
                    >
                      <T>Save signature</T>
                    </Button>
                  </div>
                ) : null}
                {snapshot.templates.signatures.map((sig) => (
                  <div
                    key={sig.id}
                    className="flex items-center justify-between rounded border border-border/60 px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium">{sig.name}</div>
                      <div className="truncate text-muted-foreground">{sig.text}</div>
                    </div>
                    <div className="flex items-center gap-1">
                      {activeAccount && canManage ? (
                        <Button
                          size="xs"
                          variant="outline"
                          onClick={() =>
                            void runAction({
                              environmentId,
                              input: {
                                _tag: "setDefaultSignature",
                                accountId: activeAccount.id,
                                signatureId: sig.id,
                              },
                            })
                          }
                        >
                          <T>Default</T>
                        </Button>
                      ) : null}
                      {canManage ? (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Delete signature`}
                          onClick={() =>
                            void runAction({
                              environmentId,
                              input: { _tag: "removeSignature", id: sig.id },
                            })
                          }
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}

      {/* Add mailbox dialog */}
      {addingAccount ? (
        <Dialog open onOpenChange={(open) => !open && setAddingAccount(false)}>
          <DialogPopup className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                <T>Connect email mailbox</T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-2.5">
                <div className="flex gap-1.5">
                  <Input
                    value={accAddress}
                    onChange={(e) => setAccAddress(e.target.value)}
                    placeholder={gt`Email address`}
                  />
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void detectSettings()}
                  >
                    <T>Detect</T>
                  </Button>
                </div>
                {detectHint ? <p className="text-xs text-muted-foreground">{detectHint}</p> : null}
                <Input
                  value={accName}
                  onChange={(e) => setAccName(e.target.value)}
                  placeholder={gt`Display name (optional)`}
                />
                <Input
                  value={accUsername}
                  onChange={(e) => setAccUsername(e.target.value)}
                  placeholder={gt`Username (defaults to email address)`}
                />
                <Input
                  type="password"
                  value={accPassword}
                  onChange={(e) => setAccPassword(e.target.value)}
                  placeholder={gt`Password or app password`}
                />
                <div className="grid grid-cols-3 gap-1.5">
                  <Input
                    value={imapHost}
                    onChange={(e) => setImapHost(e.target.value)}
                    placeholder={gt`IMAP host`}
                    className="col-span-2"
                  />
                  <Input
                    value={imapPort}
                    onChange={(e) => setImapPort(e.target.value)}
                    placeholder={gt`Port`}
                  />
                </div>
                <div className="flex gap-1">
                  {SECURITY_OPTIONS.map((opt) => (
                    <Button
                      key={`imap-${opt.value}`}
                      size="xs"
                      variant={imapSec === opt.value ? "secondary" : "outline"}
                      onClick={() => setImapSec(opt.value)}
                    >
                      <T>
                        IMAP <Var>{messages(opt.label)}</Var>
                      </T>
                    </Button>
                  ))}
                </div>
                <div className="grid grid-cols-3 gap-1.5">
                  <Input
                    value={smtpHost}
                    onChange={(e) => setSmtpHost(e.target.value)}
                    placeholder={gt`SMTP host`}
                    className="col-span-2"
                  />
                  <Input
                    value={smtpPort}
                    onChange={(e) => setSmtpPort(e.target.value)}
                    placeholder={gt`Port`}
                  />
                </div>
                <div className="flex gap-1">
                  {SECURITY_OPTIONS.map((opt) => (
                    <Button
                      key={`smtp-${opt.value}`}
                      size="xs"
                      variant={smtpSec === opt.value ? "secondary" : "outline"}
                      onClick={() => setSmtpSec(opt.value)}
                    >
                      <T>
                        SMTP <Var>{messages(opt.label)}</Var>
                      </T>
                    </Button>
                  ))}
                </div>
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={() => setAddingAccount(false)}>
                <T>Cancel</T>
              </Button>
              <Button
                disabled={
                  busy || !accAddress.trim() || !accPassword || !imapHost.trim() || !smtpHost.trim()
                }
                onClick={() => void saveAccount()}
              >
                <T>Connect</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {/* Compose dialog */}
      {composing && activeAccount ? (
        <Dialog open onOpenChange={(open) => !open && setComposing(false)}>
          <DialogPopup className="sm:max-w-lg">
            <DialogHeader>
              <DialogTitle>
                <T>Compose email</T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-2.5">
                <Input
                  value={composeFrom}
                  onChange={(e) => setComposeFrom(e.target.value)}
                  placeholder={gt`From`}
                />
                <Input
                  value={composeTo}
                  onChange={(e) => setComposeTo(e.target.value)}
                  placeholder={gt`To (comma-separated)`}
                />
                <Input
                  value={composeCc}
                  onChange={(e) => setComposeCc(e.target.value)}
                  placeholder={gt`Cc (optional)`}
                />
                <Input
                  value={composeSubject}
                  onChange={(e) => setComposeSubject(e.target.value)}
                  placeholder={gt`Subject`}
                />
                <Textarea
                  value={composeText}
                  onChange={(e) => setComposeText(e.target.value)}
                  placeholder={gt`Write your message…`}
                  rows={6}
                />
                {snapshot.templates.templates.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {snapshot.templates.templates.map((tpl) => (
                      <Button
                        key={tpl.id}
                        size="xs"
                        variant="outline"
                        onClick={() => {
                          if (!composeSubject) setComposeSubject(tpl.subject);
                          setComposeText(tpl.text);
                        }}
                      >
                        {tpl.name}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={() => setComposing(false)}>
                <T>Cancel</T>
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => void sendOrDraft(true)}>
                <T>Save draft</T>
              </Button>
              <Button disabled={busy || !composeTo.trim()} onClick={() => void sendOrDraft(false)}>
                <T>Send</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </div>
  );
}

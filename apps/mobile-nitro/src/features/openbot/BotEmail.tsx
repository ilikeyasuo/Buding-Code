import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotEmailMessage,
  OpenBotEmailMessageRef,
  OpenBotEmailPictureType,
  OpenBotEmailRewrite,
  OpenBotEmailSecurity,
  OpenBotEmailSuggestedReply,
  OpenBotEmailTemplatePicture,
  OpenBotEmailThreadSummary,
} from "@t3tools/contracts/openbotEmail";
import { T3UIKit } from "app-t3uikit";
import * as Base64 from "effect/encoding/Base64";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Image, Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { copyText, t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { imageLoaderFor } from "../../ui/RemoteImage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

const ALL_INBOXES_ID = "__all__";
const EMAIL_PICTURE_TYPES: readonly OpenBotEmailPictureType[] = [
  "image/jpeg",
  "image/png",
  "image/gif",
];
const MAX_EMAIL_PICTURE_BYTES = 700_000;

let emailMediaPicker: T3UIKit | undefined;

async function pickEmailPicture(): Promise<{
  readonly type: OpenBotEmailPictureType;
  readonly data: string;
} | null> {
  emailMediaPicker ??= new T3UIKit();
  const result = await emailMediaPicker.pickMedia({
    selectionLimit: 1,
    includeVideos: false,
    maxImageBytes: MAX_EMAIL_PICTURE_BYTES,
    maxImageEdge: 1024,
    imageMimeTypes: [...EMAIL_PICTURE_TYPES],
    maxVideoBytes: 0,
    shutterLabel: "",
    recordingLabel: "",
    startVideoLabel: "",
    stopVideoLabel: "",
  });
  const picked = result.attachments[0];
  if (picked === undefined) return null;
  const bytes = await t3Platform().readCacheFileBytes(picked.path);
  void t3Platform()
    .removeCacheFiles(picked.path)
    .catch(() => undefined);
  if (bytes.byteLength === 0 || bytes.byteLength > MAX_EMAIL_PICTURE_BYTES) return null;
  const type =
    EMAIL_PICTURE_TYPES.find((candidate) => candidate === picked.mimeType) ?? "image/jpeg";
  return { type, data: Base64.encode(new Uint8Array(bytes)) };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function BotEmail({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  return (
    <GroupedSection title={m(msg("Email Center"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <EmailContent environmentId={environmentId} />
      </View>
    </GroupedSection>
  );
}

function EmailContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const email = useAtomValue(serverEnvironment.openbotEmail({ environmentId, input: {} }));
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotEmailAction.permissionAtom(environmentId),
  );

  const [subTab, setSubTab] = useState<"mail" | "templates" | "signatures" | "bots" | "account">(
    "mail",
  );
  const [selectedAccountId, setSelectedAccountId] = useState<string>("");
  const [selectedFolder, setSelectedFolder] = useState<string>("INBOX");
  const [threads, setThreads] = useState<readonly OpenBotEmailThreadSummary[]>([]);
  const [selectedThread, setSelectedThread] = useState<OpenBotEmailThreadSummary | null>(null);
  const [threadMessages, setThreadMessages] = useState<readonly OpenBotEmailMessage[]>([]);
  const [busy, setBusy] = useState(false);

  // Add account state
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
  const [accountFormRev, setAccountFormRev] = useState(0);

  // Compose & Drafts & AI Suggest state
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [bcc, setBcc] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [replyTo, setReplyTo] = useState<OpenBotEmailMessageRef | null>(null);
  const [activeDraftRef, setActiveDraftRef] = useState<OpenBotEmailMessageRef | null>(null);
  const [suggestInstruction, setSuggestInstruction] = useState("");
  const [suggestions, setSuggestions] = useState<readonly OpenBotEmailSuggestedReply[]>([]);
  const [composeRev, setComposeRev] = useState(0);
  const [loadedPictures, setLoadedPictures] = useState<Record<string, string>>({});
  const [deepLinkUrl, setDeepLinkUrl] = useState("");
  const [deepLinkRev, setDeepLinkRev] = useState(0);
  const [attachmentBotId, setAttachmentBotId] = useState("");

  // Templates & Signatures & Account Edit state
  const [tplName, setTplName] = useState("");
  const [tplSubject, setTplSubject] = useState("");
  const [tplText, setTplText] = useState("");
  const [tplLogo, setTplLogo] = useState<OpenBotEmailTemplatePicture | null>(null);
  const [tplPicture, setTplPicture] = useState<OpenBotEmailTemplatePicture | null>(null);
  const [tplFormRev, setTplFormRev] = useState(0);
  const [sigName, setSigName] = useState("");
  const [sigText, setSigText] = useState("");
  const [cardFullName, setCardFullName] = useState("");
  const [cardJobTitle, setCardJobTitle] = useState("");
  const [cardLines, setCardLines] = useState("");
  const [cardLogo, setCardLogo] = useState<OpenBotEmailTemplatePicture | null>(null);
  const [sigFormRev, setSigFormRev] = useState(0);
  const [editAccountName, setEditAccountName] = useState("");
  const [editAccountCatchAll, setEditAccountCatchAll] = useState(false);

  const snapshot = AsyncResult.getOrElse(email, () => null);
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const accounts = snapshot?.overview.accounts ?? [];
  const templates = snapshot?.templates.templates ?? [];
  const signatures = snapshot?.templates.signatures ?? [];
  const signatureCards = snapshot?.signatureCards ?? [];
  const defaultSignatures = snapshot?.templates.defaults ?? [];
  const agentSendModes = snapshot?.agentSendModes ?? {};
  const isAllInboxes = selectedAccountId === ALL_INBOXES_ID;
  const account =
    accounts.find((a) => a.id === selectedAccountId) ??
    accounts.find((a) => a.id === snapshot?.overview.defaultAccountId) ??
    accounts[0] ??
    null;
  const effectiveAttachmentBotId = bots.some((b) => b.id === attachmentBotId)
    ? attachmentBotId
    : (bots[0]?.id ?? "");
  const accountAddressById = new Map(accounts.map((acc) => [acc.id, acc.address]));
  const folders = (snapshot?.overview.folders ?? []).filter(
    (f) => account && f.accountId === account.id && f.selectable,
  );

  const loadAllInboxes = () => {
    if (accounts.length === 0) return;
    setBusy(true);
    setSelectedFolder("INBOX");
    void Promise.all(
      accounts.map((acc) =>
        runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
          environmentId,
          input: { _tag: "list", accountId: acc.id, folderPath: "INBOX" },
        }),
      ),
    ).then((results) => {
      setBusy(false);
      const merged: OpenBotEmailThreadSummary[] = [];
      for (const res of results) {
        if (res._tag === "Success" && res.value._tag === "listed") {
          merged.push(...res.value.threads);
        } else if (res._tag !== "Success") {
          reportOpenBotFailure(m(msg("Email Center")), res, m);
        }
      }
      merged.sort((left, right) => right.at.localeCompare(left.at));
      setThreads(merged);
    });
  };

  const handleOpenDeepLink = () => {
    const trimmed = deepLinkUrl.trim();
    if (!trimmed) return;
    setBusy(true);
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
      environmentId,
      input: { _tag: "resolveDeepLink", url: trimmed },
    }).then((res) => {
      setBusy(false);
      if (res._tag !== "Success") {
        reportOpenBotFailure(m(msg("Email Center")), res, m);
        return;
      }
      if (res.value._tag === "deepLink") {
        if (!res.value.ok || !res.value.accountId) {
          alert(
            m(msg("Open email link")),
            res.value.error ?? m(msg("Could not resolve email link.")),
          );
          return;
        }
        const refs =
          res.value.threadRefs && res.value.threadRefs.length > 0
            ? res.value.threadRefs
            : res.value.ref
              ? [res.value.ref]
              : [];
        if (refs.length === 0) {
          alert(m(msg("Open email link")), m(msg("No message found for this link.")));
          return;
        }
        setDeepLinkUrl("");
        setDeepLinkRev((rev) => rev + 1);
        openThreadDetail({
          id: res.value.messageId ?? `${res.value.accountId}:${refs[0]!.uid}`,
          accountId: res.value.accountId,
          folderPath: refs[0]!.folderPath,
          subject: "",
          from: { name: "", address: "" },
          preview: "",
          at: "",
          unread: false,
          starred: false,
          attachments: false,
          noReply: false,
          tagIds: [],
          count: refs.length,
          refs: [...refs],
        });
      }
    });
  };

  const handleCopyMessageLink = (accountId: string, ref: OpenBotEmailMessageRef) => {
    setBusy(true);
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
      environmentId,
      input: { _tag: "messageLink", accountId, ref },
    }).then((res) => {
      setBusy(false);
      if (res._tag !== "Success") {
        reportOpenBotFailure(m(msg("Copy email link")), res, m);
        return;
      }
      if (res.value._tag === "messageLink") {
        const link = res.value.webUrl ?? res.value.openbotUrl;
        if (res.value.ok && link) {
          copyText(link);
          alert(m(msg("Email link copied")), link);
        } else {
          alert(
            m(msg("Copy email link")),
            res.value.error ?? m(msg("Could not create email link.")),
          );
        }
      }
    });
  };

  const handleSaveAttachmentToWorkspace = (
    accountId: string,
    ref: OpenBotEmailMessageRef,
    part?: string,
  ) => {
    if (!effectiveAttachmentBotId) return;
    setBusy(true);
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
      environmentId,
      input: {
        _tag: "saveAttachmentToWorkspace",
        agentId: effectiveAttachmentBotId,
        accountId,
        ref,
        ...(part ? { part } : {}),
      },
    }).then((res) => {
      setBusy(false);
      if (res._tag !== "Success") {
        reportOpenBotFailure(m(msg("Save attachment")), res, m);
        return;
      }
      if (res.value._tag === "savedAttachments") {
        if (res.value.ok) {
          alert(
            m(msg("Saved to workspace")),
            res.value.saved.length > 0
              ? res.value.saved.join("\n")
              : m(msg("Attachment saved to bot workspace.")),
          );
        } else {
          alert(
            m(msg("Save attachment")),
            res.value.error ?? m(msg("Could not save attachment to workspace.")),
          );
        }
      }
    });
  };

  const loadFolder = (accountId: string, folderPath: string) => {
    setBusy(true);
    setSelectedFolder(folderPath);
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
      environmentId,
      input: { _tag: "list", accountId, folderPath },
    }).then((res) => {
      setBusy(false);
      if (res._tag === "Success" && res.value._tag === "listed") {
        setThreads(res.value.threads);
      } else if (res._tag !== "Success") {
        reportOpenBotFailure(m(msg("Email Center")), res, m);
      }
    });
  };

  const openThreadDetail = (thread: OpenBotEmailThreadSummary) => {
    setSelectedThread(thread);
    setThreadMessages([]);
    setBusy(true);
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
      environmentId,
      input: { _tag: "thread", accountId: thread.accountId, refs: [...thread.refs] },
    }).then((res) => {
      setBusy(false);
      if (res._tag === "Success" && res.value._tag === "thread") {
        setThreadMessages(res.value.messages);
        if (thread.unread) {
          void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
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
      } else if (res._tag !== "Success") {
        reportOpenBotFailure(m(msg("Email Center")), res, m);
      }
    });
  };

  const startReply = (message: OpenBotEmailMessage, all: boolean) => {
    if (!account) return;
    const own = new Set(
      [account.address, ...account.aliases].map((address) => address.toLowerCase()),
    );
    if (all) {
      const toList = [message.from, ...message.to]
        .map((p) => p.address)
        .filter((address) => !own.has(address.toLowerCase()));
      const uniqueTo = [...new Set(toList)];
      const ccList = message.cc
        .map((p) => p.address)
        .filter(
          (address) =>
            !own.has(address.toLowerCase()) &&
            !uniqueTo.some((item) => item.toLowerCase() === address.toLowerCase()),
        );
      setTo(uniqueTo.join(", ") || message.from.address);
      setCc([...new Set(ccList)].join(", "));
    } else {
      setTo(message.from.address);
      setCc("");
    }
    setSubject(
      message.subject.toLowerCase().startsWith("re:") ? message.subject : `Re: ${message.subject}`,
    );
    setReplyTo(message.ref);
    setComposeRev((prev) => prev + 1);
    setSelectedThread(null);
    setThreadMessages([]);
  };

  const applyThreadAction = (
    change:
      | { kind: "archive"; accountId: string; refs: OpenBotEmailMessageRef[] }
      | { kind: "trash"; accountId: string; refs: OpenBotEmailMessageRef[] }
      | { kind: "flags"; accountId: string; refs: OpenBotEmailMessageRef[]; seen: boolean },
  ) => {
    setBusy(true);
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
      environmentId,
      input: { _tag: "apply", change },
    }).then((res) => {
      setBusy(false);
      if (res._tag !== "Success") {
        reportOpenBotFailure(m(msg("Email Center")), res, m);
      } else {
        setSelectedThread(null);
        setThreadMessages([]);
        if (account) loadFolder(account.id, selectedFolder);
      }
    });
  };

  const detectAccount = () => {
    if (!accAddress.trim()) return;
    setBusy(true);
    setDetectHint(null);
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
      environmentId,
      input: { _tag: "detect", address: accAddress.trim() },
    }).then((res) => {
      setBusy(false);
      if (res._tag === "Success" && res.value._tag === "detected") {
        if (!accUsername.trim()) setAccUsername(accAddress.trim());
        if (res.value.imap) {
          setImapHost(res.value.imap.host);
          setImapPort(String(res.value.imap.port));
          setImapSec(res.value.imap.security);
        }
        if (res.value.smtp) {
          setSmtpHost(res.value.smtp.host);
          setSmtpPort(String(res.value.smtp.port));
          setSmtpSec(res.value.smtp.security);
        }
        setAccountFormRev((prev) => prev + 1);
        if (res.value.auth === "oauth-only") {
          setDetectHint(m(msg("This provider requires OAuth sign-in.")));
        } else if (res.value.auth === "app-password") {
          setDetectHint(m(msg("App-specific password required.")));
        } else if (res.value.imap) {
          setDetectHint(m(msg("Server settings detected.")));
        } else {
          setDetectHint(m(msg("Enter IMAP and SMTP settings manually.")));
        }
      } else if (res._tag !== "Success") {
        reportOpenBotFailure(m(msg("Email Center")), res, m);
      }
    });
  };

  const loadPicture = (picId: string) => {
    setBusy(true);
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
      environmentId,
      input: { _tag: "picture", id: picId },
    }).then((res) => {
      setBusy(false);
      if (
        res._tag === "Success" &&
        res.value._tag === "pictureData" &&
        res.value.ok &&
        res.value.type &&
        res.value.dataBase64
      ) {
        const uri = `data:${res.value.type};base64,${res.value.dataBase64}`;
        setLoadedPictures((prev) => ({ ...prev, [picId]: uri }));
      } else if (res._tag !== "Success") {
        reportOpenBotFailure(m(msg("Email Center")), res, m);
      } else {
        alert(m(msg("Email Center")), m(msg("Could not load image.")));
      }
    });
  };

  const uploadPicture = async (): Promise<OpenBotEmailTemplatePicture | null> => {
    const picked = await pickEmailPicture();
    if (!picked) return null;
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
      environmentId,
      input: { _tag: "addPicture", type: picked.type, data: picked.data },
    }).finally(() => setBusy(false));
    if (
      res._tag === "Success" &&
      res.value._tag === "picture" &&
      res.value.ok &&
      res.value.picture
    ) {
      const pic = res.value.picture;
      setLoadedPictures((prev) => ({
        ...prev,
        [pic.id]: `data:${picked.type};base64,${picked.data}`,
      }));
      return pic;
    }
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Email Center")), res, m);
    } else {
      alert(
        m(msg("Email Center")),
        res.value._tag === "picture" && res.value.error
          ? res.value.error
          : m(msg("Could not upload picture.")),
      );
    }
    return null;
  };

  const submitAccount = () => {
    if (!accAddress.trim() || !accPassword || !imapHost.trim() || !smtpHost.trim()) return;
    setBusy(true);
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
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
    }).then((res) => {
      setBusy(false);
      if (res._tag !== "Success") {
        reportOpenBotFailure(m(msg("Email Center")), res, m);
      } else if (res.value._tag === "account" && res.value.ok && res.value.account) {
        setSelectedAccountId(res.value.account.id);
        setAddingAccount(false);
        setAccAddress("");
        setAccName("");
        setAccUsername("");
        setAccPassword("");
        setImapHost("");
        setSmtpHost("");
        setDetectHint(null);
        setAccountFormRev((prev) => prev + 1);
      }
    });
  };

  return (
    <View layout={{ gap: 10 }}>
      <View
        layout={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center" }}
      >
        <Text color={theme.foreground} fontSize={13}>
          {m(msg("Enable Email Center"))}
        </Text>
        <Button
          compact
          tone={snapshot?.enabled ? "primary" : "secondary"}
          label={snapshot?.enabled ? m(msg("On")) : m(msg("Off"))}
          disabled={!canManage}
          onPress={() => {
            void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
              environmentId,
              input: { _tag: "setSettings", enabled: !snapshot?.enabled },
            }).then((res) => {
              if (res._tag !== "Success") reportOpenBotFailure(m(msg("Email Center")), res, m);
            });
          }}
        />
      </View>

      {snapshot?.enabled ? (
        <View layout={{ gap: 10 }}>
          {canManage ? (
            <Button
              compact
              tone="secondary"
              label={addingAccount ? m(msg("Cancel")) : m(msg("Add email account"))}
              onPress={() => setAddingAccount((prev) => !prev)}
            />
          ) : null}

          {addingAccount && canManage ? (
            <View layout={{ gap: 6 }}>
              <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                {m(msg("Connect mailbox"))}
              </Text>
              <TextInput
                key={`acc-addr-${accountFormRev}`}
                defaultValue={accAddress}
                placeholder={m(msg("Email address"))}
                onTextChanged={(event) => setAccAddress(event.text)}
                layout={{ minHeight: 34 }}
              />
              <Button
                compact
                tone="secondary"
                disabled={busy || !accAddress.trim()}
                label={m(msg("Detect server settings"))}
                onPress={detectAccount}
              />
              {detectHint ? (
                <Text color={theme.secondary} fontSize={12}>
                  {detectHint}
                </Text>
              ) : null}
              <TextInput
                key={`acc-name-${accountFormRev}`}
                defaultValue={accName}
                placeholder={m(msg("Display name"))}
                onTextChanged={(event) => setAccName(event.text)}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                key={`acc-user-${accountFormRev}`}
                defaultValue={accUsername}
                placeholder={m(msg("Username (optional)"))}
                onTextChanged={(event) => setAccUsername(event.text)}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                key={`acc-pass-${accountFormRev}`}
                defaultValue={accPassword}
                placeholder={m(msg("Password or app password"))}
                onTextChanged={(event) => setAccPassword(event.text)}
                layout={{ minHeight: 34 }}
              />
              <View layout={{ flexDirection: "row", gap: 6 }}>
                <TextInput
                  key={`imap-host-${accountFormRev}`}
                  defaultValue={imapHost}
                  placeholder={m(msg("IMAP host"))}
                  onTextChanged={(event) => setImapHost(event.text)}
                  layout={{ flex: 1, minHeight: 34 }}
                />
                <TextInput
                  key={`imap-port-${accountFormRev}`}
                  defaultValue={imapPort}
                  placeholder={m(msg("Port"))}
                  onTextChanged={(event) => setImapPort(event.text)}
                  layout={{ width: 72, minHeight: 34 }}
                />
              </View>
              <View layout={{ flexDirection: "row", gap: 6 }}>
                <Button
                  compact
                  tone={imapSec === "tls" ? "primary" : "secondary"}
                  label={m(msg("IMAP TLS"))}
                  onPress={() => setImapSec("tls")}
                />
                <Button
                  compact
                  tone={imapSec === "starttls" ? "primary" : "secondary"}
                  label={m(msg("IMAP STARTTLS"))}
                  onPress={() => setImapSec("starttls")}
                />
              </View>
              <View layout={{ flexDirection: "row", gap: 6 }}>
                <TextInput
                  key={`smtp-host-${accountFormRev}`}
                  defaultValue={smtpHost}
                  placeholder={m(msg("SMTP host"))}
                  onTextChanged={(event) => setSmtpHost(event.text)}
                  layout={{ flex: 1, minHeight: 34 }}
                />
                <TextInput
                  key={`smtp-port-${accountFormRev}`}
                  defaultValue={smtpPort}
                  placeholder={m(msg("Port"))}
                  onTextChanged={(event) => setSmtpPort(event.text)}
                  layout={{ width: 72, minHeight: 34 }}
                />
              </View>
              <View layout={{ flexDirection: "row", gap: 6 }}>
                <Button
                  compact
                  tone={smtpSec === "tls" ? "primary" : "secondary"}
                  label={m(msg("SMTP TLS"))}
                  onPress={() => setSmtpSec("tls")}
                />
                <Button
                  compact
                  tone={smtpSec === "starttls" ? "primary" : "secondary"}
                  label={m(msg("SMTP STARTTLS"))}
                  onPress={() => setSmtpSec("starttls")}
                />
              </View>
              <Button
                compact
                disabled={
                  busy || !accAddress.trim() || !accPassword || !imapHost.trim() || !smtpHost.trim()
                }
                label={m(msg("Connect account"))}
                onPress={submitAccount}
              />
            </View>
          ) : null}

          {accounts.length === 0 ? (
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("No mailboxes connected yet. Add an IMAP/SMTP account above."))}
            </Text>
          ) : (
            <View layout={{ gap: 8 }}>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                <Button
                  compact
                  tone={isAllInboxes ? "primary" : "secondary"}
                  label={m(msg("All inboxes"))}
                  onPress={() => {
                    setSelectedAccountId(ALL_INBOXES_ID);
                    setSelectedThread(null);
                    setThreadMessages([]);
                    loadAllInboxes();
                  }}
                />
                {accounts.map((acc) => (
                  <Button
                    key={acc.id}
                    compact
                    tone={!isAllInboxes && account?.id === acc.id ? "primary" : "secondary"}
                    label={acc.address}
                    onPress={() => {
                      setSelectedAccountId(acc.id);
                      setEditAccountName(acc.name);
                      setEditAccountCatchAll(Boolean(acc.catchAll));
                      setThreads([]);
                      setSelectedThread(null);
                      setThreadMessages([]);
                    }}
                  />
                ))}
              </View>

              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {(
                  [
                    { id: "mail", label: m(msg("Mail")) },
                    { id: "templates", label: m(msg("Templates")) },
                    { id: "signatures", label: m(msg("Signatures")) },
                    { id: "bots", label: m(msg("Bot modes")) },
                    { id: "account", label: m(msg("Account")) },
                  ] as const
                ).map((item) => (
                  <Button
                    key={item.id}
                    compact
                    tone={subTab === item.id ? "primary" : "secondary"}
                    label={item.label}
                    onPress={() => {
                      setSubTab(item.id);
                      if (item.id === "account" && account) {
                        setEditAccountName(account.name);
                        setEditAccountCatchAll(Boolean(account.catchAll));
                      }
                    }}
                  />
                ))}
              </View>

              {subTab === "templates" ? (
                <View layout={{ gap: 8 }}>
                  {templates.map((tpl) => {
                    const logoUri = tpl.logo ? loadedPictures[tpl.logo.id] : undefined;
                    const pictureUri = tpl.picture ? loadedPictures[tpl.picture.id] : undefined;
                    return (
                      <View key={tpl.id} layout={{ gap: 6, paddingVertical: 4 }}>
                        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                          {tpl.name}
                        </Text>
                        <Text color={theme.secondary} fontSize={12}>
                          {tpl.subject}
                        </Text>
                        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          <Button
                            compact
                            tone="secondary"
                            label={m(msg("Use in compose"))}
                            onPress={() => {
                              setSubject(tpl.subject);
                              setBody(tpl.text);
                              setComposeRev((prev) => prev + 1);
                              setSubTab("mail");
                            }}
                          />
                          {tpl.logo ? (
                            <Button
                              compact
                              tone="secondary"
                              disabled={busy}
                              label={logoUri ? m(msg("Logo loaded")) : m(msg("Read logo"))}
                              onPress={() => {
                                if (tpl.logo) loadPicture(tpl.logo.id);
                              }}
                            />
                          ) : null}
                          {tpl.picture ? (
                            <Button
                              compact
                              tone="secondary"
                              disabled={busy}
                              label={pictureUri ? m(msg("Image loaded")) : m(msg("Read image"))}
                              onPress={() => {
                                if (tpl.picture) loadPicture(tpl.picture.id);
                              }}
                            />
                          ) : null}
                          {canManage ? (
                            <Button
                              compact
                              tone="danger"
                              disabled={busy}
                              label={m(msg("Delete"))}
                              onPress={() => {
                                setBusy(true);
                                void runAtomCommand(
                                  appAtomRegistry,
                                  serverEnvironment.openbotEmailAction,
                                  {
                                    environmentId,
                                    input: { _tag: "removeTemplate", id: tpl.id },
                                  },
                                ).then((res) => {
                                  setBusy(false);
                                  if (res._tag !== "Success") {
                                    reportOpenBotFailure(m(msg("Email Center")), res, m);
                                  }
                                });
                              }}
                            />
                          ) : null}
                        </View>
                        {logoUri ? (
                          <Image
                            image={imageLoaderFor(logoUri)}
                            resizeMode="contain"
                            layout={{ width: 112, height: 48 }}
                            style={{ cornerRadius: 6 }}
                          />
                        ) : null}
                        {pictureUri ? (
                          <Image
                            image={imageLoaderFor(pictureUri)}
                            resizeMode="contain"
                            layout={{ width: "100%", height: 140 }}
                            style={{ cornerRadius: 8 }}
                          />
                        ) : null}
                      </View>
                    );
                  })}
                  {canManage ? (
                    <View key={`tpl-form-${tplFormRev}`} layout={{ gap: 6 }}>
                      <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                        {m(msg("New template"))}
                      </Text>
                      <TextInput
                        defaultValue={tplName}
                        placeholder={m(msg("Template name"))}
                        onTextChanged={(event) => setTplName(event.text)}
                        layout={{ minHeight: 34 }}
                      />
                      <TextInput
                        defaultValue={tplSubject}
                        placeholder={m(msg("Subject"))}
                        onTextChanged={(event) => setTplSubject(event.text)}
                        layout={{ minHeight: 34 }}
                      />
                      <TextInput
                        defaultValue={tplText}
                        placeholder={m(msg("Template body"))}
                        onTextChanged={(event) => setTplText(event.text)}
                        layout={{ minHeight: 44 }}
                      />
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label={tplLogo ? m(msg("Change logo")) : m(msg("Add logo"))}
                          onPress={() => {
                            void uploadPicture().then((pic) => {
                              if (pic) setTplLogo(pic);
                            });
                          }}
                        />
                        {tplLogo ? (
                          <Button
                            compact
                            tone="danger"
                            disabled={busy}
                            label={m(msg("Remove logo"))}
                            onPress={() => setTplLogo(null)}
                          />
                        ) : null}
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label={tplPicture ? m(msg("Change picture")) : m(msg("Add picture"))}
                          onPress={() => {
                            void uploadPicture().then((pic) => {
                              if (pic) setTplPicture(pic);
                            });
                          }}
                        />
                        {tplPicture ? (
                          <Button
                            compact
                            tone="danger"
                            disabled={busy}
                            label={m(msg("Remove picture"))}
                            onPress={() => setTplPicture(null)}
                          />
                        ) : null}
                      </View>
                      {tplLogo && loadedPictures[tplLogo.id] ? (
                        <Image
                          image={imageLoaderFor(loadedPictures[tplLogo.id]!)}
                          resizeMode="contain"
                          layout={{ width: 112, height: 48 }}
                          style={{ cornerRadius: 6 }}
                        />
                      ) : null}
                      {tplPicture && loadedPictures[tplPicture.id] ? (
                        <Image
                          image={imageLoaderFor(loadedPictures[tplPicture.id]!)}
                          resizeMode="contain"
                          layout={{ width: "100%", height: 140 }}
                          style={{ cornerRadius: 8 }}
                        />
                      ) : null}
                      <Button
                        compact
                        disabled={busy || !tplName.trim()}
                        label={m(msg("Save template"))}
                        onPress={() => {
                          setBusy(true);
                          void runAtomCommand(
                            appAtomRegistry,
                            serverEnvironment.openbotEmailAction,
                            {
                              environmentId,
                              input: {
                                _tag: "saveTemplate",
                                id: null,
                                name: tplName.trim(),
                                subject: tplSubject,
                                text: tplText,
                                design: "card",
                                color: "#2563eb",
                                logo: tplLogo,
                                picture: tplPicture,
                              },
                            },
                          ).then((res) => {
                            setBusy(false);
                            if (res._tag !== "Success") {
                              reportOpenBotFailure(m(msg("Email Center")), res, m);
                            } else {
                              setTplName("");
                              setTplSubject("");
                              setTplText("");
                              setTplLogo(null);
                              setTplPicture(null);
                              setTplFormRev((rev) => rev + 1);
                            }
                          });
                        }}
                      />
                    </View>
                  ) : null}
                </View>
              ) : subTab === "signatures" ? (
                <View layout={{ gap: 8 }}>
                  {signatures.map((sig) => {
                    const isDefault =
                      account &&
                      defaultSignatures.some(
                        (d) => d.accountId === account.id && d.signatureId === sig.id,
                      );
                    const hasCard = signatureCards.some((c) => c.signatureId === sig.id);
                    return (
                      <View key={sig.id} layout={{ gap: 4, paddingVertical: 4 }}>
                        <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                          {`${sig.name}${hasCard ? ` (${m(msg("Card"))})` : ""}${isDefault ? ` · ${m(msg("Default"))}` : ""}`}
                        </Text>
                        <Text color={theme.secondary} fontSize={12}>
                          {sig.text}
                        </Text>
                        {canManage ? (
                          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                            {account ? (
                              <Button
                                compact
                                tone="secondary"
                                disabled={busy}
                                label={
                                  isDefault ? m(msg("Clear default")) : m(msg("Set as default"))
                                }
                                onPress={() => {
                                  setBusy(true);
                                  void runAtomCommand(
                                    appAtomRegistry,
                                    serverEnvironment.openbotEmailAction,
                                    {
                                      environmentId,
                                      input: {
                                        _tag: "setDefaultSignature",
                                        accountId: account.id,
                                        signatureId: isDefault ? null : sig.id,
                                      },
                                    },
                                  ).then((res) => {
                                    setBusy(false);
                                    if (res._tag !== "Success") {
                                      reportOpenBotFailure(m(msg("Email Center")), res, m);
                                    }
                                  });
                                }}
                              />
                            ) : null}
                            <Button
                              compact
                              tone="danger"
                              disabled={busy}
                              label={m(msg("Delete"))}
                              onPress={() => {
                                setBusy(true);
                                void runAtomCommand(
                                  appAtomRegistry,
                                  serverEnvironment.openbotEmailAction,
                                  {
                                    environmentId,
                                    input: { _tag: "removeSignature", id: sig.id },
                                  },
                                ).then((res) => {
                                  setBusy(false);
                                  if (res._tag !== "Success") {
                                    reportOpenBotFailure(m(msg("Email Center")), res, m);
                                  }
                                });
                              }}
                            />
                          </View>
                        ) : null}
                      </View>
                    );
                  })}
                  {canManage ? (
                    <View key={`sig-form-${sigFormRev}`} layout={{ gap: 6 }}>
                      <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                        {m(msg("Add signature or card"))}
                      </Text>
                      <TextInput
                        defaultValue={sigName}
                        placeholder={m(msg("Signature name"))}
                        onTextChanged={(event) => setSigName(event.text)}
                        layout={{ minHeight: 34 }}
                      />
                      <TextInput
                        defaultValue={sigText}
                        placeholder={m(msg("Plain text signature"))}
                        onTextChanged={(event) => setSigText(event.text)}
                        layout={{ minHeight: 40 }}
                      />
                      <Button
                        compact
                        disabled={busy || !sigName.trim()}
                        label={m(msg("Save text signature"))}
                        onPress={() => {
                          setBusy(true);
                          void runAtomCommand(
                            appAtomRegistry,
                            serverEnvironment.openbotEmailAction,
                            {
                              environmentId,
                              input: {
                                _tag: "saveSignature",
                                id: null,
                                name: sigName.trim(),
                                text: sigText,
                              },
                            },
                          ).then((res) => {
                            setBusy(false);
                            if (res._tag !== "Success") {
                              reportOpenBotFailure(m(msg("Email Center")), res, m);
                            } else {
                              setSigName("");
                              setSigText("");
                              setSigFormRev((rev) => rev + 1);
                            }
                          });
                        }}
                      />
                      <TextInput
                        defaultValue={cardFullName}
                        placeholder={m(msg("Signature card full name"))}
                        onTextChanged={(event) => setCardFullName(event.text)}
                        layout={{ minHeight: 34 }}
                      />
                      <TextInput
                        defaultValue={cardJobTitle}
                        placeholder={m(msg("Job title"))}
                        onTextChanged={(event) => setCardJobTitle(event.text)}
                        layout={{ minHeight: 34 }}
                      />
                      <TextInput
                        defaultValue={cardLines}
                        placeholder={m(msg("Extra lines (comma-separated)"))}
                        onTextChanged={(event) => setCardLines(event.text)}
                        layout={{ minHeight: 34 }}
                      />
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label={cardLogo ? m(msg("Change logo")) : m(msg("Add logo"))}
                          onPress={() => {
                            void uploadPicture().then((pic) => {
                              if (pic) setCardLogo(pic);
                            });
                          }}
                        />
                        {cardLogo ? (
                          <Button
                            compact
                            tone="danger"
                            disabled={busy}
                            label={m(msg("Remove logo"))}
                            onPress={() => setCardLogo(null)}
                          />
                        ) : null}
                      </View>
                      {cardLogo && loadedPictures[cardLogo.id] ? (
                        <Image
                          image={imageLoaderFor(loadedPictures[cardLogo.id]!)}
                          resizeMode="contain"
                          layout={{ width: 112, height: 48 }}
                          style={{ cornerRadius: 6 }}
                        />
                      ) : null}
                      <Button
                        compact
                        tone="secondary"
                        disabled={busy || !sigName.trim() || !cardFullName.trim()}
                        label={m(msg("Save signature card"))}
                        onPress={() => {
                          setBusy(true);
                          void runAtomCommand(
                            appAtomRegistry,
                            serverEnvironment.openbotEmailAction,
                            {
                              environmentId,
                              input: {
                                _tag: "saveSignatureCard",
                                id: null,
                                name: sigName.trim(),
                                card: {
                                  color: "#2563eb",
                                  logo: cardLogo,
                                  fullName: cardFullName.trim(),
                                  jobTitle: cardJobTitle.trim(),
                                  lines: cardLines
                                    .split(",")
                                    .map((item) => item.trim())
                                    .filter(Boolean),
                                  links: [],
                                },
                              },
                            },
                          ).then((res) => {
                            setBusy(false);
                            if (res._tag !== "Success") {
                              reportOpenBotFailure(m(msg("Email Center")), res, m);
                            } else {
                              setSigName("");
                              setCardFullName("");
                              setCardJobTitle("");
                              setCardLines("");
                              setCardLogo(null);
                              setSigFormRev((rev) => rev + 1);
                            }
                          });
                        }}
                      />
                    </View>
                  ) : null}
                </View>
              ) : subTab === "bots" ? (
                <View layout={{ gap: 8 }}>
                  {bots.length === 0 ? (
                    <Text color={theme.secondary} fontSize={12}>
                      {m(msg("No bots configured."))}
                    </Text>
                  ) : (
                    bots.map((bot) => {
                      const mode = agentSendModes[bot.id] ?? "ask";
                      return (
                        <View
                          key={bot.id}
                          layout={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <Text color={theme.foreground} fontSize={13} layout={{ flex: 1 }}>
                            {bot.name}
                          </Text>
                          <View layout={{ flexDirection: "row", gap: 6 }}>
                            <Button
                              compact
                              tone={mode === "ask" ? "primary" : "secondary"}
                              disabled={!canManage || busy}
                              label={m(msg("Ask"))}
                              onPress={() => {
                                setBusy(true);
                                void runAtomCommand(
                                  appAtomRegistry,
                                  serverEnvironment.openbotEmailAction,
                                  {
                                    environmentId,
                                    input: {
                                      _tag: "setAgentSendMode",
                                      agentId: bot.id,
                                      mode: "ask",
                                    },
                                  },
                                ).finally(() => setBusy(false));
                              }}
                            />
                            <Button
                              compact
                              tone={mode === "auto" ? "primary" : "secondary"}
                              disabled={!canManage || busy}
                              label={m(msg("Auto"))}
                              onPress={() => {
                                setBusy(true);
                                void runAtomCommand(
                                  appAtomRegistry,
                                  serverEnvironment.openbotEmailAction,
                                  {
                                    environmentId,
                                    input: {
                                      _tag: "setAgentSendMode",
                                      agentId: bot.id,
                                      mode: "auto",
                                    },
                                  },
                                ).finally(() => setBusy(false));
                              }}
                            />
                          </View>
                        </View>
                      );
                    })
                  )}
                </View>
              ) : subTab === "account" && account ? (
                <View layout={{ gap: 8 }}>
                  <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                    {account.address}
                  </Text>
                  <TextInput
                    defaultValue={editAccountName}
                    placeholder={m(msg("Display name"))}
                    onTextChanged={(event) => setEditAccountName(event.text)}
                    layout={{ minHeight: 34 }}
                  />
                  <View
                    layout={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <Text color={theme.foreground} fontSize={12}>
                      {m(msg("Catch-all mailbox"))}
                    </Text>
                    <Button
                      compact
                      tone={editAccountCatchAll ? "primary" : "secondary"}
                      disabled={!canManage || busy}
                      label={editAccountCatchAll ? m(msg("On")) : m(msg("Off"))}
                      onPress={() => setEditAccountCatchAll((prev) => !prev)}
                    />
                  </View>
                  <View layout={{ flexDirection: "row", gap: 8 }}>
                    <Button
                      compact
                      disabled={!canManage || busy}
                      label={m(msg("Save account"))}
                      onPress={() => {
                        setBusy(true);
                        void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
                          environmentId,
                          input: {
                            _tag: "updateAccount",
                            accountId: account.id,
                            name: editAccountName.trim(),
                            catchAll: editAccountCatchAll,
                          },
                        }).then((res) => {
                          setBusy(false);
                          if (res._tag !== "Success") {
                            reportOpenBotFailure(m(msg("Email Center")), res, m);
                          }
                        });
                      }}
                    />
                    <Button
                      compact
                      tone="danger"
                      disabled={!canManage || busy}
                      label={m(msg("Remove account"))}
                      onPress={() => {
                        void confirmAlert({
                          title: m(msg("Remove mailbox?")),
                          message: account.address,
                          confirmTitle: m(msg("Remove")),
                          destructive: true,
                        }).then((confirmed) => {
                          if (!confirmed) return;
                          setBusy(true);
                          void runAtomCommand(
                            appAtomRegistry,
                            serverEnvironment.openbotEmailAction,
                            {
                              environmentId,
                              input: { _tag: "removeAccount", accountId: account.id },
                            },
                          ).then((res) => {
                            setBusy(false);
                            if (res._tag !== "Success") {
                              reportOpenBotFailure(m(msg("Email Center")), res, m);
                            } else {
                              setSelectedAccountId("");
                              setSubTab("mail");
                            }
                          });
                        });
                      }}
                    />
                  </View>
                </View>
              ) : account ? (
                selectedThread ? (
                  /* Email Detail / Reading View */
                  <View layout={{ gap: 8 }}>
                    <Button
                      compact
                      tone="secondary"
                      label={m(msg("Back to inbox"))}
                      onPress={() => {
                        setSelectedThread(null);
                        setThreadMessages([]);
                      }}
                    />
                    <Text color={theme.foreground} fontSize={14} fontWeight="semibold">
                      {selectedThread.subject || m(msg("(No subject)"))}
                    </Text>

                    {canManage ? (
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        {threadMessages.length > 0 ? (
                          <>
                            <Button
                              compact
                              label={m(msg("Reply"))}
                              onPress={() => {
                                const last = threadMessages[threadMessages.length - 1];
                                if (last) startReply(last, false);
                              }}
                            />
                            <Button
                              compact
                              tone="secondary"
                              label={m(msg("Reply all"))}
                              onPress={() => {
                                const last = threadMessages[threadMessages.length - 1];
                                if (last) startReply(last, true);
                              }}
                            />
                          </>
                        ) : null}
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label={m(msg("Mark unread"))}
                          onPress={() =>
                            applyThreadAction({
                              kind: "flags",
                              accountId: selectedThread.accountId,
                              refs: [...selectedThread.refs],
                              seen: false,
                            })
                          }
                        />
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label={m(msg("Archive"))}
                          onPress={() =>
                            applyThreadAction({
                              kind: "archive",
                              accountId: selectedThread.accountId,
                              refs: [...selectedThread.refs],
                            })
                          }
                        />
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label={m(msg("Delete"))}
                          onPress={() =>
                            applyThreadAction({
                              kind: "trash",
                              accountId: selectedThread.accountId,
                              refs: [...selectedThread.refs],
                            })
                          }
                        />
                      </View>
                    ) : null}

                    {threadMessages.length === 0 ? (
                      <Text color={theme.secondary} fontSize={12}>
                        {m(msg("Loading message…"))}
                      </Text>
                    ) : (
                      threadMessages.map((entry) => (
                        <View
                          key={`${entry.ref.folderPath}:${entry.ref.uid}`}
                          layout={{ gap: 4, padding: 8 }}
                        >
                          <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                            {entry.from.name
                              ? `${entry.from.name} <${entry.from.address}>`
                              : entry.from.address}
                          </Text>
                          {entry.to.length > 0 ? (
                            <Text color={theme.secondary} fontSize={11}>
                              {`${m(msg("To:"))} ${entry.to.map((p) => p.address).join(", ")}`}
                            </Text>
                          ) : null}
                          {entry.cc.length > 0 ? (
                            <Text color={theme.secondary} fontSize={11}>
                              {`${m(msg("Cc:"))} ${entry.cc.map((p) => p.address).join(", ")}`}
                            </Text>
                          ) : null}
                          {entry.bcc && entry.bcc.length > 0 ? (
                            <Text color={theme.secondary} fontSize={11}>
                              {`${m(msg("Bcc:"))} ${entry.bcc.map((p) => p.address).join(", ")}`}
                            </Text>
                          ) : null}
                          <View
                            layout={{
                              flexDirection: "row",
                              justifyContent: "space-between",
                              alignItems: "center",
                              gap: 8,
                            }}
                          >
                            <Text color={theme.secondary} fontSize={11}>
                              {entry.at}
                            </Text>
                            <Button
                              compact
                              tone="secondary"
                              disabled={busy}
                              label={m(msg("Copy link"))}
                              onPress={() =>
                                handleCopyMessageLink(selectedThread.accountId, entry.ref)
                              }
                            />
                          </View>
                          <Text color={theme.foreground} fontSize={13}>
                            {entry.text}
                          </Text>
                          {entry.attachments.length > 0 ? (
                            <View layout={{ gap: 6 }}>
                              <Text color={theme.foreground} fontSize={12} fontWeight="medium">
                                {m(msg("Attachments"))}
                              </Text>
                              {canManage && bots.length > 0 ? (
                                <View layout={{ gap: 4 }}>
                                  <Text color={theme.secondary} fontSize={11}>
                                    {m(msg("Save to bot workspace:"))}
                                  </Text>
                                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
                                    {bots.map((bot) => (
                                      <Button
                                        key={bot.id}
                                        compact
                                        tone={
                                          effectiveAttachmentBotId === bot.id
                                            ? "primary"
                                            : "secondary"
                                        }
                                        label={bot.name}
                                        onPress={() => setAttachmentBotId(bot.id)}
                                      />
                                    ))}
                                  </View>
                                </View>
                              ) : null}
                              {entry.attachments.map((att) => (
                                <View
                                  key={`${att.part ?? att.name}-${att.size}`}
                                  layout={{
                                    flexDirection: "row",
                                    alignItems: "center",
                                    justifyContent: "space-between",
                                    gap: 8,
                                  }}
                                >
                                  <Text
                                    color={theme.secondary}
                                    fontSize={12}
                                    numberOfLines={1}
                                    layout={{ flex: 1 }}
                                  >
                                    {`${att.name} (${formatBytes(att.size)})`}
                                  </Text>
                                  {canManage && bots.length > 0 ? (
                                    <Button
                                      compact
                                      tone="secondary"
                                      disabled={busy || !effectiveAttachmentBotId}
                                      label={m(msg("Save to workspace"))}
                                      onPress={() =>
                                        handleSaveAttachmentToWorkspace(
                                          selectedThread.accountId,
                                          entry.ref,
                                          att.part,
                                        )
                                      }
                                    />
                                  ) : null}
                                </View>
                              ))}
                            </View>
                          ) : null}
                        </View>
                      ))
                    )}
                  </View>
                ) : (
                  <View layout={{ gap: 8 }}>
                    <View
                      key={`email-deeplink-${deepLinkRev}`}
                      layout={{ flexDirection: "row", gap: 6, alignItems: "center" }}
                    >
                      <TextInput
                        defaultValue={deepLinkUrl}
                        placeholder={m(msg("Open email link (openbot:// or https://…)…"))}
                        onTextChanged={(event) => setDeepLinkUrl(event.text)}
                        layout={{ flex: 1, minHeight: 34 }}
                      />
                      <Button
                        compact
                        tone="secondary"
                        disabled={busy || !deepLinkUrl.trim()}
                        label={m(msg("Open link"))}
                        onPress={handleOpenDeepLink}
                      />
                    </View>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Button
                        compact
                        tone={selectedFolder === "INBOX" ? "primary" : "secondary"}
                        disabled={busy}
                        label={isAllInboxes ? m(msg("Refresh all inboxes")) : m(msg("Inbox"))}
                        onPress={() =>
                          isAllInboxes ? loadAllInboxes() : loadFolder(account.id, "INBOX")
                        }
                      />
                      {!isAllInboxes
                        ? folders
                            .filter((f) => f.path !== "INBOX")
                            .slice(0, 6)
                            .map((folder) => (
                              <Button
                                key={folder.path}
                                compact
                                tone={selectedFolder === folder.path ? "primary" : "secondary"}
                                disabled={busy}
                                label={folder.name}
                                onPress={() => loadFolder(account.id, folder.path)}
                              />
                            ))
                        : null}
                    </View>

                    {threads.slice(0, 12).map((t) => (
                      <Pressable
                        key={`${t.accountId}:${t.id}`}
                        onPress={() => openThreadDetail(t)}
                        layout={{ gap: 2, padding: 6 }}
                      >
                        <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                          {isAllInboxes
                            ? `${t.from.name || t.from.address} · ${accountAddressById.get(t.accountId) ?? t.accountId}`
                            : t.from.name || t.from.address}
                        </Text>
                        <Text color={theme.foreground} fontSize={12}>
                          {t.subject || m(msg("(No subject)"))}
                        </Text>
                        {t.preview ? (
                          <Text color={theme.secondary} fontSize={11}>
                            {t.preview}
                          </Text>
                        ) : null}
                      </Pressable>
                    ))}

                    {canManage ? (
                      <View layout={{ gap: 6 }}>
                        <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                          {replyTo ? m(msg("Reply")) : m(msg("Compose"))}
                        </Text>
                        <TextInput
                          key={`compose-to-${composeRev}`}
                          defaultValue={to}
                          placeholder={m(msg("To"))}
                          onTextChanged={(event) => setTo(event.text)}
                          layout={{ minHeight: 34 }}
                        />
                        <TextInput
                          key={`compose-cc-${composeRev}`}
                          defaultValue={cc}
                          placeholder={m(msg("Cc"))}
                          onTextChanged={(event) => setCc(event.text)}
                          layout={{ minHeight: 34 }}
                        />
                        <TextInput
                          key={`compose-bcc-${composeRev}`}
                          defaultValue={bcc}
                          placeholder={m(msg("Bcc"))}
                          onTextChanged={(event) => setBcc(event.text)}
                          layout={{ minHeight: 34 }}
                        />
                        <TextInput
                          key={`compose-subj-${composeRev}`}
                          defaultValue={subject}
                          placeholder={m(msg("Subject"))}
                          onTextChanged={(event) => setSubject(event.text)}
                          layout={{ minHeight: 34 }}
                        />
                        <TextInput
                          key={`compose-body-${composeRev}`}
                          defaultValue={body}
                          placeholder={m(msg("Message"))}
                          onTextChanged={(event) => setBody(event.text)}
                          layout={{ minHeight: 44 }}
                        />
                        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          <Button
                            compact
                            tone="secondary"
                            disabled={busy || !body.trim()}
                            label={m(msg("Polish with AI"))}
                            onPress={() => {
                              setBusy(true);
                              void runAtomCommand(
                                appAtomRegistry,
                                serverEnvironment.openbotEmailAction,
                                {
                                  environmentId,
                                  input: { _tag: "enhance", text: body },
                                },
                              ).then((res) => {
                                setBusy(false);
                                if (res._tag === "Success" && res.value._tag === "enhanced") {
                                  setBody(res.value.text);
                                  setComposeRev((prev) => prev + 1);
                                } else if (res._tag !== "Success") {
                                  reportOpenBotFailure(m(msg("Email Center")), res, m);
                                }
                              });
                            }}
                          />
                          {(["improve", "shorter", "friendlier", "formal"] as const).map((tone) => (
                            <Button
                              key={tone}
                              compact
                              tone="secondary"
                              disabled={busy}
                              label={
                                tone === "improve"
                                  ? m(msg("Suggest"))
                                  : tone === "shorter"
                                    ? m(msg("Shorter"))
                                    : tone === "friendlier"
                                      ? m(msg("Friendlier"))
                                      : m(msg("Formal"))
                              }
                              onPress={() => {
                                setBusy(true);
                                const rewrite: OpenBotEmailRewrite = tone;
                                void runAtomCommand(
                                  appAtomRegistry,
                                  serverEnvironment.openbotEmailAction,
                                  {
                                    environmentId,
                                    input: {
                                      _tag: "suggest",
                                      accountId: account.id,
                                      refs: replyTo ? [replyTo] : [],
                                      from: account.address,
                                      instruction: suggestInstruction.trim(),
                                      draft: body,
                                      rewrite,
                                    },
                                  },
                                ).then((res) => {
                                  setBusy(false);
                                  if (res._tag === "Success" && res.value._tag === "suggested") {
                                    setSuggestions(res.value.replies);
                                  } else if (res._tag !== "Success") {
                                    reportOpenBotFailure(m(msg("Email Center")), res, m);
                                  }
                                });
                              }}
                            />
                          ))}
                          <Button
                            compact
                            tone="secondary"
                            disabled={busy || (!subject.trim() && !body.trim())}
                            label={m(msg("Save draft"))}
                            onPress={() => {
                              setBusy(true);
                              void runAtomCommand(
                                appAtomRegistry,
                                serverEnvironment.openbotEmailAction,
                                {
                                  environmentId,
                                  input: {
                                    _tag: "saveDraft",
                                    accountId: account.id,
                                    from: account.address,
                                    to: to
                                      .split(/[,;\s]+/u)
                                      .map((s) => s.trim())
                                      .filter(Boolean),
                                    cc: cc
                                      .split(/[,;\s]+/u)
                                      .map((s) => s.trim())
                                      .filter(Boolean),
                                    bcc: bcc
                                      .split(/[,;\s]+/u)
                                      .map((s) => s.trim())
                                      .filter(Boolean),
                                    subject,
                                    text: body,
                                    replyTo,
                                    replaces: activeDraftRef,
                                  },
                                },
                              ).then((res) => {
                                setBusy(false);
                                if (res._tag === "Success" && res.value._tag === "draft") {
                                  setActiveDraftRef(res.value.ref ?? null);
                                } else if (res._tag !== "Success") {
                                  reportOpenBotFailure(m(msg("Email Center")), res, m);
                                }
                              });
                            }}
                          />
                          {activeDraftRef ? (
                            <Button
                              compact
                              tone="danger"
                              disabled={busy}
                              label={m(msg("Delete draft"))}
                              onPress={() => {
                                setBusy(true);
                                void runAtomCommand(
                                  appAtomRegistry,
                                  serverEnvironment.openbotEmailAction,
                                  {
                                    environmentId,
                                    input: {
                                      _tag: "deleteDraft",
                                      accountId: account.id,
                                      ref: activeDraftRef,
                                    },
                                  },
                                ).then((res) => {
                                  setBusy(false);
                                  if (res._tag !== "Success") {
                                    reportOpenBotFailure(m(msg("Email Center")), res, m);
                                  } else {
                                    setActiveDraftRef(null);
                                  }
                                });
                              }}
                            />
                          ) : null}
                          <Button
                            compact
                            label={m(msg("Send email"))}
                            disabled={busy || !to.trim()}
                            onPress={() => {
                              setBusy(true);
                              void runAtomCommand(
                                appAtomRegistry,
                                serverEnvironment.openbotEmailAction,
                                {
                                  environmentId,
                                  input: {
                                    _tag: "send",
                                    accountId: account.id,
                                    from: account.address,
                                    to: to
                                      .split(/[,;\s]+/u)
                                      .map((s) => s.trim())
                                      .filter(Boolean),
                                    cc: cc
                                      .split(/[,;\s]+/u)
                                      .map((s) => s.trim())
                                      .filter(Boolean),
                                    bcc: bcc
                                      .split(/[,;\s]+/u)
                                      .map((s) => s.trim())
                                      .filter(Boolean),
                                    subject,
                                    text: body,
                                    replyTo,
                                    ...(activeDraftRef ? { draft: activeDraftRef } : {}),
                                  },
                                },
                              ).then((res) => {
                                setBusy(false);
                                if (res._tag !== "Success")
                                  reportOpenBotFailure(m(msg("Email Center")), res, m);
                                else {
                                  setTo("");
                                  setCc("");
                                  setBcc("");
                                  setSubject("");
                                  setBody("");
                                  setReplyTo(null);
                                  setActiveDraftRef(null);
                                  setSuggestions([]);
                                  setComposeRev((prev) => prev + 1);
                                }
                              });
                            }}
                          />
                        </View>
                        <TextInput
                          defaultValue={suggestInstruction}
                          placeholder={m(msg("AI suggestion instruction (optional)"))}
                          onTextChanged={(event) => setSuggestInstruction(event.text)}
                          layout={{ minHeight: 34 }}
                        />
                        {suggestions.length > 0 ? (
                          <View layout={{ gap: 6 }}>
                            {suggestions.map((item) => (
                              <Pressable
                                key={item.label}
                                onPress={() => {
                                  setBody(item.text);
                                  setComposeRev((prev) => prev + 1);
                                }}
                                layout={{ gap: 2, padding: 6 }}
                              >
                                <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                                  {item.label}
                                </Text>
                                <Text color={theme.secondary} fontSize={11} numberOfLines={2}>
                                  {item.text}
                                </Text>
                              </Pressable>
                            ))}
                          </View>
                        ) : null}
                      </View>
                    ) : null}
                  </View>
                )
              ) : null}
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}

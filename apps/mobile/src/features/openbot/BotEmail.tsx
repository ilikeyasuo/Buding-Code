import { useAtomValue } from "@effect/atom-react";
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
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Image, Pressable, Switch, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { beginForegroundHandoff } from "../../lib/foreground-handoff";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

const ALL_INBOXES_ID = "__all__";
const MAX_EMAIL_PICTURE_BASE64_LENGTH = Math.ceil(700_000 / 3) * 4;

async function pickEmailPicture(square: boolean): Promise<{
  readonly type: OpenBotEmailPictureType;
  readonly data: string;
} | null> {
  const [imagePicker, { ImageManipulator, SaveFormat }] = await Promise.all([
    import("expo-image-picker"),
    import("expo-image-manipulator"),
  ]);
  const endHandoff = beginForegroundHandoff();
  const result = await imagePicker
    .launchImageLibraryAsync({
      mediaTypes: ["images"],
      allowsEditing: square,
      ...(square ? { aspect: [1, 1] as [number, number] } : {}),
      quality: 1,
      base64: false,
    })
    .finally(endHandoff);
  const asset = result.canceled ? undefined : result.assets[0];
  if (!asset) return null;
  const maxEdge = square ? 512 : 1024;
  const scale = Math.min(1, maxEdge / Math.max(asset.width, asset.height));
  const context = ImageManipulator.manipulate(asset.uri);
  if (scale < 1) {
    context.resize({
      width: Math.max(1, Math.round(asset.width * scale)),
      height: Math.max(1, Math.round(asset.height * scale)),
    });
  }
  const image = await context.renderAsync();
  const saved = await image
    .saveAsync({ format: SaveFormat.JPEG, compress: 0.85, base64: true })
    .finally(() => image.release());
  if (!saved.base64) return null;
  if (saved.base64.length > MAX_EMAIL_PICTURE_BASE64_LENGTH) {
    return null;
  }
  return { type: "image/jpeg", data: saved.base64 };
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function BotEmail({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  return (
    <SettingsSection title={m(msg("Email Center"))}>
      <View className="gap-3 px-4 py-3">
        <EmailContent environmentId={environmentId} />
      </View>
    </SettingsSection>
  );
}

function EmailContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const email = useAtomValue(serverEnvironment.openbotEmail({ environmentId, input: {} }));
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotEmailAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotEmailAction, { reportFailure: false });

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

  // Templates & Signatures & Account Edit state
  const [tplName, setTplName] = useState("");
  const [tplSubject, setTplSubject] = useState("");
  const [tplText, setTplText] = useState("");
  const [tplLogo, setTplLogo] = useState<OpenBotEmailTemplatePicture | null>(null);
  const [tplPicture, setTplPicture] = useState<OpenBotEmailTemplatePicture | null>(null);
  const [loadedPictures, setLoadedPictures] = useState<Record<string, string>>({});
  const [sigName, setSigName] = useState("");
  const [sigText, setSigText] = useState("");
  const [cardFullName, setCardFullName] = useState("");
  const [cardJobTitle, setCardJobTitle] = useState("");
  const [cardLines, setCardLines] = useState("");
  const [cardLogo, setCardLogo] = useState<OpenBotEmailTemplatePicture | null>(null);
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
  const isAllInboxes = selectedAccountId === ALL_INBOXES_ID && accounts.length > 1;
  const account =
    accounts.find((a) => a.id === selectedAccountId) ??
    accounts.find((a) => a.id === snapshot?.overview.defaultAccountId) ??
    accounts[0] ??
    null;
  const accountAddressById = new Map(accounts.map((acc) => [acc.id, acc.address]));
  const folders = (snapshot?.overview.folders ?? []).filter(
    (f) => account && f.accountId === account.id && f.selectable,
  );

  const loadAllInboxes = async () => {
    setBusy(true);
    setSelectedFolder("INBOX");
    const combined: OpenBotEmailThreadSummary[] = [];
    for (const acc of accounts) {
      const res = await runAction({
        environmentId,
        input: { _tag: "list", accountId: acc.id, folderPath: "INBOX" },
      });
      if (res._tag === "Success" && res.value._tag === "listed") {
        combined.push(...res.value.threads);
      }
    }
    combined.sort((a, b) => b.at.localeCompare(a.at));
    setThreads(combined);
    setBusy(false);
  };

  const handleCopyMessageLink = async (accountId: string, ref: OpenBotEmailMessageRef) => {
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "messageLink", accountId, ref },
    }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Email link")), res);
      return;
    }
    if (res.value._tag === "messageLink" && res.value.ok) {
      const link = res.value.webUrl ?? res.value.openbotUrl ?? "";
      if (link) {
        void copyTextWithHaptic(link);
        Dialog.alert(m(msg("Email link copied")), link);
      }
    } else if (res.value._tag === "messageLink" && res.value.error) {
      Dialog.alert(m(msg("Email link")), res.value.error);
    }
  };

  const handleOpenDeepLink = () => {
    Dialog.prompt({
      title: m(msg("Open email link")),
      initialValue: "",
      confirmText: m(msg("Open")),
      onConfirm: (value) => {
        const url = value.trim();
        if (!url) return;
        setBusy(true);
        void runAction({
          environmentId,
          input: { _tag: "resolveDeepLink", url },
        }).then((res) => {
          setBusy(false);
          if (res._tag !== "Success") {
            reportOpenBotFailure(m(msg("Email link")), res);
            return;
          }
          if (
            res.value._tag === "deepLink" &&
            res.value.ok &&
            res.value.accountId &&
            res.value.ref
          ) {
            const refs =
              res.value.threadRefs && res.value.threadRefs.length > 0
                ? res.value.threadRefs
                : [res.value.ref];
            openThreadDetail({
              id: res.value.messageId ?? `${res.value.ref.folderPath}:${res.value.ref.uid}`,
              accountId: res.value.accountId,
              folderPath: res.value.ref.folderPath,
              subject: "",
              from: { name: "", address: "" },
              at: "",
              preview: "",
              unread: false,
              starred: false,
              attachments: false,
              noReply: false,
              tagIds: [],
              count: refs.length,
              refs: [...refs],
            });
          } else if (res.value._tag === "deepLink") {
            Dialog.alert(
              m(msg("Email link")),
              res.value.error ?? m(msg("Could not resolve email link.")),
            );
          }
        });
      },
    });
  };

  const handleSaveAttachmentToWorkspace = (
    accountId: string,
    ref: OpenBotEmailMessageRef,
    part?: string,
  ) => {
    if (bots.length === 0) {
      Dialog.alert(
        m(msg("Save attachment")),
        m(msg("Create a bot first to save into its workspace.")),
      );
      return;
    }
    void Dialog.choose(
      m(msg("Save attachment to bot workspace")),
      bots.map((bot) => ({
        text: bot.name,
        onPress: () => {
          setBusy(true);
          void runAction({
            environmentId,
            input: {
              _tag: "saveAttachmentToWorkspace",
              agentId: bot.id,
              accountId,
              ref,
              ...(part ? { part } : {}),
            },
          }).then((res) => {
            setBusy(false);
            if (res._tag !== "Success") {
              reportOpenBotFailure(m(msg("Save attachment")), res);
            } else if (res.value._tag === "savedAttachments") {
              if (res.value.ok && res.value.saved.length > 0) {
                Dialog.alert(m(msg("Saved to workspace")), res.value.saved.join("\n"));
              } else {
                Dialog.alert(
                  m(msg("Save attachment")),
                  res.value.error ?? m(msg("No attachments were saved.")),
                );
              }
            }
          });
        },
      })),
    );
  };

  const loadInbox = (accountId: string, folderPath: string) => {
    setBusy(true);
    setSelectedFolder(folderPath);
    void runAction({
      environmentId,
      input: { _tag: "list", accountId, folderPath },
    }).then((res) => {
      setBusy(false);
      if (res._tag === "Success" && res.value._tag === "listed") {
        setThreads(res.value.threads);
      } else if (res._tag !== "Success") {
        reportOpenBotFailure(m(msg("Email Center")), res);
      }
    });
  };

  const openThreadDetail = (thread: OpenBotEmailThreadSummary) => {
    setSelectedThread(thread);
    setThreadMessages([]);
    setBusy(true);
    void runAction({
      environmentId,
      input: { _tag: "thread", accountId: thread.accountId, refs: [...thread.refs] },
    }).then((res) => {
      setBusy(false);
      if (res._tag === "Success" && res.value._tag === "thread") {
        setThreadMessages(res.value.messages);
        if (thread.unread) {
          void runAction({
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
        reportOpenBotFailure(m(msg("Email Center")), res);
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
    void runAction({
      environmentId,
      input: { _tag: "apply", change },
    }).then((res) => {
      setBusy(false);
      if (res._tag !== "Success") {
        reportOpenBotFailure(m(msg("Email Center")), res);
      } else {
        setSelectedThread(null);
        setThreadMessages([]);
        if (account) loadInbox(account.id, selectedFolder);
      }
    });
  };

  const detectAccount = () => {
    if (!accAddress.trim()) return;
    setBusy(true);
    setDetectHint(null);
    void runAction({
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
        reportOpenBotFailure(m(msg("Email Center")), res);
      }
    });
  };

  const loadPicture = (picId: string) => {
    setBusy(true);
    void runAction({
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
        reportOpenBotFailure(m(msg("Email Center")), res);
      } else {
        Dialog.alert(m(msg("Email Center")), m(msg("Could not load image.")));
      }
    });
  };

  const uploadPicture = async (square: boolean): Promise<OpenBotEmailTemplatePicture | null> => {
    const picked = await pickEmailPicture(square);
    if (!picked) return null;
    setBusy(true);
    const res = await runAction({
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
      reportOpenBotFailure(m(msg("Email Center")), res);
    } else {
      Dialog.alert(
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
    void runAction({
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
        reportOpenBotFailure(m(msg("Email Center")), res);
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
      }
    });
  };

  return (
    <View className="gap-3">
      <View className="flex-row items-center justify-between">
        <Text className="text-sm font-medium">{m(msg("Enable Email Center"))}</Text>
        <Switch
          value={Boolean(snapshot?.enabled)}
          disabled={!canManage}
          onValueChange={(enabled) => {
            void runAction({ environmentId, input: { _tag: "setSettings", enabled } }).then(
              (res) => {
                if (res._tag !== "Success") reportOpenBotFailure(m(msg("Email Center")), res);
              },
            );
          }}
        />
      </View>

      {snapshot?.enabled ? (
        <View className="gap-2.5">
          {canManage ? (
            <Button
              size="compact"
              tone="secondary"
              label={addingAccount ? m(msg("Cancel")) : m(msg("Add email account"))}
              onPress={() => setAddingAccount((prev) => !prev)}
            />
          ) : null}

          {addingAccount && canManage ? (
            <View className="gap-2 rounded-lg border border-border/60 p-3">
              <Text className="text-xs font-semibold">{m(msg("Connect mailbox"))}</Text>
              <TextInput
                value={accAddress}
                onChangeText={setAccAddress}
                placeholder={m(msg("Email address"))}
                autoCapitalize="none"
                keyboardType="email-address"
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              />
              <Button
                size="compact"
                tone="secondary"
                disabled={busy || !accAddress.trim()}
                label={m(msg("Detect server settings"))}
                onPress={detectAccount}
              />
              {detectHint ? <Text className="text-xs opacity-70">{detectHint}</Text> : null}
              <TextInput
                value={accName}
                onChangeText={setAccName}
                placeholder={m(msg("Display name"))}
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              />
              <TextInput
                value={accUsername}
                onChangeText={setAccUsername}
                placeholder={m(msg("Username (optional)"))}
                autoCapitalize="none"
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              />
              <TextInput
                value={accPassword}
                onChangeText={setAccPassword}
                placeholder={m(msg("Password or app password"))}
                secureTextEntry
                className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
              />
              <View className="flex-row gap-2">
                <TextInput
                  value={imapHost}
                  onChangeText={setImapHost}
                  placeholder={m(msg("IMAP host"))}
                  autoCapitalize="none"
                  className="flex-1 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                />
                <TextInput
                  value={imapPort}
                  onChangeText={setImapPort}
                  placeholder={m(msg("Port"))}
                  keyboardType="number-pad"
                  className="w-20 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                />
              </View>
              <View className="flex-row gap-2">
                <Button
                  size="compact"
                  tone={imapSec === "tls" ? "primary" : "secondary"}
                  label={m(msg("IMAP TLS"))}
                  onPress={() => setImapSec("tls")}
                />
                <Button
                  size="compact"
                  tone={imapSec === "starttls" ? "primary" : "secondary"}
                  label={m(msg("IMAP STARTTLS"))}
                  onPress={() => setImapSec("starttls")}
                />
              </View>
              <View className="flex-row gap-2">
                <TextInput
                  value={smtpHost}
                  onChangeText={setSmtpHost}
                  placeholder={m(msg("SMTP host"))}
                  autoCapitalize="none"
                  className="flex-1 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                />
                <TextInput
                  value={smtpPort}
                  onChangeText={setSmtpPort}
                  placeholder={m(msg("Port"))}
                  keyboardType="number-pad"
                  className="w-20 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                />
              </View>
              <View className="flex-row gap-2">
                <Button
                  size="compact"
                  tone={smtpSec === "tls" ? "primary" : "secondary"}
                  label={m(msg("SMTP TLS"))}
                  onPress={() => setSmtpSec("tls")}
                />
                <Button
                  size="compact"
                  tone={smtpSec === "starttls" ? "primary" : "secondary"}
                  label={m(msg("SMTP STARTTLS"))}
                  onPress={() => setSmtpSec("starttls")}
                />
              </View>
              <Button
                size="compact"
                disabled={
                  busy || !accAddress.trim() || !accPassword || !imapHost.trim() || !smtpHost.trim()
                }
                label={m(msg("Connect account"))}
                onPress={submitAccount}
              />
            </View>
          ) : null}

          {accounts.length === 0 ? (
            <Text className="text-xs opacity-60">
              {m(msg("No mailboxes connected yet. Add an IMAP/SMTP account above."))}
            </Text>
          ) : (
            <>
              <View className="flex-row flex-wrap gap-1.5">
                {accounts.length > 1 ? (
                  <Button
                    size="compact"
                    tone={isAllInboxes ? "primary" : "secondary"}
                    label={m(msg("All inboxes"))}
                    onPress={() => {
                      setSelectedAccountId(ALL_INBOXES_ID);
                      setSubTab("mail");
                      setSelectedThread(null);
                      setThreadMessages([]);
                      void loadAllInboxes();
                    }}
                  />
                ) : null}
                {accounts.map((acc) => (
                  <Button
                    key={acc.id}
                    size="compact"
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

              <View className="flex-row flex-wrap gap-1.5">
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
                    size="compact"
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
                <View className="gap-2">
                  {templates.map((tpl) => {
                    const logoUri = tpl.logo ? loadedPictures[tpl.logo.id] : undefined;
                    const pictureUri = tpl.picture ? loadedPictures[tpl.picture.id] : undefined;
                    return (
                      <View
                        key={tpl.id}
                        className="gap-1.5 rounded-lg border border-border/50 p-2.5"
                      >
                        <Text className="text-xs font-semibold">{tpl.name}</Text>
                        <Text className="text-xs opacity-75">{tpl.subject}</Text>
                        <View className="flex-row flex-wrap gap-2">
                          <Button
                            size="compact"
                            tone="secondary"
                            label={m(msg("Use in compose"))}
                            onPress={() => {
                              setSubject(tpl.subject);
                              setBody(tpl.text);
                              setSubTab("mail");
                            }}
                          />
                          {tpl.logo ? (
                            <Button
                              size="compact"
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
                              size="compact"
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
                              size="compact"
                              tone="danger"
                              disabled={busy}
                              label={m(msg("Delete"))}
                              onPress={() => {
                                setBusy(true);
                                void runAction({
                                  environmentId,
                                  input: { _tag: "removeTemplate", id: tpl.id },
                                }).then((res) => {
                                  setBusy(false);
                                  if (res._tag !== "Success") {
                                    reportOpenBotFailure(m(msg("Email Center")), res);
                                  }
                                });
                              }}
                            />
                          ) : null}
                        </View>
                        {logoUri ? (
                          <Image
                            source={{ uri: logoUri }}
                            accessibilityLabel={m(msg("Template logo"))}
                            className="h-12 w-28 rounded-md bg-subtle"
                            resizeMode="contain"
                          />
                        ) : null}
                        {pictureUri ? (
                          <Image
                            source={{ uri: pictureUri }}
                            accessibilityLabel={m(msg("Template picture"))}
                            className="h-32 w-full rounded-md bg-subtle"
                            resizeMode="contain"
                          />
                        ) : null}
                      </View>
                    );
                  })}
                  {canManage ? (
                    <View className="gap-1.5 rounded-lg border border-border/60 p-2.5">
                      <Text className="text-xs font-semibold">{m(msg("New template"))}</Text>
                      <TextInput
                        value={tplName}
                        onChangeText={setTplName}
                        placeholder={m(msg("Template name"))}
                        className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                      />
                      <TextInput
                        value={tplSubject}
                        onChangeText={setTplSubject}
                        placeholder={m(msg("Subject"))}
                        className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                      />
                      <TextInput
                        value={tplText}
                        onChangeText={setTplText}
                        multiline
                        placeholder={m(msg("Template body"))}
                        className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                      />
                      <View className="flex-row flex-wrap gap-1.5">
                        <Button
                          size="compact"
                          tone="secondary"
                          disabled={busy}
                          label={tplLogo ? m(msg("Change logo")) : m(msg("Add logo"))}
                          onPress={() => {
                            void uploadPicture(true).then((pic) => {
                              if (pic) setTplLogo(pic);
                            });
                          }}
                        />
                        {tplLogo ? (
                          <Button
                            size="compact"
                            tone="danger"
                            disabled={busy}
                            label={m(msg("Remove logo"))}
                            onPress={() => setTplLogo(null)}
                          />
                        ) : null}
                        <Button
                          size="compact"
                          tone="secondary"
                          disabled={busy}
                          label={tplPicture ? m(msg("Change picture")) : m(msg("Add picture"))}
                          onPress={() => {
                            void uploadPicture(false).then((pic) => {
                              if (pic) setTplPicture(pic);
                            });
                          }}
                        />
                        {tplPicture ? (
                          <Button
                            size="compact"
                            tone="danger"
                            disabled={busy}
                            label={m(msg("Remove picture"))}
                            onPress={() => setTplPicture(null)}
                          />
                        ) : null}
                      </View>
                      {tplLogo && loadedPictures[tplLogo.id] ? (
                        <Image
                          source={{ uri: loadedPictures[tplLogo.id] }}
                          accessibilityLabel={m(msg("Template logo"))}
                          className="h-12 w-28 rounded-md bg-subtle"
                          resizeMode="contain"
                        />
                      ) : null}
                      {tplPicture && loadedPictures[tplPicture.id] ? (
                        <Image
                          source={{ uri: loadedPictures[tplPicture.id] }}
                          accessibilityLabel={m(msg("Template picture"))}
                          className="h-32 w-full rounded-md bg-subtle"
                          resizeMode="contain"
                        />
                      ) : null}
                      <Button
                        size="compact"
                        disabled={busy || !tplName.trim()}
                        label={m(msg("Save template"))}
                        onPress={() => {
                          setBusy(true);
                          void runAction({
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
                          }).then((res) => {
                            setBusy(false);
                            if (res._tag !== "Success") {
                              reportOpenBotFailure(m(msg("Email Center")), res);
                            } else {
                              setTplName("");
                              setTplSubject("");
                              setTplText("");
                              setTplLogo(null);
                              setTplPicture(null);
                            }
                          });
                        }}
                      />
                    </View>
                  ) : null}
                </View>
              ) : subTab === "signatures" ? (
                <View className="gap-2">
                  {signatures.map((sig) => {
                    const isDefault =
                      account &&
                      defaultSignatures.some(
                        (d) => d.accountId === account.id && d.signatureId === sig.id,
                      );
                    const hasCard = signatureCards.some((c) => c.signatureId === sig.id);
                    return (
                      <View
                        key={sig.id}
                        className="gap-1.5 rounded-lg border border-border/50 p-2.5"
                      >
                        <Text className="text-xs font-semibold">
                          {`${sig.name}${hasCard ? ` (${m(msg("Card"))})` : ""}${isDefault ? ` · ${m(msg("Default"))}` : ""}`}
                        </Text>
                        <Text className="text-xs opacity-75" numberOfLines={3}>
                          {sig.text}
                        </Text>
                        {canManage ? (
                          <View className="flex-row flex-wrap gap-1.5">
                            {account ? (
                              <Button
                                size="compact"
                                tone="secondary"
                                disabled={busy}
                                label={
                                  isDefault ? m(msg("Clear default")) : m(msg("Set as default"))
                                }
                                onPress={() => {
                                  setBusy(true);
                                  void runAction({
                                    environmentId,
                                    input: {
                                      _tag: "setDefaultSignature",
                                      accountId: account.id,
                                      signatureId: isDefault ? null : sig.id,
                                    },
                                  }).then((res) => {
                                    setBusy(false);
                                    if (res._tag !== "Success") {
                                      reportOpenBotFailure(m(msg("Email Center")), res);
                                    }
                                  });
                                }}
                              />
                            ) : null}
                            <Button
                              size="compact"
                              tone="danger"
                              disabled={busy}
                              label={m(msg("Delete"))}
                              onPress={() => {
                                setBusy(true);
                                void runAction({
                                  environmentId,
                                  input: { _tag: "removeSignature", id: sig.id },
                                }).then((res) => {
                                  setBusy(false);
                                  if (res._tag !== "Success") {
                                    reportOpenBotFailure(m(msg("Email Center")), res);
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
                    <View className="gap-2 rounded-lg border border-border/60 p-2.5">
                      <Text className="text-xs font-semibold">
                        {m(msg("Add signature or card"))}
                      </Text>
                      <TextInput
                        value={sigName}
                        onChangeText={setSigName}
                        placeholder={m(msg("Signature name"))}
                        className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                      />
                      <TextInput
                        value={sigText}
                        onChangeText={setSigText}
                        multiline
                        placeholder={m(msg("Plain text signature"))}
                        className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                      />
                      <Button
                        size="compact"
                        disabled={busy || !sigName.trim()}
                        label={m(msg("Save text signature"))}
                        onPress={() => {
                          setBusy(true);
                          void runAction({
                            environmentId,
                            input: {
                              _tag: "saveSignature",
                              id: null,
                              name: sigName.trim(),
                              text: sigText,
                            },
                          }).then((res) => {
                            setBusy(false);
                            if (res._tag !== "Success") {
                              reportOpenBotFailure(m(msg("Email Center")), res);
                            } else {
                              setSigName("");
                              setSigText("");
                            }
                          });
                        }}
                      />
                      <TextInput
                        value={cardFullName}
                        onChangeText={setCardFullName}
                        placeholder={m(msg("Signature card full name"))}
                        className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                      />
                      <TextInput
                        value={cardJobTitle}
                        onChangeText={setCardJobTitle}
                        placeholder={m(msg("Job title"))}
                        className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                      />
                      <TextInput
                        value={cardLines}
                        onChangeText={setCardLines}
                        placeholder={m(msg("Extra lines (comma-separated)"))}
                        className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                      />
                      <View className="flex-row flex-wrap gap-1.5">
                        <Button
                          size="compact"
                          tone="secondary"
                          disabled={busy}
                          label={cardLogo ? m(msg("Change logo")) : m(msg("Add logo"))}
                          onPress={() => {
                            void uploadPicture(true).then((pic) => {
                              if (pic) setCardLogo(pic);
                            });
                          }}
                        />
                        {cardLogo ? (
                          <Button
                            size="compact"
                            tone="danger"
                            disabled={busy}
                            label={m(msg("Remove logo"))}
                            onPress={() => setCardLogo(null)}
                          />
                        ) : null}
                      </View>
                      {cardLogo && loadedPictures[cardLogo.id] ? (
                        <Image
                          source={{ uri: loadedPictures[cardLogo.id] }}
                          accessibilityLabel={m(msg("Signature logo"))}
                          className="h-12 w-28 rounded-md bg-subtle"
                          resizeMode="contain"
                        />
                      ) : null}
                      <Button
                        size="compact"
                        tone="secondary"
                        disabled={busy || !sigName.trim() || !cardFullName.trim()}
                        label={m(msg("Save signature card"))}
                        onPress={() => {
                          setBusy(true);
                          void runAction({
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
                          }).then((res) => {
                            setBusy(false);
                            if (res._tag !== "Success") {
                              reportOpenBotFailure(m(msg("Email Center")), res);
                            } else {
                              setSigName("");
                              setCardFullName("");
                              setCardJobTitle("");
                              setCardLines("");
                              setCardLogo(null);
                            }
                          });
                        }}
                      />
                    </View>
                  ) : null}
                </View>
              ) : subTab === "bots" ? (
                <View className="gap-2">
                  {bots.length === 0 ? (
                    <Text className="text-xs opacity-60">{m(msg("No bots configured."))}</Text>
                  ) : (
                    bots.map((bot) => {
                      const mode = agentSendModes[bot.id] ?? "ask";
                      return (
                        <View
                          key={bot.id}
                          className="flex-row items-center justify-between gap-2 rounded-lg border border-border/50 p-2.5"
                        >
                          <Text className="flex-1 text-xs font-medium">{bot.name}</Text>
                          <View className="flex-row gap-1.5">
                            <Button
                              size="compact"
                              tone={mode === "ask" ? "primary" : "secondary"}
                              disabled={!canManage || busy}
                              label={m(msg("Ask"))}
                              onPress={() => {
                                setBusy(true);
                                void runAction({
                                  environmentId,
                                  input: {
                                    _tag: "setAgentSendMode",
                                    agentId: bot.id,
                                    mode: "ask",
                                  },
                                }).finally(() => setBusy(false));
                              }}
                            />
                            <Button
                              size="compact"
                              tone={mode === "auto" ? "primary" : "secondary"}
                              disabled={!canManage || busy}
                              label={m(msg("Auto"))}
                              onPress={() => {
                                setBusy(true);
                                void runAction({
                                  environmentId,
                                  input: {
                                    _tag: "setAgentSendMode",
                                    agentId: bot.id,
                                    mode: "auto",
                                  },
                                }).finally(() => setBusy(false));
                              }}
                            />
                          </View>
                        </View>
                      );
                    })
                  )}
                </View>
              ) : subTab === "account" && account ? (
                <View className="gap-2 rounded-lg border border-border/60 p-2.5">
                  <Text className="text-xs font-semibold">{account.address}</Text>
                  <TextInput
                    value={editAccountName}
                    onChangeText={setEditAccountName}
                    placeholder={m(msg("Display name"))}
                    className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                  />
                  <View className="flex-row items-center justify-between">
                    <Text className="text-xs">{m(msg("Catch-all mailbox"))}</Text>
                    <Switch
                      value={editAccountCatchAll}
                      disabled={!canManage || busy}
                      onValueChange={setEditAccountCatchAll}
                    />
                  </View>
                  <View className="flex-row gap-2">
                    <Button
                      size="compact"
                      disabled={!canManage || busy}
                      label={m(msg("Save account"))}
                      onPress={() => {
                        setBusy(true);
                        void runAction({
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
                            reportOpenBotFailure(m(msg("Email Center")), res);
                          }
                        });
                      }}
                    />
                    <Button
                      size="compact"
                      tone="danger"
                      disabled={!canManage || busy}
                      label={m(msg("Remove account"))}
                      onPress={() => {
                        Dialog.confirm({
                          title: m(msg("Remove mailbox?")),
                          message: account.address,
                          confirmText: m(msg("Remove")),
                          destructive: true,
                          onConfirm: () => {
                            setBusy(true);
                            void runAction({
                              environmentId,
                              input: { _tag: "removeAccount", accountId: account.id },
                            }).then((res) => {
                              setBusy(false);
                              if (res._tag !== "Success") {
                                reportOpenBotFailure(m(msg("Email Center")), res);
                              } else {
                                setSelectedAccountId("");
                                setSubTab("mail");
                              }
                            });
                          },
                        });
                      }}
                    />
                  </View>
                </View>
              ) : account ? (
                selectedThread ? (
                  /* Email Detail / Reading View */
                  <View className="gap-2.5 rounded-lg border border-border/60 p-3">
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Back to inbox"))}
                      onPress={() => {
                        setSelectedThread(null);
                        setThreadMessages([]);
                      }}
                    />
                    <Text className="text-sm font-semibold">
                      {selectedThread.subject || m(msg("(No subject)"))}
                    </Text>

                    {canManage ? (
                      <View className="flex-row flex-wrap gap-1.5">
                        {threadMessages.length > 0 ? (
                          <>
                            <Button
                              size="compact"
                              label={m(msg("Reply"))}
                              onPress={() => {
                                const last = threadMessages[threadMessages.length - 1];
                                if (last) startReply(last, false);
                              }}
                            />
                            <Button
                              size="compact"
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
                          size="compact"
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
                          size="compact"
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
                          size="compact"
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
                      <Text className="text-xs opacity-60">{m(msg("Loading message…"))}</Text>
                    ) : (
                      threadMessages.map((entry) => (
                        <View
                          key={`${entry.ref.folderPath}:${entry.ref.uid}`}
                          className="gap-1.5 rounded-lg border border-border/50 p-2.5"
                        >
                          <Text className="text-xs font-semibold">
                            {entry.from.name
                              ? `${entry.from.name} <${entry.from.address}>`
                              : entry.from.address}
                          </Text>
                          {entry.to.length > 0 ? (
                            <Text className="text-xs opacity-70">
                              {`${m(msg("To:"))} ${entry.to.map((p) => p.address).join(", ")}`}
                            </Text>
                          ) : null}
                          {entry.cc.length > 0 ? (
                            <Text className="text-xs opacity-70">
                              {`${m(msg("Cc:"))} ${entry.cc.map((p) => p.address).join(", ")}`}
                            </Text>
                          ) : null}
                          <Text className="text-xs opacity-60">{entry.at}</Text>
                          <View className="flex-row flex-wrap gap-1.5">
                            <Button
                              size="compact"
                              tone="secondary"
                              disabled={busy}
                              label={m(msg("Copy email link"))}
                              onPress={() =>
                                void handleCopyMessageLink(selectedThread.accountId, entry.ref)
                              }
                            />
                          </View>
                          <Text className="text-xs leading-5">{entry.text}</Text>
                          {entry.attachments.length > 0 ? (
                            <View className="gap-1.5 pt-1">
                              <Text className="text-xs font-medium">{m(msg("Attachments"))}</Text>
                              {entry.attachments.map((att) => (
                                <View
                                  key={`${att.part ?? att.name}-${att.size}`}
                                  className="flex-row items-center justify-between gap-2"
                                >
                                  <Text className="flex-1 text-xs opacity-75" numberOfLines={1}>
                                    {`${att.name} (${formatBytes(att.size)})`}
                                  </Text>
                                  {canManage ? (
                                    <Button
                                      size="compact"
                                      tone="secondary"
                                      disabled={busy}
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
                  <View className="gap-2">
                    <View className="flex-row flex-wrap gap-1.5">
                      <Button
                        size="compact"
                        tone={selectedFolder === "INBOX" ? "primary" : "secondary"}
                        disabled={busy}
                        label={isAllInboxes ? m(msg("Refresh all inboxes")) : m(msg("Inbox"))}
                        onPress={() =>
                          isAllInboxes ? void loadAllInboxes() : loadInbox(account.id, "INBOX")
                        }
                      />
                      {!isAllInboxes
                        ? folders
                            .filter((f) => f.path !== "INBOX")
                            .slice(0, 6)
                            .map((folder) => (
                              <Button
                                key={folder.path}
                                size="compact"
                                tone={selectedFolder === folder.path ? "primary" : "secondary"}
                                disabled={busy}
                                label={folder.name}
                                onPress={() => loadInbox(account.id, folder.path)}
                              />
                            ))
                        : null}
                      <Button
                        size="compact"
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Open link"))}
                        onPress={handleOpenDeepLink}
                      />
                    </View>

                    {threads.slice(0, 20).map((t) => (
                      <Pressable
                        key={`${t.accountId}:${t.id}`}
                        onPress={() => openThreadDetail(t)}
                        className="gap-0.5 rounded-lg border border-border/50 p-2.5"
                      >
                        <Text className="text-xs font-semibold">
                          {t.from.name || t.from.address}
                        </Text>
                        {isAllInboxes ? (
                          <Text className="text-xs opacity-60">
                            {accountAddressById.get(t.accountId) ?? t.accountId}
                          </Text>
                        ) : null}
                        <Text className="text-xs">{t.subject || m(msg("(No subject)"))}</Text>
                        {t.preview ? (
                          <Text className="text-xs opacity-60" numberOfLines={2}>
                            {t.preview}
                          </Text>
                        ) : null}
                      </Pressable>
                    ))}

                    {canManage ? (
                      <View className="gap-1.5 pt-2">
                        <Text className="text-xs font-semibold">
                          {replyTo ? m(msg("Reply")) : m(msg("Compose"))}
                        </Text>
                        <TextInput
                          value={to}
                          onChangeText={setTo}
                          placeholder={m(msg("To"))}
                          autoCapitalize="none"
                          keyboardType="email-address"
                          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                        />
                        <TextInput
                          value={cc}
                          onChangeText={setCc}
                          placeholder={m(msg("Cc"))}
                          autoCapitalize="none"
                          keyboardType="email-address"
                          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                        />
                        <TextInput
                          value={bcc}
                          onChangeText={setBcc}
                          placeholder={m(msg("Bcc"))}
                          autoCapitalize="none"
                          keyboardType="email-address"
                          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                        />
                        <TextInput
                          value={subject}
                          onChangeText={setSubject}
                          placeholder={m(msg("Subject"))}
                          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                        />
                        <TextInput
                          value={body}
                          onChangeText={setBody}
                          placeholder={m(msg("Message"))}
                          multiline
                          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                        />
                        <View className="flex-row flex-wrap gap-2">
                          <Button
                            size="compact"
                            tone="secondary"
                            disabled={busy || !body.trim()}
                            label={m(msg("Polish with AI"))}
                            onPress={() => {
                              setBusy(true);
                              void runAction({
                                environmentId,
                                input: { _tag: "enhance", text: body },
                              }).then((res) => {
                                setBusy(false);
                                if (res._tag === "Success" && res.value._tag === "enhanced") {
                                  setBody(res.value.text);
                                } else if (res._tag !== "Success") {
                                  reportOpenBotFailure(m(msg("Email Center")), res);
                                }
                              });
                            }}
                          />
                          {(["improve", "shorter", "friendlier", "formal"] as const).map((tone) => (
                            <Button
                              key={tone}
                              size="compact"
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
                                void runAction({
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
                                }).then((res) => {
                                  setBusy(false);
                                  if (res._tag === "Success" && res.value._tag === "suggested") {
                                    setSuggestions(res.value.replies);
                                  } else if (res._tag !== "Success") {
                                    reportOpenBotFailure(m(msg("Email Center")), res);
                                  }
                                });
                              }}
                            />
                          ))}
                          <Button
                            size="compact"
                            tone="secondary"
                            disabled={busy || (!subject.trim() && !body.trim())}
                            label={m(msg("Save draft"))}
                            onPress={() => {
                              setBusy(true);
                              void runAction({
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
                                  ...(bcc.trim()
                                    ? {
                                        bcc: bcc
                                          .split(/[,;\s]+/u)
                                          .map((s) => s.trim())
                                          .filter(Boolean),
                                      }
                                    : {}),
                                  subject,
                                  text: body,
                                  replyTo,
                                  replaces: activeDraftRef,
                                },
                              }).then((res) => {
                                setBusy(false);
                                if (res._tag === "Success" && res.value._tag === "draft") {
                                  setActiveDraftRef(res.value.ref ?? null);
                                } else if (res._tag !== "Success") {
                                  reportOpenBotFailure(m(msg("Email Center")), res);
                                }
                              });
                            }}
                          />
                          {activeDraftRef ? (
                            <Button
                              size="compact"
                              tone="danger"
                              disabled={busy}
                              label={m(msg("Delete draft"))}
                              onPress={() => {
                                setBusy(true);
                                void runAction({
                                  environmentId,
                                  input: {
                                    _tag: "deleteDraft",
                                    accountId: account.id,
                                    ref: activeDraftRef,
                                  },
                                }).then((res) => {
                                  setBusy(false);
                                  if (res._tag !== "Success") {
                                    reportOpenBotFailure(m(msg("Email Center")), res);
                                  } else {
                                    setActiveDraftRef(null);
                                  }
                                });
                              }}
                            />
                          ) : null}
                          <Button
                            size="compact"
                            label={m(msg("Send email"))}
                            disabled={busy || !to.trim()}
                            onPress={() => {
                              setBusy(true);
                              void runAction({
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
                                  ...(bcc.trim()
                                    ? {
                                        bcc: bcc
                                          .split(/[,;\s]+/u)
                                          .map((s) => s.trim())
                                          .filter(Boolean),
                                      }
                                    : {}),
                                  subject,
                                  text: body,
                                  replyTo,
                                  ...(activeDraftRef ? { draft: activeDraftRef } : {}),
                                },
                              }).then((res) => {
                                setBusy(false);
                                if (res._tag !== "Success")
                                  reportOpenBotFailure(m(msg("Email Center")), res);
                                else {
                                  setTo("");
                                  setCc("");
                                  setBcc("");
                                  setSubject("");
                                  setBody("");
                                  setReplyTo(null);
                                  setActiveDraftRef(null);
                                  setSuggestions([]);
                                }
                              });
                            }}
                          />
                        </View>
                        <TextInput
                          value={suggestInstruction}
                          onChangeText={setSuggestInstruction}
                          placeholder={m(msg("AI suggestion instruction (optional)"))}
                          className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                        />
                        {suggestions.length > 0 ? (
                          <View className="gap-1.5">
                            {suggestions.map((item) => (
                              <Pressable
                                key={item.label}
                                onPress={() => setBody(item.text)}
                                className="rounded-lg border border-border/60 p-2"
                              >
                                <Text className="text-xs font-semibold">{item.label}</Text>
                                <Text className="text-xs opacity-75" numberOfLines={2}>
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
            </>
          )}
        </View>
      ) : null}
    </View>
  );
}

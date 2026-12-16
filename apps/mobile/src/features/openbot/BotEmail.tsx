import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotEmailMessage,
  OpenBotEmailMessageRef,
  OpenBotEmailSecurity,
  OpenBotEmailThreadSummary,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, Switch, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function BotEmail({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  return (
    <SettingsSection title={m(msg("Email Center"))}>
      <View className="gap-3 px-4 py-3">
        <Button
          size="compact"
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <EmailContent environmentId={environmentId} /> : null}
      </View>
    </SettingsSection>
  );
}

function EmailContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const email = useAtomValue(serverEnvironment.openbotEmail({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotEmailAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotEmailAction, { reportFailure: false });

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

  // Compose state
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [replyTo, setReplyTo] = useState<OpenBotEmailMessageRef | null>(null);

  const snapshot = AsyncResult.getOrElse(email, () => null);
  const accounts = snapshot?.overview.accounts ?? [];
  const account =
    accounts.find((a) => a.id === selectedAccountId) ??
    accounts.find((a) => a.id === snapshot?.overview.defaultAccountId) ??
    accounts[0] ??
    null;
  const folders = (snapshot?.overview.folders ?? []).filter(
    (f) => account && f.accountId === account.id && f.selectable,
  );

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
                {accounts.map((acc) => (
                  <Button
                    key={acc.id}
                    size="compact"
                    tone={account?.id === acc.id ? "primary" : "secondary"}
                    label={acc.address}
                    onPress={() => {
                      setSelectedAccountId(acc.id);
                      setThreads([]);
                      setSelectedThread(null);
                      setThreadMessages([]);
                    }}
                  />
                ))}
              </View>

              {account ? (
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
                          <Text className="text-xs leading-5">{entry.text}</Text>
                          {entry.attachments.length > 0 ? (
                            <View className="gap-1 pt-1">
                              <Text className="text-xs font-medium">{m(msg("Attachments"))}</Text>
                              {entry.attachments.map((att) => (
                                <Text
                                  key={`${att.part ?? att.name}-${att.size}`}
                                  className="text-xs opacity-75"
                                >
                                  {`${att.name} (${formatBytes(att.size)})`}
                                </Text>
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
                        label={m(msg("Inbox"))}
                        onPress={() => loadInbox(account.id, "INBOX")}
                      />
                      {folders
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
                        ))}
                    </View>

                    {threads.slice(0, 20).map((t) => (
                      <Pressable
                        key={t.id}
                        onPress={() => openThreadDetail(t)}
                        className="gap-0.5 rounded-lg border border-border/50 p-2.5"
                      >
                        <Text className="text-xs font-semibold">
                          {t.from.name || t.from.address}
                        </Text>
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
                          placeholder={m(msg("Cc (optional)"))}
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
                        <View className="flex-row gap-2">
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
                                  subject,
                                  text: body,
                                  replyTo,
                                },
                              }).then((res) => {
                                setBusy(false);
                                if (res._tag !== "Success")
                                  reportOpenBotFailure(m(msg("Email Center")), res);
                                else {
                                  setTo("");
                                  setCc("");
                                  setSubject("");
                                  setBody("");
                                  setReplyTo(null);
                                }
                              });
                            }}
                          />
                        </View>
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

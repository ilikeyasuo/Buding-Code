import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OpenBotEmailMessage,
  OpenBotEmailMessageRef,
  OpenBotEmailSecurity,
  OpenBotEmailThreadSummary,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function BotEmail({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  return (
    <GroupedSection title={m(msg("Email Center"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <Button
          compact
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <EmailContent environmentId={environmentId} /> : null}
      </View>
    </GroupedSection>
  );
}

function EmailContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const email = useAtomValue(serverEnvironment.openbotEmail({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotEmailAction.permissionAtom(environmentId),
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

  // Compose state
  const [to, setTo] = useState("");
  const [cc, setCc] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [replyTo, setReplyTo] = useState<OpenBotEmailMessageRef | null>(null);
  const [composeRev, setComposeRev] = useState(0);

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
                {accounts.map((acc) => (
                  <Button
                    key={acc.id}
                    compact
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
                          <Text color={theme.secondary} fontSize={11}>
                            {entry.at}
                          </Text>
                          <Text color={theme.foreground} fontSize={13}>
                            {entry.text}
                          </Text>
                          {entry.attachments.length > 0 ? (
                            <View layout={{ gap: 2 }}>
                              <Text color={theme.foreground} fontSize={12} fontWeight="medium">
                                {m(msg("Attachments"))}
                              </Text>
                              {entry.attachments.map((att) => (
                                <Text
                                  key={`${att.part ?? att.name}-${att.size}`}
                                  color={theme.secondary}
                                  fontSize={12}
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
                  <View layout={{ gap: 8 }}>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Button
                        compact
                        tone={selectedFolder === "INBOX" ? "primary" : "secondary"}
                        disabled={busy}
                        label={m(msg("Inbox"))}
                        onPress={() => loadFolder(account.id, "INBOX")}
                      />
                      {folders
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
                        ))}
                    </View>

                    {threads.slice(0, 12).map((t) => (
                      <Pressable
                        key={t.id}
                        onPress={() => openThreadDetail(t)}
                        layout={{ gap: 2, padding: 6 }}
                      >
                        <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                          {t.from.name || t.from.address}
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
                          placeholder={m(msg("Cc (optional)"))}
                          onTextChanged={(event) => setCc(event.text)}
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
                        <View layout={{ flexDirection: "row", gap: 6 }}>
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
                                    subject,
                                    text: body,
                                    replyTo,
                                  },
                                },
                              ).then((res) => {
                                setBusy(false);
                                if (res._tag !== "Success")
                                  reportOpenBotFailure(m(msg("Email Center")), res, m);
                                else {
                                  setTo("");
                                  setCc("");
                                  setSubject("");
                                  setBody("");
                                  setReplyTo(null);
                                  setComposeRev((prev) => prev + 1);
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
            </View>
          )}
        </View>
      ) : null}
    </View>
  );
}

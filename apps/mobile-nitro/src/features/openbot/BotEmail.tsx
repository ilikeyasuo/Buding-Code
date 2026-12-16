import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, OpenBotEmailThreadSummary } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
  const [threads, setThreads] = useState<readonly OpenBotEmailThreadSummary[]>([]);
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");

  const snapshot = AsyncResult.getOrElse(email, () => null);
  const account = snapshot?.overview.accounts[0] ?? null;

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
        account ? (
          <View layout={{ gap: 8 }}>
            <Text color={theme.secondary} fontSize={12}>
              {account.address}
            </Text>
            <Button
              compact
              tone="secondary"
              label={m(msg("Load inbox"))}
              onPress={() => {
                void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
                  environmentId,
                  input: { _tag: "list", accountId: account.id, folderPath: "INBOX" },
                }).then((res) => {
                  if (res._tag === "Success" && res.value._tag === "listed") {
                    setThreads(res.value.threads);
                  } else if (res._tag !== "Success") {
                    reportOpenBotFailure(m(msg("Email Center")), res, m);
                  }
                });
              }}
            />
            {threads.slice(0, 8).map((t) => (
              <View key={t.id} layout={{ gap: 2 }}>
                <Text color={theme.foreground} fontSize={12}>
                  {t.from.name || t.from.address}
                </Text>
                <Text color={theme.secondary} fontSize={12}>
                  {t.subject}
                </Text>
              </View>
            ))}
            {canManage ? (
              <View layout={{ gap: 6 }}>
                <TextInput
                  defaultValue={to}
                  placeholder={m(msg("To"))}
                  onTextChanged={(event) => setTo(event.text)}
                  layout={{ minHeight: 34 }}
                />
                <TextInput
                  defaultValue={subject}
                  placeholder={m(msg("Subject"))}
                  onTextChanged={(event) => setSubject(event.text)}
                  layout={{ minHeight: 34 }}
                />
                <TextInput
                  defaultValue={body}
                  placeholder={m(msg("Message"))}
                  onTextChanged={(event) => setBody(event.text)}
                  layout={{ minHeight: 44 }}
                />
                <Button
                  compact
                  label={m(msg("Send email"))}
                  disabled={!to.trim()}
                  onPress={() => {
                    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotEmailAction, {
                      environmentId,
                      input: {
                        _tag: "send",
                        accountId: account.id,
                        from: account.address,
                        to: to
                          .split(/[,;\s]+/u)
                          .map((s) => s.trim())
                          .filter(Boolean),
                        cc: [],
                        subject,
                        text: body,
                        replyTo: null,
                      },
                    }).then((res) => {
                      if (res._tag !== "Success")
                        reportOpenBotFailure(m(msg("Email Center")), res, m);
                    });
                  }}
                />
              </View>
            ) : null}
          </View>
        ) : (
          <Text color={theme.secondary} fontSize={12}>
            {m(msg("No mailboxes connected yet. Add an account from desktop or web."))}
          </Text>
        )
      ) : null}
    </View>
  );
}

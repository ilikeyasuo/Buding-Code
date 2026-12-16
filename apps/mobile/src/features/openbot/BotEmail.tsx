import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OpenBotEmailThreadSummary } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Switch, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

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
  const [threads, setThreads] = useState<readonly OpenBotEmailThreadSummary[]>([]);
  const [to, setTo] = useState("");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");

  const snapshot = AsyncResult.getOrElse(email, () => null);
  const account = snapshot?.overview.accounts[0] ?? null;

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
        <View className="gap-2">
          {snapshot.overview.accounts.length === 0 ? (
            <Text className="text-xs opacity-60">
              {m(msg("No mailboxes connected yet. Add an account from desktop or web."))}
            </Text>
          ) : (
            <>
              {snapshot.overview.accounts.map((acc) => (
                <Text key={acc.id} className="text-xs font-medium">
                  {acc.address}
                </Text>
              ))}
              {account ? (
                <View className="gap-2">
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Load inbox"))}
                    onPress={() => {
                      void runAction({
                        environmentId,
                        input: { _tag: "list", accountId: account.id, folderPath: "INBOX" },
                      }).then((res) => {
                        if (res._tag === "Success" && res.value._tag === "listed") {
                          setThreads(res.value.threads);
                        } else if (res._tag !== "Success") {
                          reportOpenBotFailure(m(msg("Email Center")), res);
                        }
                      });
                    }}
                  />
                  {threads.slice(0, 10).map((t) => (
                    <View key={t.id} className="rounded-lg border border-border/50 p-2">
                      <Text className="text-xs font-medium">{t.from.name || t.from.address}</Text>
                      <Text className="text-xs">{t.subject}</Text>
                    </View>
                  ))}
                  {canManage ? (
                    <View className="gap-1.5 pt-2">
                      <TextInput
                        value={to}
                        onChangeText={setTo}
                        placeholder={m(msg("To"))}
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
                      <Button
                        size="compact"
                        label={m(msg("Send email"))}
                        disabled={!to.trim()}
                        onPress={() => {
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
                              cc: [],
                              subject,
                              text: body,
                              replyTo: null,
                            },
                          }).then((res) => {
                            if (res._tag !== "Success")
                              reportOpenBotFailure(m(msg("Email Center")), res);
                            else {
                              setTo("");
                              setSubject("");
                              setBody("");
                            }
                          });
                        }}
                      />
                    </View>
                  ) : null}
                </View>
              ) : null}
            </>
          )}
        </View>
      ) : null}
    </View>
  );
}

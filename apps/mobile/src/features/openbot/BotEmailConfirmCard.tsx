import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotEmailAccount,
  OpenBotEmailPendingConfirmation,
  OpenBotEmailSendConfirmationDecision,
} from "@t3tools/contracts/openbotEmail";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportOpenBotFailure } from "./openbotHelpers";

interface EmailConfirmDraft {
  readonly subject: string;
  readonly body: string;
}

const accountLabel = (accountId: string, accounts: readonly OpenBotEmailAccount[]): string => {
  const account = accounts.find((entry) => entry.id === accountId);
  if (!account) return accountId;
  return account.name ? `${account.name} <${account.address}>` : account.address;
};

export function BotEmailConfirmCard({
  environmentId,
  agentId,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentId?: string | null;
}) {
  const m = useMessages();
  const snapshotResult = useAtomValue(serverEnvironment.openbotEmail({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotEmailAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotEmailAction, {
    label: "email send confirmation",
    reportFailure: false,
    reportDefect: false,
  });
  const [drafts, setDrafts] = useState<Record<string, EmailConfirmDraft>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  if (!AsyncResult.isSuccess(snapshotResult)) return null;

  const snapshot = snapshotResult.value;
  const pending = (snapshot.pendingConfirmations ?? []).filter(
    (confirmation) => !agentId || confirmation.agentId === agentId,
  );
  if (pending.length === 0) return null;

  const draftFor = (confirmation: OpenBotEmailPendingConfirmation): EmailConfirmDraft =>
    drafts[confirmation.id] ?? {
      subject: confirmation.subject,
      body: confirmation.body,
    };

  const updateDraft = (
    confirmation: OpenBotEmailPendingConfirmation,
    patch: Partial<EmailConfirmDraft>,
  ) => {
    setDrafts((current) => {
      const base = current[confirmation.id] ?? {
        subject: confirmation.subject,
        body: confirmation.body,
      };
      return { ...current, [confirmation.id]: { ...base, ...patch } };
    });
  };

  const respond = async (
    confirmation: OpenBotEmailPendingConfirmation,
    decision: OpenBotEmailSendConfirmationDecision,
  ) => {
    const draft = draftFor(confirmation);
    setSubmittingId(confirmation.id);
    const result = await runAction({
      environmentId,
      input:
        decision === "cancel"
          ? {
              _tag: "respondSendConfirmation",
              confirmationId: confirmation.id,
              decision: "cancel",
            }
          : {
              _tag: "respondSendConfirmation",
              confirmationId: confirmation.id,
              decision,
              editedSubject: draft.subject,
              editedBody: draft.body,
            },
    });
    setSubmittingId(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not respond to the email confirmation")), result);
      return;
    }
    setDrafts((current) => {
      const next = { ...current };
      delete next[confirmation.id];
      return next;
    });
  };

  return (
    <View className="mx-4 my-2 gap-2.5 rounded-xl border border-border bg-card p-3">
      <View className="gap-0.5">
        <Text className="text-sm font-semibold text-foreground">
          {pending.length > 1
            ? m(msg`Email send confirmation (${{ count: pending.length }})`)
            : m(msg("Email send confirmation"))}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {m(msg("Review or edit before sending."))}
        </Text>
      </View>

      {pending.map((confirmation) => {
        const draft = draftFor(confirmation);
        const busy = submittingId !== null;
        const fromLabel = accountLabel(confirmation.accountId, snapshot.overview.accounts);

        return (
          <View key={confirmation.id} className="gap-2 border-t border-border pt-2">
            <View className="gap-0.5">
              <Text className="text-sm font-medium text-foreground">
                {confirmation.agentId ? `${fromLabel} · ${confirmation.agentId}` : fromLabel}
              </Text>
              {confirmation.to.length > 0 ? (
                <Text className="text-xs text-foreground-muted">
                  {m(msg`To: ${{ recipients: confirmation.to.join(", ") }}`)}
                </Text>
              ) : null}
              {confirmation.cc.length > 0 ? (
                <Text className="text-xs text-foreground-muted">
                  {m(msg`Cc: ${{ recipients: confirmation.cc.join(", ") }}`)}
                </Text>
              ) : null}
              {confirmation.bcc.length > 0 ? (
                <Text className="text-xs text-foreground-muted">
                  {m(msg`Bcc: ${{ recipients: confirmation.bcc.join(", ") }}`)}
                </Text>
              ) : null}
            </View>

            <View className="gap-2">
              <View className="gap-1">
                <Text className="text-xs font-medium text-foreground-muted">
                  {m(msg("Subject"))}
                </Text>
                <TextInput
                  editable={canManage && !busy}
                  className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                  value={draft.subject}
                  onChangeText={(text) => updateDraft(confirmation, { subject: text })}
                  placeholder={m(msg("Subject"))}
                />
              </View>
              <View className="gap-1">
                <Text className="text-xs font-medium text-foreground-muted">{m(msg("Body"))}</Text>
                <TextInput
                  editable={canManage && !busy}
                  multiline
                  numberOfLines={4}
                  textAlignVertical="top"
                  className="min-h-24 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                  value={draft.body}
                  onChangeText={(text) => updateDraft(confirmation, { body: text })}
                  placeholder={m(msg("Email body"))}
                />
              </View>
            </View>

            <View className="flex-row flex-wrap justify-end gap-2">
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Cancel"))}
                disabled={!canManage || busy}
                onPress={() => void respond(confirmation, "cancel")}
              />
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Always send for this agent"))}
                disabled={!canManage || busy}
                onPress={() => void respond(confirmation, "always_send")}
              />
              <Button
                size="compact"
                tone="primary"
                label={m(msg("Send"))}
                disabled={!canManage || busy}
                onPress={() => void respond(confirmation, "send")}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

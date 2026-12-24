import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotEmailAccount,
  OpenBotEmailPendingConfirmation,
  OpenBotEmailSendConfirmationDecision,
} from "@t3tools/contracts/openbotEmail";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
  const theme = useTheme();
  const snapshotResult = useAtomValue(serverEnvironment.openbotEmail({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotEmailAction.permissionAtom(environmentId),
  );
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
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotEmailAction,
      {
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
      },
      {
        label: "email send confirmation",
        reportFailure: false,
        reportDefect: false,
      },
    );
    setSubmittingId(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Could not respond to the email confirmation")), result, m);
      return;
    }
    setDrafts((current) => {
      const next = { ...current };
      delete next[confirmation.id];
      return next;
    });
  };

  return (
    <View
      layout={{
        marginLeft: 16,
        marginRight: 16,
        marginTop: 8,
        marginBottom: 8,
        padding: 12,
        gap: 10,
        borderWidth: 1,
      }}
      style={{
        background: theme.card,
        borderColor: theme.border,
        cornerRadius: 12,
      }}
    >
      <View layout={{ gap: 2 }}>
        <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
          {pending.length > 1
            ? m(msg`Email send confirmation (${{ count: pending.length }})`)
            : m(msg("Email send confirmation"))}
        </Text>
        <Text fontSize={12} color={theme.secondary}>
          {m(msg("Review or edit before sending."))}
        </Text>
      </View>

      {pending.map((confirmation) => {
        const draft = draftFor(confirmation);
        const busy = submittingId !== null;
        const fromLabel = accountLabel(confirmation.accountId, snapshot.overview.accounts);

        return (
          <View key={confirmation.id} layout={{ gap: 8 }}>
            <View layout={{ gap: 2 }}>
              <Text fontSize={13} fontWeight="medium" color={theme.foreground}>
                {confirmation.agentId ? `${fromLabel} · ${confirmation.agentId}` : fromLabel}
              </Text>
              {confirmation.to.length > 0 ? (
                <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                  {m(msg`To: ${{ recipients: confirmation.to.join(", ") }}`)}
                </Text>
              ) : null}
              {confirmation.cc.length > 0 ? (
                <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                  {m(msg`Cc: ${{ recipients: confirmation.cc.join(", ") }}`)}
                </Text>
              ) : null}
              {confirmation.bcc.length > 0 ? (
                <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                  {m(msg`Bcc: ${{ recipients: confirmation.bcc.join(", ") }}`)}
                </Text>
              ) : null}
            </View>

            <View layout={{ gap: 6 }}>
              <View layout={{ gap: 2 }}>
                <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
                  {m(msg("Subject"))}
                </Text>
                {canManage ? (
                  <TextInput
                    key={`${confirmation.id}-subject`}
                    defaultValue={draft.subject}
                    onTextChanged={(event) => updateDraft(confirmation, { subject: event.text })}
                    placeholder={m(msg("Subject"))}
                    layout={{ minHeight: 34 }}
                  />
                ) : (
                  <Text fontSize={13} color={theme.foreground} numberOfLines={0}>
                    {draft.subject}
                  </Text>
                )}
              </View>
              <View layout={{ gap: 2 }}>
                <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
                  {m(msg("Body"))}
                </Text>
                {canManage ? (
                  <TextInput
                    key={`${confirmation.id}-body`}
                    defaultValue={draft.body}
                    multiline
                    onTextChanged={(event) => updateDraft(confirmation, { body: event.text })}
                    placeholder={m(msg("Email body"))}
                    layout={{ minHeight: 84 }}
                  />
                ) : (
                  <Text fontSize={13} color={theme.foreground} numberOfLines={0}>
                    {draft.body}
                  </Text>
                )}
              </View>
            </View>

            <View
              layout={{
                flexDirection: "row",
                flexWrap: "wrap",
                justifyContent: "flex-end",
                gap: 8,
              }}
            >
              <Button
                compact
                tone="secondary"
                label={m(msg("Cancel"))}
                disabled={!canManage || busy}
                onPress={() => void respond(confirmation, "cancel")}
              />
              <Button
                compact
                tone="secondary"
                label={m(msg("Always send for this agent"))}
                disabled={!canManage || busy}
                onPress={() => void respond(confirmation, "always_send")}
              />
              <Button
                compact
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

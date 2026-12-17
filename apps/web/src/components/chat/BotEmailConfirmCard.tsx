import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotEmailAccount,
  OpenBotEmailPendingConfirmation,
  OpenBotEmailSendConfirmationDecision,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import { MailIcon } from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";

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
  const gt = useGT();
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
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not respond to the email confirmation`,
      });
      return;
    }
    setDrafts((current) => {
      const next = { ...current };
      delete next[confirmation.id];
      return next;
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-2.5 rounded-xl border border-primary/40 bg-card p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MailIcon className="size-4 shrink-0 text-primary" aria-hidden />
          <span className="font-medium">
            <T>Email send confirmation</T>
          </span>
          {pending.length > 1 ? <Badge variant="outline">{pending.length}</Badge> : null}
        </div>
        <span className="text-xs text-muted-foreground">
          <T>Review or edit before sending.</T>
        </span>
      </div>

      <div className="flex flex-col gap-2.5">
        {pending.map((confirmation) => {
          const draft = draftFor(confirmation);
          const busy = submittingId !== null;
          const fromLabel = accountLabel(confirmation.accountId, snapshot.overview.accounts);

          return (
            <div
              key={confirmation.id}
              className="flex flex-col gap-2 rounded-lg border bg-background p-2.5"
            >
              <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary">{fromLabel}</Badge>
                  {confirmation.agentId ? (
                    <Badge variant="outline">{confirmation.agentId}</Badge>
                  ) : null}
                </div>
                {confirmation.to.length > 0 ? (
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    <T>
                      To: <Var>{confirmation.to.join(", ")}</Var>
                    </T>
                  </p>
                ) : null}
                {confirmation.cc.length > 0 ? (
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    <T>
                      Cc: <Var>{confirmation.cc.join(", ")}</Var>
                    </T>
                  </p>
                ) : null}
                {confirmation.bcc.length > 0 ? (
                  <p className="text-xs text-muted-foreground wrap-anywhere">
                    <T>
                      Bcc: <Var>{confirmation.bcc.join(", ")}</Var>
                    </T>
                  </p>
                ) : null}
              </div>

              <div className="grid gap-2">
                <label className="grid gap-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    <T>Subject</T>
                  </span>
                  <Input
                    size="sm"
                    disabled={!canManage || busy}
                    value={draft.subject}
                    onChange={(event) => updateDraft(confirmation, { subject: event.target.value })}
                    placeholder={gt`Subject`}
                  />
                </label>
                <label className="grid gap-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    <T>Body</T>
                  </span>
                  <Textarea
                    size="sm"
                    rows={4}
                    disabled={!canManage || busy}
                    value={draft.body}
                    onChange={(event) => updateDraft(confirmation, { body: event.target.value })}
                    placeholder={gt`Email body`}
                  />
                </label>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canManage || busy}
                  onClick={() => void respond(confirmation, "cancel")}
                >
                  <T>Cancel</T>
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!canManage || busy}
                  onClick={() => void respond(confirmation, "always_send")}
                >
                  <T>Always send for this agent</T>
                </Button>
                <Button
                  size="sm"
                  variant="default"
                  disabled={!canManage || busy}
                  onClick={() => void respond(confirmation, "send")}
                >
                  <T>Send</T>
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

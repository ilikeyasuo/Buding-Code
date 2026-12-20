import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotAskUiButton,
  OpenBotAskUiRequest,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportOpenBotFailure } from "./openbotHelpers";

interface AskUiDraft {
  readonly values: Readonly<Record<string, string>>;
  readonly text: string;
}

const EMPTY_DRAFT: AskUiDraft = {
  values: {},
  text: "",
};

function filterRequests(
  requests: ReadonlyArray<OpenBotAskUiRequest>,
  scope: {
    readonly threadId?: ThreadId | string | null;
    readonly channelId?: string | null;
    readonly threadIds?: ReadonlyArray<string>;
    readonly agentIds?: ReadonlyArray<string>;
  },
): ReadonlyArray<OpenBotAskUiRequest> {
  const pending = requests.filter((request) => request.status === "pending");
  if (pending.length === 0) return pending;
  if (scope.threadId) {
    return pending.filter(
      (request) => request.threadId == null || request.threadId === scope.threadId,
    );
  }
  if (
    scope.channelId ||
    (scope.threadIds && scope.threadIds.length > 0) ||
    (scope.agentIds && scope.agentIds.length > 0)
  ) {
    const threadIdSet = new Set(scope.threadIds ?? []);
    if (scope.channelId) threadIdSet.add(scope.channelId);
    const agentIdSet = new Set(scope.agentIds ?? []);
    return pending.filter((request) => {
      if (request.threadId != null) return threadIdSet.has(request.threadId);
      return agentIdSet.size === 0 || agentIdSet.has(request.agentId);
    });
  }
  return pending;
}

function keyedSteps(
  requestId: string,
  steps: ReadonlyArray<string>,
): ReadonlyArray<{ readonly key: string; readonly label: string }> {
  const seen = new Map<string, number>();
  let number = 0;
  return steps.map((step) => {
    number += 1;
    const count = (seen.get(step) ?? 0) + 1;
    seen.set(step, count);
    return { key: `${requestId}:${step}:${count}`, label: `${number}. ${step}` };
  });
}

function isCancelAction(action: OpenBotAskUiButton): boolean {
  const normalized = action.id.trim().toLowerCase();
  return normalized === "cancel" || normalized === "decline" || normalized === "dismiss";
}

const REQUEST_ALLOWANCE_TTL_MS = 5 * 60_000;

interface RequestAllowance {
  readonly actionId: string;
  readonly expiresAt: number;
}

function askUiAllowanceKey(environmentId: EnvironmentId, req: OpenBotAskUiRequest): string | null {
  if (req.danger || req.fields.some((field) => field.required)) return null;
  const scope = req.threadId ?? req.agentId;
  const title = req.title.trim().toLowerCase();
  return `${environmentId}:${scope}:${req.agentId}:${req.kind}:${title}`;
}

function primaryConfirmAction(req: OpenBotAskUiRequest): OpenBotAskUiButton | null {
  return (
    req.actions.find((action) => action.style === "primary" && !isCancelAction(action)) ??
    req.actions.find((action) => !isCancelAction(action)) ??
    null
  );
}

function toneFor(action: OpenBotAskUiButton, index: number): "primary" | "secondary" | "danger" {
  if (action.style === "danger") return "danger";
  if (action.style === "primary") return "primary";
  if (action.style === "secondary") return "secondary";
  return index === 0 ? "primary" : "secondary";
}

export function BotAskUiCard({
  environmentId,
  threadId,
  channelId,
  threadIds,
  agentIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly threadId?: ThreadId | string | null;
  readonly channelId?: string | null;
  readonly threadIds?: ReadonlyArray<string>;
  readonly agentIds?: ReadonlyArray<string>;
}) {
  const m = useMessages();
  const snapshotResult = useAtomValue(serverEnvironment.openbotAskUi({ environmentId, input: {} }));
  const canRespond = useAtomValue(
    serverEnvironment.openbotAskUiAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotAskUiAction, {
    label: "interactive confirmation request",
    reportFailure: false,
  });
  const [drafts, setDrafts] = useState<Readonly<Record<string, AskUiDraft>>>({});
  const [validationErrors, setValidationErrors] = useState<Readonly<Record<string, string>>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [requestAllowances, setRequestAllowances] = useState<
    Readonly<Record<string, RequestAllowance>>
  >({});
  const autoApprovedIds = useRef(new Set<string>());

  const pending = AsyncResult.isSuccess(snapshotResult)
    ? filterRequests(snapshotResult.value.pendingRequests, {
        ...(threadId !== undefined ? { threadId } : {}),
        ...(channelId !== undefined ? { channelId } : {}),
        ...(threadIds !== undefined ? { threadIds } : {}),
        ...(agentIds !== undefined ? { agentIds } : {}),
      })
    : [];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-approves matching subsequent requests while a user's "Allow for this request" allowance is active
  useEffect(() => {
    if (!canRespond || pending.length === 0) return;
    const now = Date.now();
    for (const req of pending) {
      if (autoApprovedIds.current.has(req.requestId)) continue;
      const key = askUiAllowanceKey(environmentId, req);
      if (!key) continue;
      const allowance = requestAllowances[key];
      if (!allowance || allowance.expiresAt <= now) continue;
      const matched = req.actions.find((action) => action.id === allowance.actionId);
      if (!matched || isCancelAction(matched)) continue;
      autoApprovedIds.current.add(req.requestId);
      void runAction({
        environmentId,
        input: {
          _tag: "respond",
          requestId: req.requestId,
          actionId: matched.id,
        },
      });
    }
  }, [canRespond, environmentId, pending, requestAllowances, runAction]);

  if (!AsyncResult.isSuccess(snapshotResult)) return null;
  if (pending.length === 0) return null;

  const allPlans = pending.every((request) => request.kind === "acknowledge_request");
  const draftFor = (requestId: string): AskUiDraft => drafts[requestId] ?? EMPTY_DRAFT;

  const updateFieldValue = (requestId: string, fieldId: string, value: string) => {
    setDrafts((current) => {
      const base = current[requestId] ?? EMPTY_DRAFT;
      return { ...current, [requestId]: { ...base, values: { ...base.values, [fieldId]: value } } };
    });
    setValidationErrors((current) => {
      if (!(requestId in current)) return current;
      const next = { ...current };
      delete next[requestId];
      return next;
    });
  };

  const updateNoteText = (requestId: string, text: string) => {
    setDrafts((current) => {
      const base = current[requestId] ?? EMPTY_DRAFT;
      return { ...current, [requestId]: { ...base, text } };
    });
  };

  const clearRequest = (requestId: string) => {
    setDrafts((current) => {
      if (!(requestId in current)) return current;
      const next = { ...current };
      delete next[requestId];
      return next;
    });
    setValidationErrors((current) => {
      if (!(requestId in current)) return current;
      const next = { ...current };
      delete next[requestId];
      return next;
    });
  };

  const respond = async (
    req: OpenBotAskUiRequest,
    action: OpenBotAskUiButton,
    options?: { readonly allowForRequest?: boolean },
  ) => {
    const draft = draftFor(req.requestId);
    if (!isCancelAction(action)) {
      const missing = req.fields.find(
        (field) => field.required && (draft.values[field.id] ?? "").trim().length === 0,
      );
      if (missing) {
        setValidationErrors((current) => ({
          ...current,
          [req.requestId]: m(msg`Please complete required field: ${{ field: missing.label }}`),
        }));
        return;
      }
    }
    const values: Record<string, string> = {};
    for (const field of req.fields) {
      const value = draft.values[field.id];
      if (value !== undefined && value.length > 0) values[field.id] = value;
    }
    const trimmedText = draft.text.trim();
    setSubmittingId(req.requestId);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "respond",
        requestId: req.requestId,
        actionId: action.id,
        ...(Object.keys(values).length > 0 ? { values } : {}),
        ...(trimmedText.length > 0 ? { text: trimmedText } : {}),
      },
    });
    setSubmittingId(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Action confirmation requested")), result);
      return;
    }
    if (options?.allowForRequest) {
      const key = askUiAllowanceKey(environmentId, req);
      if (key) {
        setRequestAllowances((current) => ({
          ...current,
          [key]: { actionId: action.id, expiresAt: Date.now() + REQUEST_ALLOWANCE_TTL_MS },
        }));
      }
    }
    clearRequest(req.requestId);
  };

  const skip = async (req: OpenBotAskUiRequest) => {
    setSubmittingId(req.requestId);
    const result = await runAction({
      environmentId,
      input: { _tag: "skip", requestId: req.requestId },
    });
    setSubmittingId(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Action confirmation requested")), result);
      return;
    }
    clearRequest(req.requestId);
  };

  const headerTitle = allPlans
    ? m(msg("Plan confirmation requested"))
    : m(msg("Action confirmation requested"));

  return (
    <View className="mx-4 my-2 gap-2.5 rounded-xl border border-border bg-card p-3">
      <Text className="text-sm font-semibold text-foreground">
        {pending.length > 1 ? `${headerTitle} (${pending.length})` : headerTitle}
      </Text>

      {pending.map((req) => {
        const draft = draftFor(req.requestId);
        const busy = submittingId !== null;
        const validationError = validationErrors[req.requestId] ?? null;

        return (
          <View key={req.requestId} className="gap-2 border-t border-border pt-2">
            <View className="gap-0.5">
              <Text className="text-sm font-medium text-foreground">
                {req.title ? `${req.title} · ${req.agentName}` : req.agentName}
                {req.danger ? ` · ${m(msg("High risk"))}` : ""}
                {req.estimatedMinutes != null && req.estimatedMinutes > 0
                  ? ` · ${m(msg`~${{ minutes: req.estimatedMinutes }} min`)}`
                  : ""}
              </Text>
              {req.message ? (
                <Text className="text-xs text-foreground-muted">{req.message}</Text>
              ) : null}
            </View>

            {req.steps.length > 0 ? (
              <View className="gap-1">
                {keyedSteps(req.requestId, req.steps).map(({ key, label }) => (
                  <Text key={key} className="text-xs text-foreground">
                    {label}
                  </Text>
                ))}
              </View>
            ) : null}

            {req.fields.map((field) => {
              const value = draft.values[field.id] ?? "";
              return (
                <View key={field.id} className="gap-1">
                  <Text className="text-xs font-medium text-foreground">
                    {field.required ? `${field.label} *` : field.label}
                  </Text>
                  {field.kind === "select" ? (
                    <View className="flex-row flex-wrap gap-1.5">
                      {(field.options ?? []).map((option) => (
                        <Button
                          key={option}
                          size="compact"
                          tone={value === option ? "primary" : "secondary"}
                          label={option}
                          disabled={!canRespond || busy}
                          onPress={() => updateFieldValue(req.requestId, field.id, option)}
                        />
                      ))}
                    </View>
                  ) : (
                    <TextInput
                      value={value}
                      editable={canRespond && !busy}
                      placeholder={field.label}
                      onChangeText={(next) => updateFieldValue(req.requestId, field.id, next)}
                      className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
                    />
                  )}
                </View>
              );
            })}

            {req.kind === "ask_ui" ? (
              <TextInput
                value={draft.text}
                editable={canRespond && !busy}
                placeholder={m(msg("Optional note for the bot…"))}
                onChangeText={(next) => updateNoteText(req.requestId, next)}
                className="rounded-lg border border-border bg-background px-2.5 py-2 text-xs text-foreground"
              />
            ) : null}

            {validationError ? (
              <Text className="text-xs text-danger">{validationError}</Text>
            ) : null}

            <View className="flex-row flex-wrap justify-end gap-1.5">
              <Button
                size="compact"
                tone="text"
                label={m(msg("Skip"))}
                disabled={!canRespond || busy}
                onPress={() => void skip(req)}
              />
              {(() => {
                const confirmAction =
                  askUiAllowanceKey(environmentId, req) !== null ? primaryConfirmAction(req) : null;
                if (!confirmAction) return null;
                return (
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Allow for this request"))}
                    disabled={!canRespond || busy}
                    onPress={() => void respond(req, confirmAction, { allowForRequest: true })}
                  />
                );
              })()}
              {req.actions.map((action, index) => (
                <Button
                  key={action.id}
                  size="compact"
                  tone={toneFor(action, index)}
                  label={action.label}
                  disabled={!canRespond || busy}
                  onPress={() => void respond(req, action)}
                />
              ))}
            </View>
          </View>
        );
      })}
    </View>
  );
}

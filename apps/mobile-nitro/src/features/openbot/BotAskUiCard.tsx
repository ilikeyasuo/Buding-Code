import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type {
  EnvironmentId,
  OpenBotAskUiButton,
  OpenBotAskUiRequest,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useEffect, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

interface AskUiDraft {
  readonly values: Readonly<Record<string, string>>;
  readonly text: string;
}

const EMPTY_DRAFT: AskUiDraft = {
  values: {},
  text: "",
};

const REQUEST_ALLOWANCE_TTL_MS = 5 * 60_000;

interface RequestAllowanceEntry {
  readonly actionId: string;
  readonly expiresAt: number;
}

function askUiAllowanceKey(environmentId: EnvironmentId, req: OpenBotAskUiRequest): string | null {
  if (req.danger) return null;
  if (req.fields.some((field) => field.required)) return null;
  return `${environmentId}:${req.threadId ?? ""}:${req.agentId}:${req.kind}:${req.title ?? ""}`;
}

function primaryAllowAction(req: OpenBotAskUiRequest): OpenBotAskUiButton | null {
  const nonCancel = req.actions.filter((action) => !isCancelAction(action));
  if (nonCancel.length === 0) return null;
  return nonCancel.find((action) => action.style === "primary") ?? nonCancel[0] ?? null;
}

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
  const theme = useTheme();
  const snapshotResult = useAtomValue(serverEnvironment.openbotAskUi({ environmentId, input: {} }));
  const canRespond = useAtomValue(
    serverEnvironment.openbotAskUiAction.permissionAtom(environmentId),
  );
  const [drafts, setDrafts] = useState<Readonly<Record<string, AskUiDraft>>>({});
  const [validationErrors, setValidationErrors] = useState<Readonly<Record<string, string>>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [requestAllowances, setRequestAllowances] = useState<
    Readonly<Record<string, RequestAllowanceEntry>>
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
      void runAtomCommand(
        appAtomRegistry,
        serverEnvironment.openbotAskUiAction,
        {
          environmentId,
          input: {
            _tag: "respond",
            requestId: req.requestId,
            actionId: matched.id,
          },
        },
        { label: "interactive confirmation request", reportFailure: false },
      );
    }
  }, [canRespond, environmentId, pending, requestAllowances]);

  if (!AsyncResult.isSuccess(snapshotResult)) return null;
  if (pending.length === 0) return null;

  const allPlans = pending.every((request) => request.kind === "acknowledge_request");
  const hasDanger = pending.some((request) => request.danger);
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

  const respond = async (req: OpenBotAskUiRequest, action: OpenBotAskUiButton) => {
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
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotAskUiAction,
      {
        environmentId,
        input: {
          _tag: "respond",
          requestId: req.requestId,
          actionId: action.id,
          ...(Object.keys(values).length > 0 ? { values } : {}),
          ...(trimmedText.length > 0 ? { text: trimmedText } : {}),
        },
      },
      { label: "interactive confirmation request", reportFailure: false },
    );
    setSubmittingId(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Action confirmation requested")), result, m);
      return;
    }
    clearRequest(req.requestId);
  };

  const allowForRequest = async (req: OpenBotAskUiRequest, action: OpenBotAskUiButton) => {
    const key = askUiAllowanceKey(environmentId, req);
    if (key) {
      setRequestAllowances((current) => ({
        ...current,
        [key]: { actionId: action.id, expiresAt: Date.now() + REQUEST_ALLOWANCE_TTL_MS },
      }));
    }
    await respond(req, action);
  };

  const skip = async (req: OpenBotAskUiRequest) => {
    setSubmittingId(req.requestId);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotAskUiAction,
      {
        environmentId,
        input: { _tag: "skip", requestId: req.requestId },
      },
      { label: "interactive confirmation request", reportFailure: false },
    );
    setSubmittingId(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Action confirmation requested")), result, m);
      return;
    }
    clearRequest(req.requestId);
  };

  const headerTitle = allPlans
    ? m(msg("Plan confirmation requested"))
    : m(msg("Action confirmation requested"));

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
        borderColor: hasDanger ? theme.danger : theme.border,
        cornerRadius: 12,
      }}
    >
      <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
        {pending.length > 1 ? `${headerTitle} (${pending.length})` : headerTitle}
      </Text>

      {pending.map((req) => {
        const draft = draftFor(req.requestId);
        const busy = submittingId !== null;
        const validationError = validationErrors[req.requestId] ?? null;

        return (
          <View key={req.requestId} layout={{ gap: 8 }}>
            <View layout={{ gap: 2 }}>
              <Text fontSize={13} fontWeight="medium" color={theme.foreground} numberOfLines={0}>
                {req.title ? `${req.title} · ${req.agentName}` : req.agentName}
                {req.danger ? ` · ${m(msg("High risk"))}` : ""}
                {req.estimatedMinutes != null && req.estimatedMinutes > 0
                  ? ` · ${m(msg`~${{ minutes: req.estimatedMinutes }} min`)}`
                  : ""}
              </Text>
              {req.message ? (
                <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                  {req.message}
                </Text>
              ) : null}
            </View>

            {req.steps.length > 0 ? (
              <View layout={{ gap: 4 }}>
                {keyedSteps(req.requestId, req.steps).map(({ key, label }) => (
                  <Text key={key} fontSize={12} color={theme.foreground} numberOfLines={0}>
                    {label}
                  </Text>
                ))}
              </View>
            ) : null}

            {req.fields.map((field) => {
              const value = draft.values[field.id] ?? "";
              return (
                <View key={field.id} layout={{ gap: 4 }}>
                  <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                    {field.required ? `${field.label} *` : field.label}
                  </Text>
                  {field.kind === "select" ? (
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {(field.options ?? []).map((option) => (
                        <Button
                          key={option}
                          compact
                          tone={value === option ? "primary" : "secondary"}
                          label={option}
                          disabled={!canRespond || busy}
                          onPress={() => updateFieldValue(req.requestId, field.id, option)}
                        />
                      ))}
                    </View>
                  ) : (
                    <TextInput
                      defaultValue={value}
                      placeholder={field.label}
                      onTextChanged={(event) =>
                        updateFieldValue(req.requestId, field.id, event.text)
                      }
                      layout={{ minHeight: 34 }}
                    />
                  )}
                </View>
              );
            })}

            {req.kind === "ask_ui" ? (
              <TextInput
                defaultValue={draft.text}
                placeholder={m(msg("Optional note for the bot…"))}
                onTextChanged={(event) => updateNoteText(req.requestId, event.text)}
                layout={{ minHeight: 34 }}
              />
            ) : null}

            {validationError ? (
              <Text fontSize={12} color={theme.danger} numberOfLines={0}>
                {validationError}
              </Text>
            ) : null}

            <View
              layout={{
                flexDirection: "row",
                flexWrap: "wrap",
                justifyContent: "flex-end",
                gap: 6,
              }}
            >
              <Button
                compact
                tone="text"
                label={m(msg("Skip"))}
                disabled={!canRespond || busy}
                onPress={() => void skip(req)}
              />
              {(() => {
                const allowKey = askUiAllowanceKey(environmentId, req);
                const allowAction = allowKey ? primaryAllowAction(req) : null;
                if (!allowAction) return null;
                return (
                  <Button
                    compact
                    tone="secondary"
                    label={m(msg("Allow for this request"))}
                    disabled={!canRespond || busy}
                    onPress={() => void allowForRequest(req, allowAction)}
                  />
                );
              })()}
              {req.actions.map((action, index) => (
                <Button
                  key={action.id}
                  compact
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

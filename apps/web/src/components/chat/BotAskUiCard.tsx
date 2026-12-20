import { useAtomValue } from "@effect/atom-react";
import type {
  EnvironmentId,
  OpenBotAskUiButton,
  OpenBotAskUiRequest,
  ThreadId,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ClipboardCheckIcon,
  ClockIcon,
  MessageSquareWarningIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";

interface AskUiDraft {
  readonly values: Readonly<Record<string, string>>;
  readonly text: string;
}

export interface BotAskUiScopeFilter {
  readonly threadId?: ThreadId | string | null;
  readonly channelId?: string | null;
  readonly threadIds?: ReadonlyArray<string>;
  readonly agentIds?: ReadonlyArray<string>;
}

const EMPTY_DRAFT: AskUiDraft = {
  values: {},
  text: "",
};

const EMPTY_SELECT_VALUE = "__empty__";
const REQUEST_ALLOWANCE_TTL_MS = 120_000;

interface RequestAllowanceEntry {
  readonly actionId: string;
  readonly expiresAt: number;
}

function askUiAllowanceKey(
  environmentId: EnvironmentId,
  request: OpenBotAskUiRequest,
): string | null {
  if (request.danger || request.fields.some((field) => field.required)) return null;
  const scope = request.threadId ?? request.agentId;
  const title = request.title.trim().toLowerCase();
  if (!title) return null;
  return `${environmentId}:${request.agentId}:${scope}:${title}`;
}

function primaryConfirmAction(request: OpenBotAskUiRequest): OpenBotAskUiButton | null {
  return (
    request.actions.find((action) => !isCancelAction(action) && action.style !== "danger") ?? null
  );
}

function filterAskUiRequests(
  requests: ReadonlyArray<OpenBotAskUiRequest>,
  scope: BotAskUiScopeFilter,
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
      if (request.threadId != null) {
        return threadIdSet.has(request.threadId);
      }
      return agentIdSet.size === 0 || agentIdSet.has(request.agentId);
    });
  }

  return pending;
}

function keyedSteps(
  requestId: string,
  steps: ReadonlyArray<string>,
): ReadonlyArray<{ readonly key: string; readonly step: string }> {
  const seen = new Map<string, number>();
  return steps.map((step) => {
    const count = (seen.get(step) ?? 0) + 1;
    seen.set(step, count);
    return { key: `${requestId}:${step}:${count}`, step };
  });
}

function isCancelAction(action: OpenBotAskUiButton): boolean {
  const normalized = action.id.trim().toLowerCase();
  return normalized === "cancel" || normalized === "decline" || normalized === "dismiss";
}

function buttonVariantFor(
  action: OpenBotAskUiButton,
  index: number,
): "destructive" | "default" | "outline" {
  if (action.style === "danger") return "destructive";
  if (action.style === "primary") return "default";
  if (action.style === "secondary") return "outline";
  return index === 0 ? "default" : "outline";
}

export function BotAskUiCard({
  environmentId,
  threadId,
  channelId,
  threadIds,
  agentIds,
}: {
  readonly environmentId: EnvironmentId;
} & BotAskUiScopeFilter) {
  const gt = useGT();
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
    Readonly<Record<string, RequestAllowanceEntry>>
  >({});
  const autoApprovedIds = useRef(new Set<string>());

  const pending = AsyncResult.isSuccess(snapshotResult)
    ? filterAskUiRequests(snapshotResult.value.pendingRequests, {
        ...(threadId !== undefined ? { threadId } : {}),
        ...(channelId !== undefined ? { channelId } : {}),
        ...(threadIds !== undefined ? { threadIds } : {}),
        ...(agentIds !== undefined ? { agentIds } : {}),
      })
    : [];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-approve repeated identical AskUI tool prompts when the user chose "Allow for this request".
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

  const hasDanger = pending.some((request) => request.danger);
  const allPlans = pending.every((request) => request.kind === "acknowledge_request");

  const draftFor = (requestId: string): AskUiDraft => drafts[requestId] ?? EMPTY_DRAFT;

  const updateFieldValue = (requestId: string, fieldId: string, value: string) => {
    setDrafts((current) => {
      const base = current[requestId] ?? EMPTY_DRAFT;
      return {
        ...current,
        [requestId]: {
          ...base,
          values: { ...base.values, [fieldId]: value },
        },
      };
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
      return {
        ...current,
        [requestId]: { ...base, text },
      };
    });
  };

  const clearRequestState = (requestId: string) => {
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
      const missingField = req.fields.find(
        (field) => field.required && (draft.values[field.id] ?? "").trim().length === 0,
      );
      if (missingField) {
        setValidationErrors((current) => ({
          ...current,
          [req.requestId]: gt`Please complete required field: ${{ field: missingField.label }}`,
        }));
        return;
      }
    }

    const values: Record<string, string> = {};
    for (const field of req.fields) {
      const value = draft.values[field.id];
      if (value !== undefined && value.length > 0) {
        values[field.id] = value;
      }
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
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not respond to the confirmation request`,
      });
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
    clearRequestState(req.requestId);
  };

  const skip = async (req: OpenBotAskUiRequest) => {
    setSubmittingId(req.requestId);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "skip",
        requestId: req.requestId,
      },
    });
    setSubmittingId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not dismiss the confirmation request`,
      });
      return;
    }
    clearRequestState(req.requestId);
  };

  return (
    <div
      className={
        hasDanger
          ? "mx-auto flex w-full max-w-3xl flex-col gap-2.5 rounded-xl border border-destructive/50 bg-card p-3 text-sm"
          : "mx-auto flex w-full max-w-3xl flex-col gap-2.5 rounded-xl border border-primary/40 bg-card p-3 text-sm"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          {hasDanger ? (
            <AlertTriangleIcon className="size-4 shrink-0 text-destructive" aria-hidden />
          ) : allPlans ? (
            <ClipboardCheckIcon className="size-4 shrink-0 text-primary" aria-hidden />
          ) : (
            <MessageSquareWarningIcon className="size-4 shrink-0 text-primary" aria-hidden />
          )}
          <span className="font-medium">
            {allPlans ? <T>Plan confirmation requested</T> : <T>Action confirmation requested</T>}
          </span>
          {pending.length > 1 ? <Badge variant="outline">{pending.length}</Badge> : null}
        </div>
      </div>

      <div className="flex flex-col gap-2.5">
        {pending.map((req) => {
          const draft = draftFor(req.requestId);
          const busy = submittingId !== null;
          const validationError = validationErrors[req.requestId] ?? null;

          return (
            <section
              key={req.requestId}
              aria-label={req.title || req.agentName}
              className={
                req.danger
                  ? "flex flex-col gap-2.5 rounded-lg border border-destructive/40 bg-background p-3"
                  : "flex flex-col gap-2.5 rounded-lg border bg-background p-3"
              }
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {req.title ? (
                      <span className="font-medium wrap-anywhere">{req.title}</span>
                    ) : null}
                    <Badge variant="outline" size="sm">
                      {req.agentName}
                    </Badge>
                    {req.danger ? (
                      <Badge variant="error" size="sm">
                        <T>High risk</T>
                      </Badge>
                    ) : null}
                    {req.estimatedMinutes != null && req.estimatedMinutes > 0 ? (
                      <Badge variant="outline" size="sm">
                        <ClockIcon className="size-3" aria-hidden />
                        <T>
                          ~<Var>{req.estimatedMinutes}</Var> min
                        </T>
                      </Badge>
                    ) : null}
                  </div>
                  {req.message ? (
                    <p className="whitespace-pre-wrap text-xs text-muted-foreground wrap-anywhere">
                      {req.message}
                    </p>
                  ) : null}
                </div>
                <Button
                  type="button"
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Skip`}
                  disabled={!canRespond || busy}
                  onClick={() => void skip(req)}
                >
                  <XIcon className="size-3.5" aria-hidden />
                </Button>
              </div>

              {req.steps.length > 0 ? (
                <ol className="list-decimal space-y-1 pl-5 text-xs text-foreground">
                  {keyedSteps(req.requestId, req.steps).map(({ key, step }) => (
                    <li key={key} className="wrap-anywhere">
                      {step}
                    </li>
                  ))}
                </ol>
              ) : null}

              {req.fields.length > 0 ? (
                <div className="flex flex-col gap-2">
                  {req.fields.map((field) => {
                    const value = draft.values[field.id] ?? "";
                    const inputId = `ask-ui-${req.requestId}-${field.id}`;
                    return (
                      <div key={field.id} className="flex flex-col gap-1">
                        <label htmlFor={inputId} className="text-xs font-medium text-foreground">
                          {field.label}
                          {field.required ? (
                            <span className="ms-0.5 text-destructive" aria-hidden>
                              *
                            </span>
                          ) : null}
                        </label>
                        {field.kind === "select" ? (
                          <Select
                            value={value || EMPTY_SELECT_VALUE}
                            disabled={!canRespond || busy}
                            onValueChange={(nextValue) => {
                              updateFieldValue(
                                req.requestId,
                                field.id,
                                !nextValue || nextValue === EMPTY_SELECT_VALUE ? "" : nextValue,
                              );
                            }}
                          >
                            <SelectTrigger id={inputId} size="sm" aria-label={field.label}>
                              <SelectValue>
                                {(selected: string) =>
                                  selected && selected !== EMPTY_SELECT_VALUE
                                    ? selected
                                    : gt`Choose an option…`
                                }
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {!field.required ? (
                                <SelectItem value={EMPTY_SELECT_VALUE}>
                                  <T>None</T>
                                </SelectItem>
                              ) : null}
                              {(field.options ?? []).map((option) => (
                                <SelectItem key={option} value={option}>
                                  {option}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        ) : (
                          <Input
                            id={inputId}
                            size="sm"
                            value={value}
                            required={field.required}
                            disabled={!canRespond || busy}
                            onChange={(event) =>
                              updateFieldValue(req.requestId, field.id, event.target.value)
                            }
                          />
                        )}
                      </div>
                    );
                  })}
                </div>
              ) : null}

              {req.kind === "ask_ui" ? (
                <Input
                  size="sm"
                  value={draft.text}
                  disabled={!canRespond || busy}
                  aria-label={gt`Additional note`}
                  placeholder={gt`Optional note for the bot…`}
                  onChange={(event) => updateNoteText(req.requestId, event.target.value)}
                />
              ) : null}

              {validationError ? (
                <p role="alert" className="text-xs text-destructive">
                  {validationError}
                </p>
              ) : null}

              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={!canRespond || busy}
                  onClick={() => void skip(req)}
                >
                  <T>Skip</T>
                </Button>
                {(() => {
                  const confirmAction =
                    askUiAllowanceKey(environmentId, req) !== null
                      ? primaryConfirmAction(req)
                      : null;
                  if (!confirmAction) return null;
                  return (
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={!canRespond || busy}
                      onClick={() => void respond(req, confirmAction, { allowForRequest: true })}
                    >
                      <T>Allow for this request</T>
                    </Button>
                  );
                })()}
                {req.actions.map((action, index) => (
                  <Button
                    key={action.id}
                    type="button"
                    size="xs"
                    variant={buttonVariantFor(action, index)}
                    disabled={!canRespond || busy}
                    onClick={() => void respond(req, action)}
                  >
                    {action.label}
                  </Button>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
}

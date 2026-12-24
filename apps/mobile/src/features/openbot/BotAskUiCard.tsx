import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotAskUiAutoAnswer,
  OpenBotAskUiButton,
  OpenBotAskUiChoiceOption,
  OpenBotAskUiConfirmField,
  OpenBotAskUiField,
  OpenBotAskUiRequest,
  OpenBotAskUiResponder,
  OpenBotAskUiValue,
} from "@t3tools/contracts/openbotAskUi";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Haptics from "expo-haptics";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useRef, useState } from "react";
import { AccessibilityInfo, Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportOpenBotFailure } from "./openbotHelpers";

const HOLD_CONFIRM_MS = 800;
const REQUEST_ALLOWANCE_TTL_MS = 5 * 60_000;
const SECRET_MASK = "••••••••";
const autoApprovedAskUiIds = new Set<string>();

interface AskUiDraft {
  readonly values: Readonly<Record<string, string>>;
  readonly text: string;
}

const EMPTY_DRAFT: AskUiDraft = {
  values: {},
  text: "",
};

type ExtendedAskUiField = OpenBotAskUiField & {
  readonly kind?: string;
  readonly secret?: boolean;
  readonly isSecret?: boolean;
  readonly sensitive?: boolean;
  readonly multiline?: boolean;
  readonly multiple?: boolean;
  readonly placeholder?: string;
  readonly defaultValue?: string;
};

type ExtendedAskUiStatus = OpenBotAskUiRequest["status"] | "closed";

interface SettledRecord {
  readonly request: OpenBotAskUiRequest;
  readonly status: ExtendedAskUiStatus;
  readonly actionLabel: string | null;
  readonly values: Readonly<Record<string, OpenBotAskUiValue>>;
  readonly note: string;
  readonly outcome?: string | undefined;
  readonly respondedBy?: OpenBotAskUiResponder | undefined;
}

interface RequestAllowance {
  readonly actionId: string;
  readonly expiresAt: number;
}

function resolveFieldKind(field: OpenBotAskUiField): string {
  const ext = field as ExtendedAskUiField;
  const raw = typeof ext.kind === "string" ? ext.kind.trim().toLowerCase() : "";
  if (ext.secret === true || ext.isSecret === true || ext.sensitive === true) return "password";
  if (raw === "secret" || raw === "password") return "password";
  if (raw === "textarea" || raw === "multiline" || ext.multiline === true) return "textarea";
  if (raw === "date") return "date";
  if (raw === "segmented") return "segmented";
  if (raw === "quick_replies" || raw === "quick-replies") return "quick_replies";
  if (raw === "choice" || raw === "multiselect") return "choice";
  return raw;
}

function resolveChoiceOptions(field: OpenBotAskUiField): ReadonlyArray<OpenBotAskUiChoiceOption> {
  if (field.choiceOptions && field.choiceOptions.length > 0) {
    return field.choiceOptions;
  }
  return (field.options ?? []).map((option) => ({ id: option, label: option }));
}

function fieldInitialValue(field: OpenBotAskUiField): string | undefined {
  if (typeof field.value === "string" && field.value.length > 0) {
    return field.value;
  }
  const ext = field as ExtendedAskUiField;
  if (typeof ext.defaultValue === "string" && ext.defaultValue.length > 0) {
    return ext.defaultValue;
  }
  if (field.choiceOptions && field.choiceOptions.length > 0) {
    const selectedIds = field.choiceOptions
      .filter((option) => option.selected === true)
      .map((option) => option.id);
    if (selectedIds.length > 0) {
      return isMultiChoiceField(field) ? serializeMultiValue(selectedIds) : selectedIds[0];
    }
  }
  return undefined;
}

function formatChoiceDisplayValue(field: OpenBotAskUiField, rawVal: OpenBotAskUiValue): string {
  const choices = resolveChoiceOptions(field);
  const labelFor = (id: string) => choices.find((item) => item.id === id)?.label ?? id;
  if (typeof rawVal === "string") {
    return isMultiChoiceField(field)
      ? parseMultiValue(rawVal).map(labelFor).join(", ")
      : labelFor(rawVal);
  }
  return rawVal.map(labelFor).join(", ");
}

export function resolveRequestActions(req: OpenBotAskUiRequest): ReadonlyArray<OpenBotAskUiButton> {
  const customSubmit = req.submitLabel?.trim();
  if (req.actions.length === 0) {
    return customSubmit ? [{ id: "submit", label: customSubmit, style: "primary" }] : [];
  }
  if (!customSubmit) return req.actions;
  const targetId =
    req.actions.find((action) => action.id === "submit")?.id ?? primaryConfirmAction(req)?.id;
  if (!targetId) return req.actions;
  return req.actions.map((action) =>
    action.id === targetId ? { ...action, label: customSubmit } : action,
  );
}

function effectiveFieldValue(draft: AskUiDraft, field: OpenBotAskUiField): string {
  if (Object.prototype.hasOwnProperty.call(draft.values, field.id)) {
    return draft.values[field.id] ?? "";
  }
  return fieldInitialValue(field) ?? "";
}

function isSecretField(field: OpenBotAskUiField): boolean {
  return resolveFieldKind(field) === "password";
}

function isMultiChoiceField(field: OpenBotAskUiField): boolean {
  const ext = field as ExtendedAskUiField;
  const raw = typeof ext.kind === "string" ? ext.kind.trim().toLowerCase() : "";
  return ext.multiple === true || raw === "multiselect";
}

function parseMultiValue(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed) return [];
  if (trimmed.startsWith("[")) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        return parsed.filter(
          (entry): entry is string => typeof entry === "string" && entry.length > 0,
        );
      }
    } catch {
      // Fall through to delimiter parsing.
    }
  }
  return trimmed
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function serializeMultiValue(values: readonly string[]): string {
  return values.length > 0 ? JSON.stringify(values) : "";
}

/**
 * Serializes draft field values into canonical `OpenBotAskUiValue` payloads, emitting `string[]`
 * for multi-select fields instead of a JSON-encoded string.
 */
export function buildAskUiSubmitValues(
  fields: ReadonlyArray<OpenBotAskUiField>,
  rawValues: Readonly<Record<string, string>>,
  confirmFields?: ReadonlyArray<OpenBotAskUiConfirmField>,
): Record<string, OpenBotAskUiValue> {
  const values: Record<string, OpenBotAskUiValue> = {};
  for (const field of fields) {
    const raw = rawValues[field.id];
    if (raw === undefined || raw.length === 0) continue;
    if (isMultiChoiceField(field)) {
      const selected = parseMultiValue(raw);
      if (selected.length > 0) values[field.id] = selected;
    } else {
      values[field.id] = raw;
    }
  }
  for (const confirmField of confirmFields ?? []) {
    if (!("select" in confirmField)) continue;
    const picked = rawValues[confirmField.select] ?? confirmField.options[0] ?? "";
    if (picked.length > 0) {
      values[confirmField.select] = picked;
    }
  }
  return values;
}

export function autoAnswerRemainingSeconds(
  autoAnswer: OpenBotAskUiAutoAnswer | undefined,
  nowMs: number,
): number | null {
  if (!autoAnswer || autoAnswer.done) return null;
  const targetMs = Date.parse(autoAnswer.at);
  if (!Number.isFinite(targetMs)) return null;
  return Math.max(0, Math.ceil((targetMs - nowMs) / 1_000));
}

function formatResponderLabel(responder: OpenBotAskUiResponder | undefined): string | null {
  if (!responder) return null;
  const label = responder.name?.trim() || responder.email?.trim() || responder.id.trim();
  return label.length > 0 ? label : null;
}

function formatIsoDate(offsetDays: number): string {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function matchesScope(
  request: OpenBotAskUiRequest,
  scope: {
    readonly threadId?: ThreadId | string | null;
    readonly channelId?: string | null;
    readonly threadIds?: ReadonlyArray<string>;
    readonly agentIds?: ReadonlyArray<string>;
  },
): boolean {
  if (scope.threadId) {
    return request.threadId == null || request.threadId === scope.threadId;
  }
  if (
    scope.channelId ||
    (scope.threadIds && scope.threadIds.length > 0) ||
    (scope.agentIds && scope.agentIds.length > 0)
  ) {
    const threadIdSet = new Set(scope.threadIds ?? []);
    if (scope.channelId) threadIdSet.add(scope.channelId);
    const agentIdSet = new Set(scope.agentIds ?? []);
    if (request.threadId != null) return threadIdSet.has(request.threadId);
    return agentIdSet.size === 0 || agentIdSet.has(request.agentId);
  }
  return true;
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

export function toneFor(
  action: OpenBotAskUiButton,
  index: number,
): "primary" | "secondary" | "danger" | "text" {
  if (action.style === "danger") return "danger";
  if (action.style === "primary") return "primary";
  if (action.style === "secondary") return "secondary";
  if (action.style === "ghost") return "text";
  return index === 0 ? "primary" : "secondary";
}

export function requiresHoldConfirm(req: OpenBotAskUiRequest, action: OpenBotAskUiButton): boolean {
  if (action.confirm === true) return true;
  if (action.confirm === false) return false;
  if (req.fields.length > 0) return false;
  if (action.style === "danger") return true;
  return (
    req.danger &&
    !isCancelAction(action) &&
    action.style !== "secondary" &&
    action.style !== "ghost"
  );
}

function HoldConfirmButton({
  label,
  tone,
  disabled,
  holdMs = HOLD_CONFIRM_MS,
  screenReader,
  onConfirm,
  onFallbackPrompt,
}: {
  readonly label: string;
  readonly tone: "primary" | "secondary" | "danger" | "text";
  readonly disabled: boolean;
  readonly holdMs?: number;
  readonly screenReader: boolean;
  readonly onConfirm: () => void;
  readonly onFallbackPrompt: () => void;
}) {
  const m = useMessages();
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);
  const completedRef = useRef(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startedAtRef = useRef(0);

  const stopTimer = () => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cleans up hold timer if unmounted mid-press
  useEffect(
    () => () => {
      if (timerRef.current !== null) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    },
    [],
  );

  if (screenReader) {
    return (
      <Button
        size="compact"
        tone={tone}
        disabled={disabled}
        label={label}
        onPress={onFallbackPrompt}
      />
    );
  }

  const handlePressIn = () => {
    if (disabled) return;
    completedRef.current = false;
    startedAtRef.current = Date.now();
    setHolding(true);
    setProgress(0.08);
    void Haptics.selectionAsync().catch(() => undefined);
    stopTimer();
    timerRef.current = setInterval(() => {
      const elapsed = Date.now() - startedAtRef.current;
      const ratio = Math.min(1, elapsed / Math.max(1, holdMs));
      setProgress(ratio);
      if (ratio >= 1) {
        stopTimer();
        completedRef.current = true;
        setHolding(false);
        setProgress(0);
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
          () => undefined,
        );
        onConfirm();
      }
    }, 40);
  };

  const handlePressOut = () => {
    stopTimer();
    if (!completedRef.current && holding) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning).catch(
        () => undefined,
      );
    }
    setHolding(false);
    setProgress(0);
  };

  const containerClass =
    tone === "danger"
      ? "overflow-hidden rounded-full border border-danger bg-danger/15"
      : "overflow-hidden rounded-full border border-accent bg-accent/15";
  const fillClass = tone === "danger" ? "bg-danger/40" : "bg-accent/35";
  const textClass =
    tone === "danger"
      ? "font-t3-semibold text-xs text-danger-foreground"
      : "font-t3-semibold text-xs text-foreground";

  return (
    <Pressable
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={m(msg("Press and hold to confirm"))}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      className={`min-h-8 justify-center px-3 py-1.5 ${containerClass} ${disabled ? "opacity-50" : ""}`}
    >
      {holding ? (
        <View
          pointerEvents="none"
          className={`absolute inset-y-0 left-0 ${fillClass}`}
          style={{ width: `${Math.round(progress * 100)}%` }}
        />
      ) : null}
      <Text className={textClass}>{holding ? m(msg("Hold…")) : label}</Text>
    </Pressable>
  );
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
  const [revealedSecrets, setRevealedSecrets] = useState<Readonly<Record<string, boolean>>>({});
  const [validationErrors, setValidationErrors] = useState<Readonly<Record<string, string>>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [confirmingAction, setConfirmingAction] = useState<{
    readonly requestId: string;
    readonly action: OpenBotAskUiButton;
  } | null>(null);
  const [settledRecords, setSettledRecords] = useState<ReadonlyArray<SettledRecord>>([]);
  const [dismissedSettledIds, setDismissedSettledIds] = useState<ReadonlyArray<string>>([]);
  const [screenReader, setScreenReader] = useState(false);
  const [requestAllowances, setRequestAllowances] = useState<
    Readonly<Record<string, RequestAllowance>>
  >({});
  const [nowMs, setNowMs] = useState(() => Date.now());

  const hasActiveAutoAnswer =
    AsyncResult.isSuccess(snapshotResult) &&
    snapshotResult.value.pendingRequests.some(
      (request) =>
        request.status === "pending" &&
        request.autoAnswer !== undefined &&
        !request.autoAnswer.done,
    );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes clock to update auto-answer countdowns and detect expired pending requests
  useEffect(() => {
    const intervalMs = hasActiveAutoAnswer ? 1_000 : 30_000;
    const timer = setInterval(() => setNowMs(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [hasActiveAutoAnswer]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to OS screen-reader state so destructive holds offer a 2-step tap fallback
  useEffect(() => {
    let active = true;
    void AccessibilityInfo.isScreenReaderEnabled().then((enabled) => {
      if (active) setScreenReader(enabled);
    });
    const sub = AccessibilityInfo.addEventListener("screenReaderChanged", setScreenReader);
    return () => {
      active = false;
      sub.remove();
    };
  }, []);

  const scope = {
    ...(threadId !== undefined ? { threadId } : {}),
    ...(channelId !== undefined ? { channelId } : {}),
    ...(threadIds !== undefined ? { threadIds } : {}),
    ...(agentIds !== undefined ? { agentIds } : {}),
  };

  const snapshotPending = AsyncResult.isSuccess(snapshotResult)
    ? snapshotResult.value.pendingRequests
    : [];
  const snapshotSettled = AsyncResult.isSuccess(snapshotResult)
    ? (snapshotResult.value.settledRequests ?? [])
    : [];

  const pending = snapshotPending.filter((request) => {
    if (request.status !== "pending" || !matchesScope(request, scope)) return false;
    const expiresMs = Date.parse(request.expiresAt);
    return Number.isNaN(expiresMs) || expiresMs > nowMs;
  });

  const pendingIdSet = new Set(pending.map((request) => request.requestId));

  const serverSettled: SettledRecord[] = snapshotSettled
    .filter((entry) => {
      if (!matchesScope(entry.request, scope)) return false;
      if (pendingIdSet.has(entry.request.requestId)) return false;
      if (dismissedSettledIds.includes(entry.request.requestId)) return false;
      if (settledRecords.some((item) => item.request.requestId === entry.request.requestId)) {
        return false;
      }
      return true;
    })
    .map((entry) => ({
      request: entry.request,
      status: entry.status,
      actionLabel: entry.actionLabel ?? null,
      values: entry.values ?? {},
      note: entry.text ?? "",
      outcome: entry.outcome ?? entry.request.outcome,
      respondedBy: entry.respondedBy ?? entry.request.respondedBy,
    }));

  const visibleSettled = [
    ...settledRecords.filter(
      (item) =>
        matchesScope(item.request, scope) &&
        !pendingIdSet.has(item.request.requestId) &&
        !dismissedSettledIds.includes(item.request.requestId),
    ),
    ...serverSettled,
  ];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-approves matching subsequent requests while a user's "Allow for this request" allowance is active
  useEffect(() => {
    if (!canRespond || pending.length === 0) return;
    for (const req of pending) {
      const dedupeKey = `${environmentId}:${req.requestId}`;
      if (autoApprovedAskUiIds.has(dedupeKey)) continue;
      const key = askUiAllowanceKey(environmentId, req);
      if (!key) continue;
      const allowance = requestAllowances[key];
      if (!allowance || allowance.expiresAt <= nowMs) continue;
      const matched = req.actions.find((action) => action.id === allowance.actionId);
      if (!matched || isCancelAction(matched)) continue;
      autoApprovedAskUiIds.add(dedupeKey);
      void runAction({
        environmentId,
        input: {
          _tag: "respond",
          requestId: req.requestId,
          actionId: matched.id,
        },
      });
    }
  }, [canRespond, environmentId, nowMs, pending, requestAllowances, runAction]);

  if (!AsyncResult.isSuccess(snapshotResult)) return null;
  if (pending.length === 0 && visibleSettled.length === 0) return null;

  const allPlans = pending.length > 0 && pending.every((req) => req.kind === "acknowledge_request");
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

  const toggleMultiChoiceOption = (requestId: string, field: OpenBotAskUiField, option: string) => {
    const current = parseMultiValue(effectiveFieldValue(draftFor(requestId), field));
    const next = current.includes(option)
      ? current.filter((item) => item !== option)
      : [...current, option];
    updateFieldValue(requestId, field.id, serializeMultiValue(next));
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
    setConfirmingAction((current) => (current?.requestId === requestId ? null : current));
  };

  const respond = async (
    req: OpenBotAskUiRequest,
    action: OpenBotAskUiButton,
    options?: {
      readonly allowForRequest?: boolean;
      readonly valueOverrides?: Readonly<Record<string, string>>;
    },
  ) => {
    const draft = draftFor(req.requestId);
    const defaultValues: Record<string, string> = {};
    for (const field of req.fields) {
      const initial = fieldInitialValue(field);
      if (initial !== undefined) defaultValues[field.id] = initial;
    }
    for (const confirmField of req.confirmFields ?? []) {
      if ("select" in confirmField && confirmField.options[0]) {
        defaultValues[confirmField.select] = confirmField.options[0];
      }
    }
    const mergedValues: Record<string, string> = {
      ...defaultValues,
      ...draft.values,
      ...options?.valueOverrides,
    };
    if (!isCancelAction(action)) {
      const missing = req.fields.find((field) => {
        if (!field.required) return false;
        const raw = mergedValues[field.id] ?? "";
        return isMultiChoiceField(field)
          ? parseMultiValue(raw).length === 0
          : raw.trim().length === 0;
      });
      if (missing) {
        setValidationErrors((current) => ({
          ...current,
          [req.requestId]: m(msg`Please complete required field: ${{ field: missing.label }}`),
        }));
        return;
      }
      const badDate = req.fields.find((field) => {
        if (resolveFieldKind(field) !== "date") return false;
        const val = (mergedValues[field.id] ?? "").trim();
        return val.length > 0 && !/^\d{4}-\d{2}-\d{2}$/u.test(val);
      });
      if (badDate) {
        setValidationErrors((current) => ({
          ...current,
          [req.requestId]: m(msg`Use YYYY-MM-DD format for ${{ field: badDate.label }}`),
        }));
        return;
      }
    }
    const values = buildAskUiSubmitValues(req.fields, mergedValues, req.confirmFields);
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
    setSettledRecords((prev) => [
      {
        request: req,
        status: isCancelAction(action) ? "closed" : "answered",
        actionLabel: action.label,
        values,
        note: trimmedText,
      },
      ...prev.filter((item) => item.request.requestId !== req.requestId).slice(0, 4),
    ]);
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
    setSettledRecords((prev) => [
      {
        request: req,
        status: "skipped",
        actionLabel: null,
        values: {},
        note: "",
      },
      ...prev.filter((item) => item.request.requestId !== req.requestId).slice(0, 4),
    ]);
    clearRequest(req.requestId);
  };

  const settledStatusLabel = (status: ExtendedAskUiStatus): string => {
    switch (status) {
      case "answered":
        return m(msg("Answered"));
      case "expired":
        return m(msg("Expired"));
      case "skipped":
        return m(msg("Skipped"));
      case "closed":
        return m(msg("Closed"));
      default:
        return String(status);
    }
  };

  const headerTitle =
    pending.length === 0
      ? m(msg("Recent confirmations"))
      : allPlans
        ? m(msg("Plan confirmation requested"))
        : m(msg("Action confirmation requested"));

  return (
    <View className="mx-4 my-2 gap-2.5 rounded-xl border border-border bg-card p-3">
      <Text className="text-sm font-t3-semibold text-foreground">
        {pending.length > 1 ? `${headerTitle} (${pending.length})` : headerTitle}
      </Text>

      {pending.map((req) => {
        const draft = draftFor(req.requestId);
        const busy = submittingId !== null;
        const validationError = validationErrors[req.requestId] ?? null;
        const effectiveActions = resolveRequestActions(req);
        const hasHeldAction = effectiveActions.some((action) => requiresHoldConfirm(req, action));
        const activeConfirm =
          confirmingAction?.requestId === req.requestId ? confirmingAction.action : null;
        const autoRemaining = autoAnswerRemainingSeconds(req.autoAnswer, nowMs);
        const autoActionLabel = req.autoAnswer
          ? (effectiveActions.find((action) => action.id === req.autoAnswer?.actionId)?.label ??
            req.autoAnswer.actionId)
          : null;
        const responderLabel = formatResponderLabel(req.respondedBy);

        return (
          <View key={req.requestId} className="gap-2 border-t border-border pt-2">
            <View className="gap-0.5">
              <Text className="text-sm font-t3-medium text-foreground">
                {req.title ? `${req.title} · ${req.agentName}` : req.agentName}
                {req.danger ? ` · ${m(msg("High risk"))}` : ""}
                {req.estimatedMinutes != null && req.estimatedMinutes > 0
                  ? ` · ${m(msg`~${{ minutes: req.estimatedMinutes }} min`)}`
                  : ""}
              </Text>
              {req.message ? (
                <Text className="text-xs text-foreground-muted">{req.message}</Text>
              ) : null}
              {req.outcome ? (
                <Text className="text-xs text-foreground-muted">
                  {m(msg`Outcome: ${{ outcome: req.outcome }}`)}
                </Text>
              ) : null}
              {responderLabel ? (
                <Text className="text-xs text-foreground-muted">
                  {m(msg`Responded by ${{ responder: responderLabel }}`)}
                </Text>
              ) : null}
              {req.autoAnswer && autoActionLabel ? (
                <Text className="text-xs font-t3-medium text-primary-text">
                  {req.autoAnswer.done
                    ? m(msg`Auto-answered: ${{ action: autoActionLabel }}`)
                    : autoRemaining !== null && autoRemaining > 0
                      ? m(
                          msg`Auto-selecting "${{ action: autoActionLabel }}" in ${{ seconds: autoRemaining }}s`,
                        )
                      : m(msg`Auto-selecting "${{ action: autoActionLabel }}"…`)}
                </Text>
              ) : null}
            </View>

            {req.preview ? (
              <View className="rounded-lg border border-border bg-subtle p-2.5">
                <Text className="font-mono text-xs text-foreground">{req.preview}</Text>
              </View>
            ) : null}

            {req.steps.length > 0 ? (
              <View className="gap-1">
                {keyedSteps(req.requestId, req.steps).map(({ key, label }) => (
                  <Text key={key} className="text-xs text-foreground">
                    {label}
                  </Text>
                ))}
              </View>
            ) : null}

            {req.confirmFields && req.confirmFields.length > 0 ? (
              <View className="gap-2 rounded-lg border border-border-subtle bg-subtle/40 p-2.5">
                {req.confirmFields.map((confirmField, cfIndex) => {
                  if ("select" in confirmField) {
                    const selectedVal =
                      draft.values[confirmField.select] ?? confirmField.options[0] ?? "";
                    return (
                      <View key={`cf:${confirmField.select}`} className="gap-1">
                        <Text className="text-xs font-t3-medium text-foreground">
                          {confirmField.label}
                        </Text>
                        <View className="flex-row flex-wrap gap-1.5">
                          {confirmField.options.map((opt) => (
                            <Button
                              key={opt}
                              size="compact"
                              tone={selectedVal === opt ? "primary" : "secondary"}
                              disabled={!canRespond || busy}
                              label={opt}
                              onPress={() =>
                                updateFieldValue(req.requestId, confirmField.select, opt)
                              }
                            />
                          ))}
                        </View>
                      </View>
                    );
                  }
                  return (
                    <View
                      // oxlint-disable-next-line react/no-array-index-key -- static summary confirm fields have no separate id
                      key={`cf:${confirmField.label}:${cfIndex}`}
                      className="flex-row flex-wrap items-baseline justify-between gap-2"
                    >
                      <Text className="text-xs text-foreground-muted">{confirmField.label}</Text>
                      <Text className="font-t3-medium text-xs text-foreground">
                        {confirmField.value}
                      </Text>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {req.fields.map((field) => {
              const value = effectiveFieldValue(draft, field);
              const kind = resolveFieldKind(field);
              const choiceOptions = resolveChoiceOptions(field);
              const hasChoiceMeta = choiceOptions.some((option) => Boolean(option.meta));
              const secretKey = `${req.requestId}:${field.id}`;
              const secretVisible = revealedSecrets[secretKey] === true;
              const ext = field as ExtendedAskUiField;

              return (
                <View key={field.id} className="gap-1">
                  <Text className="text-xs font-t3-medium text-foreground">
                    {field.required ? `${field.label} *` : field.label}
                  </Text>

                  {kind === "segmented" && choiceOptions.length > 0 ? (
                    choiceOptions.length <= 4 && !hasChoiceMeta ? (
                      <SegmentedControl
                        selected={value.length > 0 ? value : null}
                        onSelect={(next) => {
                          if (canRespond && !busy) {
                            updateFieldValue(req.requestId, field.id, next);
                          }
                        }}
                        options={choiceOptions.map((option) => ({
                          value: option.id,
                          label: option.label,
                        }))}
                      />
                    ) : (
                      <View className="flex-row flex-wrap gap-1.5">
                        {choiceOptions.map((option) => (
                          <Button
                            key={option.id}
                            size="compact"
                            tone={value === option.id ? "primary" : "secondary"}
                            label={option.label}
                            disabled={!canRespond || busy}
                            onPress={() => updateFieldValue(req.requestId, field.id, option.id)}
                          />
                        ))}
                      </View>
                    )
                  ) : kind === "quick_replies" && choiceOptions.length > 0 ? (
                    <View className="flex-row flex-wrap gap-1.5">
                      {choiceOptions.map((option) => (
                        <Button
                          key={option.id}
                          size="compact"
                          tone={value === option.id ? "primary" : "secondary"}
                          label={option.label}
                          disabled={!canRespond || busy}
                          onPress={() => {
                            void Haptics.selectionAsync().catch(() => undefined);
                            updateFieldValue(req.requestId, field.id, option.id);
                            const quickSubmit =
                              effectiveActions.find((action) => !isCancelAction(action)) ?? null;
                            const otherMissing = req.fields.some(
                              (other) =>
                                other.id !== field.id &&
                                other.required &&
                                effectiveFieldValue(draft, other).trim().length === 0,
                            );
                            if (quickSubmit && !req.danger && !otherMissing) {
                              void respond(req, quickSubmit, {
                                valueOverrides: { [field.id]: option.id },
                              });
                            }
                          }}
                        />
                      ))}
                    </View>
                  ) : (kind === "choice" || kind === "select") && choiceOptions.length > 0 ? (
                    hasChoiceMeta ? (
                      <View className="gap-1.5">
                        {choiceOptions.map((option) => {
                          const multi = isMultiChoiceField(field);
                          const selected = multi
                            ? parseMultiValue(value).includes(option.id)
                            : value === option.id;
                          return (
                            <Pressable
                              key={option.id}
                              accessibilityRole="button"
                              accessibilityState={{ selected }}
                              disabled={!canRespond || busy}
                              onPress={() => {
                                void Haptics.selectionAsync().catch(() => undefined);
                                if (multi) {
                                  toggleMultiChoiceOption(req.requestId, field, option.id);
                                } else {
                                  updateFieldValue(req.requestId, field.id, option.id);
                                }
                              }}
                              className={`gap-0.5 rounded-xl border px-3 py-2 ${
                                selected
                                  ? "border-primary bg-primary/10"
                                  : "border-border bg-screen"
                              } ${!canRespond || busy ? "opacity-50" : ""}`}
                            >
                              <Text className="font-t3-medium text-xs text-foreground">
                                {selected ? `✓ ${option.label}` : option.label}
                              </Text>
                              {option.meta ? (
                                <Text className="text-[11px] text-foreground-muted">
                                  {option.meta}
                                </Text>
                              ) : null}
                            </Pressable>
                          );
                        })}
                      </View>
                    ) : (
                      <View className="flex-row flex-wrap gap-1.5">
                        {choiceOptions.map((option) => {
                          const multi = isMultiChoiceField(field);
                          const selected = multi
                            ? parseMultiValue(value).includes(option.id)
                            : value === option.id;
                          return (
                            <Button
                              key={option.id}
                              size="compact"
                              tone={selected ? "primary" : "secondary"}
                              label={multi && selected ? `✓ ${option.label}` : option.label}
                              disabled={!canRespond || busy}
                              onPress={() => {
                                void Haptics.selectionAsync().catch(() => undefined);
                                if (multi) {
                                  toggleMultiChoiceOption(req.requestId, field, option.id);
                                } else {
                                  updateFieldValue(req.requestId, field.id, option.id);
                                }
                              }}
                            />
                          );
                        })}
                      </View>
                    )
                  ) : kind === "password" ? (
                    <View className="flex-row items-center gap-1.5">
                      <TextInput
                        value={value}
                        editable={canRespond && !busy}
                        secureTextEntry={!secretVisible}
                        autoCapitalize="none"
                        autoCorrect={false}
                        placeholder={ext.placeholder ?? field.label}
                        onChangeText={(next) => updateFieldValue(req.requestId, field.id, next)}
                        className="min-w-0 flex-1 rounded-lg border border-border bg-screen px-2.5 py-2 text-xs text-foreground"
                      />
                      <Button
                        size="compact"
                        tone="secondary"
                        label={secretVisible ? m(msg("Hide")) : m(msg("Show"))}
                        onPress={() =>
                          setRevealedSecrets((prev) => ({
                            ...prev,
                            [secretKey]: !prev[secretKey],
                          }))
                        }
                      />
                    </View>
                  ) : kind === "textarea" ? (
                    <TextInput
                      value={value}
                      editable={canRespond && !busy}
                      multiline
                      numberOfLines={4}
                      textAlignVertical="top"
                      placeholder={ext.placeholder ?? field.label}
                      onChangeText={(next) => updateFieldValue(req.requestId, field.id, next)}
                      className="min-h-24 rounded-lg border border-border bg-screen px-2.5 py-2 text-xs text-foreground"
                    />
                  ) : kind === "date" ? (
                    <View className="gap-1.5">
                      <TextInput
                        value={value}
                        editable={canRespond && !busy}
                        autoCapitalize="none"
                        autoCorrect={false}
                        keyboardType="numbers-and-punctuation"
                        placeholder={ext.placeholder ?? m(msg("YYYY-MM-DD"))}
                        onChangeText={(next) => updateFieldValue(req.requestId, field.id, next)}
                        className="rounded-lg border border-border bg-screen px-2.5 py-2 text-xs text-foreground"
                      />
                      <View className="flex-row flex-wrap gap-1.5">
                        <Button
                          size="compact"
                          tone="secondary"
                          disabled={!canRespond || busy}
                          label={m(msg("Today"))}
                          onPress={() =>
                            updateFieldValue(req.requestId, field.id, formatIsoDate(0))
                          }
                        />
                        <Button
                          size="compact"
                          tone="secondary"
                          disabled={!canRespond || busy}
                          label={m(msg("Tomorrow"))}
                          onPress={() =>
                            updateFieldValue(req.requestId, field.id, formatIsoDate(1))
                          }
                        />
                        <Button
                          size="compact"
                          tone="secondary"
                          disabled={!canRespond || busy}
                          label={m(msg("+7 days"))}
                          onPress={() =>
                            updateFieldValue(req.requestId, field.id, formatIsoDate(7))
                          }
                        />
                      </View>
                    </View>
                  ) : (
                    <TextInput
                      value={value}
                      editable={canRespond && !busy}
                      placeholder={ext.placeholder ?? field.label}
                      onChangeText={(next) => updateFieldValue(req.requestId, field.id, next)}
                      className="rounded-lg border border-border bg-screen px-2.5 py-2 text-xs text-foreground"
                    />
                  )}
                </View>
              );
            })}

            {req.kind === "ask_ui" && req.allowText !== false ? (
              <TextInput
                value={draft.text}
                editable={canRespond && !busy}
                placeholder={m(msg("Optional note for the bot…"))}
                onChangeText={(next) => updateNoteText(req.requestId, next)}
                className="rounded-lg border border-border bg-screen px-2.5 py-2 text-xs text-foreground"
              />
            ) : null}

            {validationError ? (
              <Text className="text-xs text-danger-foreground">{validationError}</Text>
            ) : null}

            {activeConfirm ? (
              <View className="gap-2 rounded-lg border border-danger/40 bg-danger/10 p-2.5">
                <Text className="font-t3-medium text-xs text-foreground">
                  {m(msg`Confirm "${{ action: activeConfirm.label }}"?`)}
                </Text>
                <View className="flex-row justify-end gap-1.5">
                  <Button
                    size="compact"
                    tone="text"
                    label={m(msg("Cancel"))}
                    onPress={() => setConfirmingAction(null)}
                  />
                  <Button
                    size="compact"
                    tone="danger"
                    disabled={!canRespond || busy}
                    label={m(msg("Confirm"))}
                    onPress={() => void respond(req, activeConfirm)}
                  />
                </View>
              </View>
            ) : (
              <>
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
                      askUiAllowanceKey(environmentId, req) !== null
                        ? primaryConfirmAction(req)
                        : null;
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
                  {effectiveActions.map((action, index) =>
                    requiresHoldConfirm(req, action) ? (
                      <HoldConfirmButton
                        key={action.id}
                        label={action.label}
                        tone={toneFor(action, index)}
                        disabled={!canRespond || busy}
                        holdMs={req.confirmHold ?? HOLD_CONFIRM_MS}
                        screenReader={screenReader}
                        onConfirm={() => void respond(req, action)}
                        onFallbackPrompt={() =>
                          setConfirmingAction({ requestId: req.requestId, action })
                        }
                      />
                    ) : (
                      <Button
                        key={action.id}
                        size="compact"
                        tone={toneFor(action, index)}
                        label={action.label}
                        disabled={!canRespond || busy}
                        onPress={() => void respond(req, action)}
                      />
                    ),
                  )}
                </View>
                {hasHeldAction && !screenReader ? (
                  <Text className="text-right text-xs text-foreground-muted">
                    {m(msg("Press and hold to confirm destructive action."))}
                  </Text>
                ) : null}
              </>
            )}
          </View>
        );
      })}

      {visibleSettled.map((settled) => {
        const { request, status, actionLabel, values, note, outcome, respondedBy } = settled;
        const responderLabel = formatResponderLabel(respondedBy);
        return (
          <View
            key={`settled:${request.requestId}`}
            className="gap-1.5 border-t border-border pt-2 opacity-80"
          >
            <View className="flex-row items-center justify-between gap-2">
              <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
                <Text className="font-t3-medium text-xs text-foreground" numberOfLines={1}>
                  {request.title || request.agentName}
                </Text>
                <Text className="text-xs text-foreground-muted">
                  {`· ${settledStatusLabel(status)}${actionLabel ? ` (${actionLabel})` : ""}`}
                </Text>
              </View>
              <Button
                size="compact"
                tone="text"
                label={m(msg("Dismiss"))}
                onPress={() =>
                  setDismissedSettledIds((prev) =>
                    prev.includes(request.requestId) ? prev : [...prev, request.requestId],
                  )
                }
              />
            </View>
            {outcome ? (
              <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                {m(msg`Outcome: ${{ outcome }}`)}
              </Text>
            ) : null}
            {responderLabel ? (
              <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                {m(msg`Responded by ${{ responder: responderLabel }}`)}
              </Text>
            ) : null}
            {request.fields
              .filter(
                (field) =>
                  (status === "answered" && isSecretField(field)) || Boolean(values[field.id]),
              )
              .map((field) => {
                const rawVal = values[field.id];
                const displayVal = isSecretField(field)
                  ? SECRET_MASK
                  : rawVal === undefined
                    ? ""
                    : formatChoiceDisplayValue(field, rawVal);
                return (
                  <Text key={field.id} className="text-xs text-foreground-muted" numberOfLines={2}>
                    {`${field.label}: ${displayVal}`}
                  </Text>
                );
              })}
            {(request.confirmFields ?? [])
              .filter(
                (cf): cf is Extract<OpenBotAskUiConfirmField, { select: string }> =>
                  "select" in cf && Boolean(values[cf.select]),
              )
              .map((cf) => {
                const rawVal = values[cf.select];
                const displayVal =
                  typeof rawVal === "string"
                    ? rawVal
                    : Array.isArray(rawVal)
                      ? rawVal.join(", ")
                      : "";
                return (
                  <Text
                    key={`cf:${cf.select}`}
                    className="text-xs text-foreground-muted"
                    numberOfLines={2}
                  >
                    {`${cf.label}: ${displayVal}`}
                  </Text>
                );
              })}
            {note ? (
              <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                {note}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

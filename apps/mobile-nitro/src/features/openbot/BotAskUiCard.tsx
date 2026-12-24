import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useEffect, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { impactHaptic, pickDate, promptSecret } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

interface AskUiDraft {
  readonly values: Readonly<Record<string, string>>;
  readonly text: string;
}

interface ExtendedAskUiField extends Omit<OpenBotAskUiField, "kind"> {
  readonly kind: string;
  readonly secret?: boolean;
  readonly isSecret?: boolean;
  readonly sensitive?: boolean;
  readonly multiline?: boolean;
  readonly multiple?: boolean;
  readonly placeholder?: string;
  readonly defaultValue?: string;
}

interface SettledAskUiSummary {
  readonly requestId: string;
  readonly title: string;
  readonly agentName: string;
  readonly status: string;
  readonly actionLabel?: string;
  readonly fields: ReadonlyArray<{ readonly label: string; readonly value: string }>;
  readonly note?: string;
  readonly outcome?: string;
  readonly respondedBy?: OpenBotAskUiResponder;
}

const EMPTY_DRAFT: AskUiDraft = {
  values: {},
  text: "",
};

const REQUEST_ALLOWANCE_TTL_MS = 5 * 60_000;
const HOLD_CONFIRM_MS = 900;
const HOLD_TICK_MS = 45;
const MASKED_SECRET = "••••••••";
const autoApprovedAskUiIds = new Set<string>();

interface RequestAllowanceEntry {
  readonly actionId: string;
  readonly expiresAt: number;
}

function asExtendedField(field: OpenBotAskUiField): ExtendedAskUiField {
  return field as unknown as ExtendedAskUiField;
}

function isSecretAskUiField(field: OpenBotAskUiField): boolean {
  const ext = asExtendedField(field);
  const kind = ext.kind.trim().toLowerCase();
  return (
    kind === "password" ||
    kind === "secret" ||
    ext.secret === true ||
    ext.isSecret === true ||
    ext.sensitive === true
  );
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
  const ext = asExtendedField(field);
  if (typeof ext.defaultValue === "string" && ext.defaultValue.length > 0) {
    return ext.defaultValue;
  }
  if (field.choiceOptions && field.choiceOptions.length > 0) {
    const selectedIds = field.choiceOptions
      .filter((option) => option.selected === true)
      .map((option) => option.id);
    if (selectedIds.length > 0) {
      return isMultiChoiceAskUiField(field) ? serializeMultiValue(selectedIds) : selectedIds[0];
    }
  }
  return undefined;
}

function formatChoiceDisplayValue(field: OpenBotAskUiField, rawVal: OpenBotAskUiValue): string {
  const choices = resolveChoiceOptions(field);
  const labelFor = (id: string) => choices.find((item) => item.id === id)?.label ?? id;
  if (typeof rawVal === "string") {
    return isMultiChoiceAskUiField(field)
      ? parseMultiValue(rawVal).map(labelFor).join(", ")
      : labelFor(rawVal);
  }
  return rawVal.map(labelFor).join(", ");
}

function resolveRequestActions(req: OpenBotAskUiRequest): ReadonlyArray<OpenBotAskUiButton> {
  const customSubmit = req.submitLabel?.trim();
  if (req.actions.length === 0) {
    return customSubmit ? [{ id: "submit", label: customSubmit, style: "primary" }] : [];
  }
  if (!customSubmit) return req.actions;
  const targetId =
    req.actions.find((action) => action.id === "submit")?.id ?? primaryAllowAction(req)?.id;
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

function isMultiChoiceAskUiField(field: OpenBotAskUiField): boolean {
  const ext = asExtendedField(field);
  const kind = typeof ext.kind === "string" ? ext.kind.trim().toLowerCase() : "";
  return ext.multiple === true || kind === "multiselect";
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
function buildAskUiSubmitValues(
  fields: ReadonlyArray<OpenBotAskUiField>,
  rawValues: Readonly<Record<string, string>>,
  confirmFields?: ReadonlyArray<OpenBotAskUiConfirmField>,
): Record<string, OpenBotAskUiValue> {
  const values: Record<string, OpenBotAskUiValue> = {};
  for (const field of fields) {
    const raw = rawValues[field.id];
    if (raw === undefined || raw.length === 0) continue;
    if (isMultiChoiceAskUiField(field)) {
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

function autoAnswerRemainingSeconds(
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

function resolvedFieldKind(field: OpenBotAskUiField): string {
  const ext = asExtendedField(field);
  const raw = typeof ext.kind === "string" ? ext.kind.trim() : "";
  const kind = raw.toLowerCase();
  if (
    kind === "password" ||
    kind === "secret" ||
    ext.secret === true ||
    ext.isSecret === true ||
    ext.sensitive === true
  ) {
    return "password";
  }
  if (kind === "textarea" || kind === "multiline" || ext.multiline === true) return "textarea";
  if (kind === "date") return "date";
  if (kind === "segmented") return "segmented";
  if (kind === "choice" || kind === "multiselect") return "choice";
  if (kind === "quick_replies" || kind === "quick-replies") return "quick_replies";
  if (kind === "select") return "select";
  return raw;
}

function askUiAllowanceKey(environmentId: EnvironmentId, req: OpenBotAskUiRequest): string | null {
  if (req.danger) return null;
  if (req.fields.some((field) => field.required || isSecretAskUiField(field))) return null;
  return `${environmentId}:${req.threadId ?? ""}:${req.agentId}:${req.kind}:${req.title ?? ""}`;
}

function primaryAllowAction(req: OpenBotAskUiRequest): OpenBotAskUiButton | null {
  const nonCancel = req.actions.filter((action) => !isCancelAction(action));
  if (nonCancel.length === 0) return null;
  return nonCancel.find((action) => action.style === "primary") ?? nonCancel[0] ?? null;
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

function toneFor(
  action: OpenBotAskUiButton,
  index: number,
): "primary" | "secondary" | "danger" | "text" {
  if (action.style === "danger") return "danger";
  if (action.style === "primary") return "primary";
  if (action.style === "secondary") return "secondary";
  if (action.style === "ghost") return "text";
  return index === 0 ? "primary" : "secondary";
}

function requiresHoldConfirm(req: OpenBotAskUiRequest, action: OpenBotAskUiButton): boolean {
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

function formatIsoDate(offsetDays: number): string {
  const date = new Date(Date.now() + offsetDays * 86_400_000);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function formatDateDisplay(iso: string): string {
  if (/^\d{4}-\d{2}-\d{2}$/u.test(iso)) return iso;
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString();
}

function HoldConfirmButton({
  label,
  holdHint,
  disabled,
  holdMs = HOLD_CONFIRM_MS,
  onConfirm,
  onFallbackPrompt,
}: {
  readonly label: string;
  readonly holdHint: string;
  readonly disabled: boolean;
  readonly holdMs?: number;
  readonly onConfirm: () => void;
  readonly onFallbackPrompt: () => void;
}) {
  const theme = useTheme();
  const [progress, setProgress] = useState(0);
  const [holding, setHolding] = useState(false);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const startRef = useRef<number>(0);
  const completedRef = useRef(false);

  const stopTimer = () => {
    if (timerRef.current !== null) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    setHolding(false);
    setProgress(0);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const handleStart = () => {
    if (disabled) return;
    completedRef.current = false;
    startRef.current = Date.now();
    setHolding(true);
    setProgress(0.05);
    impactHaptic();
    if (timerRef.current !== null) clearInterval(timerRef.current);
    timerRef.current = setInterval(() => {
      const ratio = Math.min(1, (Date.now() - startRef.current) / Math.max(1, holdMs));
      setProgress(ratio);
      if (ratio >= 1 && !completedRef.current) {
        completedRef.current = true;
        stopTimer();
        impactHaptic();
        onConfirm();
      }
    }, HOLD_TICK_MS);
  };

  const handleCancel = () => {
    if (!completedRef.current) {
      stopTimer();
    }
  };

  const pct = Math.round(progress * 100);
  return (
    <Pressable
      disabled={disabled}
      onPress={() => {
        if (completedRef.current) {
          completedRef.current = false;
          return;
        }
        // VoiceOver/TalkBack and single-tap activations open a 2-step confirmation fallback.
        stopTimer();
        onFallbackPrompt();
      }}
      onPressStart={handleStart}
      onPressCancel={handleCancel}
      layout={{
        minHeight: 34,
        paddingLeft: 12,
        paddingRight: 12,
        paddingTop: 6,
        paddingBottom: 6,
        justifyContent: "center",
        borderWidth: 1,
        overflow: "hidden",
      }}
      style={{
        background: holding ? theme.danger : theme.dangerBackground,
        borderColor: theme.danger,
        cornerRadius: 8,
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text
        fontSize={12}
        fontWeight="semibold"
        color={holding ? theme.primaryForeground : theme.danger}
      >
        {holding ? `${label} (${pct}%)` : `${label} · ${holdHint}`}
      </Text>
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
  const theme = useTheme();
  const snapshotResult = useAtomValue(serverEnvironment.openbotAskUi({ environmentId, input: {} }));
  const canRespond = useAtomValue(
    serverEnvironment.openbotAskUiAction.permissionAtom(environmentId),
  );
  const [drafts, setDrafts] = useState<Readonly<Record<string, AskUiDraft>>>({});
  const [validationErrors, setValidationErrors] = useState<Readonly<Record<string, string>>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const [confirmingAction, setConfirmingAction] = useState<{
    readonly requestId: string;
    readonly action: OpenBotAskUiButton;
  } | null>(null);
  const [settledList, setSettledList] = useState<ReadonlyArray<SettledAskUiSummary>>([]);
  const [dismissedIds, setDismissedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [now, setNow] = useState(() => Date.now());
  const [requestAllowances, setRequestAllowances] = useState<
    Readonly<Record<string, RequestAllowanceEntry>>
  >({});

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

  const pending = snapshotPending.filter((req) => {
    if (req.status !== "pending" || !matchesScope(req, scope)) return false;
    const expiresAtMs = Date.parse(req.expiresAt);
    return !Number.isFinite(expiresAtMs) || expiresAtMs > now;
  });

  const pendingIdSet = new Set(pending.map((req) => req.requestId));

  const serverSettled: SettledAskUiSummary[] = snapshotSettled
    .filter(
      (entry) =>
        matchesScope(entry.request, scope) &&
        !pendingIdSet.has(entry.request.requestId) &&
        !dismissedIds.has(entry.request.requestId),
    )
    .map((entry) => {
      const fields: Array<{ readonly label: string; readonly value: string }> = [];
      if (entry.status === "answered") {
        const entryValues = entry.values ?? {};
        for (const field of entry.request.fields) {
          if (isSecretAskUiField(field)) {
            fields.push({ label: field.label, value: MASKED_SECRET });
            continue;
          }
          const rawVal = entryValues[field.id];
          if (rawVal !== undefined && rawVal.length > 0) {
            fields.push({
              label: field.label,
              value: formatChoiceDisplayValue(field, rawVal),
            });
          }
        }
        for (const cf of entry.request.confirmFields ?? []) {
          if (!("select" in cf)) continue;
          const rawVal = entryValues[cf.select];
          if (rawVal !== undefined && rawVal.length > 0) {
            fields.push({
              label: cf.label,
              value: typeof rawVal === "string" ? rawVal : rawVal.join(", "),
            });
          }
        }
      }
      const outcome = entry.outcome ?? entry.request.outcome;
      const respondedBy = entry.respondedBy ?? entry.request.respondedBy;
      return {
        requestId: entry.request.requestId,
        title: entry.request.title,
        agentName: entry.request.agentName,
        status: entry.status,
        ...(entry.actionLabel !== undefined ? { actionLabel: entry.actionLabel } : {}),
        fields,
        ...(entry.text !== undefined ? { note: entry.text } : {}),
        ...(outcome !== undefined ? { outcome } : {}),
        ...(respondedBy !== undefined ? { respondedBy } : {}),
      };
    });

  const hasActiveAutoAnswer = pending.some(
    (req) => req.autoAnswer !== undefined && !req.autoAnswer.done,
  );

  useEffect(() => {
    if (!hasActiveAutoAnswer) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [hasActiveAutoAnswer]);

  const nextExpiryMs = pending.reduce<number | null>((soonest, req) => {
    const parsed = Date.parse(req.expiresAt);
    if (!Number.isFinite(parsed)) return soonest;
    return soonest === null ? parsed : Math.min(soonest, parsed);
  }, null);

  useEffect(() => {
    if (nextExpiryMs === null) return;
    const delay = Math.max(250, nextExpiryMs - Date.now() + 50);
    if (delay > 24 * 60 * 60_000) return;
    const timer = setTimeout(() => setNow(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [nextExpiryMs]);

  useEffect(() => {
    if (!canRespond || pending.length === 0) return;
    for (const req of pending) {
      if (autoApprovedAskUiIds.has(req.requestId)) continue;
      const key = askUiAllowanceKey(environmentId, req);
      if (!key) continue;
      const allowance = requestAllowances[key];
      if (!allowance || allowance.expiresAt <= now) continue;
      const matched = req.actions.find((action) => action.id === allowance.actionId);
      if (!matched || isCancelAction(matched)) continue;
      autoApprovedAskUiIds.add(req.requestId);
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
  }, [canRespond, environmentId, pending, requestAllowances, now]);

  const mergedSettledMap = new Map<string, SettledAskUiSummary>();
  for (const item of serverSettled) mergedSettledMap.set(item.requestId, item);
  for (const item of settledList) {
    if (!dismissedIds.has(item.requestId) && !pendingIdSet.has(item.requestId)) {
      mergedSettledMap.set(item.requestId, item);
    }
  }
  const visibleSettled = [...mergedSettledMap.values()];

  if (!AsyncResult.isSuccess(snapshotResult)) return null;
  if (pending.length === 0 && visibleSettled.length === 0) return null;

  const allPlans =
    pending.length > 0 && pending.every((request) => request.kind === "acknowledge_request");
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

  const recordSettled = (summary: SettledAskUiSummary) => {
    setSettledList((prev) => [
      summary,
      ...prev.filter((item) => item.requestId !== summary.requestId).slice(0, 4),
    ]);
  };

  const respond = async (
    req: OpenBotAskUiRequest,
    action: OpenBotAskUiButton,
    overrideValues?: Readonly<Record<string, string>>,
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
      ...overrideValues,
    };
    if (!isCancelAction(action)) {
      const missing = req.fields.find((field) => {
        if (!field.required) return false;
        const raw = mergedValues[field.id] ?? "";
        return isMultiChoiceAskUiField(field)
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
    }
    const values = buildAskUiSubmitValues(req.fields, mergedValues, req.confirmFields);
    const summaryFields: Array<{ readonly label: string; readonly value: string }> = [];
    for (const field of req.fields) {
      const submitted = values[field.id];
      if (submitted !== undefined) {
        summaryFields.push({
          label: field.label,
          value: isSecretAskUiField(field)
            ? MASKED_SECRET
            : formatChoiceDisplayValue(field, submitted),
        });
      }
    }
    for (const cf of req.confirmFields ?? []) {
      if (!("select" in cf)) continue;
      const submitted = values[cf.select];
      if (submitted !== undefined) {
        summaryFields.push({
          label: cf.label,
          value: typeof submitted === "string" ? submitted : submitted.join(", "),
        });
      }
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
    recordSettled({
      requestId: req.requestId,
      title: req.title,
      agentName: req.agentName,
      status: isCancelAction(action) ? "closed" : "answered",
      actionLabel: action.label,
      fields: summaryFields,
      ...(trimmedText.length > 0 ? { note: trimmedText } : {}),
    });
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
    recordSettled({
      requestId: req.requestId,
      title: req.title,
      agentName: req.agentName,
      status: "skipped",
      fields: [],
    });
    clearRequest(req.requestId);
  };

  const settledStatusLabel = (status: string): string => {
    switch (status) {
      case "answered":
        return m(msg("Answered"));
      case "skipped":
        return m(msg("Skipped"));
      case "expired":
        return m(msg("Expired"));
      case "closed":
        return m(msg("Closed"));
      default:
        return status;
    }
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
        gap: 8,
      }}
    >
      {pending.length > 0 ? (
        <View
          layout={{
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
            const effectiveActions = resolveRequestActions(req);
            const primaryAction =
              effectiveActions.find(
                (action) => action.style === "primary" && !isCancelAction(action),
              ) ??
              effectiveActions.find((action) => !isCancelAction(action)) ??
              null;
            const autoRemaining = autoAnswerRemainingSeconds(req.autoAnswer, now);
            const autoActionLabel = req.autoAnswer
              ? (effectiveActions.find((action) => action.id === req.autoAnswer?.actionId)?.label ??
                req.autoAnswer.actionId)
              : null;
            const responderLabel = formatResponderLabel(req.respondedBy);

            return (
              <View key={req.requestId} layout={{ gap: 8 }}>
                <View layout={{ gap: 2 }}>
                  <Text
                    fontSize={13}
                    fontWeight="medium"
                    color={theme.foreground}
                    numberOfLines={0}
                  >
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
                  {req.outcome ? (
                    <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                      {m(msg`Outcome: ${{ outcome: req.outcome }}`)}
                    </Text>
                  ) : null}
                  {responderLabel ? (
                    <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                      {m(msg`Responded by ${{ responder: responderLabel }}`)}
                    </Text>
                  ) : null}
                  {req.autoAnswer && autoActionLabel ? (
                    <Text fontSize={12} fontWeight="medium" color={theme.primaryText}>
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
                  <View
                    layout={{ padding: 8, borderWidth: 1 }}
                    style={{
                      background: theme.subtle,
                      borderColor: theme.border,
                      cornerRadius: 8,
                    }}
                  >
                    <Text fontSize={12} color={theme.foreground} numberOfLines={0}>
                      {req.preview}
                    </Text>
                  </View>
                ) : null}

                {req.steps.length > 0 ? (
                  <View layout={{ gap: 4 }}>
                    {keyedSteps(req.requestId, req.steps).map(({ key, label }) => (
                      <Text key={key} fontSize={12} color={theme.foreground} numberOfLines={0}>
                        {label}
                      </Text>
                    ))}
                  </View>
                ) : null}

                {req.confirmFields && req.confirmFields.length > 0 ? (
                  <View
                    layout={{ gap: 8, padding: 10, borderWidth: 1 }}
                    style={{
                      background: theme.subtle,
                      borderColor: theme.border,
                      cornerRadius: 8,
                    }}
                  >
                    {req.confirmFields.map((confirmField, cfIndex) => {
                      if ("select" in confirmField) {
                        const selectedVal =
                          draft.values[confirmField.select] ?? confirmField.options[0] ?? "";
                        return (
                          <View key={`cf:${confirmField.select}`} layout={{ gap: 4 }}>
                            <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                              {confirmField.label}
                            </Text>
                            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                              {confirmField.options.map((opt) => (
                                <Button
                                  key={opt}
                                  compact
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
                          layout={{
                            flexDirection: "row",
                            flexWrap: "wrap",
                            justifyContent: "space-between",
                            gap: 8,
                          }}
                        >
                          <Text fontSize={12} color={theme.secondary}>
                            {confirmField.label}
                          </Text>
                          <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                            {confirmField.value}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                ) : null}

                {req.fields.map((field) => {
                  const ext = asExtendedField(field);
                  const kind = resolvedFieldKind(field);
                  const value = effectiveFieldValue(draft, field);
                  const choiceOptions = resolveChoiceOptions(field);
                  const hasChoiceMeta = choiceOptions.some((option) => Boolean(option.meta));

                  return (
                    <View key={field.id} layout={{ gap: 4 }}>
                      <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                        {field.required ? `${field.label} *` : field.label}
                      </Text>

                      {kind === "password" ? (
                        <View
                          layout={{
                            flexDirection: "row",
                            alignItems: "center",
                            justifyContent: "space-between",
                            gap: 8,
                            paddingLeft: 10,
                            paddingRight: 8,
                            paddingTop: 6,
                            paddingBottom: 6,
                            borderWidth: 1,
                          }}
                          style={{
                            background: theme.screen,
                            borderColor: theme.border,
                            cornerRadius: 8,
                          }}
                        >
                          <Text
                            fontSize={13}
                            color={value.length > 0 ? theme.foreground : theme.secondary}
                            layout={{ flex: 1 }}
                          >
                            {value.length > 0
                              ? MASKED_SECRET
                              : (ext.placeholder ?? m(msg("Protected input")))}
                          </Text>
                          <Button
                            compact
                            tone="secondary"
                            disabled={!canRespond || busy}
                            label={value.length > 0 ? m(msg("Change")) : m(msg("Enter securely"))}
                            onPress={() => {
                              void promptSecret({
                                title: field.label,
                                placeholder: ext.placeholder ?? field.label,
                                confirmText: m(msg("Done")),
                              }).then((entered) => {
                                if (entered !== undefined) {
                                  updateFieldValue(req.requestId, field.id, entered);
                                }
                              });
                            }}
                          />
                        </View>
                      ) : kind === "textarea" ? (
                        <View
                          layout={{ padding: 8, borderWidth: 1 }}
                          style={{
                            background: theme.screen,
                            borderColor: theme.border,
                            cornerRadius: 8,
                          }}
                        >
                          <TextInput
                            defaultValue={value}
                            multiline
                            placeholder={ext.placeholder ?? field.label}
                            onTextChanged={(event) =>
                              updateFieldValue(req.requestId, field.id, event.text)
                            }
                            layout={{ minHeight: 84 }}
                          />
                        </View>
                      ) : kind === "date" ? (
                        <View layout={{ gap: 6 }}>
                          <View
                            layout={{
                              flexDirection: "row",
                              alignItems: "center",
                              justifyContent: "space-between",
                              gap: 8,
                              paddingLeft: 10,
                              paddingRight: 8,
                              paddingTop: 6,
                              paddingBottom: 6,
                              borderWidth: 1,
                            }}
                            style={{
                              background: theme.screen,
                              borderColor: theme.border,
                              cornerRadius: 8,
                            }}
                          >
                            <Text
                              fontSize={13}
                              color={value.length > 0 ? theme.foreground : theme.secondary}
                              layout={{ flex: 1 }}
                            >
                              {value.length > 0
                                ? formatDateDisplay(value)
                                : (ext.placeholder ?? m(msg("Select date & time")))}
                            </Text>
                            <View layout={{ flexDirection: "row", gap: 6 }}>
                              {value.length > 0 ? (
                                <Button
                                  compact
                                  tone="text"
                                  disabled={!canRespond || busy}
                                  label={m(msg("Clear"))}
                                  onPress={() => updateFieldValue(req.requestId, field.id, "")}
                                />
                              ) : null}
                              <Button
                                compact
                                tone="secondary"
                                disabled={!canRespond || busy}
                                label={m(msg("Pick date"))}
                                onPress={() => {
                                  const parsed = value ? new Date(value) : new Date();
                                  const initial = Number.isNaN(parsed.getTime())
                                    ? new Date()
                                    : parsed;
                                  void pickDate({
                                    title: field.label,
                                    confirmText: m(msg("Select")),
                                    initial,
                                    minimum: new Date(2000, 0, 1),
                                  }).then((picked) => {
                                    if (picked) updateFieldValue(req.requestId, field.id, picked);
                                  });
                                }}
                              />
                            </View>
                          </View>
                          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                            <Button
                              compact
                              tone={value === formatIsoDate(0) ? "primary" : "secondary"}
                              disabled={!canRespond || busy}
                              label={m(msg("Today"))}
                              onPress={() =>
                                updateFieldValue(req.requestId, field.id, formatIsoDate(0))
                              }
                            />
                            <Button
                              compact
                              tone={value === formatIsoDate(1) ? "primary" : "secondary"}
                              disabled={!canRespond || busy}
                              label={m(msg("Tomorrow"))}
                              onPress={() =>
                                updateFieldValue(req.requestId, field.id, formatIsoDate(1))
                              }
                            />
                            <Button
                              compact
                              tone={value === formatIsoDate(7) ? "primary" : "secondary"}
                              disabled={!canRespond || busy}
                              label={m(msg("+7 days"))}
                              onPress={() =>
                                updateFieldValue(req.requestId, field.id, formatIsoDate(7))
                              }
                            />
                          </View>
                        </View>
                      ) : kind === "segmented" && choiceOptions.length > 0 ? (
                        choiceOptions.length <= 4 && !hasChoiceMeta ? (
                          <SegmentedControl
                            selected={value || undefined}
                            onSelect={(nextVal) => {
                              if (!canRespond || busy) return;
                              updateFieldValue(req.requestId, field.id, nextVal);
                            }}
                            options={choiceOptions.map((option) => ({
                              value: option.id,
                              label: option.label,
                            }))}
                          />
                        ) : (
                          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                            {choiceOptions.map((option) => (
                              <Button
                                key={option.id}
                                compact
                                tone={value === option.id ? "primary" : "secondary"}
                                label={option.label}
                                disabled={!canRespond || busy}
                                onPress={() => updateFieldValue(req.requestId, field.id, option.id)}
                              />
                            ))}
                          </View>
                        )
                      ) : kind === "select" || kind === "choice" || kind === "quick_replies" ? (
                        hasChoiceMeta ? (
                          <View layout={{ gap: 6 }}>
                            {choiceOptions.map((option) => {
                              const multi = kind === "choice" && isMultiChoiceAskUiField(field);
                              const selected = multi
                                ? parseMultiValue(value).includes(option.id)
                                : value === option.id;
                              return (
                                <Pressable
                                  key={option.id}
                                  disabled={!canRespond || busy}
                                  onPress={() => {
                                    if (multi) {
                                      toggleMultiChoiceOption(req.requestId, field, option.id);
                                      return;
                                    }
                                    updateFieldValue(req.requestId, field.id, option.id);
                                    if (
                                      kind === "quick_replies" &&
                                      !req.danger &&
                                      req.fields.length === 1 &&
                                      primaryAction &&
                                      !requiresHoldConfirm(req, primaryAction)
                                    ) {
                                      void respond(req, primaryAction, { [field.id]: option.id });
                                    }
                                  }}
                                  layout={{
                                    gap: 2,
                                    paddingLeft: 12,
                                    paddingRight: 12,
                                    paddingTop: 8,
                                    paddingBottom: 8,
                                    borderWidth: 1,
                                  }}
                                  style={{
                                    background: selected ? theme.subtleStrong : theme.screen,
                                    borderColor: selected ? theme.primary : theme.border,
                                    cornerRadius: 10,
                                    opacity: !canRespond || busy ? 0.5 : 1,
                                  }}
                                >
                                  <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                                    {selected ? `✓ ${option.label}` : option.label}
                                  </Text>
                                  {option.meta ? (
                                    <Text fontSize={11} color={theme.secondary} numberOfLines={0}>
                                      {option.meta}
                                    </Text>
                                  ) : null}
                                </Pressable>
                              );
                            })}
                          </View>
                        ) : (
                          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                            {choiceOptions.map((option) => {
                              const multi = kind === "choice" && isMultiChoiceAskUiField(field);
                              const selected = multi
                                ? parseMultiValue(value).includes(option.id)
                                : value === option.id;
                              return (
                                <Button
                                  key={option.id}
                                  compact
                                  tone={selected ? "primary" : "secondary"}
                                  label={multi && selected ? `✓ ${option.label}` : option.label}
                                  disabled={!canRespond || busy}
                                  onPress={() => {
                                    if (multi) {
                                      toggleMultiChoiceOption(req.requestId, field, option.id);
                                      return;
                                    }
                                    updateFieldValue(req.requestId, field.id, option.id);
                                    if (
                                      kind === "quick_replies" &&
                                      !req.danger &&
                                      req.fields.length === 1 &&
                                      primaryAction &&
                                      !requiresHoldConfirm(req, primaryAction)
                                    ) {
                                      void respond(req, primaryAction, { [field.id]: option.id });
                                    }
                                  }}
                                />
                              );
                            })}
                          </View>
                        )
                      ) : (
                        <View
                          layout={{
                            paddingLeft: 10,
                            paddingRight: 10,
                            paddingTop: 4,
                            paddingBottom: 4,
                            borderWidth: 1,
                          }}
                          style={{
                            background: theme.screen,
                            borderColor: theme.border,
                            cornerRadius: 8,
                          }}
                        >
                          <TextInput
                            defaultValue={value}
                            placeholder={ext.placeholder ?? field.label}
                            onTextChanged={(event) =>
                              updateFieldValue(req.requestId, field.id, event.text)
                            }
                            layout={{ minHeight: 30 }}
                          />
                        </View>
                      )}
                    </View>
                  );
                })}

                {req.kind === "ask_ui" && req.allowText !== false ? (
                  <View
                    layout={{
                      paddingLeft: 10,
                      paddingRight: 10,
                      paddingTop: 4,
                      paddingBottom: 4,
                      borderWidth: 1,
                    }}
                    style={{
                      background: theme.screen,
                      borderColor: theme.border,
                      cornerRadius: 8,
                    }}
                  >
                    <TextInput
                      defaultValue={draft.text}
                      placeholder={m(msg("Optional note for the bot…"))}
                      onTextChanged={(event) => updateNoteText(req.requestId, event.text)}
                      layout={{ minHeight: 30 }}
                    />
                  </View>
                ) : null}

                {validationError ? (
                  <Text fontSize={12} color={theme.danger} numberOfLines={0}>
                    {validationError}
                  </Text>
                ) : null}

                {confirmingAction?.requestId === req.requestId ? (
                  <View
                    layout={{ gap: 8, padding: 10, borderWidth: 1 }}
                    style={{
                      background: theme.dangerBackground,
                      borderColor: theme.danger,
                      cornerRadius: 8,
                    }}
                  >
                    <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
                      {m(msg`Confirm "${{ action: confirmingAction.action.label }}"?`)}
                    </Text>
                    <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 6 }}>
                      <Button
                        compact
                        tone="text"
                        label={m(msg("Cancel"))}
                        onPress={() => setConfirmingAction(null)}
                      />
                      <Button
                        compact
                        tone="danger"
                        disabled={!canRespond || busy}
                        label={m(msg("Confirm"))}
                        onPress={() => void respond(req, confirmingAction.action)}
                      />
                    </View>
                  </View>
                ) : (
                  <View
                    layout={{
                      flexDirection: "row",
                      flexWrap: "wrap",
                      justifyContent: "flex-end",
                      alignItems: "center",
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
                    {effectiveActions.map((action, index) =>
                      requiresHoldConfirm(req, action) ? (
                        <HoldConfirmButton
                          key={action.id}
                          label={action.label}
                          holdHint={m(msg("Hold"))}
                          disabled={!canRespond || busy}
                          holdMs={req.confirmHold ?? HOLD_CONFIRM_MS}
                          onConfirm={() => void respond(req, action)}
                          onFallbackPrompt={() =>
                            setConfirmingAction({ requestId: req.requestId, action })
                          }
                        />
                      ) : (
                        <Button
                          key={action.id}
                          compact
                          tone={toneFor(action, index)}
                          label={action.label}
                          disabled={!canRespond || busy}
                          onPress={() => void respond(req, action)}
                        />
                      ),
                    )}
                  </View>
                )}
              </View>
            );
          })}
        </View>
      ) : null}

      {visibleSettled.length > 0 ? (
        <View
          layout={{ gap: 8, padding: 12, borderWidth: 1 }}
          style={{
            background: theme.card,
            borderColor: theme.border,
            cornerRadius: 12,
          }}
        >
          <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
            {m(msg("Recent confirmations"))}
          </Text>
          {visibleSettled.map((settled) => (
            <View
              key={`settled:${settled.requestId}`}
              layout={{ gap: 6, padding: 10, borderWidth: 1 }}
              style={{
                background: theme.subtle,
                borderColor: theme.border,
                cornerRadius: 10,
              }}
            >
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Text
                  fontSize={12}
                  fontWeight="semibold"
                  color={theme.secondary}
                  layout={{ flex: 1 }}
                  numberOfLines={1}
                >
                  {`${settled.title ? `${settled.title} · ` : ""}${settled.agentName} · ${settledStatusLabel(settled.status)}${settled.actionLabel ? ` (${settled.actionLabel})` : ""}`}
                </Text>
                <Button
                  compact
                  tone="text"
                  label={m(msg("Dismiss"))}
                  onPress={() =>
                    setDismissedIds((prev) => {
                      const next = new Set(prev);
                      next.add(settled.requestId);
                      return next;
                    })
                  }
                />
              </View>
              {settled.outcome ? (
                <Text fontSize={11} color={theme.secondary} numberOfLines={2}>
                  {m(msg`Outcome: ${{ outcome: settled.outcome }}`)}
                </Text>
              ) : null}
              {formatResponderLabel(settled.respondedBy) ? (
                <Text fontSize={11} color={theme.secondary} numberOfLines={1}>
                  {m(
                    msg`Responded by ${{ responder: formatResponderLabel(settled.respondedBy)! }}`,
                  )}
                </Text>
              ) : null}
              {settled.fields.length > 0 ? (
                <View layout={{ gap: 2 }}>
                  {settled.fields.map((field) => (
                    <Text
                      key={`${settled.requestId}:${field.label}`}
                      fontSize={11}
                      color={theme.secondary}
                      numberOfLines={1}
                    >
                      {`${field.label}: ${field.value}`}
                    </Text>
                  ))}
                </View>
              ) : null}
              {settled.note ? (
                <Text fontSize={11} color={theme.secondary} numberOfLines={2}>
                  {settled.note}
                </Text>
              ) : null}
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

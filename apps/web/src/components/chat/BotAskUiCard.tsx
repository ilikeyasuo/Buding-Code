import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotAskUiButton,
  OpenBotAskUiChoiceOption,
  OpenBotAskUiConfirmField,
  OpenBotAskUiField,
  OpenBotAskUiRequest,
} from "@t3tools/contracts/openbotAskUi";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react";
import {
  AlertTriangleIcon,
  CheckCircle2Icon,
  ClipboardCheckIcon,
  ClockIcon,
  KeyRoundIcon,
  LockIcon,
  MessageSquareWarningIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  clearPromptSubmitted,
  isPromptSuppressed,
  markPromptPresented,
  markPromptSubmitted,
  useServerPromptMarkers,
} from "./openbot/answeredPrompts";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Textarea } from "../ui/textarea";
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

interface SettledAskUiEntry {
  readonly request: OpenBotAskUiRequest;
  readonly status: OpenBotAskUiRequest["status"] | (string & {});
  readonly actionLabel?: string | undefined;
  readonly values: Readonly<Record<string, string | readonly string[]>>;
  readonly text?: string | undefined;
}

const EMPTY_DRAFT: AskUiDraft = {
  values: {},
  text: "",
};

const EMPTY_SELECT_VALUE = "__empty__";
const REQUEST_ALLOWANCE_TTL_MS = 120_000;
const DEFAULT_CONFIRM_HOLD_MS = 800;
const SHORTCUT_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const SECRET_FIELD_HINT_PATTERN =
  /(?:^|[\s_-])(password|passphrase|secret|api[\s_-]?key|access[\s_-]?token|auth[\s_-]?token|private[\s_-]?key|token)(?:$|[\s_-])/i;

interface RequestAllowanceEntry {
  readonly actionId: string;
  readonly expiresAt: number;
}

function optionLetter(index: number): string {
  return SHORTCUT_ALPHABET[index] ?? String.fromCharCode("A".charCodeAt(0) + index);
}

function optionIndexForKey(key: string): number {
  if (!/^[a-z]$/iu.test(key)) return -1;
  return SHORTCUT_ALPHABET.indexOf(key.toUpperCase());
}

function isSecretFormField(field: OpenBotAskUiField): boolean {
  if (field.kind === "password") return true;
  if (field.secret === true) return true;
  if (field.kind !== "text") return false;
  return SECRET_FIELD_HINT_PATTERN.test(field.id) || SECRET_FIELD_HINT_PATTERN.test(field.label);
}

function parseMultiChoiceValue(raw: string): readonly string[] {
  if (!raw.trim()) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter(
        (entry): entry is string => typeof entry === "string" && entry.length > 0,
      );
    }
  } catch {
    // Plain comma-separated or single value.
  }
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

function serializeMultiChoiceValue(values: readonly string[]): string {
  return values.length > 0 ? JSON.stringify(values) : "";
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

function normalizeChoiceOptions(field: OpenBotAskUiField): readonly OpenBotAskUiChoiceOption[] {
  if (field.choiceOptions && field.choiceOptions.length > 0) {
    return field.choiceOptions;
  }
  return (field.options ?? []).map((option) => ({
    id: option,
    label: option,
  }));
}

function initialFieldValue(field: OpenBotAskUiField): string {
  if (field.kind === "choice" || field.kind === "quick_replies") {
    const choiceOptions = field.choiceOptions;
    if (choiceOptions && choiceOptions.length > 0) {
      const preselected = choiceOptions.filter((option) => option.selected).map((o) => o.id);
      if (preselected.length > 0) {
        return field.kind === "choice" && field.multiple === true
          ? serializeMultiChoiceValue(preselected)
          : (preselected[0] ?? "");
      }
    }
  }
  return field.value ?? "";
}

function initialConfirmFieldValue(
  field: Extract<OpenBotAskUiConfirmField, { readonly select: string }>,
): string {
  return field.options[0] ?? "";
}

function formatChoiceDisplayValue(
  field: OpenBotAskUiField,
  raw: string | readonly string[],
): string {
  const options = normalizeChoiceOptions(field);
  const labelFor = (id: string) => options.find((opt) => opt.id === id)?.label ?? id;
  if (typeof raw === "string") {
    if (field.kind === "choice" && field.multiple) {
      return parseMultiChoiceValue(raw).map(labelFor).join(", ");
    }
    return labelFor(raw);
  }
  return raw.map(labelFor).join(", ");
}

function primaryConfirmAction(request: OpenBotAskUiRequest): OpenBotAskUiButton | null {
  return (
    request.actions.find((action) => !isCancelAction(action) && action.style !== "danger") ?? null
  );
}

function effectiveActionsForRequest(
  request: OpenBotAskUiRequest,
  fallbackSubmitLabel: string,
): readonly OpenBotAskUiButton[] {
  const customSubmit = request.submitLabel?.trim();
  if (request.actions.length === 0) {
    if (request.fields.length === 0 && !customSubmit) return [];
    return [
      {
        id: "submit",
        label: customSubmit || fallbackSubmitLabel,
        style: "primary",
      },
    ];
  }
  if (!customSubmit) return request.actions;
  const primary = primaryConfirmAction(request);
  if (!primary) return request.actions;
  return request.actions.map((action) =>
    action.id === primary.id ? { ...action, label: customSubmit } : action,
  );
}

function matchesScope(request: OpenBotAskUiRequest, scope: BotAskUiScopeFilter): boolean {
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
    if (request.threadId != null) {
      return threadIdSet.has(request.threadId);
    }
    return agentIdSet.size === 0 || agentIdSet.has(request.agentId);
  }

  return true;
}

function filterAskUiRequests(
  requests: ReadonlyArray<OpenBotAskUiRequest>,
  scope: BotAskUiScopeFilter,
): ReadonlyArray<OpenBotAskUiRequest> {
  return requests.filter((request) => request.status === "pending" && matchesScope(request, scope));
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

function needsHoldConfirmation(request: OpenBotAskUiRequest, action: OpenBotAskUiButton): boolean {
  if (action.confirm === true) return true;
  if (action.confirm === false) return false;
  if (request.fields.length > 0) return false;
  if (action.style === "danger") return true;
  return (
    request.danger &&
    !isCancelAction(action) &&
    action.style !== "secondary" &&
    action.style !== "ghost"
  );
}

function buttonVariantFor(
  action: OpenBotAskUiButton,
  index: number,
): "destructive" | "default" | "outline" | "ghost" {
  if (action.style === "danger") return "destructive";
  if (action.style === "primary") return "default";
  if (action.style === "secondary") return "outline";
  if (action.style === "ghost") return "ghost";
  return index === 0 ? "default" : "outline";
}

function activationKey(key: string): boolean {
  return key === " " || key === "Enter";
}

function UiHoldButton({
  children,
  variant = "destructive",
  describedBy,
  disabled = false,
  holdMs = DEFAULT_CONFIRM_HOLD_MS,
  onClickWithoutHold,
  onComplete,
}: {
  readonly children: React.ReactNode;
  readonly variant?: "destructive" | "default" | "outline" | "ghost";
  readonly describedBy?: string;
  readonly disabled?: boolean;
  readonly holdMs?: number;
  readonly onClickWithoutHold: () => void;
  readonly onComplete: () => void;
}) {
  const [holding, setHolding] = useState(false);
  const timerRef = useRef<number | "complete" | undefined>(undefined);

  const release = () => {
    if (typeof timerRef.current !== "number") return;
    window.clearTimeout(timerRef.current);
    timerRef.current = undefined;
    setHolding(false);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancel any active hold timer when the button becomes disabled or unmounts.
  useEffect(() => {
    const cancelTimer = () => {
      if (typeof timerRef.current !== "number") return;
      window.clearTimeout(timerRef.current);
      timerRef.current = undefined;
      setHolding(false);
    };
    if (disabled) cancelTimer();
    return cancelTimer;
  }, [disabled]);

  const begin = () => {
    if (typeof timerRef.current === "number" || disabled) return;
    setHolding(true);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = "complete";
      setHolding(false);
      if (!disabled) onComplete();
    }, holdMs);
  };

  const handleClick = () => {
    const shortPress = timerRef.current !== "complete";
    release();
    timerRef.current = undefined;
    if (shortPress && !disabled) onClickWithoutHold();
  };

  return (
    <Button
      type="button"
      size="xs"
      variant={variant}
      disabled={disabled}
      aria-describedby={describedBy}
      data-holding={holding ? "" : undefined}
      className="relative overflow-hidden select-none"
      onKeyDown={(event) => {
        if (!activationKey(event.key)) return;
        event.preventDefault();
        if (!event.repeat) begin();
      }}
      onKeyUp={(event) => {
        if (activationKey(event.key)) release();
      }}
      onPointerDown={(event) => {
        if (event.button <= 0) begin();
      }}
      onPointerCancel={release}
      onPointerLeave={release}
      onPointerUp={release}
      onBlur={release}
      onClick={handleClick}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 left-0 bg-foreground/20 transition-[width] ease-linear"
        style={{
          width: holding ? "100%" : "0%",
          transitionDuration: holding ? `${holdMs}ms` : "120ms",
        }}
      />
      <span className="relative z-10 inline-flex items-center gap-1">{children}</span>
    </Button>
  );
}

function SettledAskUiSummary({
  entry,
  onDismiss,
}: {
  readonly entry: SettledAskUiEntry;
  readonly onDismiss: () => void;
}) {
  const gt = useGT();
  const fieldAnswerRows = entry.request.fields.flatMap((field) => {
    if (isSecretFormField(field)) {
      return [{ id: field.id, label: field.label || field.id, secret: true, value: "" }];
    }
    const raw = entry.values[field.id];
    if (raw === undefined) return [];
    const displayValue =
      field.kind === "choice" || field.kind === "quick_replies"
        ? formatChoiceDisplayValue(field, raw)
        : typeof raw === "string"
          ? raw
          : raw.join(", ");
    if (displayValue.trim().length === 0) return [];
    return [{ id: field.id, label: field.label || field.id, secret: false, value: displayValue }];
  });
  const confirmAnswerRows = (entry.request.confirmFields ?? []).flatMap((field, index) => {
    if ("value" in field) {
      return field.value.trim().length > 0
        ? [
            {
              id: `confirm:${index}:${field.label}`,
              label: field.label,
              secret: false,
              value: field.value,
            },
          ]
        : [];
    }
    const raw = entry.values[field.select];
    const displayValue = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.join(", ") : "";
    return displayValue.trim().length > 0
      ? [{ id: `confirm:${field.select}`, label: field.label, secret: false, value: displayValue }]
      : [];
  });
  const answerRows = [...confirmAnswerRows, ...fieldAnswerRows];

  const statusBadge =
    entry.status === "answered" ? (
      <Badge variant="success" size="sm">
        <CheckCircle2Icon className="size-3" aria-hidden />
        {entry.actionLabel ? entry.actionLabel : <T>Answered</T>}
      </Badge>
    ) : entry.status === "expired" ? (
      <Badge variant="outline" size="sm">
        <ClockIcon className="size-3" aria-hidden />
        <T>Expired</T>
      </Badge>
    ) : entry.status === "closed" ? (
      <Badge variant="outline" size="sm">
        <XIcon className="size-3" aria-hidden />
        <T>Closed</T>
      </Badge>
    ) : entry.status === "skipped" ? (
      <Badge variant="outline" size="sm">
        <XIcon className="size-3" aria-hidden />
        <T>Skipped</T>
      </Badge>
    ) : (
      <Badge variant="outline" size="sm">
        {entry.status}
      </Badge>
    );

  return (
    <section
      aria-label={entry.request.title || entry.request.agentName}
      data-status={entry.status}
      className="flex flex-col gap-2 rounded-lg border border-border/70 bg-muted/25 p-3 opacity-90"
    >
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {entry.request.title ? (
              <span className="text-xs font-medium text-foreground wrap-anywhere">
                {entry.request.title}
              </span>
            ) : null}
            <Badge variant="outline" size="sm">
              {entry.request.agentName}
            </Badge>
            {statusBadge}
          </div>
        </div>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Dismiss summary`}
          onClick={onDismiss}
        >
          <XIcon className="size-3" aria-hidden />
        </Button>
      </div>

      {entry.status === "answered" && answerRows.length > 0 ? (
        <dl className="grid gap-1 text-xs">
          {answerRows.map((row) => (
            <div key={row.id} className="flex flex-wrap items-baseline justify-between gap-2">
              <dt className="text-muted-foreground">{row.label}</dt>
              <dd className="font-medium text-foreground">
                {row.secret ? (
                  <span className="inline-flex items-center gap-1 font-mono text-muted-foreground">
                    <LockIcon className="size-3" aria-hidden />
                    <span aria-hidden>••••••••</span>
                    <span className="sr-only">
                      <T>Hidden</T>
                    </span>
                  </span>
                ) : (
                  <span className="wrap-anywhere">{row.value}</span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}

      {entry.status === "answered" && entry.text ? (
        <p className="text-xs text-muted-foreground wrap-anywhere">{entry.text}</p>
      ) : null}
    </section>
  );
}

function ChoiceFieldControl({
  field,
  inputId,
  value,
  disabled,
  onChange,
  onQuickActivate,
}: {
  readonly field: OpenBotAskUiField;
  readonly inputId: string;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (nextValue: string) => void;
  readonly onQuickActivate?: (optionId: string) => void;
}) {
  const gt = useGT();
  const options = normalizeChoiceOptions(field);
  const multi = field.kind === "choice" && field.multiple === true;
  const quick = field.kind === "quick_replies";
  const selectedSet = new Set(multi ? parseMultiChoiceValue(value) : value ? [value] : []);

  const toggleOption = (optionId: string) => {
    if (disabled) return;
    if (multi) {
      const next = selectedSet.has(optionId)
        ? [...selectedSet].filter((entry) => entry !== optionId)
        : [...selectedSet, optionId];
      onChange(serializeMultiChoiceValue(next));
      return;
    }
    onChange(optionId);
    if (quick) {
      onQuickActivate?.(optionId);
    }
  };

  return (
    <fieldset
      aria-label={field.label}
      className="flex flex-col gap-1.5"
      onKeyDown={(event) => {
        if (event.ctrlKey || event.metaKey || event.altKey || disabled) return;
        const pos = optionIndexForKey(event.key);
        const target = options[pos];
        if (target) {
          event.preventDefault();
          toggleOption(target.id);
        }
      }}
    >
      <legend className="mb-1 text-xs font-medium text-foreground">
        {field.label}
        {field.required ? (
          <span className="ms-0.5 text-destructive" aria-hidden>
            *
          </span>
        ) : null}
        {multi ? (
          <span className="ms-1.5 text-2xs font-normal text-muted-foreground">
            <T>Choose all that apply</T>
          </span>
        ) : null}
      </legend>
      {options.map((option, index) => {
        const checked = selectedSet.has(option.id);
        return (
          <label
            key={option.id}
            className={cn(
              "flex cursor-pointer items-start gap-2 rounded-md border px-2.5 py-1.5 text-xs transition-colors",
              checked
                ? "border-primary bg-primary/8 text-foreground"
                : "border-border bg-background hover:bg-muted/40",
              disabled && "pointer-events-none opacity-60",
            )}
          >
            <input
              type={multi ? "checkbox" : "radio"}
              name={`${inputId}-choice`}
              checked={checked}
              disabled={disabled}
              onChange={() => toggleOption(option.id)}
              className="mt-0.5 accent-primary"
            />
            <Kbd aria-hidden className="mt-0.5 shrink-0">
              {optionLetter(index)}
            </Kbd>
            <span className="min-w-0 flex-1 space-y-0.5">
              <span className="block wrap-anywhere">{option.label}</span>
              {option.meta ? (
                <span className="block text-2xs text-muted-foreground wrap-anywhere">
                  {option.meta}
                </span>
              ) : null}
            </span>
          </label>
        );
      })}
      {options.length > 0 ? (
        <p className="sr-only">
          {gt`Press ${{ first: optionLetter(0) }} to ${{ last: optionLetter(Math.min(25, options.length - 1)) }} to select an option.`}
        </p>
      ) : null}
    </fieldset>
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
} & BotAskUiScopeFilter) {
  const gt = useGT();
  const holdHintId = useId();
  const promptMarkers = useServerPromptMarkers(environmentId);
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
  const [confirmingAction, setConfirmingAction] = useState<{
    readonly requestId: string;
    readonly action: OpenBotAskUiButton;
  } | null>(null);
  const [settledEntries, setSettledEntries] = useState<ReadonlyArray<SettledAskUiEntry>>([]);
  const [dismissedSettledIds, setDismissedSettledIds] = useState<ReadonlyArray<string>>([]);
  const [requestAllowances, setRequestAllowances] = useState<
    Readonly<Record<string, RequestAllowanceEntry>>
  >({});
  const autoApprovedIds = useRef(new Set<string>());

  const scopeFilter: BotAskUiScopeFilter = {
    ...(threadId !== undefined ? { threadId } : {}),
    ...(channelId !== undefined ? { channelId } : {}),
    ...(threadIds !== undefined ? { threadIds } : {}),
    ...(agentIds !== undefined ? { agentIds } : {}),
  };

  const snapshotRequests = AsyncResult.isSuccess(snapshotResult)
    ? snapshotResult.value.pendingRequests
    : [];
  const snapshotSettled = AsyncResult.isSuccess(snapshotResult)
    ? (snapshotResult.value.settledRequests ?? [])
    : [];

  const pending = filterAskUiRequests(snapshotRequests, scopeFilter).filter(
    (request) =>
      !isPromptSuppressed(
        {
          agentId: request.agentId,
          threadId: request.threadId ?? null,
          requestId: request.requestId,
        },
        promptMarkers,
      ),
  );

  const serverSettledFromRecords: ReadonlyArray<SettledAskUiEntry> = snapshotSettled
    .filter((entry) => matchesScope(entry.request, scopeFilter))
    .map((entry) => ({
      request: entry.request,
      status: entry.status,
      ...(entry.actionLabel !== undefined ? { actionLabel: entry.actionLabel } : {}),
      values: entry.values ?? {},
      ...(entry.text !== undefined ? { text: entry.text } : {}),
    }));

  const settledRecordIds = new Set(
    serverSettledFromRecords.map((entry) => entry.request.requestId),
  );
  const serverSettledFromRequests: ReadonlyArray<SettledAskUiEntry> = snapshotRequests
    .filter(
      (request) =>
        request.status !== "pending" &&
        matchesScope(request, scopeFilter) &&
        !settledRecordIds.has(request.requestId),
    )
    .map((request) => ({
      request,
      status: request.status,
      values: {},
    }));

  const serverSettled = [...serverSettledFromRecords, ...serverSettledFromRequests];

  const dismissedSet = new Set(dismissedSettledIds);
  const pendingIdSet = new Set(pending.map((request) => request.requestId));
  const localSettledIds = new Set(settledEntries.map((entry) => entry.request.requestId));
  const visibleSettled = [
    ...settledEntries.filter(
      (entry) =>
        matchesScope(entry.request, scopeFilter) &&
        !pendingIdSet.has(entry.request.requestId) &&
        !dismissedSet.has(entry.request.requestId),
    ),
    ...serverSettled.filter(
      (entry) =>
        !localSettledIds.has(entry.request.requestId) && !dismissedSet.has(entry.request.requestId),
    ),
  ];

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

  if (!AsyncResult.isSuccess(snapshotResult) && visibleSettled.length === 0) return null;
  if (pending.length === 0 && visibleSettled.length === 0) return null;

  const hasDanger = pending.some((request) => request.danger);
  const allPlans =
    pending.length > 0 && pending.every((request) => request.kind === "acknowledge_request");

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
    setConfirmingAction((current) => (current?.requestId === requestId ? null : current));
  };

  const recordSettled = (entry: SettledAskUiEntry) => {
    setSettledEntries((current) => [
      entry,
      ...current.filter((item) => item.request.requestId !== entry.request.requestId).slice(0, 4),
    ]);
  };

  const resolvedFieldValue = (req: OpenBotAskUiRequest, field: OpenBotAskUiField): string => {
    const draft = draftFor(req.requestId);
    if (Object.hasOwn(draft.values, field.id)) {
      return draft.values[field.id] ?? "";
    }
    return initialFieldValue(field);
  };

  const resolvedConfirmSelectValue = (
    req: OpenBotAskUiRequest,
    field: Extract<OpenBotAskUiConfirmField, { readonly select: string }>,
  ): string => {
    const draft = draftFor(req.requestId);
    if (Object.hasOwn(draft.values, field.select)) {
      return draft.values[field.select] ?? "";
    }
    return initialConfirmFieldValue(field);
  };

  const respond = async (
    req: OpenBotAskUiRequest,
    action: OpenBotAskUiButton,
    options?: {
      readonly allowForRequest?: boolean;
      readonly overrideValues?: Readonly<Record<string, string>>;
    },
  ) => {
    const draft = draftFor(req.requestId);
    const defaultValues: Record<string, string> = {};
    for (const confirmField of req.confirmFields ?? []) {
      if ("select" in confirmField) {
        defaultValues[confirmField.select] = initialConfirmFieldValue(confirmField);
      }
    }
    for (const field of req.fields) {
      const initial = initialFieldValue(field);
      if (initial.length > 0) {
        defaultValues[field.id] = initial;
      }
    }
    const mergedDraftValues: Readonly<Record<string, string>> = options?.overrideValues
      ? { ...defaultValues, ...draft.values, ...options.overrideValues }
      : { ...defaultValues, ...draft.values };
    if (!isCancelAction(action)) {
      const missingField = req.fields.find(
        (field) => field.required && (mergedDraftValues[field.id] ?? "").trim().length === 0,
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
    for (const confirmField of req.confirmFields ?? []) {
      if ("select" in confirmField) {
        const value = mergedDraftValues[confirmField.select];
        if (value !== undefined && value.length > 0) {
          values[confirmField.select] = value;
        }
      }
    }
    for (const field of req.fields) {
      const value = mergedDraftValues[field.id];
      if (value !== undefined && value.length > 0) {
        values[field.id] = value;
      }
    }
    const trimmedText = draft.text.trim();

    const promptTarget = {
      agentId: req.agentId,
      threadId: req.threadId ?? null,
      requestId: req.requestId,
    };
    markPromptSubmitted(promptMarkers.setSubmittedPromptRequests, promptTarget);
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
      clearPromptSubmitted(promptMarkers.setSubmittedPromptRequests, promptTarget);
      toastManager.add({
        type: "error",
        title: gt`Could not respond to the confirmation request`,
      });
      return;
    }
    markPromptPresented(promptMarkers.setPresentedPromptResolutions, promptTarget);
    clearPromptSubmitted(promptMarkers.setSubmittedPromptRequests, promptTarget);
    if (options?.allowForRequest) {
      const key = askUiAllowanceKey(environmentId, req);
      if (key) {
        setRequestAllowances((current) => ({
          ...current,
          [key]: { actionId: action.id, expiresAt: Date.now() + REQUEST_ALLOWANCE_TTL_MS },
        }));
      }
    }
    recordSettled({
      request: req,
      status: isCancelAction(action) ? "closed" : "answered",
      actionLabel: action.label,
      values,
      ...(trimmedText.length > 0 ? { text: trimmedText } : {}),
    });
    clearRequestState(req.requestId);
  };

  const skip = async (req: OpenBotAskUiRequest) => {
    const promptTarget = {
      agentId: req.agentId,
      threadId: req.threadId ?? null,
      requestId: req.requestId,
    };
    markPromptSubmitted(promptMarkers.setSubmittedPromptRequests, promptTarget);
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
      clearPromptSubmitted(promptMarkers.setSubmittedPromptRequests, promptTarget);
      toastManager.add({
        type: "error",
        title: gt`Could not dismiss the confirmation request`,
      });
      return;
    }
    markPromptPresented(promptMarkers.setPresentedPromptResolutions, promptTarget);
    clearPromptSubmitted(promptMarkers.setSubmittedPromptRequests, promptTarget);
    recordSettled({
      request: req,
      status: "skipped",
      values: {},
    });
    clearRequestState(req.requestId);
  };

  return (
    <div
      className={
        hasDanger
          ? "mx-auto flex w-full max-w-3xl flex-col gap-2.5 rounded-xl border border-destructive/50 bg-card p-3 text-sm"
          : pending.length > 0
            ? "mx-auto flex w-full max-w-3xl flex-col gap-2.5 rounded-xl border border-primary/40 bg-card p-3 text-sm"
            : "mx-auto flex w-full max-w-3xl flex-col gap-2 rounded-xl border border-border/70 bg-card/70 p-2.5 text-sm"
      }
    >
      {pending.length > 0 ? (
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
      ) : null}

      <div className="flex flex-col gap-2.5">
        {pending.map((req) => {
          const draft = draftFor(req.requestId);
          const busy = submittingId !== null;
          const validationError = validationErrors[req.requestId] ?? null;
          const asksSecret = req.fields.some(isSecretFormField);
          const reqHoldHintId = `${holdHintId}-${req.requestId}`;
          const actions = effectiveActionsForRequest(req, gt`Submit`);
          const isConfirmingThis =
            confirmingAction?.requestId === req.requestId ? confirmingAction.action : null;
          const hasHoldAction =
            !isConfirmingThis && actions.some((action) => needsHoldConfirmation(req, action));
          const isQuickReplyActions =
            req.fields.length === 0 &&
            (req.confirmFields?.length ?? 0) === 0 &&
            actions.length >= 2 &&
            !req.danger &&
            actions.every((action) => !needsHoldConfirmation(req, action));

          return (
            <section
              key={req.requestId}
              aria-label={req.title || req.agentName}
              className={
                req.danger
                  ? "flex flex-col gap-2.5 rounded-lg border border-destructive/40 bg-background p-3"
                  : "flex flex-col gap-2.5 rounded-lg border bg-background p-3"
              }
              onKeyDown={(event) => {
                if (
                  !isQuickReplyActions ||
                  !canRespond ||
                  busy ||
                  event.ctrlKey ||
                  event.metaKey ||
                  event.altKey
                ) {
                  return;
                }
                const target = event.target as HTMLElement | null;
                if (
                  target &&
                  (target.tagName === "INPUT" ||
                    target.tagName === "TEXTAREA" ||
                    target.isContentEditable)
                ) {
                  return;
                }
                const pos = optionIndexForKey(event.key);
                const matchedAction = actions[pos];
                if (matchedAction) {
                  event.preventDefault();
                  void respond(req, matchedAction);
                }
              }}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {asksSecret ? (
                      <KeyRoundIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
                    ) : null}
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

              {req.confirmFields && req.confirmFields.length > 0 ? (
                <dl className="grid gap-2 rounded-md border bg-muted/25 p-2.5 text-xs">
                  {req.confirmFields.map((confirmField, index) => (
                    <div
                      key={
                        "select" in confirmField
                          ? `confirm-select:${confirmField.select}`
                          : `confirm-value:${index}:${confirmField.label}`
                      }
                      className="grid gap-1 sm:grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] sm:items-center sm:gap-3"
                    >
                      <dt className="font-medium text-muted-foreground">{confirmField.label}</dt>
                      <dd className="min-w-0 text-foreground">
                        {"value" in confirmField ? (
                          <span className="whitespace-pre-wrap wrap-anywhere">
                            {confirmField.value}
                          </span>
                        ) : (
                          <Select
                            value={resolvedConfirmSelectValue(req, confirmField)}
                            disabled={!canRespond || busy}
                            onValueChange={(nextValue) => {
                              if (nextValue != null) {
                                updateFieldValue(req.requestId, confirmField.select, nextValue);
                              }
                            }}
                          >
                            <SelectTrigger size="sm" aria-label={confirmField.label}>
                              <SelectValue>
                                {(selected: string) => selected || confirmField.options[0] || ""}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {confirmField.options.map((option) => (
                                <SelectItem key={option} value={option}>
                                  {option}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        )}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}

              {req.preview ? (
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap rounded-md border bg-muted/40 p-2 font-mono text-2xs text-foreground wrap-anywhere">
                  {req.preview}
                </pre>
              ) : null}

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
                <div className="flex flex-col gap-2.5">
                  {req.fields.map((field) => {
                    const value = resolvedFieldValue(req, field);
                    const inputId = `ask-ui-${req.requestId}-${field.id}`;
                    const secret = isSecretFormField(field);

                    if (field.kind === "choice" || field.kind === "quick_replies") {
                      const submitAction = primaryConfirmAction(req) ?? actions[0];
                      return (
                        <ChoiceFieldControl
                          key={field.id}
                          field={field}
                          inputId={inputId}
                          value={value}
                          disabled={!canRespond || busy}
                          onChange={(nextValue) =>
                            updateFieldValue(req.requestId, field.id, nextValue)
                          }
                          {...(field.kind === "quick_replies" && submitAction
                            ? {
                                onQuickActivate: (optionId: string) =>
                                  void respond(req, submitAction, {
                                    overrideValues: { [field.id]: optionId },
                                  }),
                              }
                            : {})}
                        />
                      );
                    }

                    if (field.kind === "segmented") {
                      const options = field.options ?? [];
                      return (
                        <fieldset key={field.id} className="flex flex-col gap-1.5">
                          <legend className="text-xs font-medium text-foreground">
                            {field.label}
                            {field.required ? (
                              <span className="ms-0.5 text-destructive" aria-hidden>
                                *
                              </span>
                            ) : null}
                          </legend>
                          <div className="inline-flex flex-wrap gap-1 rounded-lg border bg-muted/30 p-1">
                            {options.map((option) => {
                              const selected = value === option;
                              return (
                                <Button
                                  key={option}
                                  type="button"
                                  size="xs"
                                  variant={selected ? "default" : "ghost"}
                                  aria-pressed={selected}
                                  disabled={!canRespond || busy}
                                  onClick={() => {
                                    const clear = !field.required && selected;
                                    updateFieldValue(req.requestId, field.id, clear ? "" : option);
                                  }}
                                >
                                  {option}
                                </Button>
                              );
                            })}
                          </div>
                        </fieldset>
                      );
                    }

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
                        ) : field.kind === "textarea" ? (
                          <Textarea
                            id={inputId}
                            size="sm"
                            rows={3}
                            value={value}
                            required={field.required}
                            disabled={!canRespond || busy}
                            placeholder={field.placeholder}
                            onChange={(event) =>
                              updateFieldValue(req.requestId, field.id, event.target.value)
                            }
                          />
                        ) : field.kind === "date" ? (
                          <Input
                            id={inputId}
                            size="sm"
                            type="date"
                            value={value}
                            required={field.required}
                            disabled={!canRespond || busy}
                            onChange={(event) =>
                              updateFieldValue(req.requestId, field.id, event.target.value)
                            }
                          />
                        ) : (
                          <Input
                            id={inputId}
                            size="sm"
                            type={secret ? "password" : "text"}
                            autoComplete={secret ? "off" : undefined}
                            value={value}
                            required={field.required}
                            disabled={!canRespond || busy}
                            placeholder={field.placeholder}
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

              {req.kind === "ask_ui" && req.allowText !== false ? (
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

              {isConfirmingThis ? (
                <fieldset className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2">
                  <legend className="sr-only">
                    <T>Confirm destructive action</T>
                  </legend>
                  <span className="text-xs font-medium text-foreground">
                    <T>
                      Confirm <Var>{isConfirmingThis.label}</Var>?
                    </T>
                  </span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={busy}
                      onClick={() => setConfirmingAction(null)}
                    >
                      <T>Cancel</T>
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      variant={buttonVariantFor(isConfirmingThis, 0)}
                      disabled={!canRespond || busy}
                      onClick={() => void respond(req, isConfirmingThis)}
                    >
                      <T>Confirm</T>
                    </Button>
                  </div>
                </fieldset>
              ) : (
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
                  {actions.map((action, index) => {
                    const variant = buttonVariantFor(action, index);
                    if (needsHoldConfirmation(req, action)) {
                      return (
                        <UiHoldButton
                          key={action.id}
                          variant={variant}
                          describedBy={reqHoldHintId}
                          disabled={!canRespond || busy}
                          holdMs={req.confirmHold ?? DEFAULT_CONFIRM_HOLD_MS}
                          onClickWithoutHold={() =>
                            setConfirmingAction({ requestId: req.requestId, action })
                          }
                          onComplete={() => void respond(req, action)}
                        >
                          {action.label}
                        </UiHoldButton>
                      );
                    }
                    return (
                      <Button
                        key={action.id}
                        type="button"
                        size="xs"
                        variant={variant}
                        disabled={!canRespond || busy}
                        onClick={() => void respond(req, action)}
                      >
                        {isQuickReplyActions ? (
                          <Kbd aria-hidden className="me-1">
                            {optionLetter(index)}
                          </Kbd>
                        ) : null}
                        {action.label}
                      </Button>
                    );
                  })}
                </div>
              )}

              {hasHoldAction ? (
                <p id={reqHoldHintId} className="text-right text-2xs text-muted-foreground">
                  <T>Press and hold to confirm immediately, or click to review.</T>
                </p>
              ) : null}
            </section>
          );
        })}

        {visibleSettled.map((entry) => (
          <SettledAskUiSummary
            key={`settled:${entry.request.requestId}`}
            entry={entry}
            onDismiss={() =>
              setDismissedSettledIds((current) => [...current, entry.request.requestId])
            }
          />
        ))}
      </div>
    </div>
  );
}

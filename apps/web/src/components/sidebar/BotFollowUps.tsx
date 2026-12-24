import { useAtomValue } from "@effect/atom-react";
import { MessageId, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_ASSISTANCE_FREQUENCIES,
  OPENBOT_ASSISTANCE_OFFER_KINDS,
  OPENBOT_FOLLOW_UP_SOURCES,
  OPENBOT_FOLLOW_UP_TOPICS,
  type OpenBotAssistanceFrequency,
  type OpenBotAssistanceIssue,
  type OpenBotAssistanceOffer,
  type OpenBotAssistanceOfferAction,
  type OpenBotAssistanceOfferKind,
  type OpenBotAssistanceSettings,
  type OpenBotFollowUpIssue,
  type OpenBotFollowUpItem,
  type OpenBotFollowUpItemAction,
  type OpenBotFollowUpPreferences,
  type OpenBotFollowUpSettings,
  type OpenBotFollowUpSource,
  type OpenBotFollowUpState,
  type OpenBotFollowUpTopic,
} from "@t3tools/contracts/openbotFollowUps";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  ArrowUpRightIcon,
  BellIcon,
  BotIcon,
  CalendarClockIcon,
  CheckIcon,
  ClockIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  MessageSquareIcon,
  PencilIcon,
  PinIcon,
  PinOffIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SaveIcon,
  SettingsIcon,
  Trash2Icon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useId, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp, formatTimeOfDay } from "../../timestampFormat";
import { useOpenBotMessage } from "../chat/citationProcedure";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { useBotDirectMessages } from "./botDirectMessages";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";

const TOPIC_LABELS: Readonly<Record<OpenBotFollowUpTopic, string>> = {
  commitment: msg("Commitment"),
  waiting: msg("Waiting"),
  goal: msg("Goal"),
  idea: msg("Idea"),
};

const SOURCE_LABELS: Readonly<Record<OpenBotFollowUpSource, string>> = {
  chat: msg("Chat"),
  email: msg("Email"),
  github: msg("GitHub"),
};

const STATE_LABELS: Readonly<Record<OpenBotFollowUpState, string>> = {
  open: msg("Open"),
  done: msg("Done"),
  dismissed: msg("Dismissed"),
};

const FREQUENCY_LABELS: Readonly<Record<OpenBotAssistanceFrequency, string>> = {
  quiet: msg("Quiet"),
  normal: msg("Normal"),
  active: msg("Active"),
};

const OFFER_KIND_LABELS: Readonly<Record<OpenBotAssistanceOfferKind, string>> = {
  conflict: msg("Conflict"),
  unblocked: msg("Unblocked"),
  nextStep: msg("Next step"),
};

const FOLLOW_UP_ISSUE_LABELS: Readonly<Record<OpenBotFollowUpIssue, string>> = {
  provider: msg("No provider available for follow-up review."),
  budget: msg("Follow-up review paused due to budget limit."),
  mail: msg("Mailbox access issue during follow-up scan."),
  github: msg("GitHub access issue during follow-up scan."),
  capacity: msg("Follow-up capacity limit reached."),
};

const ASSISTANCE_ISSUE_LABELS: Readonly<Record<OpenBotAssistanceIssue, string>> = {
  paused: msg("Proactive assistance is paused."),
  access: msg("Missing required access for proactive assistance."),
  provider: msg("No provider configured for proactive assistance."),
  capacity: msg("Proactive assistance capacity limit reached."),
  pricing: msg("Model pricing unavailable for proactive assistance."),
  limit: msg("Daily spending limit reached."),
  usage: msg("Usage quota limit reached."),
  mail: msg("Mailbox access issue for proactive assistance."),
  reserve: msg("Quota reserve threshold reached."),
  model: msg("Selected assistance model is unavailable."),
};

const COMMON_TIMEZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "America/Anchorage",
  "Pacific/Honolulu",
  "America/Toronto",
  "America/Vancouver",
  "America/Mexico_City",
  "America/Sao_Paulo",
  "America/Argentina/Buenos_Aires",
  "Europe/London",
  "Europe/Dublin",
  "Europe/Paris",
  "Europe/Berlin",
  "Europe/Madrid",
  "Europe/Rome",
  "Europe/Amsterdam",
  "Europe/Stockholm",
  "Europe/Warsaw",
  "Europe/Athens",
  "Europe/Istanbul",
  "Africa/Cairo",
  "Africa/Johannesburg",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Bangkok",
  "Asia/Singapore",
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Taipei",
  "Asia/Tokyo",
  "Asia/Seoul",
  "Australia/Sydney",
  "Australia/Melbourne",
  "Pacific/Auckland",
] as const;

const NONE_OPTION = "__none__";
const ALL_FILTER = "__all__";
const CUSTOM_TIMEZONE_OPTION = "__custom__";
const ALL_HOURS = Array.from({ length: 25 }, (_, hour) => hour);
const MAX_FOLLOW_UP_AGENTS = 50;
const UNDO_BANNER_TIMEOUT_MS = 12_000;

type FollowUpViewTab = "today" | "upcoming" | "following" | "history";

interface PendingUndo {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly action: "done" | "dismiss" | "accept" | "snooze";
}

function isFollowUpTopic(value: string): value is OpenBotFollowUpTopic {
  return value === "commitment" || value === "waiting" || value === "goal" || value === "idea";
}

function isFollowUpSource(value: string): value is OpenBotFollowUpSource {
  return value === "chat" || value === "email" || value === "github";
}

function isAssistanceFrequency(value: string): value is OpenBotAssistanceFrequency {
  return value === "quiet" || value === "normal" || value === "active";
}

function isOfferKind(value: string): value is OpenBotAssistanceOfferKind {
  return value === "conflict" || value === "unblocked" || value === "nextStep";
}

function getLocalTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function isValidTimezone(zone: string): boolean {
  const trimmed = zone.trim();
  if (!trimmed || trimmed.length > 80) return false;
  try {
    return (
      new Intl.DateTimeFormat("en", { timeZone: trimmed }).resolvedOptions().timeZone.length > 0
    );
  } catch {
    return false;
  }
}

function buildTimezoneOptions(current: string, local: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  const push = (zone: string) => {
    const trimmed = zone.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    result.push(trimmed);
  };
  push(local);
  if (isValidTimezone(current)) push(current);
  for (const zone of COMMON_TIMEZONES) push(zone);
  return result;
}

function formatCostFromMicros(micros: number): string {
  if (micros > 0 && micros < 10_000) return "<$0.01";
  const dollars = micros / 1_000_000;
  return `$${dollars.toFixed(2)}`;
}

function formatCentsAsDollars(cents: number | null): string | null {
  if (cents === null) return null;
  return `$${(cents / 100).toFixed(2)}`;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function dateToLocalDateTimeInput(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

function isoToDuePickerState(dueAt: string | null): {
  readonly value: string;
  readonly withTime: boolean;
} {
  if (!dueAt) return { value: "", withTime: true };
  if (/^\d{4}-\d{2}-\d{2}$/.test(dueAt)) {
    return { value: dueAt, withTime: false };
  }
  const parsed = new Date(dueAt);
  if (Number.isNaN(parsed.getTime())) {
    return { value: "", withTime: true };
  }
  return { value: dateToLocalDateTimeInput(parsed), withTime: true };
}

function isValidDateOnly(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return (
    !Number.isNaN(date.getTime()) &&
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  );
}

function localDateTimeToIso(value: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const date = new Date(year, month - 1, day, hour, minute, 0, 0);
  if (
    Number.isNaN(date.getTime()) ||
    date.getFullYear() !== year ||
    date.getMonth() !== month - 1 ||
    date.getDate() !== day ||
    date.getHours() !== hour ||
    date.getMinutes() !== minute
  ) {
    return null;
  }
  return date.toISOString();
}

function duePickerToIso(
  value: string,
  withTime: boolean,
): { readonly valid: boolean; readonly iso: string | null } {
  const trimmed = value.trim();
  if (!trimmed) return { valid: true, iso: null };
  if (!withTime) {
    const day = trimmed.slice(0, 10);
    return isValidDateOnly(day) ? { valid: true, iso: day } : { valid: false, iso: null };
  }
  const iso = localDateTimeToIso(trimmed);
  return iso ? { valid: true, iso } : { valid: false, iso: null };
}

function formatDueValue(dueAt: string, timestampFormat: TimestampFormat): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(dueAt)) {
    const parsed = new Date(`${dueAt}T00:00:00.000Z`);
    if (!Number.isNaN(parsed.getTime())) {
      return new Intl.DateTimeFormat(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
        timeZone: "UTC",
      }).format(parsed);
    }
  }
  return formatDateTimeTimestamp(dueAt, timestampFormat);
}

function itemScheduleMs(item: OpenBotFollowUpItem): number {
  const raw = item.snoozedUntil ?? item.dueAt;
  if (!raw) return Number.POSITIVE_INFINITY;
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return Date.parse(`${raw}T00:00:00.000Z`);
  }
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

function isItemOverdue(item: OpenBotFollowUpItem, nowMs: number): boolean {
  if (item.state !== "open" || !item.dueAt) return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(item.dueAt)) {
    const nowDate = new Date(nowMs);
    const todayKey = `${nowDate.getFullYear()}-${pad2(nowDate.getMonth() + 1)}-${pad2(nowDate.getDate())}`;
    return item.dueAt < todayKey;
  }
  const parsed = Date.parse(item.dueAt);
  return Number.isFinite(parsed) && parsed < nowMs;
}

function buildSnoozeIso(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3_600_000).toISOString();
}

function buildScheduledSnoozeIso(daysFromNow: number, startHour: number): string {
  const next = new Date();
  next.setDate(next.getDate() + daysFromNow);
  next.setHours(startHour, 0, 0, 0);
  return next.toISOString();
}

function toggleChoice(choices: readonly string[], choice: string): string[] {
  return choices.includes(choice)
    ? choices.filter((value) => value !== choice)
    : [...choices, choice];
}

function resolveMailAgent(
  settings: OpenBotFollowUpSettings,
  agents: readonly { readonly id: string; readonly name: string }[],
) {
  const allowed = agents.filter(
    (agent) => settings.agentIds === null || settings.agentIds.includes(agent.id),
  );
  return (
    allowed.find((agent) => agent.id === settings.mailAgentId) ??
    allowed.find((agent) => agent.id === settings.agentIds?.[0]) ??
    allowed[0] ??
    null
  );
}

function removeUnusedSources(
  settings: OpenBotFollowUpSettings,
  agents: readonly { readonly id: string; readonly name: string }[],
): OpenBotFollowUpSettings {
  const mailAgent = settings.mailboxId ? resolveMailAgent(settings, agents) : null;
  return {
    ...settings,
    mailAgentId: mailAgent ? mailAgent.id : null,
    mailboxId: mailAgent ? settings.mailboxId : null,
  };
}

function removesScope(before: OpenBotFollowUpSettings, after: OpenBotFollowUpSettings): boolean {
  return (
    (after.agentIds !== null &&
      (before.agentIds === null || before.agentIds.some((id) => !after.agentIds?.includes(id)))) ||
    (before.github && !after.github) ||
    (!!before.mailboxId &&
      (before.mailboxId !== after.mailboxId || before.mailAgentId !== after.mailAgentId))
  );
}

function copyTextToClipboard(text: string): Promise<boolean> {
  if (!navigator.clipboard) return Promise.resolve(false);
  return navigator.clipboard.writeText(text).then(
    () => true,
    () => false,
  );
}

function DueDatePicker({
  value,
  withTime,
  disabled,
  ariaLabel,
  onChangeValue,
  onChangeWithTime,
}: {
  readonly value: string;
  readonly withTime: boolean;
  readonly disabled: boolean;
  readonly ariaLabel: string;
  readonly onChangeValue: (value: string) => void;
  readonly onChangeWithTime: (withTime: boolean) => void;
}) {
  const gt = useGT();
  const checkboxId = useId();
  const displayValue = withTime ? value : value.slice(0, 10);
  const parsed = duePickerToIso(displayValue, withTime);

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <div className="min-w-44 flex-1">
          <Input
            size="sm"
            type={withTime ? "datetime-local" : "date"}
            disabled={disabled}
            aria-label={ariaLabel}
            value={displayValue}
            onChange={(event) => onChangeValue(event.target.value)}
          />
        </div>
        {displayValue ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => onChangeValue("")}
          >
            <XIcon className="size-3" aria-hidden />
            <T>Clear</T>
          </Button>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <label htmlFor={checkboxId} className="inline-flex items-center gap-1.5 text-2xs">
          <Checkbox
            id={checkboxId}
            checked={withTime}
            disabled={disabled}
            onCheckedChange={(checked) => {
              const nextWithTime = Boolean(checked);
              onChangeWithTime(nextWithTime);
              if (nextWithTime && value.length === 10) {
                onChangeValue(`${value}T09:00`);
              } else if (!nextWithTime && value.length > 10) {
                onChangeValue(value.slice(0, 10));
              }
            }}
          />
          <span className="text-muted-foreground">
            <T>Include time</T>
          </span>
        </label>
        {!parsed.valid ? (
          <span role="alert" className="text-2xs text-destructive">
            {gt`Enter a valid date and time.`}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function TimezoneField({
  value,
  localTimezone,
  disabled,
  ariaLabel,
  onChange,
}: {
  readonly value: string;
  readonly localTimezone: string;
  readonly disabled: boolean;
  readonly ariaLabel: string;
  readonly onChange: (timezone: string) => void;
}) {
  const gt = useGT();
  const [customMode, setCustomMode] = useState(false);
  const options = buildTimezoneOptions(value, localTimezone);
  const isCustom = customMode || (value.trim().length > 0 && !options.includes(value.trim()));
  const valid = isValidTimezone(value);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center gap-1.5">
        <div className="min-w-0 flex-1">
          <Select
            value={isCustom ? CUSTOM_TIMEZONE_OPTION : value}
            disabled={disabled}
            onValueChange={(next) => {
              if (typeof next !== "string") return;
              if (next === CUSTOM_TIMEZONE_OPTION) {
                setCustomMode(true);
                return;
              }
              setCustomMode(false);
              onChange(next);
            }}
          >
            <SelectTrigger size="xs" aria-label={ariaLabel}>
              <SelectValue>
                {(selected: string) => {
                  if (selected === CUSTOM_TIMEZONE_OPTION) return gt`Custom timezone…`;
                  if (selected === localTimezone) {
                    return gt`${{ zone: selected }} (Local)`;
                  }
                  return selected;
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectPopup>
              {options.map((zone) => (
                <SelectItem key={zone} value={zone}>
                  {zone === localTimezone ? gt`${{ zone }} (Local)` : zone}
                </SelectItem>
              ))}
              <SelectItem value={CUSTOM_TIMEZONE_OPTION}>{gt`Custom timezone…`}</SelectItem>
            </SelectPopup>
          </Select>
        </div>
        {value !== localTimezone ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            disabled={disabled}
            onClick={() => {
              setCustomMode(false);
              onChange(localTimezone);
            }}
          >
            <T>Use local</T>
          </Button>
        ) : null}
      </div>
      {isCustom ? (
        <div className="space-y-1">
          <Input
            size="sm"
            disabled={disabled}
            value={value}
            maxLength={80}
            aria-label={gt`Custom IANA timezone`}
            placeholder={gt`e.g. America/New_York`}
            onChange={(event) => onChange(event.target.value)}
          />
          {!valid ? (
            <p role="alert" className="text-2xs text-destructive">
              <T>Enter a valid IANA timezone name (for example, UTC or America/New_York).</T>
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function HourRangeFields({
  startHour,
  endHour,
  timestampFormat,
  disabled,
  onChangeStartHour,
  onChangeEndHour,
}: {
  readonly startHour: number;
  readonly endHour: number;
  readonly timestampFormat: TimestampFormat;
  readonly disabled: boolean;
  readonly onChangeStartHour: (hour: number) => void;
  readonly onChangeEndHour: (hour: number) => void;
}) {
  const gt = useGT();
  const startOptions = ALL_HOURS.filter((hour) => hour < endHour && hour <= 23);
  const endOptions = ALL_HOURS.filter((hour) => hour > startHour && hour >= 1);

  const formatHour = (hour: number) => {
    if (hour === 24) {
      return timestampFormat === "24-hour" ? "24:00" : gt`12:00 AM (end of day)`;
    }
    return formatTimeOfDay(`${pad2(hour)}:00`, timestampFormat);
  };

  return (
    <>
      <div className="space-y-1">
        <div className="text-2xs font-medium text-muted-foreground">
          <T>Active window start</T>
        </div>
        <Select
          value={String(startHour)}
          disabled={disabled}
          onValueChange={(value) => {
            if (typeof value !== "string") return;
            const parsed = Number.parseInt(value, 10);
            if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 23 && parsed < endHour) {
              onChangeStartHour(parsed);
            }
          }}
        >
          <SelectTrigger size="xs" aria-label={gt`Active window start hour`}>
            <SelectValue>
              {(value: string) => {
                const parsed = Number.parseInt(value, 10);
                return Number.isFinite(parsed) ? formatHour(parsed) : value;
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {startOptions.map((hour) => (
              <SelectItem key={hour} value={String(hour)}>
                {formatHour(hour)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
      <div className="space-y-1">
        <div className="text-2xs font-medium text-muted-foreground">
          <T>Active window end</T>
        </div>
        <Select
          value={String(endHour)}
          disabled={disabled}
          onValueChange={(value) => {
            if (typeof value !== "string") return;
            const parsed = Number.parseInt(value, 10);
            if (Number.isFinite(parsed) && parsed >= 1 && parsed <= 24 && parsed > startHour) {
              onChangeEndHour(parsed);
            }
          }}
        >
          <SelectTrigger size="xs" aria-label={gt`Active window end hour`}>
            <SelectValue>
              {(value: string) => {
                const parsed = Number.parseInt(value, 10);
                return Number.isFinite(parsed) ? formatHour(parsed) : value;
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectPopup>
            {endOptions.map((hour) => (
              <SelectItem key={hour} value={String(hour)}>
                {formatHour(hour)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      </div>
    </>
  );
}

function FollowUpItemCard({
  item,
  agentName,
  startHour,
  nowMs,
  canManage,
  canOpenChat,
  busy,
  onItemAction,
  onSnooze,
  onEdit,
  onUndo,
  onDelete,
  onOpenChat,
}: {
  readonly item: OpenBotFollowUpItem;
  readonly agentName: string;
  readonly startHour: number;
  readonly nowMs: number;
  readonly canManage: boolean;
  readonly canOpenChat: boolean;
  readonly busy: boolean;
  readonly onItemAction: (id: string, action: OpenBotFollowUpItemAction) => Promise<void>;
  readonly onSnooze: (id: string, until: string) => Promise<void>;
  readonly onEdit: (
    id: string,
    title: string,
    dueAt: string | null,
    updatedAt: string,
  ) => Promise<boolean>;
  readonly onUndo: (id: string, updatedAt: string) => Promise<void>;
  readonly onDelete: (item: OpenBotFollowUpItem) => Promise<void>;
  readonly onOpenChat: (agentId: string, messageId: string | null) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(item.title);
  const [editDueValue, setEditDueValue] = useState(() => isoToDuePickerState(item.dueAt).value);
  const [editDueWithTime, setEditDueWithTime] = useState(
    () => isoToDuePickerState(item.dueAt).withTime,
  );
  const [snoozing, setSnoozing] = useState(false);
  const [customSnooze, setCustomSnooze] = useState("");
  const [editedDraft, setEditedDraft] = useState<string | null>(null);
  const [copiedDraft, setCopiedDraft] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reset transient copied indicator after feedback delay.
  useEffect(() => {
    if (!copiedDraft) return;
    const timer = window.setTimeout(() => setCopiedDraft(false), 2_000);
    return () => window.clearTimeout(timer);
  }, [copiedDraft]);

  const draftText = editedDraft ?? item.draft ?? "";
  const draftModified = editedDraft !== null && editedDraft !== (item.draft ?? "");
  const editDueParsed = duePickerToIso(editDueValue, editDueWithTime);
  const customSnoozeIso = customSnooze ? localDateTimeToIso(customSnooze) : null;
  const overdue = isItemOverdue(item, nowMs);
  const showOpenChat = canOpenChat && (item.source === "chat" || item.messageId !== null);

  const handleSaveEdit = async () => {
    const trimmed = editTitle.trim();
    if (!trimmed || !editDueParsed.valid) return;
    const ok = await onEdit(item.id, trimmed, editDueParsed.iso, item.updatedAt);
    if (ok) setEditing(false);
  };

  const handleCopyDraft = async () => {
    if (!draftText.trim()) return;
    const copied = await copyTextToClipboard(draftText);
    if (copied) {
      setCopiedDraft(true);
      toastManager.add({ type: "success", title: gt`Draft copied to clipboard` });
    } else {
      toastManager.add({ type: "error", title: gt`Could not copy draft` });
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-border/70 p-3 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            {item.pinned ? (
              <Badge size="sm" variant="default">
                <PinIcon className="size-3" aria-hidden />
                <T>Pinned</T>
              </Badge>
            ) : null}
            <Badge size="sm" variant="secondary">
              {messages(TOPIC_LABELS[item.topic])}
            </Badge>
            <Badge size="sm" variant="outline">
              {messages(SOURCE_LABELS[item.source])}
            </Badge>
            <Badge
              size="sm"
              variant={
                item.state === "done" ? "success" : item.state === "dismissed" ? "outline" : "info"
              }
            >
              {messages(STATE_LABELS[item.state])}
            </Badge>
            {overdue ? (
              <Badge size="sm" variant="warning">
                <T>Overdue</T>
              </Badge>
            ) : null}
            <span className="text-muted-foreground">{agentName}</span>
            {showOpenChat ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => onOpenChat(item.agentId, item.messageId)}
              >
                <MessageSquareIcon className="size-3" aria-hidden />
                <T>Open chat</T>
                <ArrowUpRightIcon className="size-3" aria-hidden />
              </Button>
            ) : null}
          </div>
          {editing ? (
            <div className="space-y-2 pt-1">
              <Input
                size="sm"
                value={editTitle}
                maxLength={140}
                aria-label={gt`Follow-up title`}
                onChange={(event) => setEditTitle(event.target.value)}
              />
              <DueDatePicker
                value={editDueValue}
                withTime={editDueWithTime}
                disabled={busy}
                ariaLabel={gt`Due date`}
                onChangeValue={setEditDueValue}
                onChangeWithTime={setEditDueWithTime}
              />
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  disabled={busy || !editTitle.trim() || !editDueParsed.valid}
                  onClick={() => void handleSaveEdit()}
                >
                  <SaveIcon className="size-3" aria-hidden />
                  <T>Save</T>
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setEditing(false)}>
                  <T>Cancel</T>
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-sm font-medium text-foreground">{item.title}</p>
          )}
        </div>
        {canManage && !editing ? (
          <div className="flex flex-wrap items-center gap-1">
            {item.state === "open" ? (
              <>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void onItemAction(item.id, "done")}
                >
                  <CheckIcon className="size-3" aria-hidden />
                  <T>Done</T>
                </Button>
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => void onItemAction(item.id, "dismiss")}
                >
                  <XIcon className="size-3" aria-hidden />
                  <T>Dismiss</T>
                </Button>
              </>
            ) : (
              <Button
                size="xs"
                variant="outline"
                disabled={busy}
                onClick={() => void onItemAction(item.id, "reopen")}
              >
                <RotateCcwIcon className="size-3" aria-hidden />
                <T>Reopen</T>
              </Button>
            )}
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              aria-label={item.pinned ? gt`Unpin follow-up` : gt`Pin follow-up`}
              onClick={() => void onItemAction(item.id, item.pinned ? "unpin" : "pin")}
            >
              {item.pinned ? <PinOffIcon className="size-3" /> : <PinIcon className="size-3" />}
            </Button>
            {item.snoozedUntil ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={busy}
                onClick={() => void onItemAction(item.id, "unsnooze")}
              >
                <T>Unsnooze</T>
              </Button>
            ) : item.state === "open" ? (
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={busy}
                aria-label={gt`Snooze follow-up`}
                onClick={() => setSnoozing((prev) => !prev)}
              >
                <ClockIcon className="size-3" />
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              aria-label={gt`Edit follow-up`}
              onClick={() => {
                const picker = isoToDuePickerState(item.dueAt);
                setEditTitle(item.title);
                setEditDueValue(picker.value);
                setEditDueWithTime(picker.withTime);
                setEditing(true);
              }}
            >
              <PencilIcon className="size-3" />
            </Button>
            {item.previous ? (
              <Button
                size="icon-xs"
                variant="ghost"
                disabled={busy}
                aria-label={gt`Undo last update`}
                onClick={() => void onUndo(item.id, item.updatedAt)}
              >
                <Undo2Icon className="size-3" />
              </Button>
            ) : null}
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={busy}
              aria-label={gt`Delete follow-up`}
              onClick={() => void onDelete(item)}
            >
              <Trash2Icon className="size-3" />
            </Button>
          </div>
        ) : null}
      </div>

      {item.reason ? <p className="text-muted-foreground">{item.reason}</p> : null}
      {item.previous ? (
        <div className="space-y-1 rounded border border-border/50 bg-muted/20 p-2 text-2xs text-muted-foreground">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <T>
                Earlier context ·{" "}
                <Var>{formatDateTimeTimestamp(item.previous.sourceAt, timestampFormat)}</Var>
              </T>
            </span>
            {canOpenChat ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => onOpenChat(item.agentId, item.previous?.messageId ?? null)}
              >
                <T>Earlier message</T>
                <ArrowUpRightIcon className="size-3" aria-hidden />
              </Button>
            ) : null}
          </div>
          <p>{item.previous.evidence}</p>
        </div>
      ) : null}
      {item.evidence ? (
        <p className="rounded bg-muted/40 px-2 py-1 text-2xs text-muted-foreground">
          {item.evidence}
        </p>
      ) : null}
      {item.draft !== null ? (
        <div className="space-y-1.5 rounded border border-border/60 bg-muted/20 p-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              <T>Suggested draft</T>
            </span>
            <div className="flex flex-wrap items-center gap-1">
              {draftModified ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => setEditedDraft(null)}
                >
                  <RotateCcwIcon className="size-3" aria-hidden />
                  <T>Reset</T>
                </Button>
              ) : null}
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={!draftText.trim()}
                onClick={() => void handleCopyDraft()}
              >
                {copiedDraft ? (
                  <CheckIcon className="size-3" aria-hidden />
                ) : (
                  <CopyIcon className="size-3" aria-hidden />
                )}
                {copiedDraft ? <T>Copied</T> : <T>Copy</T>}
              </Button>
              {canManage && item.state === "open" ? (
                <Button
                  size="xs"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void onItemAction(item.id, "accept")}
                >
                  <CheckIcon className="size-3" aria-hidden />
                  <T>Accept draft</T>
                </Button>
              ) : null}
            </div>
          </div>
          <Textarea
            rows={2}
            maxLength={1200}
            aria-label={gt`Suggested draft`}
            value={draftText}
            onChange={(event) => setEditedDraft(event.target.value)}
          />
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 text-2xs text-muted-foreground">
        {item.dueAt ? (
          <span>
            <T>
              Due: <Var>{formatDueValue(item.dueAt, timestampFormat)}</Var>
            </T>
          </span>
        ) : null}
        {item.snoozedUntil ? (
          <Badge size="sm" variant="warning">
            <ClockIcon className="size-3" aria-hidden />
            <T>
              Snoozed until <Var>{formatDateTimeTimestamp(item.snoozedUntil, timestampFormat)}</Var>
            </T>
          </Badge>
        ) : null}
        <span>
          <T>
            Updated <Var>{formatDateTimeTimestamp(item.updatedAt, timestampFormat)}</Var>
          </T>
        </span>
      </div>

      {snoozing && canManage ? (
        <div className="flex flex-wrap items-center gap-1.5 rounded-md border border-border/60 bg-muted/20 p-2">
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setSnoozing(false);
              void onSnooze(item.id, buildSnoozeIso(1));
            }}
          >
            <T>1 hour</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setSnoozing(false);
              void onSnooze(item.id, buildScheduledSnoozeIso(1, startHour));
            }}
          >
            <T>Tomorrow</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setSnoozing(false);
              void onSnooze(item.id, buildScheduledSnoozeIso(7, startHour));
            }}
          >
            <T>Next week</T>
          </Button>
          <div className="min-w-44 flex-1">
            <Input
              size="sm"
              type="datetime-local"
              aria-label={gt`Custom snooze date and time`}
              value={customSnooze}
              onChange={(event) => setCustomSnooze(event.target.value)}
            />
          </div>
          <Button
            size="xs"
            disabled={busy || customSnoozeIso === null}
            onClick={() => {
              if (!customSnoozeIso) return;
              setSnoozing(false);
              setCustomSnooze("");
              void onSnooze(item.id, customSnoozeIso);
            }}
          >
            <T>Set</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function AssistanceOfferCard({
  offer,
  agentId,
  canManage,
  canOpenChat,
  busy,
  onAction,
  onOpenChat,
}: {
  readonly offer: OpenBotAssistanceOffer;
  readonly agentId: string | null;
  readonly canManage: boolean;
  readonly canOpenChat: boolean;
  readonly busy: boolean;
  readonly onAction: (
    id: string,
    version: number,
    action: OpenBotAssistanceOfferAction,
  ) => Promise<void>;
  readonly onOpenChat: (agentId: string, messageId: string | null) => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [editedDraft, setEditedDraft] = useState<string | null>(null);
  const [copiedDraft, setCopiedDraft] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Reset transient copied indicator after feedback delay.
  useEffect(() => {
    if (!copiedDraft) return;
    const timer = window.setTimeout(() => setCopiedDraft(false), 2_000);
    return () => window.clearTimeout(timer);
  }, [copiedDraft]);

  const draftText = editedDraft ?? offer.draft;

  const handleCopyDraft = async () => {
    if (!draftText.trim()) return;
    const copied = await copyTextToClipboard(draftText);
    if (copied) {
      setCopiedDraft(true);
      toastManager.add({ type: "success", title: gt`Draft copied to clipboard` });
    } else {
      toastManager.add({ type: "error", title: gt`Could not copy draft` });
    }
  };

  return (
    <div className="space-y-2 rounded-lg border border-border/70 p-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge size="sm" variant="info">
            {messages(OFFER_KIND_LABELS[offer.kind])}
          </Badge>
          {offer.laterUntil ? (
            <Badge size="sm" variant="warning">
              <T>
                Deferred until{" "}
                <Var>{formatDateTimeTimestamp(offer.laterUntil, timestampFormat)}</Var>
              </T>
            </Badge>
          ) : null}
        </div>
        <span className="text-2xs text-muted-foreground">
          <T>
            Expires <Var>{formatDateTimeTimestamp(offer.expiresAt, timestampFormat)}</Var>
          </T>
        </span>
      </div>
      <p className="font-medium text-foreground">{offer.message}</p>
      {offer.draft ? (
        <div className="space-y-1.5 rounded border border-border/60 bg-muted/20 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              <T>Suggested draft</T>
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!draftText.trim()}
              onClick={() => void handleCopyDraft()}
            >
              {copiedDraft ? (
                <CheckIcon className="size-3" aria-hidden />
              ) : (
                <CopyIcon className="size-3" aria-hidden />
              )}
              {copiedDraft ? <T>Copied</T> : <T>Copy</T>}
            </Button>
          </div>
          <Textarea
            rows={2}
            maxLength={1200}
            aria-label={gt`Suggested offer draft`}
            value={draftText}
            onChange={(event) => setEditedDraft(event.target.value)}
          />
        </div>
      ) : null}
      {offer.sources.length > 0 ? (
        <div className="space-y-1">
          {offer.sources.map((src) => (
            <div
              key={`${src.at}:${src.messageId ?? src.evidence}`}
              className="flex flex-wrap items-center justify-between gap-2 rounded bg-muted/40 px-2 py-1 text-2xs text-muted-foreground"
            >
              <span className="min-w-0 flex-1">{src.evidence}</span>
              {src.messageId && agentId && canOpenChat ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  onClick={() => onOpenChat(agentId, src.messageId)}
                >
                  <T>Open chat</T>
                  <ArrowUpRightIcon className="size-3" aria-hidden />
                </Button>
              ) : (
                <span>{formatDateTimeTimestamp(src.at, timestampFormat)}</span>
              )}
            </div>
          ))}
        </div>
      ) : null}
      {canManage ? (
        <div className="flex flex-wrap items-center gap-1.5 pt-1">
          <Button
            size="xs"
            disabled={busy}
            onClick={() => void onAction(offer.id, offer.version, "accept")}
          >
            <CheckIcon className="size-3" aria-hidden />
            <T>Accept</T>
          </Button>
          {offer.laterUntil ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void onAction(offer.id, offer.version, "resume")}
            >
              <T>Resume</T>
            </Button>
          ) : (
            <Button
              size="xs"
              variant="outline"
              disabled={busy}
              onClick={() => void onAction(offer.id, offer.version, "later")}
            >
              <ClockIcon className="size-3" aria-hidden />
              <T>Later</T>
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => void onAction(offer.id, offer.version, "dismiss")}
          >
            <T>Dismiss</T>
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => void onAction(offer.id, offer.version, "stop")}
          >
            <T>Stop this kind</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function BotFollowUpsPanel({
  environmentId,
  label = null,
  onCloseModal,
}: {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
  readonly onCloseModal?: () => void;
}) {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const botDms = useBotDirectMessages();
  const jumpDmMessage = useOpenBotMessage();
  const scopePrefix = useId();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotFollowUps({ environmentId, input: {} }),
  );
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotFollowUpsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotFollowUpsAction);

  const [nowMs] = useState(() => Date.now());
  const [localTimezone] = useState(getLocalTimezone);
  const [tab, setTab] = useState<"items" | "watches" | "assistance" | "settings">("items");
  const [viewTab, setViewTab] = useState<FollowUpViewTab>("today");
  const [topicFilter, setTopicFilter] = useState<OpenBotFollowUpTopic | typeof ALL_FILTER>(
    ALL_FILTER,
  );
  const [busy, setBusy] = useState(false);
  const [pendingUndo, setPendingUndo] = useState<PendingUndo | null>(null);

  // Create item form
  const [creating, setCreating] = useState(false);
  const [newAgentId, setNewAgentId] = useState("");
  const [newTopic, setNewTopic] = useState<OpenBotFollowUpTopic>("commitment");
  const [newSource, setNewSource] = useState<OpenBotFollowUpSource>("chat");
  const [newTitle, setNewTitle] = useState("");
  const [newReason, setNewReason] = useState("");
  const [newEvidence, setNewEvidence] = useState("");
  const [newDraft, setNewDraft] = useState("");
  const [newDueValue, setNewDueValue] = useState("");
  const [newDueWithTime, setNewDueWithTime] = useState(true);
  const [newPinned, setNewPinned] = useState(false);

  // Watch PR form
  const [watchRepo, setWatchRepo] = useState("");
  const [watchNumber, setWatchNumber] = useState("");
  const [watchAgentId, setWatchAgentId] = useState("");

  // Create manual assistance offer form
  const [creatingOffer, setCreatingOffer] = useState(false);
  const [offerKind, setOfferKind] = useState<OpenBotAssistanceOfferKind>("nextStep");
  const [offerMessage, setOfferMessage] = useState("");
  const [offerDraft, setOfferDraft] = useState("");

  // Settings drafts (null = inherit committed snapshot)
  const [settingsDraft, setSettingsDraft] = useState<OpenBotFollowUpSettings | null>(null);
  const [agentScopeSearch, setAgentScopeSearch] = useState("");
  const [reviewRecent, setReviewRecent] = useState(false);
  const [prefsDraft, setPrefsDraft] = useState<OpenBotFollowUpPreferences | null>(null);
  const [assistDraft, setAssistDraft] = useState<OpenBotAssistanceSettings | null>(null);
  const [assistInputDrafts, setAssistInputDrafts] = useState<{
    readonly dailyLimitCents?: string;
    readonly reservePercent?: string;
  }>({});
  const [accountLimitDraft, setAccountLimitDraft] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-dismiss transient undo banner after timeout.
  useEffect(() => {
    if (!pendingUndo) return;
    const timer = window.setTimeout(() => setPendingUndo(null), UNDO_BANNER_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [pendingUndo]);

  const clampInt = (raw: string, fallback: number, min: number, max: number): number => {
    const parsed = Number.parseInt(raw.trim(), 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  };

  const clampNullableInt = (
    raw: string,
    fallback: number | null,
    min: number,
    max: number,
  ): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
  };

  if (AsyncResult.isFailure(snapshotResult)) {
    return <WorkspaceQueryFailure cause={snapshotResult.cause} />;
  }

  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading follow-ups &amp; proactivity…</T>
      </p>
    );
  }

  const snapshot = snapshotResult.value;
  const liveBots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const liveBotById = new Map(liveBots.map((bot) => [bot.id, bot]));
  const agentNameById = new Map(snapshot.agents.map((agent) => [agent.id, agent.name]));
  const effectiveNewAgentId = newAgentId || snapshot.agents[0]?.id || "";
  const effectiveSettings = settingsDraft ?? snapshot.settings;
  const effectiveAssist = assistDraft ?? snapshot.assistance.settings;
  const defaultPrefs: OpenBotFollowUpPreferences = snapshot.preferences ?? {
    revision: 0,
    enabled: snapshot.settings.enabled,
    topics: [...snapshot.settings.topics],
    timezone: snapshot.settings.timezone || localTimezone,
    startHour: snapshot.settings.startHour,
    endHour: snapshot.settings.endHour,
    alerts: snapshot.settings.alerts,
  };
  const effectivePrefs = prefsDraft ?? defaultPrefs;

  const itemById = new Map(snapshot.items.map((item) => [item.id, item]));
  const todayItems = snapshot.today.flatMap((id) => {
    const item = itemById.get(id);
    return item ? [item] : [];
  });
  const openItems = snapshot.items
    .filter((item) => item.state === "open")
    .toSorted(
      (a, b) =>
        Number(Boolean(a.snoozedUntil)) - Number(Boolean(b.snoozedUntil)) ||
        Number(b.pinned) - Number(a.pinned) ||
        itemScheduleMs(a) - itemScheduleMs(b) ||
        b.updatedAt.localeCompare(a.updatedAt),
    );
  const upcomingItems = openItems
    .filter((item) => {
      if (item.snoozedUntil) {
        const snoozeMs = Date.parse(item.snoozedUntil);
        if (Number.isFinite(snoozeMs) && snoozeMs > nowMs) return true;
      }
      if (item.dueAt && !isItemOverdue(item, nowMs)) {
        return true;
      }
      return false;
    })
    .toSorted((a, b) => itemScheduleMs(a) - itemScheduleMs(b));
  const historyItems = snapshot.items
    .filter((item) => item.state !== "open")
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));

  const viewItemsByTab: Readonly<Record<FollowUpViewTab, readonly OpenBotFollowUpItem[]>> = {
    today: todayItems,
    upcoming: upcomingItems,
    following: openItems,
    history: historyItems,
  };
  const activeViewItems = viewItemsByTab[viewTab].filter((item) =>
    topicFilter === ALL_FILTER ? true : item.topic === topicFilter,
  );
  const openCount = openItems.length;
  const offersCount = snapshot.assistance.offers.length;

  const selectedScopeIds = effectiveSettings.agentIds ?? [];
  const filteredScopeAgents = snapshot.agents.filter((agent) =>
    agent.name.toLocaleLowerCase().includes(agentScopeSearch.trim().toLocaleLowerCase()),
  );
  const allowedMailAgents = snapshot.agents.filter(
    (agent) => effectiveSettings.agentIds === null || effectiveSettings.agentIds.includes(agent.id),
  );
  const effectiveMailAgent = resolveMailAgent(effectiveSettings, snapshot.agents);

  const settingsScopeEmpty =
    effectiveSettings.enabled &&
    effectiveSettings.agentIds !== null &&
    effectiveSettings.agentIds.length === 0;
  const settingsTopicsEmpty = effectiveSettings.enabled && effectiveSettings.topics.length === 0;
  const settingsTimezoneInvalid = !isValidTimezone(effectiveSettings.timezone);
  const settingsHoursInvalid = effectiveSettings.startHour >= effectiveSettings.endHour;
  const settingsCanSave =
    !busy &&
    (settingsDraft !== null || reviewRecent) &&
    !settingsScopeEmpty &&
    !settingsTopicsEmpty &&
    !settingsTimezoneInvalid &&
    !settingsHoursInvalid;

  const prefsTopicsEmpty = effectivePrefs.topics.length === 0;
  const prefsTimezoneInvalid = !isValidTimezone(effectivePrefs.timezone);
  const prefsHoursInvalid = effectivePrefs.startHour >= effectivePrefs.endHour;
  const prefsCanSave =
    !busy &&
    prefsDraft !== null &&
    !prefsTopicsEmpty &&
    !prefsTimezoneInvalid &&
    !prefsHoursInvalid;

  const newDueParsed = duePickerToIso(newDueValue, newDueWithTime);

  const selectedAssistChoice =
    snapshot.assistance.choices.find((choice) => choice.selection === effectiveAssist.selection) ??
    null;
  const effectiveAssistLimitCents =
    assistInputDrafts.dailyLimitCents !== undefined
      ? clampNullableInt(
          assistInputDrafts.dailyLimitCents,
          effectiveAssist.dailyLimitCents,
          1,
          1_000_000,
        )
      : effectiveAssist.dailyLimitCents;
  const unpricedBudgetConflict =
    selectedAssistChoice !== null &&
    !selectedAssistChoice.priced &&
    effectiveAssistLimitCents !== null;
  const hasAssistanceOfferPrefs =
    snapshot.assistance.stopped.length +
      snapshot.assistance.quiet.length +
      snapshot.assistance.ratings.length >
    0;

  const handleOpenChat = (agentId: string, messageId: string | null) => {
    const bot = liveBotById.get(agentId);
    if (!bot) {
      toastManager.add({ type: "info", title: gt`Bot chat is not available in this workspace` });
      return;
    }
    onCloseModal?.();
    const dms = botDms.list(environmentId, bot);
    if (messageId && dms.length > 0) {
      const targetThread = dms[0]!;
      jumpDmMessage({
        environmentId,
        threadId: targetThread.id,
        messageId: MessageId.make(messageId),
      });
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId, threadId: targetThread.id },
      });
      return;
    }
    void botDms.open(environmentId, bot);
  };

  const handleReviewNow = async () => {
    setBusy(true);
    const result = await runAction({ environmentId, input: { _tag: "reviewNow" } });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Follow-up review triggered` });
    }
  };

  const handleCreateItem = async () => {
    if (!effectiveNewAgentId || !newTitle.trim() || !newDueParsed.valid) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "createItem",
        agentId: effectiveNewAgentId,
        topic: newTopic,
        source: newSource,
        title: newTitle.trim(),
        reason: newReason.trim(),
        ...(newEvidence.trim() ? { evidence: newEvidence.trim() } : {}),
        ...(newDraft.trim() ? { draft: newDraft.trim() } : {}),
        ...(newDueParsed.iso ? { dueAt: newDueParsed.iso } : {}),
        pinned: newPinned,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setCreating(false);
      setNewTitle("");
      setNewReason("");
      setNewEvidence("");
      setNewDraft("");
      setNewDueValue("");
      setNewDueWithTime(true);
      setNewPinned(false);
      toastManager.add({ type: "success", title: gt`Follow-up created` });
    }
  };

  const handleItemAction = async (id: string, action: OpenBotFollowUpItemAction) => {
    setBusy(true);
    const result = await runAction({ environmentId, input: { _tag: "itemAction", id, action } });
    setBusy(false);
    if (
      result._tag === "Success" &&
      result.value._tag === "item" &&
      (action === "done" || action === "dismiss" || action === "accept")
    ) {
      setPendingUndo({
        id: result.value.item.id,
        title: result.value.item.title,
        updatedAt: result.value.item.updatedAt,
        action,
      });
    }
  };

  const handleSnoozeItem = async (id: string, until: string) => {
    setBusy(true);
    const result = await runAction({ environmentId, input: { _tag: "snoozeItem", id, until } });
    setBusy(false);
    if (result._tag === "Success") {
      if (result.value._tag === "item") {
        setPendingUndo({
          id: result.value.item.id,
          title: result.value.item.title,
          updatedAt: result.value.item.updatedAt,
          action: "snooze",
        });
      }
      toastManager.add({ type: "info", title: gt`Follow-up snoozed` });
    }
  };

  const handleEditItem = async (
    id: string,
    title: string,
    dueAt: string | null,
    updatedAt: string,
  ): Promise<boolean> => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "editItem", id, title, dueAt, updatedAt },
    });
    setBusy(false);
    return result._tag === "Success";
  };

  const handleUndoItem = async (id: string, updatedAt: string) => {
    setBusy(true);
    const result = await runAction({ environmentId, input: { _tag: "undoItem", id, updatedAt } });
    setBusy(false);
    if (result._tag === "Success") {
      setPendingUndo((current) => (current?.id === id ? null : current));
      toastManager.add({ type: "info", title: gt`Reverted follow-up change` });
    }
  };

  const handleDeleteItem = async (item: OpenBotFollowUpItem) => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(gt`Delete follow-up "${{ title: item.title }}"?`, {
        variant: "destructive",
      }),
    );
    if (!confirmed) return;
    setBusy(true);
    await runAction({ environmentId, input: { _tag: "deleteItem", id: item.id } });
    setBusy(false);
  };

  const handleWatchPull = async (repo: string, number: number, agentId?: string) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "watchPull",
        repo: repo.trim(),
        number,
        ...(agentId ? { agentId } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setWatchRepo("");
      setWatchNumber("");
      toastManager.add({ type: "success", title: gt`Watching pull request` });
    }
  };

  const handleUnwatchPull = async (repo: string, number: number) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "unwatchPull", repo, number },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Stopped watching pull request` });
    }
  };

  const handleOfferAction = async (
    id: string,
    version: number,
    action: OpenBotAssistanceOfferAction,
  ) => {
    setBusy(true);
    await runAction({
      environmentId,
      input: { _tag: "assistanceOfferAction", id, version, action },
    });
    setBusy(false);
  };

  const handleCreateOffer = async () => {
    if (!offerMessage.trim() || !offerDraft.trim()) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "createAssistanceOffer",
        kind: offerKind,
        message: offerMessage.trim(),
        draft: offerDraft.trim(),
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setCreatingOffer(false);
      setOfferMessage("");
      setOfferDraft("");
      toastManager.add({ type: "success", title: gt`Proactive offer created` });
    }
  };

  const handleSaveAssistanceSettings = async () => {
    const resolvedAssist: OpenBotAssistanceSettings = {
      ...effectiveAssist,
      dailyLimitCents: effectiveAssistLimitCents,
      reservePercent:
        assistInputDrafts.reservePercent !== undefined
          ? clampInt(assistInputDrafts.reservePercent, effectiveAssist.reservePercent, 0, 100)
          : effectiveAssist.reservePercent,
    };
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "updateAssistanceSettings",
        settings: resolvedAssist,
        revision: snapshot.assistance.revision,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setAssistDraft(null);
      setAssistInputDrafts({});
      toastManager.add({ type: "success", title: gt`Proactive assistance settings saved` });
    }
  };

  const handleSaveAccountLimit = async () => {
    const account = snapshot.assistance.account;
    if (!account || accountLimitDraft === null) return;
    const dailyLimitCents = clampNullableInt(
      accountLimitDraft,
      account.dailyLimitCents,
      1,
      1_000_000,
    );
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "updateAssistanceAccountLimit",
        dailyLimitCents,
        revision: snapshot.assistance.revision,
        accountRevision: account.revision,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setAccountLimitDraft(null);
      toastManager.add({ type: "success", title: gt`Shared account daily limit saved` });
    }
  };

  const handleResetAssistance = async () => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Reset proactive assistance state, stopped kinds, and active offers?`,
        {
          variant: "destructive",
        },
      ),
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "resetAssistance", revision: snapshot.assistance.revision },
    });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "info", title: gt`Proactive assistance reset` });
    }
  };

  const handleSaveSettings = async () => {
    if (!settingsCanSave) return;
    const resolvedSettings = removeUnusedSources(effectiveSettings, snapshot.agents);
    if (removesScope(snapshot.settings, resolvedSettings)) {
      const confirmed = await Promise.resolve(
        requestConfirmDialog(
          gt`Removing bots or sources from follow-up scope may stop tracking or drop existing follow-ups from those sources. Save these scope changes?`,
          { variant: "destructive" },
        ),
      );
      if (!confirmed) return;
    }
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "updateSettings",
        settings: resolvedSettings,
        revision: snapshot.revision,
        ...(reviewRecent ? { recent: true } : {}),
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setSettingsDraft(null);
      setReviewRecent(false);
      setAgentScopeSearch("");
      toastManager.add({ type: "success", title: gt`Follow-up settings saved` });
    }
  };

  const handleSavePreferences = async (next: OpenBotFollowUpPreferences | null) => {
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "updatePreferences", preferences: next },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setPrefsDraft(null);
      toastManager.add({
        type: "success",
        title: next ? gt`Personal preferences saved` : gt`Personal preferences reset`,
      });
    }
  };

  const handleToggleIncluded = async (included: boolean) => {
    setBusy(true);
    await runAction({
      environmentId,
      input: { _tag: "setIncluded", included, revision: snapshot.revision },
    });
    setBusy(false);
  };

  const handleForgetAll = async () => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Forget all follow-up items and history on this host? This cannot be undone.`,
        { variant: "destructive" },
      ),
    );
    if (!confirmed) return;
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: { _tag: "forgetAll", revision: snapshot.revision },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setPendingUndo(null);
      toastManager.add({ type: "info", title: gt`All follow-ups cleared` });
    }
  };

  const toggleSettingsTopic = (topic: OpenBotFollowUpTopic) => {
    const exists = effectiveSettings.topics.includes(topic);
    const nextTopics = exists
      ? effectiveSettings.topics.filter((entry) => entry !== topic)
      : [...effectiveSettings.topics, topic];
    setSettingsDraft({ ...effectiveSettings, topics: nextTopics });
  };

  const togglePrefsTopic = (topic: OpenBotFollowUpTopic) => {
    const exists = effectivePrefs.topics.includes(topic);
    const nextTopics = exists
      ? effectivePrefs.topics.filter((entry) => entry !== topic)
      : [...effectivePrefs.topics, topic];
    setPrefsDraft({ ...effectivePrefs, topics: nextTopics });
  };

  const undoBannerStatus = (action: PendingUndo["action"]) => {
    if (action === "done") return gt`Marked done`;
    if (action === "dismiss") return gt`Dismissed`;
    if (action === "accept") return gt`Accepted draft`;
    return gt`Snoozed`;
  };

  return (
    <div className="space-y-4">
      {label ? <h3 className="text-sm font-semibold">{label}</h3> : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          <Button
            size="xs"
            variant={tab === "items" ? "secondary" : "ghost"}
            onClick={() => setTab("items")}
          >
            <BellIcon className="size-3" aria-hidden />
            <T>
              Follow-ups (<Var>{openCount}</Var>)
            </T>
          </Button>
          <Button
            size="xs"
            variant={tab === "watches" ? "secondary" : "ghost"}
            onClick={() => setTab("watches")}
          >
            <PullRequestGlyph.pullRequest className="size-3" aria-hidden />
            <T>
              Watched PRs (<Var>{snapshot.watches.length}</Var>)
            </T>
          </Button>
          <Button
            size="xs"
            variant={tab === "assistance" ? "secondary" : "ghost"}
            onClick={() => setTab("assistance")}
          >
            <BotIcon className="size-3" aria-hidden />
            <T>
              Proactive assistance (<Var>{offersCount}</Var>)
            </T>
          </Button>
          <Button
            size="xs"
            variant={tab === "settings" ? "secondary" : "ghost"}
            onClick={() => setTab("settings")}
          >
            <SettingsIcon className="size-3" aria-hidden />
            <T>Settings</T>
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {snapshot.reviewing ? (
            <Badge size="sm" variant="info">
              <T>Reviewing…</T>
            </Badge>
          ) : null}
          {canManage ? (
            <Button
              size="xs"
              variant="outline"
              disabled={busy || snapshot.reviewing}
              onClick={() => void handleReviewNow()}
            >
              <RefreshCwIcon className="size-3" aria-hidden />
              <T>Review now</T>
            </Button>
          ) : (
            <Badge size="sm" variant="outline">
              <T>Read-only</T>
            </Badge>
          )}
        </div>
      </div>

      {snapshot.issue ? (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-xs"
        >
          <AlertTriangleIcon className="size-4 shrink-0 text-warning" aria-hidden />
          <span>{messages(FOLLOW_UP_ISSUE_LABELS[snapshot.issue])}</span>
        </div>
      ) : null}

      {tab === "items" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <div className="flex flex-wrap items-center gap-1">
              <Button
                size="xs"
                variant={viewTab === "today" ? "secondary" : "ghost"}
                onClick={() => {
                  setViewTab("today");
                  setPendingUndo(null);
                }}
              >
                <T>
                  Today (<Var>{todayItems.length}</Var>)
                </T>
              </Button>
              <Button
                size="xs"
                variant={viewTab === "upcoming" ? "secondary" : "ghost"}
                onClick={() => {
                  setViewTab("upcoming");
                  setPendingUndo(null);
                }}
              >
                <T>
                  Upcoming (<Var>{upcomingItems.length}</Var>)
                </T>
              </Button>
              <Button
                size="xs"
                variant={viewTab === "following" ? "secondary" : "ghost"}
                onClick={() => {
                  setViewTab("following");
                  setPendingUndo(null);
                }}
              >
                <T>
                  Following (<Var>{openItems.length}</Var>)
                </T>
              </Button>
              <Button
                size="xs"
                variant={viewTab === "history" ? "secondary" : "ghost"}
                onClick={() => {
                  setViewTab("history");
                  setPendingUndo(null);
                }}
              >
                <T>
                  History (<Var>{historyItems.length}</Var>)
                </T>
              </Button>
              <div className="w-32">
                <Select
                  value={topicFilter}
                  onValueChange={(value) => {
                    if (typeof value !== "string") return;
                    if (value === ALL_FILTER || isFollowUpTopic(value)) setTopicFilter(value);
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Filter by topic`}>
                    <SelectValue>
                      {(value: string) =>
                        value === ALL_FILTER
                          ? gt`All topics`
                          : isFollowUpTopic(value)
                            ? messages(TOPIC_LABELS[value])
                            : value
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={ALL_FILTER}>{gt`All topics`}</SelectItem>
                    {OPENBOT_FOLLOW_UP_TOPICS.map((topic) => (
                      <SelectItem key={topic} value={topic}>
                        {messages(TOPIC_LABELS[topic])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            </div>
            {canManage ? (
              <Button
                size="xs"
                variant="outline"
                disabled={busy || snapshot.agents.length === 0}
                onClick={() => setCreating((prev) => !prev)}
              >
                <PlusIcon className="size-3" aria-hidden />
                <T>New follow-up</T>
              </Button>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center gap-3 text-2xs text-muted-foreground">
            <span>
              <T>
                Reviews today: <Var>{snapshot.reviewsToday}</Var>
              </T>
            </span>
            <span>
              <T>
                Pending signals: <Var>{snapshot.pending}</Var>
              </T>
            </span>
            {snapshot.lastCheckedAt ? (
              <span>
                <T>
                  Last checked:{" "}
                  <Var>{formatDateTimeTimestamp(snapshot.lastCheckedAt, timestampFormat)}</Var>
                </T>
              </span>
            ) : null}
            {snapshot.nextCheckAt ? (
              <span>
                <T>
                  Next check:{" "}
                  <Var>{formatDateTimeTimestamp(snapshot.nextCheckAt, timestampFormat)}</Var>
                </T>
              </span>
            ) : null}
          </div>

          {pendingUndo ? (
            <div
              role="status"
              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/80 bg-muted/40 px-3 py-2 text-xs"
            >
              <div className="min-w-0 flex-1">
                <span className="text-muted-foreground">
                  {undoBannerStatus(pendingUndo.action)}:{" "}
                </span>
                <span className="font-medium text-foreground">{pendingUndo.title}</span>
              </div>
              <div className="flex items-center gap-1">
                <Button
                  size="xs"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void handleUndoItem(pendingUndo.id, pendingUndo.updatedAt)}
                >
                  <Undo2Icon className="size-3" aria-hidden />
                  <T>Undo</T>
                </Button>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Dismiss undo banner`}
                  onClick={() => setPendingUndo(null)}
                >
                  <XIcon className="size-3" />
                </Button>
              </div>
            </div>
          ) : null}

          {creating && canManage ? (
            <div className="space-y-2.5 rounded-lg border border-border/80 bg-muted/20 p-3 text-xs">
              <div className="font-medium text-foreground">
                <T>Create follow-up</T>
              </div>
              <div className="grid gap-2 sm:grid-cols-3">
                <Select
                  value={effectiveNewAgentId || NONE_OPTION}
                  onValueChange={(value) => {
                    if (typeof value === "string" && value !== NONE_OPTION) setNewAgentId(value);
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Bot`}>
                    <SelectValue>
                      {(value: string) =>
                        value === NONE_OPTION ? gt`Select bot` : (agentNameById.get(value) ?? value)
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {snapshot.agents.map((agent) => (
                      <SelectItem key={agent.id} value={agent.id}>
                        {agent.name}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Select
                  value={newTopic}
                  onValueChange={(value) => {
                    if (typeof value === "string" && isFollowUpTopic(value)) setNewTopic(value);
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Topic`}>
                    <SelectValue>
                      {(value: string) =>
                        isFollowUpTopic(value) ? messages(TOPIC_LABELS[value]) : value
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {OPENBOT_FOLLOW_UP_TOPICS.map((topic) => (
                      <SelectItem key={topic} value={topic}>
                        {messages(TOPIC_LABELS[topic])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
                <Select
                  value={newSource}
                  onValueChange={(value) => {
                    if (typeof value === "string" && isFollowUpSource(value)) setNewSource(value);
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Source`}>
                    <SelectValue>
                      {(value: string) =>
                        isFollowUpSource(value) ? messages(SOURCE_LABELS[value]) : value
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {OPENBOT_FOLLOW_UP_SOURCES.map((source) => (
                      <SelectItem key={source} value={source}>
                        {messages(SOURCE_LABELS[source])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
              <Input
                size="sm"
                value={newTitle}
                maxLength={140}
                placeholder={gt`Follow-up title`}
                onChange={(event) => setNewTitle(event.target.value)}
              />
              <Input
                size="sm"
                value={newReason}
                maxLength={360}
                placeholder={gt`Reason or context`}
                onChange={(event) => setNewReason(event.target.value)}
              />
              <Input
                size="sm"
                value={newEvidence}
                maxLength={240}
                placeholder={gt`Evidence snippet (optional)`}
                onChange={(event) => setNewEvidence(event.target.value)}
              />
              <Textarea
                rows={2}
                value={newDraft}
                maxLength={1200}
                placeholder={gt`Suggested reply draft (optional)`}
                onChange={(event) => setNewDraft(event.target.value)}
              />
              <div className="space-y-1">
                <div className="text-2xs font-medium text-muted-foreground">
                  <T>Due date (optional)</T>
                </div>
                <DueDatePicker
                  value={newDueValue}
                  withTime={newDueWithTime}
                  disabled={busy}
                  ariaLabel={gt`Due date`}
                  onChangeValue={setNewDueValue}
                  onChangeWithTime={setNewDueWithTime}
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <Switch checked={newPinned} onCheckedChange={setNewPinned} />
                  <span>
                    <T>Pin</T>
                  </span>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button size="xs" variant="ghost" onClick={() => setCreating(false)}>
                    <T>Cancel</T>
                  </Button>
                  <Button
                    size="xs"
                    disabled={
                      busy || !effectiveNewAgentId || !newTitle.trim() || !newDueParsed.valid
                    }
                    onClick={() => void handleCreateItem()}
                  >
                    <PlusIcon className="size-3" aria-hidden />
                    <T>Create</T>
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          {activeViewItems.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
              {viewTab === "today" ? (
                <T>All clear for today.</T>
              ) : viewTab === "upcoming" ? (
                <T>No upcoming or snoozed follow-ups scheduled.</T>
              ) : viewTab === "history" ? (
                <T>No completed or dismissed follow-ups yet.</T>
              ) : (
                <T>No active follow-ups match this filter.</T>
              )}
            </div>
          ) : (
            <div className="space-y-2">
              {activeViewItems.map((item) => (
                <FollowUpItemCard
                  key={item.id}
                  item={item}
                  agentName={agentNameById.get(item.agentId) ?? item.agentId}
                  startHour={effectiveSettings.startHour}
                  nowMs={nowMs}
                  canManage={canManage}
                  canOpenChat={liveBotById.has(item.agentId)}
                  busy={busy}
                  onItemAction={handleItemAction}
                  onSnooze={handleSnoozeItem}
                  onEdit={handleEditItem}
                  onUndo={handleUndoItem}
                  onDelete={handleDeleteItem}
                  onOpenChat={handleOpenChat}
                />
              ))}
            </div>
          )}

          {viewTab === "following" &&
          (snapshot.watches.length > 0 || snapshot.unwatched.length > 0) ? (
            <div className="space-y-2 rounded-lg border border-border/70 p-3 text-xs">
              <div className="font-medium text-foreground">
                <T>Watched pull requests</T>
              </div>
              {snapshot.watches.map((watch) => (
                <div
                  key={`${watch.repo}#${watch.number}`}
                  className="flex flex-wrap items-center justify-between gap-2"
                >
                  <div>
                    <span className="font-mono font-medium text-foreground">
                      {watch.repo}#{watch.number}
                    </span>
                    <span className="ml-2 text-2xs text-muted-foreground">
                      <T>
                        Next check:{" "}
                        <Var>{formatDateTimeTimestamp(watch.nextCheck, timestampFormat)}</Var>
                      </T>
                    </span>
                  </div>
                  {canManage ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void handleUnwatchPull(watch.repo, watch.number)}
                    >
                      <EyeOffIcon className="size-3" aria-hidden />
                      <T>Dismiss</T>
                    </Button>
                  ) : null}
                </div>
              ))}
              {snapshot.unwatched.map((pull) => (
                <div
                  key={`unwatched:${pull.repo}#${pull.number}`}
                  className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground"
                >
                  <span className="font-mono">
                    {pull.repo}#{pull.number}
                  </span>
                  {canManage ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void handleWatchPull(pull.repo, pull.number)}
                    >
                      <EyeIcon className="size-3" aria-hidden />
                      <T>Watch again</T>
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === "watches" ? (
        <div className="space-y-3 text-xs">
          {canManage ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 p-3">
              <div className="min-w-44 flex-1">
                <Input
                  size="sm"
                  value={watchRepo}
                  placeholder={gt`owner/repo`}
                  aria-label={gt`Repository`}
                  onChange={(event) => setWatchRepo(event.target.value)}
                />
              </div>
              <div className="w-24">
                <Input
                  size="sm"
                  type="number"
                  min={1}
                  value={watchNumber}
                  placeholder={gt`PR #`}
                  aria-label={gt`Pull request number`}
                  onChange={(event) => setWatchNumber(event.target.value)}
                />
              </div>
              {snapshot.agents.length > 0 ? (
                <div className="w-40">
                  <Select
                    value={watchAgentId || NONE_OPTION}
                    onValueChange={(value) => {
                      if (typeof value === "string") {
                        setWatchAgentId(value === NONE_OPTION ? "" : value);
                      }
                    }}
                  >
                    <SelectTrigger size="xs" aria-label={gt`Assign bot`}>
                      <SelectValue>
                        {(value: string) =>
                          value === NONE_OPTION
                            ? gt`Default bot`
                            : (agentNameById.get(value) ?? value)
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={NONE_OPTION}>{gt`Default bot`}</SelectItem>
                      {snapshot.agents.map((agent) => (
                        <SelectItem key={agent.id} value={agent.id}>
                          {agent.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
              <Button
                size="xs"
                disabled={
                  busy || !watchRepo.trim() || !(Number.parseInt(watchNumber.trim(), 10) > 0)
                }
                onClick={() => {
                  const num = Number.parseInt(watchNumber.trim(), 10);
                  if (num > 0) {
                    void handleWatchPull(watchRepo, num, watchAgentId || undefined);
                  }
                }}
              >
                <EyeIcon className="size-3" aria-hidden />
                <T>Watch PR</T>
              </Button>
            </div>
          ) : null}

          {snapshot.watches.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-center text-muted-foreground">
              <T>No pull requests are currently watched for follow-ups.</T>
            </div>
          ) : (
            <div className="divide-y rounded-lg border">
              {snapshot.watches.map((watch) => (
                <div
                  key={`${watch.repo}#${watch.number}`}
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                >
                  <div className="space-y-0.5">
                    <div className="font-mono font-medium text-foreground">
                      {watch.repo}#{watch.number}
                    </div>
                    <div className="text-2xs text-muted-foreground">
                      <T>
                        Next check:{" "}
                        <Var>{formatDateTimeTimestamp(watch.nextCheck, timestampFormat)}</Var>
                      </T>
                    </div>
                  </div>
                  {canManage ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void handleUnwatchPull(watch.repo, watch.number)}
                    >
                      <EyeOffIcon className="size-3" aria-hidden />
                      <T>Unwatch</T>
                    </Button>
                  ) : null}
                </div>
              ))}
            </div>
          )}

          {snapshot.unwatched.length > 0 ? (
            <div className="space-y-1.5">
              <div className="text-2xs font-medium text-muted-foreground">
                <T>Previously unwatched pull requests</T>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {snapshot.unwatched.map((pull) => (
                  <Button
                    key={`${pull.repo}#${pull.number}`}
                    size="xs"
                    variant="outline"
                    disabled={!canManage || busy}
                    onClick={() => void handleWatchPull(pull.repo, pull.number)}
                  >
                    <EyeIcon className="size-3" aria-hidden />
                    <span className="font-mono">
                      {pull.repo}#{pull.number}
                    </span>
                  </Button>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === "assistance" ? (
        <div className="space-y-4 text-xs">
          {snapshot.assistance.issue ? (
            <div
              role="alert"
              className="flex items-center gap-2 rounded-lg border border-warning/50 bg-warning/10 px-3 py-2"
            >
              <AlertTriangleIcon className="size-4 shrink-0 text-warning" aria-hidden />
              <span>{messages(ASSISTANCE_ISSUE_LABELS[snapshot.assistance.issue])}</span>
            </div>
          ) : null}

          <div className="space-y-2">
            <div className="grid gap-2 sm:grid-cols-4">
              <div className="rounded-md border border-border/70 p-2.5">
                <div className="text-2xs text-muted-foreground">
                  <T>Reviews</T>
                </div>
                <div className="font-mono text-sm font-semibold tabular-nums">
                  {snapshot.assistance.usage.reviews}
                </div>
              </div>
              <div className="rounded-md border border-border/70 p-2.5">
                <div className="text-2xs text-muted-foreground">
                  <T>Investigations</T>
                </div>
                <div className="font-mono text-sm font-semibold tabular-nums">
                  {snapshot.assistance.usage.investigations}
                </div>
              </div>
              <div className="rounded-md border border-border/70 p-2.5">
                <div className="text-2xs text-muted-foreground">
                  <T>Tokens</T>
                </div>
                <div className="font-mono text-sm font-semibold tabular-nums">
                  {snapshot.assistance.usage.tokens.toLocaleString()}
                </div>
              </div>
              <div className="rounded-md border border-border/70 p-2.5">
                <div className="text-2xs text-muted-foreground">
                  <T>Estimated cost</T>
                </div>
                <div className="font-mono text-sm font-semibold tabular-nums">
                  {formatCostFromMicros(snapshot.assistance.usage.costMicros)}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-2xs text-muted-foreground">
              <span>
                <T>
                  Reserved:{" "}
                  <Var>{formatCostFromMicros(snapshot.assistance.usage.reservedMicros)}</Var>
                </T>
              </span>
              {snapshot.assistance.usage.unknown > 0 ? (
                <span>
                  <T>
                    Unpriced calls: <Var>{snapshot.assistance.usage.unknown}</Var>
                  </T>
                </span>
              ) : null}
              <span>
                <T>
                  Resets:{" "}
                  <Var>
                    {formatDateTimeTimestamp(snapshot.assistance.usage.resetAt, timestampFormat)}
                  </Var>
                </T>
              </span>
              {snapshot.assistance.pending > 0 ? (
                <span>
                  <T>
                    Pending checks: <Var>{snapshot.assistance.pending}</Var>
                  </T>
                </span>
              ) : null}
              {snapshot.assistance.lastCheckedAt ? (
                <span>
                  <T>
                    Last checked:{" "}
                    <Var>
                      {formatDateTimeTimestamp(snapshot.assistance.lastCheckedAt, timestampFormat)}
                    </Var>
                  </T>
                </span>
              ) : null}
              {snapshot.assistance.nextCheckAt ? (
                <span>
                  <T>
                    Next check:{" "}
                    <Var>
                      {formatDateTimeTimestamp(snapshot.assistance.nextCheckAt, timestampFormat)}
                    </Var>
                  </T>
                </span>
              ) : null}
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-medium text-foreground">
                <T>Active proactive offers</T>
              </div>
              {canManage ? (
                <div className="flex items-center gap-1.5">
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setCreatingOffer((prev) => !prev)}
                  >
                    <PlusIcon className="size-3" aria-hidden />
                    <T>Add offer</T>
                  </Button>
                  <Button
                    size="xs"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void handleResetAssistance()}
                  >
                    <RotateCcwIcon className="size-3" aria-hidden />
                    <T>Reset assistance</T>
                  </Button>
                </div>
              ) : null}
            </div>

            {creatingOffer && canManage ? (
              <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3">
                <div className="w-40">
                  <Select
                    value={offerKind}
                    onValueChange={(value) => {
                      if (typeof value === "string" && isOfferKind(value)) setOfferKind(value);
                    }}
                  >
                    <SelectTrigger size="xs" aria-label={gt`Offer kind`}>
                      <SelectValue>
                        {(value: string) =>
                          isOfferKind(value) ? messages(OFFER_KIND_LABELS[value]) : value
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      {OPENBOT_ASSISTANCE_OFFER_KINDS.map((kind) => (
                        <SelectItem key={kind} value={kind}>
                          {messages(OFFER_KIND_LABELS[kind])}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
                <Input
                  size="sm"
                  value={offerMessage}
                  maxLength={480}
                  placeholder={gt`Offer summary message`}
                  onChange={(event) => setOfferMessage(event.target.value)}
                />
                <Textarea
                  rows={2}
                  value={offerDraft}
                  maxLength={1200}
                  placeholder={gt`Proposed action or draft reply`}
                  onChange={(event) => setOfferDraft(event.target.value)}
                />
                <div className="flex justify-end gap-1.5">
                  <Button size="xs" variant="ghost" onClick={() => setCreatingOffer(false)}>
                    <T>Cancel</T>
                  </Button>
                  <Button
                    size="xs"
                    disabled={busy || !offerMessage.trim() || !offerDraft.trim()}
                    onClick={() => void handleCreateOffer()}
                  >
                    <T>Create offer</T>
                  </Button>
                </div>
              </div>
            ) : null}

            {snapshot.assistance.offers.length === 0 ? (
              <div className="rounded-lg border border-dashed p-4 text-center text-muted-foreground">
                <T>No proactive offers right now.</T>
              </div>
            ) : (
              <div className="space-y-2">
                {snapshot.assistance.offers.map((offer) => (
                  <AssistanceOfferCard
                    key={offer.id}
                    offer={offer}
                    agentId={snapshot.assistance.settings.agentId}
                    canManage={canManage}
                    canOpenChat={
                      snapshot.assistance.settings.agentId !== null &&
                      liveBotById.has(snapshot.assistance.settings.agentId)
                    }
                    busy={busy}
                    onAction={handleOfferAction}
                    onOpenChat={handleOpenChat}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="space-y-3 rounded-lg border border-border/70 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="font-medium text-foreground">
                <T>Proactive assistance settings</T>
              </div>
              {canManage ? (
                <div className="flex items-center gap-1.5">
                  {assistDraft !== null || Object.keys(assistInputDrafts).length > 0 ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setAssistDraft(null);
                        setAssistInputDrafts({});
                      }}
                    >
                      <T>Cancel</T>
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    disabled={
                      busy ||
                      unpricedBudgetConflict ||
                      (assistDraft === null && Object.keys(assistInputDrafts).length === 0)
                    }
                    onClick={() => void handleSaveAssistanceSettings()}
                  >
                    <SaveIcon className="size-3" aria-hidden />
                    <T>Save</T>
                  </Button>
                </div>
              ) : null}
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <div className="text-2xs font-medium text-muted-foreground">
                  <T>Frequency</T>
                </div>
                <Select
                  value={effectiveAssist.frequency}
                  disabled={!canManage || busy}
                  onValueChange={(value) => {
                    if (typeof value === "string" && isAssistanceFrequency(value)) {
                      setAssistDraft({ ...effectiveAssist, frequency: value });
                    }
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Proactive assistance frequency`}>
                    <SelectValue>
                      {(value: string) =>
                        isAssistanceFrequency(value) ? messages(FREQUENCY_LABELS[value]) : value
                      }
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {OPENBOT_ASSISTANCE_FREQUENCIES.map((freq) => (
                      <SelectItem key={freq} value={freq}>
                        {messages(FREQUENCY_LABELS[freq])}
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>

              <div className="space-y-1">
                <div className="text-2xs font-medium text-muted-foreground">
                  <T>Model choice</T>
                </div>
                <Select
                  value={effectiveAssist.selection ?? NONE_OPTION}
                  disabled={!canManage || busy}
                  onValueChange={(value) => {
                    if (typeof value !== "string") return;
                    if (value === NONE_OPTION) {
                      setAssistDraft({
                        ...effectiveAssist,
                        agentId: null,
                        selection: null,
                        allowUnpriced: false,
                        contact: false,
                      });
                      return;
                    }
                    const chosen = snapshot.assistance.choices.find(
                      (choice) => choice.selection === value,
                    );
                    setAssistDraft({
                      ...effectiveAssist,
                      selection: value,
                      agentId: chosen ? chosen.agentId : effectiveAssist.agentId,
                      allowUnpriced: false,
                    });
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Proactive assistance model`}>
                    <SelectValue>
                      {(value: string) => {
                        if (value === NONE_OPTION) return gt`Off`;
                        const matched = snapshot.assistance.choices.find(
                          (choice) => choice.selection === value,
                        );
                        if (!matched) return value;
                        const botName = agentNameById.get(matched.agentId);
                        return botName
                          ? `${botName} · ${matched.provider} / ${matched.model}`
                          : `${matched.provider} / ${matched.model}`;
                      }}
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    <SelectItem value={NONE_OPTION}>{gt`Off`}</SelectItem>
                    {snapshot.assistance.choices.map((choice) => {
                      const botName = agentNameById.get(choice.agentId);
                      const remainingSuffix =
                        choice.remainingPercent !== null ? ` (${choice.remainingPercent}%)` : "";
                      return (
                        <SelectItem key={choice.selection} value={choice.selection}>
                          {botName
                            ? `${botName} · ${choice.provider} / ${choice.model}${remainingSuffix}`
                            : `${choice.provider} / ${choice.model}${remainingSuffix}`}
                        </SelectItem>
                      );
                    })}
                  </SelectPopup>
                </Select>
                {selectedAssistChoice?.remainingPercent !== null &&
                selectedAssistChoice !== null ? (
                  <p className="text-2xs text-muted-foreground">
                    <T>
                      Quota remaining: <Var>{selectedAssistChoice.remainingPercent}</Var>%
                    </T>
                  </p>
                ) : null}
              </div>

              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-2xs font-medium text-muted-foreground">
                  <span>
                    <T>Daily budget limit (cents)</T>
                  </span>
                  {effectiveAssistLimitCents !== null ? (
                    <span className="font-mono">
                      {formatCentsAsDollars(effectiveAssistLimitCents)}
                    </span>
                  ) : null}
                </div>
                <Input
                  size="sm"
                  type="number"
                  min={1}
                  max={1_000_000}
                  disabled={!canManage || busy}
                  placeholder={gt`No daily cap`}
                  value={
                    assistInputDrafts.dailyLimitCents ??
                    (effectiveAssist.dailyLimitCents === null
                      ? ""
                      : String(effectiveAssist.dailyLimitCents))
                  }
                  onChange={(event) => {
                    const raw = event.target.value;
                    setAssistInputDrafts((prev) => ({ ...prev, dailyLimitCents: raw }));
                  }}
                  onBlur={() => {
                    const raw = assistInputDrafts.dailyLimitCents;
                    if (raw === undefined) return;
                    const next = clampNullableInt(
                      raw,
                      effectiveAssist.dailyLimitCents,
                      1,
                      1_000_000,
                    );
                    if (next !== effectiveAssist.dailyLimitCents) {
                      setAssistDraft({ ...effectiveAssist, dailyLimitCents: next });
                    }
                    setAssistInputDrafts((prev) => {
                      const rest = { ...prev };
                      delete rest.dailyLimitCents;
                      return rest;
                    });
                  }}
                />
              </div>

              <div className="space-y-1">
                <div className="text-2xs font-medium text-muted-foreground">
                  <T>Quota reserve (%)</T>
                </div>
                <Input
                  size="sm"
                  type="number"
                  min={0}
                  max={100}
                  disabled={!canManage || busy}
                  value={assistInputDrafts.reservePercent ?? String(effectiveAssist.reservePercent)}
                  onChange={(event) => {
                    const raw = event.target.value;
                    setAssistInputDrafts((prev) => ({ ...prev, reservePercent: raw }));
                  }}
                  onBlur={() => {
                    const raw = assistInputDrafts.reservePercent;
                    if (raw === undefined) return;
                    const next = clampInt(raw, effectiveAssist.reservePercent, 0, 100);
                    if (next !== effectiveAssist.reservePercent) {
                      setAssistDraft({ ...effectiveAssist, reservePercent: next });
                    }
                    setAssistInputDrafts((prev) => {
                      const rest = { ...prev };
                      delete rest.reservePercent;
                      return rest;
                    });
                  }}
                />
              </div>
            </div>

            {unpricedBudgetConflict ? (
              <p role="alert" className="text-2xs text-destructive">
                <T>
                  The selected model is unpriced. Clear the daily budget limit or choose a priced
                  model.
                </T>
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-6">
              <div className="flex items-center gap-2">
                <Switch
                  checked={effectiveAssist.contact}
                  disabled={!canManage || busy}
                  onCheckedChange={(checked) =>
                    setAssistDraft({ ...effectiveAssist, contact: Boolean(checked) })
                  }
                />
                <span>
                  <T>Allow proactive contact</T>
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  checked={effectiveAssist.allowUnpriced}
                  disabled={!canManage || busy}
                  onCheckedChange={(checked) =>
                    setAssistDraft({ ...effectiveAssist, allowUnpriced: Boolean(checked) })
                  }
                />
                <span>
                  <T>Allow unpriced models</T>
                </span>
              </div>
            </div>
          </div>

          {snapshot.assistance.account ? (
            <div className="space-y-2.5 rounded-lg border border-border/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-medium text-foreground">
                    <T>Shared account daily limit</T>
                  </div>
                  <p className="text-2xs text-muted-foreground">
                    <T>
                      Spent today:{" "}
                      <Var>{formatCostFromMicros(snapshot.assistance.account.costMicros)}</Var> ·
                      Reserved:{" "}
                      <Var>{formatCostFromMicros(snapshot.assistance.account.reservedMicros)}</Var>
                    </T>
                    {snapshot.assistance.account.unknown > 0 ? (
                      <>
                        {" · "}
                        <T>
                          Unpriced calls: <Var>{snapshot.assistance.account.unknown}</Var>
                        </T>
                      </>
                    ) : null}
                  </p>
                </div>
                {canManage && accountLimitDraft !== null ? (
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setAccountLimitDraft(null)}
                    >
                      <T>Cancel</T>
                    </Button>
                    <Button size="xs" disabled={busy} onClick={() => void handleSaveAccountLimit()}>
                      <SaveIcon className="size-3" aria-hidden />
                      <T>Save limit</T>
                    </Button>
                  </div>
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="w-48">
                  <Input
                    size="sm"
                    type="number"
                    min={1}
                    max={1_000_000}
                    disabled={!canManage || busy}
                    aria-label={gt`Shared account daily limit in cents`}
                    placeholder={gt`No shared cap (cents)`}
                    value={
                      accountLimitDraft ??
                      (snapshot.assistance.account.dailyLimitCents === null
                        ? ""
                        : String(snapshot.assistance.account.dailyLimitCents))
                    }
                    onChange={(event) => setAccountLimitDraft(event.target.value)}
                  />
                </div>
                {snapshot.assistance.account.dailyLimitCents !== null ? (
                  <span className="font-mono text-2xs text-muted-foreground">
                    <T>
                      Current:{" "}
                      <Var>{formatCentsAsDollars(snapshot.assistance.account.dailyLimitCents)}</Var>
                    </T>
                  </span>
                ) : null}
              </div>
            </div>
          ) : null}

          {snapshot.assistance.routines.length > 0 ? (
            <div className="space-y-2 rounded-lg border border-border/70 p-3">
              <div>
                <div className="font-medium text-foreground">
                  <T>Independent routines</T>
                </div>
                <p className="text-2xs text-muted-foreground">
                  <T>Scheduled routines on this bot run independently of proactive check-ins.</T>
                </p>
              </div>
              <div className="divide-y rounded-md border border-border/60">
                {snapshot.assistance.routines.map((routine) => (
                  <div
                    key={routine.id}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5 font-medium text-foreground">
                        <CalendarClockIcon className="size-3 shrink-0" aria-hidden />
                        <span>{routine.name}</span>
                      </div>
                      <div className="text-2xs text-muted-foreground">
                        <span className="font-mono">{routine.id}</span>
                        {routine.expression ? (
                          <span>
                            {" · "}
                            {routine.expression} · {routine.timezone}
                          </span>
                        ) : null}
                      </div>
                    </div>
                    <span className="text-2xs text-muted-foreground">
                      <T>
                        Next run:{" "}
                        <Var>{formatDateTimeTimestamp(routine.nextRunAt, timestampFormat)}</Var>
                      </T>
                    </span>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          {hasAssistanceOfferPrefs ? (
            <div className="space-y-2 rounded-lg border border-border/70 p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-medium text-foreground">
                  <T>Offer preferences &amp; quieted kinds</T>
                </div>
                {canManage ? (
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={busy}
                    onClick={() => void handleResetAssistance()}
                  >
                    <RotateCcwIcon className="size-3" aria-hidden />
                    <T>Restore defaults</T>
                  </Button>
                ) : null}
              </div>
              <div className="space-y-1 text-2xs text-muted-foreground">
                {snapshot.assistance.ratings
                  .filter((entry) => entry.accepted)
                  .map((entry) => (
                    <p key={`rating:${entry.kind}`}>
                      <T>
                        <Var>{messages(OFFER_KIND_LABELS[entry.kind])}</Var> · Marked useful
                      </T>
                    </p>
                  ))}
                {snapshot.assistance.stopped.map((kind) => (
                  <p key={`stopped:${kind}`}>
                    <T>
                      <Var>{messages(OFFER_KIND_LABELS[kind])}</Var> · Stopped
                    </T>
                  </p>
                ))}
                {snapshot.assistance.quiet.map((entry) => (
                  <p key={`quiet:${entry.kind}`}>
                    <T>
                      <Var>{messages(OFFER_KIND_LABELS[entry.kind])}</Var> · Fewer alerts until{" "}
                      <Var>{formatDateTimeTimestamp(entry.until, timestampFormat)}</Var>
                    </T>
                  </p>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {tab === "settings" ? (
        <div className="space-y-4 text-xs">
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border/70 p-3">
            <div>
              <div className="font-medium text-foreground">
                <T>Include this workspace in follow-up scans</T>
              </div>
              <p className="text-2xs text-muted-foreground">
                <T>When enabled, this host participates in automatic follow-up detection.</T>
              </p>
            </div>
            <Switch
              checked={snapshot.included}
              disabled={!canManage || busy}
              aria-label={gt`Include this workspace in follow-up scans`}
              onCheckedChange={(checked) => void handleToggleIncluded(Boolean(checked))}
            />
          </div>

          <div className="space-y-3 rounded-lg border border-border/70 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="font-medium text-foreground">
                <T>Host follow-up settings</T>
              </div>
              {canManage ? (
                <div className="flex items-center gap-1.5">
                  {settingsDraft !== null || reviewRecent ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => {
                        setSettingsDraft(null);
                        setReviewRecent(false);
                        setAgentScopeSearch("");
                      }}
                    >
                      <T>Cancel</T>
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    disabled={!settingsCanSave}
                    onClick={() => void handleSaveSettings()}
                  >
                    <SaveIcon className="size-3" aria-hidden />
                    <T>Save settings</T>
                  </Button>
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-6">
              <div className="flex items-center gap-2">
                <Switch
                  checked={effectiveSettings.enabled}
                  disabled={!canManage || busy}
                  onCheckedChange={(checked) =>
                    setSettingsDraft({ ...effectiveSettings, enabled: Boolean(checked) })
                  }
                />
                <span>
                  <T>Follow-ups enabled</T>
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  checked={effectiveSettings.alerts}
                  disabled={!canManage || busy}
                  onCheckedChange={(checked) =>
                    setSettingsDraft({ ...effectiveSettings, alerts: Boolean(checked) })
                  }
                />
                <span>
                  <T>Send alerts</T>
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  checked={effectiveSettings.github}
                  disabled={!canManage || busy || !snapshot.githubAvailable}
                  onCheckedChange={(checked) =>
                    setSettingsDraft({ ...effectiveSettings, github: Boolean(checked) })
                  }
                />
                <span>
                  <T>Monitor GitHub PRs</T>
                </span>
              </div>
            </div>

            <div className="space-y-2 rounded-md border border-border/60 bg-muted/15 p-2.5">
              <div className="font-medium text-foreground">
                <T>Bot chats included in scope</T>
              </div>
              <label htmlFor={`${scopePrefix}-all`} className="inline-flex items-center gap-2">
                <Checkbox
                  id={`${scopePrefix}-all`}
                  checked={effectiveSettings.agentIds === null}
                  disabled={!canManage || busy}
                  onCheckedChange={(checked) => {
                    const nextAgentIds = checked ? null : [];
                    setSettingsDraft({ ...effectiveSettings, agentIds: nextAgentIds });
                  }}
                />
                <span>
                  <T>All bots</T>
                </span>
              </label>

              {effectiveSettings.agentIds !== null ? (
                <div className="space-y-2 pt-1">
                  {snapshot.agents.length > 6 ? (
                    <Input
                      size="sm"
                      type="search"
                      aria-label={gt`Search bots`}
                      placeholder={gt`Search bots…`}
                      value={agentScopeSearch}
                      onChange={(event) => setAgentScopeSearch(event.target.value)}
                    />
                  ) : null}
                  {filteredScopeAgents.length === 0 ? (
                    <p className="text-2xs text-muted-foreground">
                      {snapshot.agents.length > 0 ? (
                        <T>No bots match your search.</T>
                      ) : (
                        <T>No bots available on this host.</T>
                      )}
                    </p>
                  ) : (
                    <div className="grid gap-1.5 sm:grid-cols-2">
                      {filteredScopeAgents.map((agent) => {
                        const checked = selectedScopeIds.includes(agent.id);
                        const atLimit = !checked && selectedScopeIds.length >= MAX_FOLLOW_UP_AGENTS;
                        return (
                          <label
                            key={agent.id}
                            htmlFor={`${scopePrefix}-agent-${agent.id}`}
                            className="inline-flex items-center gap-2"
                          >
                            <Checkbox
                              id={`${scopePrefix}-agent-${agent.id}`}
                              checked={checked}
                              disabled={!canManage || busy || atLimit}
                              onCheckedChange={() =>
                                setSettingsDraft({
                                  ...effectiveSettings,
                                  agentIds: toggleChoice(selectedScopeIds, agent.id),
                                })
                              }
                            />
                            <span className="truncate">{agent.name}</span>
                          </label>
                        );
                      })}
                    </div>
                  )}
                  {settingsScopeEmpty ? (
                    <p role="alert" className="text-2xs text-destructive">
                      <T>Select at least one bot, or enable All bots.</T>
                    </p>
                  ) : null}
                </div>
              ) : null}
            </div>

            <div className="space-y-1">
              <div className="text-2xs font-medium text-muted-foreground">
                <T>Tracked topics</T>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {OPENBOT_FOLLOW_UP_TOPICS.map((topic) => {
                  const selected = effectiveSettings.topics.includes(topic);
                  return (
                    <Button
                      key={topic}
                      size="xs"
                      variant={selected ? "secondary" : "outline"}
                      disabled={!canManage || busy}
                      onClick={() => toggleSettingsTopic(topic)}
                    >
                      {selected ? <CheckIcon className="size-3" aria-hidden /> : null}
                      {messages(TOPIC_LABELS[topic])}
                    </Button>
                  );
                })}
              </div>
              {settingsTopicsEmpty ? (
                <p role="alert" className="text-2xs text-destructive">
                  <T>Select at least one follow-up topic.</T>
                </p>
              ) : null}
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <div className="text-2xs font-medium text-muted-foreground">
                  <T>Timezone</T>
                </div>
                <TimezoneField
                  value={effectiveSettings.timezone}
                  localTimezone={localTimezone}
                  disabled={!canManage || busy}
                  ariaLabel={gt`Host follow-up timezone`}
                  onChange={(timezone) => setSettingsDraft({ ...effectiveSettings, timezone })}
                />
              </div>
              <HourRangeFields
                startHour={effectiveSettings.startHour}
                endHour={effectiveSettings.endHour}
                timestampFormat={timestampFormat}
                disabled={!canManage || busy}
                onChangeStartHour={(startHour) =>
                  setSettingsDraft({ ...effectiveSettings, startHour })
                }
                onChangeEndHour={(endHour) => setSettingsDraft({ ...effectiveSettings, endHour })}
              />
            </div>

            {snapshot.mailboxes.length > 0 ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <div className="text-2xs font-medium text-muted-foreground">
                    <T>Email mailbox to monitor</T>
                  </div>
                  <Select
                    value={effectiveSettings.mailboxId ?? NONE_OPTION}
                    disabled={!canManage || busy || allowedMailAgents.length === 0}
                    onValueChange={(value) => {
                      if (typeof value !== "string") return;
                      const nextMailboxId = value === NONE_OPTION ? null : value;
                      setSettingsDraft(
                        removeUnusedSources(
                          { ...effectiveSettings, mailboxId: nextMailboxId },
                          snapshot.agents,
                        ),
                      );
                    }}
                  >
                    <SelectTrigger size="xs" aria-label={gt`Email mailbox`}>
                      <SelectValue>
                        {(value: string) => {
                          if (value === NONE_OPTION) return gt`None`;
                          return (
                            snapshot.mailboxes.find((box) => box.id === value)?.address ?? value
                          );
                        }}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={NONE_OPTION}>{gt`None`}</SelectItem>
                      {snapshot.mailboxes.map((box) => (
                        <SelectItem key={box.id} value={box.id}>
                          {box.address}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
                <div className="space-y-1">
                  <div className="text-2xs font-medium text-muted-foreground">
                    <T>Bot handling mail follow-ups</T>
                  </div>
                  <Select
                    value={effectiveMailAgent?.id ?? NONE_OPTION}
                    disabled={
                      !canManage ||
                      busy ||
                      !effectiveSettings.mailboxId ||
                      allowedMailAgents.length === 0
                    }
                    onValueChange={(value) => {
                      if (typeof value !== "string") return;
                      setSettingsDraft({
                        ...effectiveSettings,
                        mailAgentId: value === NONE_OPTION ? null : value,
                      });
                    }}
                  >
                    <SelectTrigger size="xs" aria-label={gt`Mail follow-up bot`}>
                      <SelectValue>
                        {(value: string) =>
                          value === NONE_OPTION ? gt`None` : (agentNameById.get(value) ?? value)
                        }
                      </SelectValue>
                    </SelectTrigger>
                    <SelectPopup>
                      <SelectItem value={NONE_OPTION}>{gt`None`}</SelectItem>
                      {allowedMailAgents.map((agent) => (
                        <SelectItem key={agent.id} value={agent.id}>
                          {agent.name}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              </div>
            ) : null}

            <div className="space-y-1">
              <div className="text-2xs font-medium text-muted-foreground">
                <T>Focus guidance</T>
              </div>
              <Textarea
                rows={2}
                maxLength={400}
                disabled={!canManage || busy}
                value={effectiveSettings.focus}
                placeholder={gt`Optional priorities or topics to pay extra attention to…`}
                onChange={(event) =>
                  setSettingsDraft({ ...effectiveSettings, focus: event.target.value })
                }
              />
            </div>

            {effectiveSettings.enabled ? (
              <label htmlFor={`${scopePrefix}-recent`} className="inline-flex items-center gap-2">
                <Checkbox
                  id={`${scopePrefix}-recent`}
                  checked={reviewRecent}
                  disabled={!canManage || busy}
                  onCheckedChange={(checked) => setReviewRecent(Boolean(checked))}
                />
                <span>
                  <T>Review recent messages after saving</T>
                </span>
              </label>
            ) : null}
          </div>

          <div className="space-y-3 rounded-lg border border-border/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-medium text-foreground">
                  <T>Personal preferences override</T>
                </div>
                <p className="text-2xs text-muted-foreground">
                  <T>Customize your own timezone, active hours, topics, and alert preference.</T>
                </p>
              </div>
              {canManage ? (
                <div className="flex items-center gap-1.5">
                  {snapshot.preferences ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => void handleSavePreferences(null)}
                    >
                      <T>Clear override</T>
                    </Button>
                  ) : null}
                  {prefsDraft !== null ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => setPrefsDraft(null)}
                    >
                      <T>Cancel</T>
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    disabled={!prefsCanSave}
                    onClick={() => void handleSavePreferences(effectivePrefs)}
                  >
                    <SaveIcon className="size-3" aria-hidden />
                    <T>Save preferences</T>
                  </Button>
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-6">
              <div className="flex items-center gap-2">
                <Switch
                  checked={effectivePrefs.enabled}
                  disabled={!canManage || busy}
                  onCheckedChange={(checked) =>
                    setPrefsDraft({ ...effectivePrefs, enabled: Boolean(checked) })
                  }
                />
                <span>
                  <T>Enabled</T>
                </span>
              </div>
              <div className="flex items-center gap-2">
                <Switch
                  checked={effectivePrefs.alerts}
                  disabled={!canManage || busy || !effectivePrefs.enabled}
                  onCheckedChange={(checked) =>
                    setPrefsDraft({ ...effectivePrefs, alerts: Boolean(checked) })
                  }
                />
                <span>
                  <T>Alerts</T>
                </span>
              </div>
            </div>

            <div className="space-y-1">
              <div className="text-2xs font-medium text-muted-foreground">
                <T>Tracked topics</T>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {OPENBOT_FOLLOW_UP_TOPICS.map((topic) => {
                  const selected = effectivePrefs.topics.includes(topic);
                  return (
                    <Button
                      key={topic}
                      size="xs"
                      variant={selected ? "secondary" : "outline"}
                      disabled={!canManage || busy}
                      onClick={() => togglePrefsTopic(topic)}
                    >
                      {selected ? <CheckIcon className="size-3" aria-hidden /> : null}
                      {messages(TOPIC_LABELS[topic])}
                    </Button>
                  );
                })}
              </div>
              {prefsTopicsEmpty ? (
                <p role="alert" className="text-2xs text-destructive">
                  <T>Select at least one follow-up topic.</T>
                </p>
              ) : null}
            </div>

            {effectivePrefs.enabled ? (
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1">
                  <div className="text-2xs font-medium text-muted-foreground">
                    <T>Timezone</T>
                  </div>
                  <TimezoneField
                    value={effectivePrefs.timezone}
                    localTimezone={localTimezone}
                    disabled={!canManage || busy}
                    ariaLabel={gt`Personal follow-up timezone`}
                    onChange={(timezone) => setPrefsDraft({ ...effectivePrefs, timezone })}
                  />
                </div>
                <HourRangeFields
                  startHour={effectivePrefs.startHour}
                  endHour={effectivePrefs.endHour}
                  timestampFormat={timestampFormat}
                  disabled={!canManage || busy}
                  onChangeStartHour={(startHour) => setPrefsDraft({ ...effectivePrefs, startHour })}
                  onChangeEndHour={(endHour) => setPrefsDraft({ ...effectivePrefs, endHour })}
                />
              </div>
            ) : null}
          </div>

          {canManage ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-destructive/30 p-3">
              <div>
                <div className="font-medium text-foreground">
                  <T>Forget all follow-ups</T>
                </div>
                <p className="text-2xs text-muted-foreground">
                  <T>Permanently remove all follow-up items and review memory on this host.</T>
                </p>
              </div>
              <Button
                size="xs"
                variant="destructive-outline"
                disabled={busy}
                onClick={() => void handleForgetAll()}
              >
                <Trash2Icon className="size-3" aria-hidden />
                <T>Forget all</T>
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export default function BotFollowUps({
  environments,
  close,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>
            <T>Follow-ups &amp; Proactivity</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Track commitments, watched pull requests, proactive assistance offers, and follow-up
              review preferences.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((environment) => (
              <BotFollowUpsPanel
                key={environment.environmentId}
                environmentId={environment.environmentId}
                label={environments.length > 1 ? environment.label : null}
                onCloseModal={close}
              />
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

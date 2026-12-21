import { useAtomValue } from "@effect/atom-react";
import {
  OPENBOT_ASSISTANCE_FREQUENCIES,
  OPENBOT_ASSISTANCE_OFFER_KINDS,
  OPENBOT_FOLLOW_UP_SOURCES,
  OPENBOT_FOLLOW_UP_TOPICS,
  type EnvironmentId,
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
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  AlertTriangleIcon,
  BellIcon,
  BotIcon,
  CheckIcon,
  ClockIcon,
  EyeIcon,
  EyeOffIcon,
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
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useClientSettings } from "../../hooks/useSettings";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { PullRequestGlyph } from "../pullRequest/pullRequestIcons";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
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

const NONE_OPTION = "__none__";
const ALL_FILTER = "__all__";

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

function formatCostFromMicros(micros: number): string {
  const dollars = micros / 1_000_000;
  return `$${dollars.toFixed(dollars < 0.01 && dollars > 0 ? 4 : 2)}`;
}

function buildSnoozeIso(hoursFromNow: number): string {
  return new Date(Date.now() + hoursFromNow * 3_600_000).toISOString();
}

function buildTomorrowMorningIso(): string {
  const next = new Date();
  next.setDate(next.getDate() + 1);
  next.setHours(9, 0, 0, 0);
  return next.toISOString();
}

function FollowUpItemCard({
  item,
  agentName,
  canManage,
  busy,
  onItemAction,
  onSnooze,
  onEdit,
  onUndo,
  onDelete,
}: {
  readonly item: OpenBotFollowUpItem;
  readonly agentName: string;
  readonly canManage: boolean;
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
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const [editing, setEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(item.title);
  const [editDueAt, setEditDueAt] = useState(item.dueAt ?? "");
  const [snoozing, setSnoozing] = useState(false);
  const [customSnooze, setCustomSnooze] = useState("");

  const handleSaveEdit = async () => {
    const trimmed = editTitle.trim();
    if (!trimmed) return;
    const ok = await onEdit(item.id, trimmed, editDueAt.trim() || null, item.updatedAt);
    if (ok) setEditing(false);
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
            <span className="text-muted-foreground">{agentName}</span>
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
              <Input
                size="sm"
                value={editDueAt}
                aria-label={gt`Due timestamp`}
                placeholder={gt`Due date/time (ISO, optional)`}
                onChange={(event) => setEditDueAt(event.target.value)}
              />
              <div className="flex items-center gap-1.5">
                <Button
                  size="xs"
                  disabled={busy || !editTitle.trim()}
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
                setEditTitle(item.title);
                setEditDueAt(item.dueAt ?? "");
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
      {item.evidence ? (
        <p className="rounded bg-muted/40 px-2 py-1 text-2xs text-muted-foreground">
          {item.evidence}
        </p>
      ) : null}
      {item.draft ? (
        <div className="space-y-1 rounded border border-border/60 bg-muted/20 p-2">
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-foreground">
              <T>Suggested draft</T>
            </span>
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
          <p className="whitespace-pre-wrap text-foreground">{item.draft}</p>
        </div>
      ) : null}

      <div className="flex flex-wrap items-center gap-3 text-2xs text-muted-foreground">
        {item.dueAt ? (
          <span>
            <T>
              Due: <Var>{formatDateTimeTimestamp(item.dueAt, timestampFormat)}</Var>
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
              void onSnooze(item.id, buildSnoozeIso(4));
            }}
          >
            <T>4 hours</T>
          </Button>
          <Button
            size="xs"
            variant="outline"
            disabled={busy}
            onClick={() => {
              setSnoozing(false);
              void onSnooze(item.id, buildTomorrowMorningIso());
            }}
          >
            <T>Tomorrow 9:00</T>
          </Button>
          <div className="min-w-40 flex-1">
            <Input
              size="sm"
              value={customSnooze}
              placeholder={gt`ISO timestamp (e.g. 2026-12-22T09:00:00Z)`}
              onChange={(event) => setCustomSnooze(event.target.value)}
            />
          </div>
          <Button
            size="xs"
            disabled={busy || !customSnooze.trim()}
            onClick={() => {
              const until = customSnooze.trim();
              setSnoozing(false);
              setCustomSnooze("");
              void onSnooze(item.id, until);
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
  canManage,
  busy,
  onAction,
}: {
  readonly offer: OpenBotAssistanceOffer;
  readonly canManage: boolean;
  readonly busy: boolean;
  readonly onAction: (
    id: string,
    version: number,
    action: OpenBotAssistanceOfferAction,
  ) => Promise<void>;
}) {
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);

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
        <p className="rounded border border-border/60 bg-muted/20 p-2 whitespace-pre-wrap text-foreground">
          {offer.draft}
        </p>
      ) : null}
      {offer.sources.length > 0 ? (
        <div className="space-y-1">
          {offer.sources.map((src) => (
            <p
              key={`${src.at}:${src.messageId ?? src.evidence}`}
              className="rounded bg-muted/40 px-2 py-1 text-2xs text-muted-foreground"
            >
              {src.evidence}
            </p>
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
}: {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotFollowUps({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotFollowUpsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotFollowUpsAction);

  const [tab, setTab] = useState<"items" | "watches" | "assistance" | "settings">("items");
  const [stateFilter, setStateFilter] = useState<OpenBotFollowUpState | "all">("open");
  const [topicFilter, setTopicFilter] = useState<OpenBotFollowUpTopic | typeof ALL_FILTER>(
    ALL_FILTER,
  );
  const [busy, setBusy] = useState(false);

  // Create item form
  const [creating, setCreating] = useState(false);
  const [newAgentId, setNewAgentId] = useState("");
  const [newTopic, setNewTopic] = useState<OpenBotFollowUpTopic>("commitment");
  const [newSource, setNewSource] = useState<OpenBotFollowUpSource>("chat");
  const [newTitle, setNewTitle] = useState("");
  const [newReason, setNewReason] = useState("");
  const [newEvidence, setNewEvidence] = useState("");
  const [newDraft, setNewDraft] = useState("");
  const [newDueAt, setNewDueAt] = useState("");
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
  const [settingsInputDrafts, setSettingsInputDrafts] = useState<{
    readonly startHour?: string;
    readonly endHour?: string;
  }>({});
  const [prefsDraft, setPrefsDraft] = useState<OpenBotFollowUpPreferences | null>(null);
  const [assistDraft, setAssistDraft] = useState<OpenBotAssistanceSettings | null>(null);
  const [assistInputDrafts, setAssistInputDrafts] = useState<{
    readonly dailyLimitCents?: string;
    readonly reservePercent?: string;
  }>({});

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
  const agentNameById = new Map(snapshot.agents.map((agent) => [agent.id, agent.name]));
  const effectiveNewAgentId = newAgentId || snapshot.agents[0]?.id || "";
  const effectiveSettings = settingsDraft ?? snapshot.settings;
  const effectiveAssist = assistDraft ?? snapshot.assistance.settings;
  const defaultPrefs: OpenBotFollowUpPreferences = snapshot.preferences ?? {
    revision: 0,
    enabled: snapshot.settings.enabled,
    topics: [...snapshot.settings.topics],
    timezone: snapshot.settings.timezone,
    startHour: snapshot.settings.startHour,
    endHour: snapshot.settings.endHour,
    alerts: snapshot.settings.alerts,
  };
  const effectivePrefs = prefsDraft ?? defaultPrefs;

  const filteredItems = snapshot.items.filter((item) => {
    if (stateFilter !== "all" && item.state !== stateFilter) return false;
    if (topicFilter !== ALL_FILTER && item.topic !== topicFilter) return false;
    return true;
  });
  const openCount = snapshot.items.filter((item) => item.state === "open").length;
  const offersCount = snapshot.assistance.offers.length;

  const handleReviewNow = async () => {
    setBusy(true);
    const result = await runAction({ environmentId, input: { _tag: "reviewNow" } });
    setBusy(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Follow-up review triggered` });
    }
  };

  const handleCreateItem = async () => {
    if (!effectiveNewAgentId || !newTitle.trim()) return;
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
        ...(newDueAt.trim() ? { dueAt: newDueAt.trim() } : {}),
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
      setNewDueAt("");
      setNewPinned(false);
      toastManager.add({ type: "success", title: gt`Follow-up created` });
    }
  };

  const handleItemAction = async (id: string, action: OpenBotFollowUpItemAction) => {
    setBusy(true);
    await runAction({ environmentId, input: { _tag: "itemAction", id, action } });
    setBusy(false);
  };

  const handleSnoozeItem = async (id: string, until: string) => {
    setBusy(true);
    const result = await runAction({ environmentId, input: { _tag: "snoozeItem", id, until } });
    setBusy(false);
    if (result._tag === "Success") {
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
      dailyLimitCents:
        assistInputDrafts.dailyLimitCents !== undefined
          ? clampNullableInt(
              assistInputDrafts.dailyLimitCents,
              effectiveAssist.dailyLimitCents,
              1,
              1_000_000,
            )
          : effectiveAssist.dailyLimitCents,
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
    const resolvedSettings: OpenBotFollowUpSettings = {
      ...effectiveSettings,
      startHour:
        settingsInputDrafts.startHour !== undefined
          ? clampInt(settingsInputDrafts.startHour, effectiveSettings.startHour, 0, 23)
          : effectiveSettings.startHour,
      endHour:
        settingsInputDrafts.endHour !== undefined
          ? clampInt(settingsInputDrafts.endHour, effectiveSettings.endHour, 1, 24)
          : effectiveSettings.endHour,
    };
    setBusy(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "updateSettings",
        settings: resolvedSettings,
        revision: snapshot.revision,
      },
    });
    setBusy(false);
    if (result._tag === "Success") {
      setSettingsDraft(null);
      setSettingsInputDrafts({});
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
              {(["open", "done", "dismissed", "all"] as const).map((state) => (
                <Button
                  key={state}
                  size="xs"
                  variant={stateFilter === state ? "secondary" : "ghost"}
                  onClick={() => setStateFilter(state)}
                >
                  {state === "all" ? <T>All</T> : messages(STATE_LABELS[state])}
                </Button>
              ))}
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
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-3">
                  <div className="w-52">
                    <Input
                      size="sm"
                      value={newDueAt}
                      placeholder={gt`Due ISO date (optional)`}
                      onChange={(event) => setNewDueAt(event.target.value)}
                    />
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Switch checked={newPinned} onCheckedChange={setNewPinned} />
                    <span>
                      <T>Pin</T>
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-1.5">
                  <Button size="xs" variant="ghost" onClick={() => setCreating(false)}>
                    <T>Cancel</T>
                  </Button>
                  <Button
                    size="xs"
                    disabled={busy || !effectiveNewAgentId || !newTitle.trim()}
                    onClick={() => void handleCreateItem()}
                  >
                    <PlusIcon className="size-3" aria-hidden />
                    <T>Create</T>
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          {filteredItems.length === 0 ? (
            <div className="rounded-lg border border-dashed p-6 text-center text-xs text-muted-foreground">
              <T>No follow-up items match this filter.</T>
            </div>
          ) : (
            <div className="space-y-2">
              {filteredItems.map((item) => (
                <FollowUpItemCard
                  key={item.id}
                  item={item}
                  agentName={agentNameById.get(item.agentId) ?? item.agentId}
                  canManage={canManage}
                  busy={busy}
                  onItemAction={handleItemAction}
                  onSnooze={handleSnoozeItem}
                  onEdit={handleEditItem}
                  onUndo={handleUndoItem}
                  onDelete={handleDeleteItem}
                />
              ))}
            </div>
          )}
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
                    canManage={canManage}
                    busy={busy}
                    onAction={handleOfferAction}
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
                <Button
                  size="xs"
                  disabled={
                    busy || (assistDraft === null && Object.keys(assistInputDrafts).length === 0)
                  }
                  onClick={() => void handleSaveAssistanceSettings()}
                >
                  <SaveIcon className="size-3" aria-hidden />
                  <T>Save</T>
                </Button>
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
                    });
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Proactive assistance model`}>
                    <SelectValue>
                      {(value: string) => {
                        if (value === NONE_OPTION) return gt`Automatic`;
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
                    <SelectItem value={NONE_OPTION}>{gt`Automatic`}</SelectItem>
                    {snapshot.assistance.choices.map((choice) => {
                      const botName = agentNameById.get(choice.agentId);
                      return (
                        <SelectItem key={choice.selection} value={choice.selection}>
                          {botName
                            ? `${botName} · ${choice.provider} / ${choice.model}`
                            : `${choice.provider} / ${choice.model}`}
                        </SelectItem>
                      );
                    })}
                  </SelectPopup>
                </Select>
              </div>

              <div className="space-y-1">
                <div className="text-2xs font-medium text-muted-foreground">
                  <T>Daily budget limit (cents)</T>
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
                <Button
                  size="xs"
                  disabled={
                    busy ||
                    (settingsDraft === null && Object.keys(settingsInputDrafts).length === 0)
                  }
                  onClick={() => void handleSaveSettings()}
                >
                  <SaveIcon className="size-3" aria-hidden />
                  <T>Save settings</T>
                </Button>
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
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1">
                <div className="text-2xs font-medium text-muted-foreground">
                  <T>Timezone</T>
                </div>
                <Input
                  size="sm"
                  disabled={!canManage || busy}
                  value={effectiveSettings.timezone}
                  onChange={(event) =>
                    setSettingsDraft({ ...effectiveSettings, timezone: event.target.value })
                  }
                />
              </div>
              <div className="space-y-1">
                <div className="text-2xs font-medium text-muted-foreground">
                  <T>Active window start (0–23h)</T>
                </div>
                <Input
                  size="sm"
                  type="number"
                  min={0}
                  max={23}
                  disabled={!canManage || busy}
                  value={settingsInputDrafts.startHour ?? String(effectiveSettings.startHour)}
                  onChange={(event) => {
                    const raw = event.target.value;
                    setSettingsInputDrafts((prev) => ({ ...prev, startHour: raw }));
                  }}
                  onBlur={() => {
                    const raw = settingsInputDrafts.startHour;
                    if (raw === undefined) return;
                    const next = clampInt(raw, effectiveSettings.startHour, 0, 23);
                    if (next !== effectiveSettings.startHour) {
                      setSettingsDraft({ ...effectiveSettings, startHour: next });
                    }
                    setSettingsInputDrafts((prev) => {
                      const rest = { ...prev };
                      delete rest.startHour;
                      return rest;
                    });
                  }}
                />
              </div>
              <div className="space-y-1">
                <div className="text-2xs font-medium text-muted-foreground">
                  <T>Active window end (1–24h)</T>
                </div>
                <Input
                  size="sm"
                  type="number"
                  min={1}
                  max={24}
                  disabled={!canManage || busy}
                  value={settingsInputDrafts.endHour ?? String(effectiveSettings.endHour)}
                  onChange={(event) => {
                    const raw = event.target.value;
                    setSettingsInputDrafts((prev) => ({ ...prev, endHour: raw }));
                  }}
                  onBlur={() => {
                    const raw = settingsInputDrafts.endHour;
                    if (raw === undefined) return;
                    const next = clampInt(raw, effectiveSettings.endHour, 1, 24);
                    if (next !== effectiveSettings.endHour) {
                      setSettingsDraft({ ...effectiveSettings, endHour: next });
                    }
                    setSettingsInputDrafts((prev) => {
                      const rest = { ...prev };
                      delete rest.endHour;
                      return rest;
                    });
                  }}
                />
              </div>
            </div>

            {snapshot.mailboxes.length > 0 ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1">
                  <div className="text-2xs font-medium text-muted-foreground">
                    <T>Email mailbox to monitor</T>
                  </div>
                  <Select
                    value={effectiveSettings.mailboxId ?? NONE_OPTION}
                    disabled={!canManage || busy}
                    onValueChange={(value) => {
                      if (typeof value !== "string") return;
                      setSettingsDraft({
                        ...effectiveSettings,
                        mailboxId: value === NONE_OPTION ? null : value,
                      });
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
                    value={effectiveSettings.mailAgentId ?? NONE_OPTION}
                    disabled={!canManage || busy}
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
                      {snapshot.agents.map((agent) => (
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
          </div>

          <div className="space-y-3 rounded-lg border border-border/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="font-medium text-foreground">
                  <T>Personal preferences override</T>
                </div>
                <p className="text-2xs text-muted-foreground">
                  <T>Customize your own active hours, topics, and alert preference.</T>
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
                  <Button
                    size="xs"
                    disabled={busy || prefsDraft === null}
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
                  disabled={!canManage || busy}
                  onCheckedChange={(checked) =>
                    setPrefsDraft({ ...effectivePrefs, alerts: Boolean(checked) })
                  }
                />
                <span>
                  <T>Alerts</T>
                </span>
              </div>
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

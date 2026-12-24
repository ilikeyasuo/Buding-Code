import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_ASSISTANCE_FREQUENCIES,
  OPENBOT_ASSISTANCE_OFFER_KINDS,
  OPENBOT_FOLLOW_UP_TOPICS,
  type OpenBotAssistanceFrequency,
  type OpenBotAssistanceOfferKind,
  type OpenBotAssistanceSettings,
  type OpenBotFollowUpItem,
  type OpenBotFollowUpItemAction,
  type OpenBotFollowUpPreferences,
  type OpenBotFollowUpsAction,
  type OpenBotFollowUpSettings,
  type OpenBotFollowUpState,
  type OpenBotFollowUpTopic,
} from "@t3tools/contracts/openbotFollowUps";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import { reportOpenBotFailure } from "./openbotHelpers";

type FollowUpsTab = "items" | "settings" | "assistance";
type ItemStateFilter = OpenBotFollowUpState | "all";

const TOPIC_LABELS: Readonly<Record<OpenBotFollowUpTopic, string>> = {
  commitment: msg("Commitment"),
  waiting: msg("Waiting"),
  goal: msg("Goal"),
  idea: msg("Idea"),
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

function snoozeIsoAfterHours(hours: number): string {
  return new Date(Date.now() + hours * 3_600_000).toISOString();
}

function parseIntOrNull(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(max, Math.max(min, parsed));
}

function formatShortTime(iso: string | null): string {
  if (!iso) return "-";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString();
}

export function BotFollowUps({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotFollowUps({ environmentId, input: {} }),
  );
  const canOperate = useAtomValue(
    serverEnvironment.openbotFollowUpsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotFollowUpsAction, {
    reportFailure: false,
  });

  const [tab, setTab] = useState<FollowUpsTab>("items");
  const [stateFilter, setStateFilter] = useState<ItemStateFilter>("open");
  const [busy, setBusy] = useState(false);

  // Create item form
  const [showCreate, setShowCreate] = useState(false);
  const [newAgentId, setNewAgentId] = useState("");
  const [newTopic, setNewTopic] = useState<OpenBotFollowUpTopic>("commitment");
  const [newTitle, setNewTitle] = useState("");
  const [newReason, setNewReason] = useState("");
  const [newDraft, setNewDraft] = useState("");
  const [newDueAt, setNewDueAt] = useState("");
  const [newPinned, setNewPinned] = useState(false);

  // Edit / snooze item state
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [editDueAt, setEditDueAt] = useState("");
  const [snoozeTargetId, setSnoozeTargetId] = useState<string | null>(null);
  const [snoozeCustomUntil, setSnoozeCustomUntil] = useState("");

  // Watch PR form
  const [watchRepo, setWatchRepo] = useState("");
  const [watchNumber, setWatchNumber] = useState("");
  const [watchAgentId, setWatchAgentId] = useState("");

  // Create assistance offer form
  const [creatingOffer, setCreatingOffer] = useState(false);
  const [offerKind, setOfferKind] = useState<OpenBotAssistanceOfferKind>("nextStep");
  const [offerMessage, setOfferMessage] = useState("");
  const [offerDraft, setOfferDraft] = useState("");
  const [offerEvidence, setOfferEvidence] = useState("");

  // Settings drafts
  const [settingsDraft, setSettingsDraft] = useState<OpenBotFollowUpSettings | null>(null);
  const [startHourDraft, setStartHourDraft] = useState<string | null>(null);
  const [endHourDraft, setEndHourDraft] = useState<string | null>(null);

  // Personal preferences drafts
  const [prefsDraft, setPrefsDraft] = useState<OpenBotFollowUpPreferences | null>(null);
  const [prefsStartHourDraft, setPrefsStartHourDraft] = useState<string | null>(null);
  const [prefsEndHourDraft, setPrefsEndHourDraft] = useState<string | null>(null);

  // Assistance settings drafts
  const [assistanceDraft, setAssistanceDraft] = useState<OpenBotAssistanceSettings | null>(null);
  const [dailyLimitDraft, setDailyLimitDraft] = useState<string | null>(null);
  const [reserveDraft, setReserveDraft] = useState<string | null>(null);
  const [accountLimitDraft, setAccountLimitDraft] = useState<string | null>(null);

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Follow-ups"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">
            {m(msg("Could not load follow-ups."))}
          </Text>
        </View>
      </SettingsSection>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <SettingsSection title={m(msg("Follow-ups"))}>
        <View className="px-4 py-3">
          <Text className="text-xs text-foreground-muted">{m(msg("Loading…"))}</Text>
        </View>
      </SettingsSection>
    );
  }

  const snapshot = snapshotResult.value;
  const { settings, assistance } = snapshot;
  const agentNameById = new Map(snapshot.agents.map((agent) => [agent.id, agent.name]));
  const effectiveAgentId = snapshot.agents.some((agent) => agent.id === newAgentId)
    ? newAgentId
    : (snapshot.agents[0]?.id ?? "");
  const effectiveWatchAgentId = snapshot.agents.some((agent) => agent.id === watchAgentId)
    ? watchAgentId
    : "";

  const effectiveSettings = settingsDraft ?? settings;
  const effectiveAssistance = assistanceDraft ?? assistance.settings;
  const defaultPrefs: OpenBotFollowUpPreferences = snapshot.preferences ?? {
    revision: 0,
    enabled: settings.enabled,
    topics: [...settings.topics],
    timezone: settings.timezone,
    startHour: settings.startHour,
    endHour: settings.endHour,
    alerts: settings.alerts,
  };
  const effectivePrefs = prefsDraft ?? defaultPrefs;

  const resolvedSettingsStartHour =
    startHourDraft !== null
      ? (parseIntOrNull(startHourDraft, 0, 23) ?? effectiveSettings.startHour)
      : effectiveSettings.startHour;
  const resolvedSettingsEndHour =
    endHourDraft !== null
      ? (parseIntOrNull(endHourDraft, 1, 24) ?? effectiveSettings.endHour)
      : effectiveSettings.endHour;
  const settingsHoursValid = resolvedSettingsStartHour < resolvedSettingsEndHour;

  const resolvedPrefsStartHour =
    prefsStartHourDraft !== null
      ? (parseIntOrNull(prefsStartHourDraft, 0, 23) ?? effectivePrefs.startHour)
      : effectivePrefs.startHour;
  const resolvedPrefsEndHour =
    prefsEndHourDraft !== null
      ? (parseIntOrNull(prefsEndHourDraft, 1, 24) ?? effectivePrefs.endHour)
      : effectivePrefs.endHour;
  const prefsHoursValid = resolvedPrefsStartHour < resolvedPrefsEndHour;

  const exec = async (input: OpenBotFollowUpsAction) => {
    setBusy(true);
    const res = await runAction({ environmentId, input }).finally(() => setBusy(false));
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Follow-ups")), res);
      return null;
    }
    return res.value;
  };

  const handleItemAction = async (item: OpenBotFollowUpItem, action: OpenBotFollowUpItemAction) => {
    await exec({ _tag: "itemAction", id: item.id, action });
  };

  const handleSaveEdit = async (item: OpenBotFollowUpItem) => {
    const title = editTitle.trim();
    if (!title) return;
    const res = await exec({
      _tag: "editItem",
      id: item.id,
      title,
      dueAt: editDueAt.trim() ? editDueAt.trim() : null,
      updatedAt: item.updatedAt,
    });
    if (res) {
      setEditingItemId(null);
      setEditTitle("");
      setEditDueAt("");
    }
  };

  const handleCreateItem = async () => {
    if (!effectiveAgentId || !newTitle.trim()) return;
    const res = await exec({
      _tag: "createItem",
      agentId: effectiveAgentId,
      topic: newTopic,
      title: newTitle.trim(),
      reason: newReason.trim(),
      ...(newDraft.trim() ? { draft: newDraft.trim() } : {}),
      ...(newDueAt.trim() ? { dueAt: newDueAt.trim() } : {}),
      pinned: newPinned,
    });
    if (res) {
      setNewTitle("");
      setNewReason("");
      setNewDraft("");
      setNewDueAt("");
      setNewPinned(false);
      setShowCreate(false);
    }
  };

  const handleWatchPull = async () => {
    const repo = watchRepo.trim();
    const num = Number.parseInt(watchNumber.trim(), 10);
    if (!repo || !Number.isInteger(num) || num <= 0) return;
    const res = await exec({
      _tag: "watchPull",
      repo,
      number: num,
      ...(effectiveWatchAgentId ? { agentId: effectiveWatchAgentId } : {}),
    });
    if (res) {
      setWatchRepo("");
      setWatchNumber("");
    }
  };

  const handleCreateOffer = async () => {
    const message = offerMessage.trim();
    const draft = offerDraft.trim();
    if (!message || !draft) return;
    const res = await exec({
      _tag: "createAssistanceOffer",
      kind: offerKind,
      message,
      draft,
      ...(offerEvidence.trim() ? { evidence: offerEvidence.trim() } : {}),
    });
    if (res) {
      setOfferMessage("");
      setOfferDraft("");
      setOfferEvidence("");
      setCreatingOffer(false);
    }
  };

  const toggleSettingsTopic = (topic: OpenBotFollowUpTopic) => {
    const current = effectiveSettings.topics;
    const next = current.includes(topic)
      ? current.length > 1
        ? current.filter((t) => t !== topic)
        : current
      : [...current, topic];
    setSettingsDraft({ ...effectiveSettings, topics: next });
  };

  const toggleSettingsAgent = (agentId: string) => {
    const current = effectiveSettings.agentIds ?? snapshot.agents.map((a) => a.id);
    const next = current.includes(agentId)
      ? current.filter((id) => id !== agentId)
      : [...current, agentId];
    setSettingsDraft({
      ...effectiveSettings,
      agentIds: next.length === snapshot.agents.length ? null : next,
    });
  };

  const togglePrefsTopic = (topic: OpenBotFollowUpTopic) => {
    const current = effectivePrefs.topics;
    const next = current.includes(topic)
      ? current.length > 1
        ? current.filter((t) => t !== topic)
        : current
      : [...current, topic];
    setPrefsDraft({ ...effectivePrefs, topics: next });
  };

  const handleSaveSettings = async () => {
    if (!settingsHoursValid) return;
    const res = await exec({
      _tag: "updateSettings",
      settings: {
        ...effectiveSettings,
        focus: effectiveSettings.focus.trim(),
        timezone: effectiveSettings.timezone.trim() || settings.timezone,
        startHour: resolvedSettingsStartHour,
        endHour: resolvedSettingsEndHour,
      },
      revision: snapshot.revision,
    });
    if (res) {
      setSettingsDraft(null);
      setStartHourDraft(null);
      setEndHourDraft(null);
    }
  };

  const handleSavePreferences = async (next: OpenBotFollowUpPreferences | null) => {
    if (next !== null && !prefsHoursValid) return;
    const payload: OpenBotFollowUpPreferences | null =
      next === null
        ? null
        : {
            ...next,
            timezone: next.timezone.trim() || defaultPrefs.timezone,
            startHour: resolvedPrefsStartHour,
            endHour: resolvedPrefsEndHour,
          };
    const res = await exec({
      _tag: "updatePreferences",
      preferences: payload,
    });
    if (res) {
      setPrefsDraft(null);
      setPrefsStartHourDraft(null);
      setPrefsEndHourDraft(null);
    }
  };

  const handleSaveAssistanceSettings = async () => {
    const dailyLimitCents =
      dailyLimitDraft !== null
        ? dailyLimitDraft.trim() === ""
          ? null
          : parseIntOrNull(dailyLimitDraft, 1, 1_000_000)
        : effectiveAssistance.dailyLimitCents;
    const reservePercent =
      reserveDraft !== null
        ? (parseIntOrNull(reserveDraft, 0, 100) ?? effectiveAssistance.reservePercent)
        : effectiveAssistance.reservePercent;
    const res = await exec({
      _tag: "updateAssistanceSettings",
      settings: {
        ...effectiveAssistance,
        dailyLimitCents,
        reservePercent,
      },
      revision: assistance.revision,
    });
    if (res) {
      setAssistanceDraft(null);
      setDailyLimitDraft(null);
      setReserveDraft(null);
    }
  };

  const handleSaveAccountLimit = async () => {
    if (!assistance.account) return;
    const raw =
      accountLimitDraft ??
      (assistance.account.dailyLimitCents === null
        ? ""
        : String(assistance.account.dailyLimitCents));
    const dailyLimitCents = raw.trim() === "" ? null : parseIntOrNull(raw, 1, 1_000_000);
    const res = await exec({
      _tag: "updateAssistanceAccountLimit",
      dailyLimitCents,
      revision: assistance.revision,
      accountRevision: assistance.account.revision,
    });
    if (res) {
      setAccountLimitDraft(null);
    }
  };

  const visibleItems = snapshot.items.filter((item) =>
    stateFilter === "all" ? true : item.state === stateFilter,
  );
  const openCount = snapshot.items.filter((item) => item.state === "open").length;
  const offers = assistance.offers;
  const settingsDirty = settingsDraft !== null || startHourDraft !== null || endHourDraft !== null;
  const prefsDirty =
    prefsDraft !== null || prefsStartHourDraft !== null || prefsEndHourDraft !== null;

  return (
    <View className="gap-4">
      <SegmentedControl<FollowUpsTab>
        selected={tab}
        onSelect={setTab}
        options={[
          {
            value: "items",
            label: openCount > 0 ? m(msg`Items (${{ count: openCount }})`) : m(msg("Items")),
          },
          { value: "settings", label: m(msg("Proactivity")) },
          {
            value: "assistance",
            label:
              offers.length > 0
                ? m(msg`Assistance (${{ count: offers.length }})`)
                : m(msg("Assistance")),
          },
        ]}
      />

      {tab === "items" ? (
        <>
          <SettingsSection title={m(msg("Follow-up items"))}>
            <View className="gap-3 px-4 py-3">
              <View className="flex-row flex-wrap items-center justify-between gap-2">
                <Text className="text-xs text-foreground-muted">
                  {snapshot.reviewing
                    ? m(msg("Reviewing conversations…"))
                    : m(msg`Reviews today: ${{ count: snapshot.reviewsToday }}`)}
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Review now"))}
                    disabled={!canOperate || busy || snapshot.reviewing}
                    onPress={() => void exec({ _tag: "reviewNow" })}
                  />
                  <Button
                    size="compact"
                    tone="primary"
                    label={showCreate ? m(msg("Cancel")) : m(msg("New item"))}
                    disabled={!canOperate || busy}
                    onPress={() => setShowCreate((prev) => !prev)}
                  />
                </View>
              </View>

              {snapshot.issue ? (
                <Text className="text-xs text-danger">
                  {m(msg`Follow-up review issue: ${{ issue: snapshot.issue }}`)}
                </Text>
              ) : null}

              <SegmentedControl<ItemStateFilter>
                selected={stateFilter}
                onSelect={setStateFilter}
                options={[
                  { value: "open", label: m(msg("Open")) },
                  { value: "done", label: m(msg("Done")) },
                  { value: "dismissed", label: m(msg("Dismissed")) },
                  { value: "all", label: m(msg("All")) },
                ]}
              />

              {showCreate ? (
                <View className="gap-2 rounded-xl border border-border bg-subtle p-3">
                  <Text className="text-xs font-medium text-foreground">
                    {m(msg("Create follow-up"))}
                  </Text>
                  {snapshot.agents.length > 0 ? (
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(
                        msg`Agent: ${{ name: agentNameById.get(effectiveAgentId) ?? effectiveAgentId }}`,
                      )}
                      onPress={() => {
                        void Dialog.choose(
                          m(msg("Select agent")),
                          snapshot.agents.map((agent) => ({
                            text: agent.name,
                            onPress: () => setNewAgentId(agent.id),
                          })),
                        );
                      }}
                    />
                  ) : null}
                  <View className="flex-row flex-wrap gap-1.5">
                    {OPENBOT_FOLLOW_UP_TOPICS.map((topic) => (
                      <Button
                        key={topic}
                        size="compact"
                        tone={newTopic === topic ? "primary" : "secondary"}
                        label={m(TOPIC_LABELS[topic])}
                        onPress={() => setNewTopic(topic)}
                      />
                    ))}
                  </View>
                  <TextInput
                    value={newTitle}
                    onChangeText={setNewTitle}
                    placeholder={m(msg("Title"))}
                    className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                  />
                  <TextInput
                    value={newReason}
                    onChangeText={setNewReason}
                    placeholder={m(msg("Reason or context (optional)"))}
                    className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                  />
                  <TextInput
                    value={newDraft}
                    onChangeText={setNewDraft}
                    placeholder={m(msg("Suggested draft reply (optional)"))}
                    multiline
                    className="min-h-16 rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                  />
                  <TextInput
                    value={newDueAt}
                    onChangeText={setNewDueAt}
                    placeholder={m(msg("Due date ISO (optional, e.g. 2026-05-01T09:00:00Z)"))}
                    autoCapitalize="none"
                    className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                  />
                  <View className="flex-row items-center justify-between gap-2">
                    <Text className="text-xs text-foreground">{m(msg("Pin item"))}</Text>
                    <Button
                      size="compact"
                      tone={newPinned ? "primary" : "secondary"}
                      label={newPinned ? m(msg("Pinned")) : m(msg("Unpinned"))}
                      onPress={() => setNewPinned((prev) => !prev)}
                    />
                  </View>
                  <Button
                    size="compact"
                    tone="primary"
                    label={m(msg("Add follow-up"))}
                    disabled={!canOperate || busy || !effectiveAgentId || !newTitle.trim()}
                    onPress={() => void handleCreateItem()}
                  />
                </View>
              ) : null}

              {visibleItems.length === 0 ? (
                <Text className="py-2 text-xs text-foreground-muted">
                  {m(msg("No follow-up items in this view."))}
                </Text>
              ) : (
                visibleItems.map((item) => {
                  const agentLabel = agentNameById.get(item.agentId) ?? item.agentId;
                  const isEditing = editingItemId === item.id;
                  const isSnoozing = snoozeTargetId === item.id;
                  return (
                    <View
                      key={item.id}
                      className="gap-1.5 rounded-xl border border-border bg-card p-3"
                    >
                      <View className="flex-row items-center justify-between gap-2">
                        <Text className="flex-1 text-sm font-medium text-foreground">
                          {item.pinned ? `★ ${item.title}` : item.title}
                        </Text>
                        <Text className="text-xs text-foreground-muted">
                          {m(TOPIC_LABELS[item.topic])}
                        </Text>
                      </View>
                      <Text className="text-xs text-foreground-muted">
                        {`${agentLabel} · ${item.source}${item.dueAt ? ` · ${m(msg("Due"))}: ${formatShortTime(item.dueAt)}` : ""}${item.snoozedUntil ? ` · ${m(msg`Snoozed until ${{ date: formatShortTime(item.snoozedUntil) }}`)}` : ""}`}
                      </Text>
                      {item.reason ? (
                        <Text className="text-xs text-foreground">{item.reason}</Text>
                      ) : null}
                      {item.evidence ? (
                        <Text className="text-xs text-foreground-muted">{item.evidence}</Text>
                      ) : null}
                      {item.draft ? (
                        <View className="rounded-lg border border-border-subtle bg-subtle p-2">
                          <Text className="text-xs text-foreground">{item.draft}</Text>
                        </View>
                      ) : null}

                      {isEditing ? (
                        <View className="gap-2 pt-1">
                          <TextInput
                            value={editTitle}
                            onChangeText={setEditTitle}
                            placeholder={m(msg("Title"))}
                            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                          />
                          <TextInput
                            value={editDueAt}
                            onChangeText={setEditDueAt}
                            placeholder={m(msg("Due ISO (blank to clear)"))}
                            autoCapitalize="none"
                            className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                          />
                          <View className="flex-row flex-wrap gap-1.5">
                            <Button
                              size="compact"
                              tone="primary"
                              label={m(msg("Save"))}
                              disabled={!canOperate || busy || !editTitle.trim()}
                              onPress={() => void handleSaveEdit(item)}
                            />
                            <Button
                              size="compact"
                              tone="secondary"
                              label={m(msg("Cancel"))}
                              onPress={() => setEditingItemId(null)}
                            />
                          </View>
                        </View>
                      ) : null}

                      {isSnoozing ? (
                        <View className="gap-2 pt-1">
                          <View className="flex-row flex-wrap gap-1.5">
                            <Button
                              size="compact"
                              tone="secondary"
                              label={m(msg("+2 hours"))}
                              disabled={!canOperate || busy}
                              onPress={() =>
                                void exec({
                                  _tag: "snoozeItem",
                                  id: item.id,
                                  until: snoozeIsoAfterHours(2),
                                }).then((res) => {
                                  if (res) setSnoozeTargetId(null);
                                })
                              }
                            />
                            <Button
                              size="compact"
                              tone="secondary"
                              label={m(msg("Tomorrow"))}
                              disabled={!canOperate || busy}
                              onPress={() =>
                                void exec({
                                  _tag: "snoozeItem",
                                  id: item.id,
                                  until: snoozeIsoAfterHours(24),
                                }).then((res) => {
                                  if (res) setSnoozeTargetId(null);
                                })
                              }
                            />
                            <Button
                              size="compact"
                              tone="secondary"
                              label={m(msg("In 3 days"))}
                              disabled={!canOperate || busy}
                              onPress={() =>
                                void exec({
                                  _tag: "snoozeItem",
                                  id: item.id,
                                  until: snoozeIsoAfterHours(24 * 3),
                                }).then((res) => {
                                  if (res) setSnoozeTargetId(null);
                                })
                              }
                            />
                            <Button
                              size="compact"
                              tone="secondary"
                              label={m(msg("Next week"))}
                              disabled={!canOperate || busy}
                              onPress={() =>
                                void exec({
                                  _tag: "snoozeItem",
                                  id: item.id,
                                  until: snoozeIsoAfterHours(24 * 7),
                                }).then((res) => {
                                  if (res) setSnoozeTargetId(null);
                                })
                              }
                            />
                          </View>
                          <View className="flex-row items-center gap-2">
                            <TextInput
                              value={snoozeCustomUntil}
                              onChangeText={setSnoozeCustomUntil}
                              placeholder={m(msg("ISO timestamp"))}
                              autoCapitalize="none"
                              className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                            />
                            <Button
                              size="compact"
                              tone="primary"
                              label={m(msg("Snooze"))}
                              disabled={!canOperate || busy || !snoozeCustomUntil.trim()}
                              onPress={() =>
                                void exec({
                                  _tag: "snoozeItem",
                                  id: item.id,
                                  until: snoozeCustomUntil.trim(),
                                }).then((res) => {
                                  if (res) {
                                    setSnoozeTargetId(null);
                                    setSnoozeCustomUntil("");
                                  }
                                })
                              }
                            />
                          </View>
                        </View>
                      ) : null}

                      <View className="flex-row flex-wrap gap-1.5 pt-1">
                        {item.state === "open" ? (
                          <>
                            {item.draft ? (
                              <Button
                                size="compact"
                                tone="primary"
                                label={m(msg("Accept draft"))}
                                disabled={!canOperate || busy}
                                onPress={() => void handleItemAction(item, "accept")}
                              />
                            ) : null}
                            <Button
                              size="compact"
                              tone="primary"
                              label={m(msg("Done"))}
                              disabled={!canOperate || busy}
                              onPress={() => void handleItemAction(item, "done")}
                            />
                            <Button
                              size="compact"
                              tone="secondary"
                              label={m(msg("Dismiss"))}
                              disabled={!canOperate || busy}
                              onPress={() => void handleItemAction(item, "dismiss")}
                            />
                            <Button
                              size="compact"
                              tone="secondary"
                              label={item.pinned ? m(msg("Unpin")) : m(msg("Pin"))}
                              disabled={!canOperate || busy}
                              onPress={() =>
                                void handleItemAction(item, item.pinned ? "unpin" : "pin")
                              }
                            />
                            {item.snoozedUntil ? (
                              <Button
                                size="compact"
                                tone="secondary"
                                label={m(msg("Unsnooze"))}
                                disabled={!canOperate || busy}
                                onPress={() => void handleItemAction(item, "unsnooze")}
                              />
                            ) : (
                              <Button
                                size="compact"
                                tone="secondary"
                                label={isSnoozing ? m(msg("Close snooze")) : m(msg("Snooze"))}
                                disabled={!canOperate || busy}
                                onPress={() =>
                                  setSnoozeTargetId((prev) => (prev === item.id ? null : item.id))
                                }
                              />
                            )}
                          </>
                        ) : (
                          <Button
                            size="compact"
                            tone="secondary"
                            label={m(msg("Reopen"))}
                            disabled={!canOperate || busy}
                            onPress={() => void handleItemAction(item, "reopen")}
                          />
                        )}
                        <Button
                          size="compact"
                          tone="secondary"
                          label={m(msg("Edit"))}
                          disabled={!canOperate || busy}
                          onPress={() => {
                            if (isEditing) {
                              setEditingItemId(null);
                            } else {
                              setEditingItemId(item.id);
                              setEditTitle(item.title);
                              setEditDueAt(item.dueAt ?? "");
                            }
                          }}
                        />
                        {item.previous ? (
                          <Button
                            size="compact"
                            tone="secondary"
                            label={m(msg("Undo"))}
                            disabled={!canOperate || busy}
                            onPress={() =>
                              void exec({
                                _tag: "undoItem",
                                id: item.id,
                                updatedAt: item.updatedAt,
                              })
                            }
                          />
                        ) : null}
                        <Button
                          size="compact"
                          tone="danger"
                          label={m(msg("Delete"))}
                          disabled={!canOperate || busy}
                          onPress={() => {
                            Dialog.confirm({
                              title: m(msg("Delete follow-up?")),
                              message: item.title,
                              confirmText: m(msg("Delete")),
                              destructive: true,
                              onConfirm: () => void exec({ _tag: "deleteItem", id: item.id }),
                            });
                          }}
                        />
                      </View>
                    </View>
                  );
                })
              )}
            </View>
          </SettingsSection>

          <SettingsSection title={m(msg("Watched pull requests"))}>
            <View className="gap-2.5 px-4 py-3">
              {snapshot.watches.length === 0 ? (
                <Text className="text-xs text-foreground-muted">
                  {m(msg("No pull requests are currently watched."))}
                </Text>
              ) : (
                snapshot.watches.map((watch) => (
                  <View
                    key={`${watch.repo}#${watch.number}`}
                    className="flex-row items-center justify-between gap-2 rounded-lg border border-border px-3 py-2"
                  >
                    <View className="flex-1">
                      <Text className="text-sm font-medium text-foreground">
                        {`${watch.repo}#${watch.number}`}
                      </Text>
                      <Text className="text-xs text-foreground-muted">
                        {m(msg`Next check: ${{ at: formatShortTime(watch.nextCheck) }}`)}
                      </Text>
                    </View>
                    <Button
                      size="compact"
                      tone="secondary"
                      label={m(msg("Unwatch"))}
                      disabled={!canOperate || busy}
                      onPress={() =>
                        void exec({
                          _tag: "unwatchPull",
                          repo: watch.repo,
                          number: watch.number,
                        })
                      }
                    />
                  </View>
                ))
              )}
              {snapshot.unwatched.length > 0 ? (
                <View className="gap-1.5">
                  <Text className="text-xs font-medium text-foreground-muted">
                    {m(msg("Recently unwatched"))}
                  </Text>
                  {snapshot.unwatched.map((pull) => (
                    <View
                      key={`unwatched-${pull.repo}#${pull.number}`}
                      className="flex-row items-center justify-between gap-2 rounded-lg border border-border-subtle px-3 py-2"
                    >
                      <Text className="text-xs text-foreground-muted">
                        {`${pull.repo}#${pull.number}`}
                      </Text>
                      <Button
                        size="compact"
                        tone="secondary"
                        label={m(msg("Watch again"))}
                        disabled={!canOperate || busy}
                        onPress={() =>
                          void exec({
                            _tag: "watchPull",
                            repo: pull.repo,
                            number: pull.number,
                            ...(effectiveWatchAgentId ? { agentId: effectiveWatchAgentId } : {}),
                          })
                        }
                      />
                    </View>
                  ))}
                </View>
              ) : null}
              <View className="flex-row gap-2">
                <TextInput
                  value={watchRepo}
                  onChangeText={setWatchRepo}
                  placeholder={m(msg("owner/repo"))}
                  autoCapitalize="none"
                  className="flex-1 rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                />
                <TextInput
                  value={watchNumber}
                  onChangeText={setWatchNumber}
                  placeholder={m(msg("PR #"))}
                  keyboardType="number-pad"
                  className="w-20 rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                />
              </View>
              {snapshot.agents.length > 0 ? (
                <Button
                  size="compact"
                  tone="secondary"
                  label={
                    effectiveWatchAgentId
                      ? m(
                          msg`Watch bot: ${{ name: agentNameById.get(effectiveWatchAgentId) ?? effectiveWatchAgentId }}`,
                        )
                      : m(msg("Watch bot: Auto bot"))
                  }
                  onPress={() => {
                    void Dialog.choose(m(msg("Select watch bot")), [
                      { text: m(msg("Auto bot")), onPress: () => setWatchAgentId("") },
                      ...snapshot.agents.map((agent) => ({
                        text: agent.name,
                        onPress: () => setWatchAgentId(agent.id),
                      })),
                    ]);
                  }}
                />
              ) : null}
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Watch PR"))}
                disabled={!canOperate || busy || !watchRepo.trim() || !watchNumber.trim()}
                onPress={() => void handleWatchPull()}
              />
            </View>
          </SettingsSection>
        </>
      ) : null}

      {tab === "settings" ? (
        <>
          <SettingsSection title={m(msg("Proactivity settings"))}>
            <SettingsSwitchRow
              label={m(msg("Include my workspace"))}
              subtitle={m(msg("Include your chats in proactive follow-up extraction."))}
              value={snapshot.included}
              disabled={!canOperate || busy}
              onValueChange={(included) =>
                void exec({ _tag: "setIncluded", included, revision: snapshot.revision })
              }
            />
            <SettingsSwitchRow
              label={m(msg("Enable follow-up reviews"))}
              subtitle={m(msg("Automatically review conversations and surface commitments."))}
              value={effectiveSettings.enabled}
              disabled={!canOperate || busy}
              onValueChange={(enabled) => setSettingsDraft({ ...effectiveSettings, enabled })}
            />
            <SettingsSwitchRow
              label={m(msg("Follow-up alerts"))}
              value={effectiveSettings.alerts}
              disabled={!canOperate || busy}
              onValueChange={(alerts) => setSettingsDraft({ ...effectiveSettings, alerts })}
            />
            <SettingsSwitchRow
              label={m(msg("Track GitHub pull requests"))}
              value={effectiveSettings.github}
              disabled={!canOperate || busy || !snapshot.githubAvailable}
              onValueChange={(github) => setSettingsDraft({ ...effectiveSettings, github })}
            />
            <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
              <Text className="text-xs font-medium text-foreground">
                {m(msg("Topics to track"))}
              </Text>
              <View className="flex-row flex-wrap gap-1.5">
                {OPENBOT_FOLLOW_UP_TOPICS.map((topic) => (
                  <Button
                    key={topic}
                    size="compact"
                    tone={effectiveSettings.topics.includes(topic) ? "primary" : "secondary"}
                    label={m(TOPIC_LABELS[topic])}
                    disabled={!canOperate || busy}
                    onPress={() => toggleSettingsTopic(topic)}
                  />
                ))}
              </View>

              {snapshot.agents.length > 0 ? (
                <View className="gap-1.5">
                  <Text className="text-xs font-medium text-foreground">
                    {m(msg("Monitored bots"))}
                  </Text>
                  <View className="flex-row flex-wrap gap-1.5">
                    <Button
                      size="compact"
                      tone={effectiveSettings.agentIds === null ? "primary" : "secondary"}
                      label={m(msg("All bots"))}
                      disabled={!canOperate || busy}
                      onPress={() => setSettingsDraft({ ...effectiveSettings, agentIds: null })}
                    />
                    {snapshot.agents.map((agent) => {
                      const included =
                        effectiveSettings.agentIds === null ||
                        effectiveSettings.agentIds.includes(agent.id);
                      return (
                        <Button
                          key={agent.id}
                          size="compact"
                          tone={included ? "primary" : "secondary"}
                          label={agent.name}
                          disabled={!canOperate || busy}
                          onPress={() => toggleSettingsAgent(agent.id)}
                        />
                      );
                    })}
                  </View>
                </View>
              ) : null}

              {snapshot.mailboxes.length > 0 ? (
                <View className="gap-1.5">
                  <Text className="text-xs font-medium text-foreground">
                    {m(msg("Mailbox to review"))}
                  </Text>
                  <View className="flex-row flex-wrap gap-1.5">
                    <Button
                      size="compact"
                      tone={effectiveSettings.mailboxId === null ? "primary" : "secondary"}
                      label={m(msg("None"))}
                      disabled={!canOperate || busy}
                      onPress={() => setSettingsDraft({ ...effectiveSettings, mailboxId: null })}
                    />
                    {snapshot.mailboxes.map((mailbox) => (
                      <Button
                        key={mailbox.id}
                        size="compact"
                        tone={effectiveSettings.mailboxId === mailbox.id ? "primary" : "secondary"}
                        label={mailbox.address}
                        disabled={!canOperate || busy}
                        onPress={() =>
                          setSettingsDraft({ ...effectiveSettings, mailboxId: mailbox.id })
                        }
                      />
                    ))}
                  </View>
                  {snapshot.agents.length > 0 ? (
                    <>
                      <Text className="text-xs font-medium text-foreground">
                        {m(msg("Bot handling mail follow-ups"))}
                      </Text>
                      <View className="flex-row flex-wrap gap-1.5">
                        <Button
                          size="compact"
                          tone={effectiveSettings.mailAgentId === null ? "primary" : "secondary"}
                          label={m(msg("Auto bot"))}
                          disabled={!canOperate || busy}
                          onPress={() =>
                            setSettingsDraft({ ...effectiveSettings, mailAgentId: null })
                          }
                        />
                        {snapshot.agents.map((agent) => (
                          <Button
                            key={agent.id}
                            size="compact"
                            tone={
                              effectiveSettings.mailAgentId === agent.id ? "primary" : "secondary"
                            }
                            label={agent.name}
                            disabled={!canOperate || busy}
                            onPress={() =>
                              setSettingsDraft({ ...effectiveSettings, mailAgentId: agent.id })
                            }
                          />
                        ))}
                      </View>
                    </>
                  ) : null}
                </View>
              ) : null}

              <Text className="text-xs font-medium text-foreground">
                {m(msg("Focus instructions"))}
              </Text>
              <TextInput
                value={effectiveSettings.focus}
                onChangeText={(focus) => setSettingsDraft({ ...effectiveSettings, focus })}
                placeholder={m(msg("What should follow-up reviews prioritize?"))}
                multiline
                className="min-h-16 rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />

              <Text className="text-xs font-medium text-foreground">{m(msg("Timezone"))}</Text>
              <TextInput
                value={effectiveSettings.timezone}
                onChangeText={(timezone) => setSettingsDraft({ ...effectiveSettings, timezone })}
                placeholder="UTC"
                autoCapitalize="none"
                className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />

              <Text className="text-xs font-medium text-foreground">
                {m(msg("Active alert hours (quiet hours outside range)"))}
              </Text>
              <View className="flex-row gap-2">
                <View className="flex-1 gap-1">
                  <Text className="text-xs text-foreground-muted">
                    {m(msg("Start hour (0-23)"))}
                  </Text>
                  <TextInput
                    value={startHourDraft ?? String(effectiveSettings.startHour)}
                    onChangeText={setStartHourDraft}
                    keyboardType="number-pad"
                    placeholder="8"
                    className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                  />
                </View>
                <View className="flex-1 gap-1">
                  <Text className="text-xs text-foreground-muted">{m(msg("End hour (1-24)"))}</Text>
                  <TextInput
                    value={endHourDraft ?? String(effectiveSettings.endHour)}
                    onChangeText={setEndHourDraft}
                    keyboardType="number-pad"
                    placeholder="20"
                    className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                  />
                </View>
              </View>
              {!settingsHoursValid ? (
                <Text className="text-xs text-danger">
                  {m(msg("Start hour must be earlier than end hour."))}
                </Text>
              ) : null}

              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="compact"
                  tone="primary"
                  label={m(msg("Save settings"))}
                  disabled={!canOperate || busy || !settingsDirty || !settingsHoursValid}
                  onPress={() => void handleSaveSettings()}
                />
                {settingsDirty ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Cancel"))}
                    disabled={busy}
                    onPress={() => {
                      setSettingsDraft(null);
                      setStartHourDraft(null);
                      setEndHourDraft(null);
                    }}
                  />
                ) : null}
                <Button
                  size="compact"
                  tone="danger"
                  label={m(msg("Forget all follow-ups"))}
                  disabled={!canOperate || busy}
                  onPress={() => {
                    Dialog.confirm({
                      title: m(msg("Forget all follow-ups?")),
                      message: m(msg("This removes all saved follow-up items and review history.")),
                      confirmText: m(msg("Forget all")),
                      destructive: true,
                      onConfirm: () =>
                        void exec({ _tag: "forgetAll", revision: snapshot.revision }),
                    });
                  }}
                />
              </View>
            </View>
          </SettingsSection>

          <SettingsSection title={m(msg("Personal preferences override"))}>
            <SettingsSwitchRow
              label={m(msg("Enable personal follow-ups"))}
              subtitle={m(msg("Override host defaults for your topics, alerts, and active hours."))}
              value={effectivePrefs.enabled}
              disabled={!canOperate || busy}
              onValueChange={(enabled) => setPrefsDraft({ ...effectivePrefs, enabled })}
            />
            <SettingsSwitchRow
              label={m(msg("Personal alerts"))}
              value={effectivePrefs.alerts}
              disabled={!canOperate || busy}
              onValueChange={(alerts) => setPrefsDraft({ ...effectivePrefs, alerts })}
            />
            <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
              <Text className="text-xs font-medium text-foreground">
                {m(msg("Personal topics"))}
              </Text>
              <View className="flex-row flex-wrap gap-1.5">
                {OPENBOT_FOLLOW_UP_TOPICS.map((topic) => (
                  <Button
                    key={topic}
                    size="compact"
                    tone={effectivePrefs.topics.includes(topic) ? "primary" : "secondary"}
                    label={m(TOPIC_LABELS[topic])}
                    disabled={!canOperate || busy}
                    onPress={() => togglePrefsTopic(topic)}
                  />
                ))}
              </View>
              <Text className="text-xs font-medium text-foreground">
                {m(msg("Personal timezone"))}
              </Text>
              <TextInput
                value={effectivePrefs.timezone}
                onChangeText={(timezone) => setPrefsDraft({ ...effectivePrefs, timezone })}
                placeholder="UTC"
                autoCapitalize="none"
                className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />
              <View className="flex-row gap-2">
                <View className="flex-1 gap-1">
                  <Text className="text-xs text-foreground-muted">
                    {m(msg("Start hour (0-23)"))}
                  </Text>
                  <TextInput
                    value={prefsStartHourDraft ?? String(effectivePrefs.startHour)}
                    onChangeText={setPrefsStartHourDraft}
                    keyboardType="number-pad"
                    placeholder="8"
                    className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                  />
                </View>
                <View className="flex-1 gap-1">
                  <Text className="text-xs text-foreground-muted">{m(msg("End hour (1-24)"))}</Text>
                  <TextInput
                    value={prefsEndHourDraft ?? String(effectivePrefs.endHour)}
                    onChangeText={setPrefsEndHourDraft}
                    keyboardType="number-pad"
                    placeholder="20"
                    className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                  />
                </View>
              </View>
              {!prefsHoursValid ? (
                <Text className="text-xs text-danger">
                  {m(msg("Start hour must be earlier than end hour."))}
                </Text>
              ) : null}
              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="compact"
                  tone="primary"
                  label={m(msg("Save preferences"))}
                  disabled={!canOperate || busy || !prefsDirty || !prefsHoursValid}
                  onPress={() => void handleSavePreferences(effectivePrefs)}
                />
                {prefsDirty ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Cancel"))}
                    disabled={busy}
                    onPress={() => {
                      setPrefsDraft(null);
                      setPrefsStartHourDraft(null);
                      setPrefsEndHourDraft(null);
                    }}
                  />
                ) : null}
                {snapshot.preferences ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Clear override"))}
                    disabled={!canOperate || busy}
                    onPress={() => void handleSavePreferences(null)}
                  />
                ) : null}
              </View>
            </View>
          </SettingsSection>
        </>
      ) : null}

      {tab === "assistance" ? (
        <>
          <SettingsSection title={m(msg("Proactive offers"))}>
            <View className="gap-2.5 px-4 py-3">
              <Text className="text-xs text-foreground-muted">
                {m(
                  msg`${{ reviews: assistance.usage.reviews }} reviews · ${{ investigations: assistance.usage.investigations }} investigations · ${{ tokens: assistance.usage.tokens }} tokens`,
                )}
              </Text>
              {assistance.issue ? (
                <Text className="text-xs text-danger">
                  {m(msg`Assistance paused: ${{ issue: assistance.issue }}`)}
                </Text>
              ) : null}
              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="compact"
                  tone="secondary"
                  label={creatingOffer ? m(msg("Cancel")) : m(msg("Create assistance offer"))}
                  disabled={!canOperate || busy}
                  onPress={() => setCreatingOffer((prev) => !prev)}
                />
              </View>

              {creatingOffer ? (
                <View className="gap-2 rounded-xl border border-border bg-subtle p-3">
                  <View className="flex-row flex-wrap gap-1.5">
                    {OPENBOT_ASSISTANCE_OFFER_KINDS.map((kind) => (
                      <Button
                        key={kind}
                        size="compact"
                        tone={offerKind === kind ? "primary" : "secondary"}
                        label={m(OFFER_KIND_LABELS[kind])}
                        onPress={() => setOfferKind(kind)}
                      />
                    ))}
                  </View>
                  <TextInput
                    value={offerMessage}
                    onChangeText={setOfferMessage}
                    placeholder={m(msg("Offer message"))}
                    multiline
                    className="min-h-14 rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                  />
                  <TextInput
                    value={offerDraft}
                    onChangeText={setOfferDraft}
                    placeholder={m(msg("Draft prompt or action"))}
                    multiline
                    className="min-h-14 rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                  />
                  <TextInput
                    value={offerEvidence}
                    onChangeText={setOfferEvidence}
                    placeholder={m(msg("Evidence (optional)"))}
                    className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                  />
                  <Button
                    size="compact"
                    tone="primary"
                    label={m(msg("Create offer"))}
                    disabled={!canOperate || busy || !offerMessage.trim() || !offerDraft.trim()}
                    onPress={() => void handleCreateOffer()}
                  />
                </View>
              ) : null}

              {offers.length === 0 ? (
                <Text className="text-xs text-foreground-muted">
                  {m(msg("No active proactive assistance offers."))}
                </Text>
              ) : (
                offers.map((offer) => (
                  <View
                    key={offer.id}
                    className="gap-1.5 rounded-xl border border-border bg-card p-3"
                  >
                    <Text className="text-xs font-medium uppercase text-foreground-muted">
                      {m(OFFER_KIND_LABELS[offer.kind])}
                    </Text>
                    <Text className="text-sm text-foreground">{offer.message}</Text>
                    {offer.draft ? (
                      <Text className="text-xs text-foreground-muted">{offer.draft}</Text>
                    ) : null}
                    <View className="flex-row flex-wrap gap-1.5 pt-1">
                      <Button
                        size="compact"
                        tone="primary"
                        label={m(msg("Accept"))}
                        disabled={!canOperate || busy}
                        onPress={() =>
                          void exec({
                            _tag: "assistanceOfferAction",
                            id: offer.id,
                            version: offer.version,
                            action: "accept",
                          })
                        }
                      />
                      <Button
                        size="compact"
                        tone="secondary"
                        label={offer.laterUntil ? m(msg("Resume")) : m(msg("Later"))}
                        disabled={!canOperate || busy}
                        onPress={() =>
                          void exec({
                            _tag: "assistanceOfferAction",
                            id: offer.id,
                            version: offer.version,
                            action: offer.laterUntil ? "resume" : "later",
                          })
                        }
                      />
                      <Button
                        size="compact"
                        tone="secondary"
                        label={m(msg("Dismiss"))}
                        disabled={!canOperate || busy}
                        onPress={() =>
                          void exec({
                            _tag: "assistanceOfferAction",
                            id: offer.id,
                            version: offer.version,
                            action: "dismiss",
                          })
                        }
                      />
                      <Button
                        size="compact"
                        tone="danger"
                        label={m(msg("Stop kind"))}
                        disabled={!canOperate || busy}
                        onPress={() =>
                          void exec({
                            _tag: "assistanceOfferAction",
                            id: offer.id,
                            version: offer.version,
                            action: "stop",
                          })
                        }
                      />
                    </View>
                  </View>
                ))
              )}
            </View>
          </SettingsSection>

          <SettingsSection title={m(msg("Assistance settings"))}>
            <View className="gap-3 px-4 py-3">
              {assistance.choices.length > 0 ? (
                <View className="gap-1.5">
                  <Text className="text-xs font-medium text-foreground">
                    {m(msg("Primary model & bot"))}
                  </Text>
                  <View className="flex-row flex-wrap gap-1.5">
                    <Button
                      size="compact"
                      tone={effectiveAssistance.selection === null ? "primary" : "secondary"}
                      label={m(msg("Off"))}
                      disabled={!canOperate || busy}
                      onPress={() =>
                        setAssistanceDraft({
                          ...effectiveAssistance,
                          agentId: null,
                          selection: null,
                        })
                      }
                    />
                    {assistance.choices.map((choice) => {
                      const selected =
                        effectiveAssistance.agentId === choice.agentId &&
                        effectiveAssistance.selection === choice.selection;
                      return (
                        <Button
                          key={`${choice.agentId}:${choice.selection}`}
                          size="compact"
                          tone={selected ? "primary" : "secondary"}
                          label={`${agentNameById.get(choice.agentId) ?? choice.agentId} · ${choice.model}`}
                          disabled={!canOperate || busy}
                          onPress={() =>
                            setAssistanceDraft({
                              ...effectiveAssistance,
                              agentId: choice.agentId,
                              selection: choice.selection,
                            })
                          }
                        />
                      );
                    })}
                  </View>
                </View>
              ) : null}

              <Text className="text-xs font-medium text-foreground">{m(msg("Frequency"))}</Text>
              <SegmentedControl<OpenBotAssistanceFrequency>
                selected={effectiveAssistance.frequency}
                onSelect={(frequency) => setAssistanceDraft({ ...effectiveAssistance, frequency })}
                options={OPENBOT_ASSISTANCE_FREQUENCIES.map((freq) => ({
                  value: freq,
                  label: m(FREQUENCY_LABELS[freq]),
                }))}
              />
            </View>
            <SettingsSwitchRow
              label={m(msg("Allow proactive contact"))}
              value={effectiveAssistance.contact}
              disabled={!canOperate || busy}
              onValueChange={(contact) => setAssistanceDraft({ ...effectiveAssistance, contact })}
            />
            <SettingsSwitchRow
              label={m(msg("Allow unpriced models"))}
              value={effectiveAssistance.allowUnpriced}
              disabled={!canOperate || busy}
              onValueChange={(allowUnpriced) =>
                setAssistanceDraft({ ...effectiveAssistance, allowUnpriced })
              }
            />
            <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
              <Text className="text-xs text-foreground-muted">
                {m(msg("Daily budget limit (cents)"))}
              </Text>
              <TextInput
                value={
                  dailyLimitDraft ??
                  (effectiveAssistance.dailyLimitCents === null
                    ? ""
                    : String(effectiveAssistance.dailyLimitCents))
                }
                onChangeText={setDailyLimitDraft}
                keyboardType="number-pad"
                placeholder={m(msg("Unlimited"))}
                className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />
              <Text className="text-xs text-foreground-muted">{m(msg("Reserve percent"))}</Text>
              <TextInput
                value={reserveDraft ?? String(effectiveAssistance.reservePercent)}
                onChangeText={setReserveDraft}
                keyboardType="number-pad"
                className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />
              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="compact"
                  tone="primary"
                  label={m(msg("Save assistance settings"))}
                  disabled={!canOperate || busy}
                  onPress={() => void handleSaveAssistanceSettings()}
                />
                {assistanceDraft !== null || dailyLimitDraft !== null || reserveDraft !== null ? (
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Cancel"))}
                    disabled={busy}
                    onPress={() => {
                      setAssistanceDraft(null);
                      setDailyLimitDraft(null);
                      setReserveDraft(null);
                    }}
                  />
                ) : null}
                <Button
                  size="compact"
                  tone="danger"
                  label={m(msg("Reset assistance"))}
                  disabled={!canOperate || busy}
                  onPress={() => {
                    Dialog.confirm({
                      title: m(msg("Reset proactive assistance?")),
                      message: m(msg("Clears stopped offer kinds, ratings, and quiet windows.")),
                      confirmText: m(msg("Reset")),
                      destructive: true,
                      onConfirm: () =>
                        void exec({ _tag: "resetAssistance", revision: assistance.revision }),
                    });
                  }}
                />
              </View>

              {assistance.account ? (
                <View className="gap-2 border-t border-border-subtle pt-3">
                  <Text className="text-xs font-medium text-foreground">
                    {m(msg("Shared account daily limit (cents)"))}
                  </Text>
                  <TextInput
                    value={
                      accountLimitDraft ??
                      (assistance.account.dailyLimitCents === null
                        ? ""
                        : String(assistance.account.dailyLimitCents))
                    }
                    onChangeText={setAccountLimitDraft}
                    keyboardType="number-pad"
                    placeholder={m(msg("Unlimited"))}
                    className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
                  />
                  <Button
                    size="compact"
                    tone="secondary"
                    label={m(msg("Save account limit"))}
                    disabled={!canOperate || busy || accountLimitDraft === null}
                    onPress={() => void handleSaveAccountLimit()}
                  />
                </View>
              ) : null}
            </View>
          </SettingsSection>

          {assistance.routines.length > 0 ? (
            <SettingsSection title={m(msg("Independent routines"))}>
              <View className="gap-2.5 px-4 py-3">
                <Text className="text-xs text-foreground-muted">
                  {m(
                    msg("Scheduled routines on this bot run independently of proactive check-ins."),
                  )}
                </Text>
                {assistance.routines.map((routine) => (
                  <View
                    key={routine.id}
                    className="gap-1 rounded-xl border border-border bg-card p-3"
                  >
                    <Text className="text-sm font-medium text-foreground">{routine.name}</Text>
                    <Text className="text-xs text-foreground-muted">
                      {routine.expression
                        ? `${routine.id} · ${routine.expression} · ${routine.timezone}`
                        : `${routine.id} · ${routine.timezone}`}
                    </Text>
                    <Text className="text-xs text-foreground-muted">
                      {m(msg`Next run: ${{ date: formatShortTime(routine.nextRunAt) }}`)}
                    </Text>
                  </View>
                ))}
              </View>
            </SettingsSection>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_ASSISTANCE_FREQUENCIES,
  OPENBOT_ASSISTANCE_OFFER_KINDS,
  OPENBOT_FOLLOW_UP_STATES,
  OPENBOT_FOLLOW_UP_TOPICS,
  type OpenBotAssistanceFrequency,
  type OpenBotAssistanceOffer,
  type OpenBotAssistanceOfferAction,
  type OpenBotAssistanceOfferKind,
  type OpenBotAssistanceSettings,
  type OpenBotFollowUpItem,
  type OpenBotFollowUpItemAction,
  type OpenBotFollowUpPreferences,
  type OpenBotFollowUpSettings,
  type OpenBotFollowUpState,
  type OpenBotFollowUpTopic,
  type OpenBotFollowUpsAction,
} from "@t3tools/contracts/openbotFollowUps";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type FollowUpsTab = "items" | "watches" | "assistance" | "settings";

function formatShortTime(iso: string | null): string {
  if (!iso) return "-";
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return iso;
  return new Date(parsed).toLocaleString();
}

function parseIntClamped(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(max, Math.max(min, parsed));
}

function snoozeIsoAfterHours(hours: number): string {
  return new Date(Date.now() + hours * 3_600_000).toISOString();
}

export function BotFollowUps({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  return (
    <GroupedSection title={m(msg("Follow-Ups & Proactivity"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <FollowUpsContent environmentId={environmentId} />
      </View>
    </GroupedSection>
  );
}

function FollowUpsContent({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const theme = useTheme();
  const snapshotResult = useAtomValue(
    serverEnvironment.openbotFollowUps({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotFollowUpsAction.permissionAtom(environmentId),
  );

  const [tab, setTab] = useState<FollowUpsTab>("items");
  const [stateFilter, setStateFilter] = useState<OpenBotFollowUpState>("open");
  const [busy, setBusy] = useState(false);
  const [formRev, setFormRev] = useState(0);

  // Create item state
  const [creatingItem, setCreatingItem] = useState(false);
  const [newItemAgentId, setNewItemAgentId] = useState("");
  const [newItemTopic, setNewItemTopic] = useState<OpenBotFollowUpTopic>("commitment");
  const [newItemTitle, setNewItemTitle] = useState("");
  const [newItemReason, setNewItemReason] = useState("");
  const [newItemDraft, setNewItemDraft] = useState("");
  const [newItemDueAt, setNewItemDueAt] = useState("");
  const [newItemPinned, setNewItemPinned] = useState(false);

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

  // Drafts for settings, personal preferences & assistance settings
  const [settingsDraft, setSettingsDraft] = useState<OpenBotFollowUpSettings | null>(null);
  const [startHourText, setStartHourText] = useState<string | null>(null);
  const [endHourText, setEndHourText] = useState<string | null>(null);
  const [prefsDraft, setPrefsDraft] = useState<OpenBotFollowUpPreferences | null>(null);
  const [prefsStartHourText, setPrefsStartHourText] = useState<string | null>(null);
  const [prefsEndHourText, setPrefsEndHourText] = useState<string | null>(null);
  const [assistanceDraft, setAssistanceDraft] = useState<OpenBotAssistanceSettings | null>(null);
  const [dailyLimitText, setDailyLimitText] = useState<string | null>(null);
  const [reservePercentText, setReservePercentText] = useState<string | null>(null);
  const [accountLimitText, setAccountLimitText] = useState<string | null>(null);

  if (AsyncResult.isFailure(snapshotResult)) {
    return (
      <Text color={theme.danger} fontSize={13}>
        {m(msg("Could not load follow-ups."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshotResult)) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Loading…"))}
      </Text>
    );
  }

  const snapshot = snapshotResult.value;
  const agentName = (agentId: string) =>
    snapshot.agents.find((agent) => agent.id === agentId)?.name ?? agentId;

  const topicLabel = (topic: OpenBotFollowUpTopic) => {
    switch (topic) {
      case "commitment":
        return m(msg("Commitment"));
      case "waiting":
        return m(msg("Waiting"));
      case "goal":
        return m(msg("Goal"));
      case "idea":
        return m(msg("Idea"));
    }
  };

  const stateLabel = (state: OpenBotFollowUpState) => {
    switch (state) {
      case "open":
        return m(msg("Open"));
      case "done":
        return m(msg("Done"));
      case "dismissed":
        return m(msg("Dismissed"));
    }
  };

  const offerKindLabel = (kind: OpenBotAssistanceOfferKind) => {
    switch (kind) {
      case "conflict":
        return m(msg("Conflict"));
      case "unblocked":
        return m(msg("Unblocked"));
      case "nextStep":
        return m(msg("Next step"));
    }
  };

  const frequencyLabel = (frequency: OpenBotAssistanceFrequency) => {
    switch (frequency) {
      case "quiet":
        return m(msg("Quiet"));
      case "normal":
        return m(msg("Normal"));
      case "active":
        return m(msg("Active"));
    }
  };

  const dispatch = async (input: OpenBotFollowUpsAction) => {
    setBusy(true);
    const res = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotFollowUpsAction, {
      environmentId,
      input,
    });
    setBusy(false);
    if (res._tag !== "Success") {
      reportOpenBotFailure(m(msg("Follow-Ups")), res, m);
      return null;
    }
    return res.value;
  };

  const openItemsCount = snapshot.items.filter((item) => item.state === "open").length;
  const offersCount = snapshot.assistance.offers.length;
  const visibleItems = snapshot.items.filter((item) => item.state === stateFilter);

  const effectiveSettings = settingsDraft ?? snapshot.settings;
  const effectiveAssistance = assistanceDraft ?? snapshot.assistance.settings;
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
  const resolvedPrefsStartHour =
    prefsStartHourText !== null
      ? (parseIntClamped(prefsStartHourText, 0, 23) ?? effectivePrefs.startHour)
      : effectivePrefs.startHour;
  const resolvedPrefsEndHour =
    prefsEndHourText !== null
      ? (parseIntClamped(prefsEndHourText, 1, 24) ?? effectivePrefs.endHour)
      : effectivePrefs.endHour;
  const prefsHoursValid = resolvedPrefsStartHour < resolvedPrefsEndHour;
  const prefsDirty =
    prefsDraft !== null || prefsStartHourText !== null || prefsEndHourText !== null;
  const effectiveNewAgentId = snapshot.agents.some((agent) => agent.id === newItemAgentId)
    ? newItemAgentId
    : (snapshot.agents[0]?.id ?? "");

  const handleCreateItem = async () => {
    const title = newItemTitle.trim();
    if (!title || !effectiveNewAgentId) return;
    const res = await dispatch({
      _tag: "createItem",
      agentId: effectiveNewAgentId,
      topic: newItemTopic,
      title,
      reason: newItemReason.trim(),
      ...(newItemDraft.trim() ? { draft: newItemDraft.trim() } : {}),
      ...(newItemDueAt.trim() ? { dueAt: newItemDueAt.trim() } : {}),
      pinned: newItemPinned,
    });
    if (res) {
      setNewItemTitle("");
      setNewItemReason("");
      setNewItemDraft("");
      setNewItemDueAt("");
      setNewItemPinned(false);
      setCreatingItem(false);
      setFormRev((r) => r + 1);
    }
  };

  const runItemAction = (id: string, action: OpenBotFollowUpItemAction) => {
    void dispatch({ _tag: "itemAction", id, action });
  };

  const handleSaveEdit = async (item: OpenBotFollowUpItem) => {
    const title = editTitle.trim();
    if (!title) return;
    const res = await dispatch({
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

  const handleDeleteItem = async (item: OpenBotFollowUpItem) => {
    const confirmed = await confirmAlert({
      title: m(msg("Delete follow-up?")),
      message: item.title,
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    await dispatch({ _tag: "deleteItem", id: item.id });
  };

  const handleWatchPull = async () => {
    const repo = watchRepo.trim();
    const number = parseIntClamped(watchNumber, 1, 999_999_999);
    if (!repo || number === null) return;
    const res = await dispatch({
      _tag: "watchPull",
      repo,
      number,
      ...(watchAgentId ? { agentId: watchAgentId } : {}),
    });
    if (res) {
      setWatchRepo("");
      setWatchNumber("");
      setFormRev((r) => r + 1);
    }
  };

  const runOfferAction = (offer: OpenBotAssistanceOffer, action: OpenBotAssistanceOfferAction) => {
    void dispatch({
      _tag: "assistanceOfferAction",
      id: offer.id,
      version: offer.version,
      action,
    });
  };

  const handleCreateOffer = async () => {
    const message = offerMessage.trim();
    const draft = offerDraft.trim();
    if (!message || !draft) return;
    const res = await dispatch({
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
      setFormRev((r) => r + 1);
    }
  };

  const handleSaveSettings = async () => {
    const startHour =
      startHourText !== null
        ? (parseIntClamped(startHourText, 0, 23) ?? effectiveSettings.startHour)
        : effectiveSettings.startHour;
    const endHour =
      endHourText !== null
        ? (parseIntClamped(endHourText, 1, 24) ?? effectiveSettings.endHour)
        : effectiveSettings.endHour;
    const res = await dispatch({
      _tag: "updateSettings",
      settings: {
        ...effectiveSettings,
        startHour,
        endHour,
      },
      revision: snapshot.revision,
    });
    if (res) {
      setSettingsDraft(null);
      setStartHourText(null);
      setEndHourText(null);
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
    const res = await dispatch({
      _tag: "updatePreferences",
      preferences: payload,
    });
    if (res) {
      setPrefsDraft(null);
      setPrefsStartHourText(null);
      setPrefsEndHourText(null);
      setFormRev((r) => r + 1);
    }
  };

  const togglePrefsTopic = (topic: OpenBotFollowUpTopic) => {
    const currentTopics = effectivePrefs.topics;
    const next = currentTopics.includes(topic)
      ? currentTopics.length > 1
        ? currentTopics.filter((item) => item !== topic)
        : currentTopics
      : [...currentTopics, topic];
    setPrefsDraft({ ...effectivePrefs, topics: next });
  };

  const handleSaveAccountLimit = async () => {
    if (!snapshot.assistance.account) return;
    const raw =
      accountLimitText ??
      (snapshot.assistance.account.dailyLimitCents === null
        ? ""
        : String(snapshot.assistance.account.dailyLimitCents));
    const dailyLimitCents = raw.trim() === "" ? null : parseIntClamped(raw, 1, 1_000_000);
    const res = await dispatch({
      _tag: "updateAssistanceAccountLimit",
      dailyLimitCents,
      revision: snapshot.assistance.revision,
      accountRevision: snapshot.assistance.account.revision,
    });
    if (res) {
      setAccountLimitText(null);
    }
  };

  const handleSaveAssistanceSettings = async () => {
    const dailyLimitCents =
      dailyLimitText !== null
        ? dailyLimitText.trim() === ""
          ? null
          : parseIntClamped(dailyLimitText, 1, 1_000_000)
        : effectiveAssistance.dailyLimitCents;
    const reservePercent =
      reservePercentText !== null
        ? (parseIntClamped(reservePercentText, 0, 100) ?? effectiveAssistance.reservePercent)
        : effectiveAssistance.reservePercent;
    const res = await dispatch({
      _tag: "updateAssistanceSettings",
      settings: {
        ...effectiveAssistance,
        dailyLimitCents,
        reservePercent,
      },
      revision: snapshot.assistance.revision,
    });
    if (res) {
      setAssistanceDraft(null);
      setDailyLimitText(null);
      setReservePercentText(null);
    }
  };

  const handleForgetAll = async () => {
    const confirmed = await confirmAlert({
      title: m(msg("Forget all follow-ups?")),
      message: m(msg("Removes all tracked follow-up items and history.")),
      confirmTitle: m(msg("Forget all")),
      destructive: true,
    });
    if (!confirmed) return;
    await dispatch({ _tag: "forgetAll", revision: snapshot.revision });
  };

  const handleResetAssistance = async () => {
    const confirmed = await confirmAlert({
      title: m(msg("Reset proactive assistance?")),
      message: m(msg("Clears stopped offer kinds, ratings, and quiet windows.")),
      confirmTitle: m(msg("Reset")),
      destructive: true,
    });
    if (!confirmed) return;
    await dispatch({ _tag: "resetAssistance", revision: snapshot.assistance.revision });
  };

  const toggleSettingsTopic = (topic: OpenBotFollowUpTopic) => {
    const currentTopics = effectiveSettings.topics;
    const next = currentTopics.includes(topic)
      ? currentTopics.length > 1
        ? currentTopics.filter((item) => item !== topic)
        : currentTopics
      : [...currentTopics, topic];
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

  return (
    <View layout={{ gap: 10 }}>
      <View layout={{ gap: 6, padding: 10 }} style={{ background: theme.subtle, cornerRadius: 10 }}>
        <View
          layout={{
            flexDirection: "row",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <View layout={{ flex: 1, gap: 2 }}>
            <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
              {snapshot.settings.enabled
                ? m(msg("Proactivity active"))
                : m(msg("Proactivity paused"))}
            </Text>
            <Text color={theme.secondary} fontSize={12}>
              {m(
                msg`${{ open: openItemsCount }} open · ${{ offers: offersCount }} offers · ${{ reviews: snapshot.reviewsToday }} reviews today`,
              )}
            </Text>
            <Text color={theme.secondary} fontSize={11}>
              {`${m(msg("Last check"))}: ${formatShortTime(snapshot.lastCheckedAt)} · ${m(msg("Next"))}: ${formatShortTime(snapshot.nextCheckAt)}`}
            </Text>
          </View>
          {canManage ? (
            <Button
              compact
              tone="primary"
              disabled={busy || snapshot.reviewing}
              label={snapshot.reviewing ? m(msg("Reviewing…")) : m(msg("Review now"))}
              onPress={() => void dispatch({ _tag: "reviewNow" })}
            />
          ) : null}
        </View>
        {snapshot.issue ? (
          <Text color={theme.danger} fontSize={12}>
            {m(msg`Follow-up review issue: ${{ issue: snapshot.issue }}`)}
          </Text>
        ) : null}
        {snapshot.assistance.issue ? (
          <Text color={theme.danger} fontSize={12}>
            {m(msg`Assistance issue: ${{ issue: snapshot.assistance.issue }}`)}
          </Text>
        ) : null}
      </View>

      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {(
          [
            { id: "items", label: `${m(msg("Items"))} (${openItemsCount})` },
            { id: "watches", label: `${m(msg("PRs"))} (${snapshot.watches.length})` },
            { id: "assistance", label: `${m(msg("Assistance"))} (${offersCount})` },
            { id: "settings", label: m(msg("Settings")) },
          ] as const
        ).map((entry) => (
          <Button
            key={entry.id}
            compact
            tone={tab === entry.id ? "primary" : "secondary"}
            label={entry.label}
            onPress={() => setTab(entry.id)}
          />
        ))}
      </View>

      {tab === "items" ? (
        <View layout={{ gap: 8 }}>
          <SegmentedControl
            selected={stateFilter}
            onSelect={setStateFilter}
            options={OPENBOT_FOLLOW_UP_STATES.map((state) => ({
              value: state,
              label: `${stateLabel(state)} (${snapshot.items.filter((i) => i.state === state).length})`,
            }))}
          />

          {canManage ? (
            <Button
              compact
              tone="secondary"
              label={creatingItem ? m(msg("Cancel")) : m(msg("New follow-up"))}
              onPress={() => setCreatingItem((prev) => !prev)}
            />
          ) : null}

          {creatingItem && canManage ? (
            <View
              key={`fu-create-${formRev}`}
              layout={{ gap: 8, padding: 10 }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                {m(msg("Add follow-up item"))}
              </Text>
              {snapshot.agents.length > 0 ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  {snapshot.agents.map((agent) => (
                    <Button
                      key={agent.id}
                      compact
                      tone={effectiveNewAgentId === agent.id ? "primary" : "secondary"}
                      label={agent.name}
                      onPress={() => setNewItemAgentId(agent.id)}
                    />
                  ))}
                </View>
              ) : null}
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {OPENBOT_FOLLOW_UP_TOPICS.map((topic) => (
                  <Button
                    key={topic}
                    compact
                    tone={newItemTopic === topic ? "primary" : "secondary"}
                    label={topicLabel(topic)}
                    onPress={() => setNewItemTopic(topic)}
                  />
                ))}
              </View>
              <TextInput
                defaultValue={newItemTitle}
                placeholder={m(msg("Title"))}
                onTextChanged={(e) => setNewItemTitle(e.text)}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={newItemReason}
                placeholder={m(msg("Reason / context"))}
                onTextChanged={(e) => setNewItemReason(e.text)}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={newItemDraft}
                placeholder={m(msg("Suggested draft reply (optional)"))}
                multiline
                onTextChanged={(e) => setNewItemDraft(e.text)}
                layout={{ minHeight: 44 }}
              />
              <TextInput
                defaultValue={newItemDueAt}
                placeholder={m(msg("Due date ISO (optional, e.g. 2026-05-01T09:00:00Z)"))}
                onTextChanged={(e) => setNewItemDueAt(e.text)}
                layout={{ minHeight: 34 }}
              />
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={12}>
                  {m(msg("Pin item"))}
                </Text>
                <Button
                  compact
                  tone={newItemPinned ? "primary" : "secondary"}
                  label={newItemPinned ? m(msg("Pinned")) : m(msg("Unpinned"))}
                  onPress={() => setNewItemPinned((prev) => !prev)}
                />
              </View>
              <Button
                compact
                tone="primary"
                disabled={busy || !newItemTitle.trim() || !effectiveNewAgentId}
                label={m(msg("Create follow-up"))}
                onPress={() => void handleCreateItem()}
              />
            </View>
          ) : null}

          {visibleItems.length === 0 ? (
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("No follow-ups in this view."))}
            </Text>
          ) : (
            visibleItems.map((item) => {
              const isEditing = editingItemId === item.id;
              const isSnoozing = snoozeTargetId === item.id;
              const isSnoozed = item.snoozedUntil !== null;
              return (
                <View
                  key={item.id}
                  layout={{ gap: 6, padding: 10 }}
                  style={{ background: theme.subtle, cornerRadius: 10 }}
                >
                  <View
                    layout={{
                      flexDirection: "row",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                    }}
                  >
                    <Text
                      color={theme.foreground}
                      fontSize={13}
                      fontWeight="semibold"
                      numberOfLines={2}
                      layout={{ flex: 1 }}
                    >
                      {`${item.pinned ? "📌 " : ""}${item.title}`}
                    </Text>
                    <Text color={theme.secondary} fontSize={11}>
                      {`${topicLabel(item.topic)} · ${item.source}`}
                    </Text>
                  </View>
                  <Text color={theme.secondary} fontSize={11}>
                    {`${agentName(item.agentId)}${item.dueAt ? ` · ${m(msg("Due"))}: ${formatShortTime(item.dueAt)}` : ""}${isSnoozed ? ` · ${m(msg("Snoozed until"))}: ${formatShortTime(item.snoozedUntil)}` : ""}`}
                  </Text>
                  {item.reason ? (
                    <Text color={theme.foreground} fontSize={12} numberOfLines={0}>
                      {item.reason}
                    </Text>
                  ) : null}
                  {item.evidence ? (
                    <Text color={theme.secondary} fontSize={11} numberOfLines={0}>
                      {item.evidence}
                    </Text>
                  ) : null}
                  {item.draft ? (
                    <View
                      layout={{ padding: 8 }}
                      style={{ background: theme.screen, cornerRadius: 8 }}
                    >
                      <Text color={theme.foreground} fontSize={12} numberOfLines={0}>
                        {item.draft}
                      </Text>
                    </View>
                  ) : null}

                  {isEditing ? (
                    <View layout={{ gap: 6 }}>
                      <TextInput
                        defaultValue={editTitle}
                        placeholder={m(msg("Title"))}
                        onTextChanged={(e) => setEditTitle(e.text)}
                        layout={{ minHeight: 34 }}
                      />
                      <TextInput
                        defaultValue={editDueAt}
                        placeholder={m(msg("Due ISO (blank to clear)"))}
                        onTextChanged={(e) => setEditDueAt(e.text)}
                        layout={{ minHeight: 34 }}
                      />
                      <View layout={{ flexDirection: "row", gap: 6 }}>
                        <Button
                          compact
                          tone="primary"
                          disabled={busy || !editTitle.trim()}
                          label={m(msg("Save"))}
                          onPress={() => void handleSaveEdit(item)}
                        />
                        <Button
                          compact
                          tone="secondary"
                          label={m(msg("Cancel"))}
                          onPress={() => setEditingItemId(null)}
                        />
                      </View>
                    </View>
                  ) : null}

                  {isSnoozing ? (
                    <View layout={{ gap: 6 }}>
                      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label={m(msg("+2 hours"))}
                          onPress={() =>
                            void dispatch({
                              _tag: "snoozeItem",
                              id: item.id,
                              until: snoozeIsoAfterHours(2),
                            }).then((res) => {
                              if (res) setSnoozeTargetId(null);
                            })
                          }
                        />
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label={m(msg("Tomorrow"))}
                          onPress={() =>
                            void dispatch({
                              _tag: "snoozeItem",
                              id: item.id,
                              until: snoozeIsoAfterHours(24),
                            }).then((res) => {
                              if (res) setSnoozeTargetId(null);
                            })
                          }
                        />
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label={m(msg("Next week"))}
                          onPress={() =>
                            void dispatch({
                              _tag: "snoozeItem",
                              id: item.id,
                              until: snoozeIsoAfterHours(24 * 7),
                            }).then((res) => {
                              if (res) setSnoozeTargetId(null);
                            })
                          }
                        />
                      </View>
                      <View layout={{ flexDirection: "row", gap: 6 }}>
                        <TextInput
                          defaultValue={snoozeCustomUntil}
                          placeholder={m(msg("ISO timestamp"))}
                          onTextChanged={(e) => setSnoozeCustomUntil(e.text)}
                          layout={{ flex: 1, minHeight: 34 }}
                        />
                        <Button
                          compact
                          tone="primary"
                          disabled={busy || !snoozeCustomUntil.trim()}
                          label={m(msg("Snooze"))}
                          onPress={() =>
                            void dispatch({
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

                  {canManage ? (
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      {item.state === "open" ? (
                        <>
                          {item.draft ? (
                            <Button
                              compact
                              tone="primary"
                              disabled={busy}
                              label={m(msg("Accept draft"))}
                              onPress={() => runItemAction(item.id, "accept")}
                            />
                          ) : null}
                          <Button
                            compact
                            tone="primary"
                            disabled={busy}
                            label={m(msg("Done"))}
                            onPress={() => runItemAction(item.id, "done")}
                          />
                          <Button
                            compact
                            tone="secondary"
                            disabled={busy}
                            label={m(msg("Dismiss"))}
                            onPress={() => runItemAction(item.id, "dismiss")}
                          />
                          <Button
                            compact
                            tone="secondary"
                            disabled={busy}
                            label={item.pinned ? m(msg("Unpin")) : m(msg("Pin"))}
                            onPress={() => runItemAction(item.id, item.pinned ? "unpin" : "pin")}
                          />
                          {isSnoozed ? (
                            <Button
                              compact
                              tone="secondary"
                              disabled={busy}
                              label={m(msg("Unsnooze"))}
                              onPress={() => runItemAction(item.id, "unsnooze")}
                            />
                          ) : (
                            <Button
                              compact
                              tone="secondary"
                              disabled={busy}
                              label={isSnoozing ? m(msg("Close snooze")) : m(msg("Snooze"))}
                              onPress={() => setSnoozeTargetId(isSnoozing ? null : item.id)}
                            />
                          )}
                        </>
                      ) : (
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label={m(msg("Reopen"))}
                          onPress={() => runItemAction(item.id, "reopen")}
                        />
                      )}
                      <Button
                        compact
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Edit"))}
                        onPress={() => {
                          setEditingItemId(isEditing ? null : item.id);
                          setEditTitle(item.title);
                          setEditDueAt(item.dueAt ?? "");
                        }}
                      />
                      {item.previous ? (
                        <Button
                          compact
                          tone="secondary"
                          disabled={busy}
                          label={m(msg("Undo"))}
                          onPress={() =>
                            void dispatch({
                              _tag: "undoItem",
                              id: item.id,
                              updatedAt: item.updatedAt,
                            })
                          }
                        />
                      ) : null}
                      <Button
                        compact
                        tone="danger"
                        disabled={busy}
                        label={m(msg("Delete"))}
                        onPress={() => void handleDeleteItem(item)}
                      />
                    </View>
                  ) : null}
                </View>
              );
            })
          )}
        </View>
      ) : null}

      {tab === "watches" ? (
        <View layout={{ gap: 8 }}>
          {canManage ? (
            <View
              key={`fu-watch-${formRev}`}
              layout={{ gap: 8, padding: 10 }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                {m(msg("Watch pull request"))}
              </Text>
              <TextInput
                defaultValue={watchRepo}
                placeholder={m(msg("Repository (owner/repo)"))}
                onTextChanged={(e) => setWatchRepo(e.text)}
                layout={{ minHeight: 34 }}
              />
              <TextInput
                defaultValue={watchNumber}
                placeholder={m(msg("PR number"))}
                onTextChanged={(e) => setWatchNumber(e.text)}
                layout={{ minHeight: 34 }}
              />
              {snapshot.agents.length > 0 ? (
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <Button
                    compact
                    tone={watchAgentId === "" ? "primary" : "secondary"}
                    label={m(msg("Auto bot"))}
                    onPress={() => setWatchAgentId("")}
                  />
                  {snapshot.agents.map((agent) => (
                    <Button
                      key={agent.id}
                      compact
                      tone={watchAgentId === agent.id ? "primary" : "secondary"}
                      label={agent.name}
                      onPress={() => setWatchAgentId(agent.id)}
                    />
                  ))}
                </View>
              ) : null}
              <Button
                compact
                tone="primary"
                disabled={
                  busy || !watchRepo.trim() || parseIntClamped(watchNumber, 1, 999_999_999) === null
                }
                label={m(msg("Watch PR"))}
                onPress={() => void handleWatchPull()}
              />
            </View>
          ) : null}

          {snapshot.watches.length === 0 ? (
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("No pull requests being watched."))}
            </Text>
          ) : (
            snapshot.watches.map((watch) => (
              <View
                key={`${watch.repo}#${watch.number}`}
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: 8,
                  padding: 10,
                }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                <View layout={{ flex: 1, gap: 2 }}>
                  <Text color={theme.foreground} fontSize={13} fontWeight="medium">
                    {`${watch.repo}#${watch.number}`}
                  </Text>
                  <Text color={theme.secondary} fontSize={11}>
                    {`${m(msg("Next check"))}: ${formatShortTime(watch.nextCheck)}`}
                  </Text>
                </View>
                {canManage ? (
                  <Button
                    compact
                    tone="danger"
                    disabled={busy}
                    label={m(msg("Unwatch"))}
                    onPress={() =>
                      void dispatch({
                        _tag: "unwatchPull",
                        repo: watch.repo,
                        number: watch.number,
                      })
                    }
                  />
                ) : null}
              </View>
            ))
          )}

          {snapshot.unwatched.length > 0 ? (
            <View layout={{ gap: 6 }}>
              <Text color={theme.secondary} fontSize={12} fontWeight="semibold">
                {m(msg("Recently unwatched"))}
              </Text>
              {snapshot.unwatched.map((pull) => (
                <View
                  key={`unwatched-${pull.repo}#${pull.number}`}
                  layout={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    padding: 8,
                  }}
                  style={{ background: theme.subtle, cornerRadius: 8 }}
                >
                  <Text color={theme.secondary} fontSize={12}>
                    {`${pull.repo}#${pull.number}`}
                  </Text>
                  {canManage ? (
                    <Button
                      compact
                      tone="secondary"
                      disabled={busy}
                      label={m(msg("Watch again"))}
                      onPress={() =>
                        void dispatch({
                          _tag: "watchPull",
                          repo: pull.repo,
                          number: pull.number,
                        })
                      }
                    />
                  ) : null}
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {tab === "assistance" ? (
        <View layout={{ gap: 10 }}>
          <View
            layout={{ gap: 4, padding: 10 }}
            style={{ background: theme.subtle, cornerRadius: 10 }}
          >
            <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
              {m(msg("Proactive Assistance"))}
            </Text>
            <Text color={theme.secondary} fontSize={12}>
              {m(
                msg`${{ reviews: snapshot.assistance.usage.reviews }} reviews · ${{ investigations: snapshot.assistance.usage.investigations }} investigations · ${{ tokens: snapshot.assistance.usage.tokens }} tokens`,
              )}
            </Text>
            <Text color={theme.secondary} fontSize={11}>
              {`${m(msg("Last check"))}: ${formatShortTime(snapshot.assistance.lastCheckedAt)} · ${m(msg("Resets"))}: ${formatShortTime(snapshot.assistance.usage.resetAt)}`}
            </Text>
          </View>

          {canManage ? (
            <Button
              compact
              tone="secondary"
              label={creatingOffer ? m(msg("Cancel")) : m(msg("Create assistance offer"))}
              onPress={() => setCreatingOffer((prev) => !prev)}
            />
          ) : null}

          {creatingOffer && canManage ? (
            <View
              key={`fu-offer-${formRev}`}
              layout={{ gap: 8, padding: 10 }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {OPENBOT_ASSISTANCE_OFFER_KINDS.map((kind) => (
                  <Button
                    key={kind}
                    compact
                    tone={offerKind === kind ? "primary" : "secondary"}
                    label={offerKindLabel(kind)}
                    onPress={() => setOfferKind(kind)}
                  />
                ))}
              </View>
              <TextInput
                defaultValue={offerMessage}
                placeholder={m(msg("Offer message"))}
                multiline
                onTextChanged={(e) => setOfferMessage(e.text)}
                layout={{ minHeight: 44 }}
              />
              <TextInput
                defaultValue={offerDraft}
                placeholder={m(msg("Draft prompt or action"))}
                multiline
                onTextChanged={(e) => setOfferDraft(e.text)}
                layout={{ minHeight: 44 }}
              />
              <TextInput
                defaultValue={offerEvidence}
                placeholder={m(msg("Evidence (optional)"))}
                onTextChanged={(e) => setOfferEvidence(e.text)}
                layout={{ minHeight: 34 }}
              />
              <Button
                compact
                tone="primary"
                disabled={busy || !offerMessage.trim() || !offerDraft.trim()}
                label={m(msg("Create offer"))}
                onPress={() => void handleCreateOffer()}
              />
            </View>
          ) : null}

          {snapshot.assistance.offers.length === 0 ? (
            <Text color={theme.secondary} fontSize={12}>
              {m(msg("No active assistance offers."))}
            </Text>
          ) : (
            snapshot.assistance.offers.map((offer) => (
              <View
                key={offer.id}
                layout={{ gap: 6, padding: 10 }}
                style={{ background: theme.subtle, cornerRadius: 10 }}
              >
                <View
                  layout={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <Text color={theme.primaryText} fontSize={12} fontWeight="semibold">
                    {offerKindLabel(offer.kind)}
                  </Text>
                  <Text color={theme.secondary} fontSize={11}>
                    {offer.laterUntil
                      ? `${m(msg("Deferred until"))}: ${formatShortTime(offer.laterUntil)}`
                      : `${m(msg("Expires"))}: ${formatShortTime(offer.expiresAt)}`}
                  </Text>
                </View>
                <Text color={theme.foreground} fontSize={13} numberOfLines={0}>
                  {offer.message}
                </Text>
                <View layout={{ padding: 8 }} style={{ background: theme.screen, cornerRadius: 8 }}>
                  <Text color={theme.secondary} fontSize={12} numberOfLines={0}>
                    {offer.draft}
                  </Text>
                </View>
                {canManage ? (
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    <Button
                      compact
                      tone="primary"
                      disabled={busy}
                      label={m(msg("Accept"))}
                      onPress={() => runOfferAction(offer, "accept")}
                    />
                    {offer.laterUntil ? (
                      <Button
                        compact
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Resume"))}
                        onPress={() => runOfferAction(offer, "resume")}
                      />
                    ) : (
                      <Button
                        compact
                        tone="secondary"
                        disabled={busy}
                        label={m(msg("Later"))}
                        onPress={() => runOfferAction(offer, "later")}
                      />
                    )}
                    <Button
                      compact
                      tone="secondary"
                      disabled={busy}
                      label={m(msg("Dismiss"))}
                      onPress={() => runOfferAction(offer, "dismiss")}
                    />
                    <Button
                      compact
                      tone="danger"
                      disabled={busy}
                      label={m(msg("Stop kind"))}
                      onPress={() => runOfferAction(offer, "stop")}
                    />
                  </View>
                ) : null}
              </View>
            ))
          )}

          {canManage ? (
            <View
              layout={{ gap: 8, padding: 10 }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                {m(msg("Assistance settings"))}
              </Text>
              <SegmentedControl
                selected={effectiveAssistance.frequency}
                onSelect={(frequency) => setAssistanceDraft({ ...effectiveAssistance, frequency })}
                options={OPENBOT_ASSISTANCE_FREQUENCIES.map((freq) => ({
                  value: freq,
                  label: frequencyLabel(freq),
                }))}
              />
              {snapshot.assistance.choices.length > 0 ? (
                <View layout={{ gap: 4 }}>
                  <Text color={theme.secondary} fontSize={12}>
                    {m(msg("Model & bot choice"))}
                  </Text>
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    <Button
                      compact
                      tone={effectiveAssistance.selection === null ? "primary" : "secondary"}
                      label={m(msg("Off"))}
                      onPress={() =>
                        setAssistanceDraft({
                          ...effectiveAssistance,
                          agentId: null,
                          selection: null,
                        })
                      }
                    />
                    {snapshot.assistance.choices.map((choice) => {
                      const selected =
                        effectiveAssistance.agentId === choice.agentId &&
                        effectiveAssistance.selection === choice.selection;
                      return (
                        <Button
                          key={`${choice.agentId}:${choice.selection}`}
                          compact
                          tone={selected ? "primary" : "secondary"}
                          label={`${agentName(choice.agentId)} · ${choice.model}`}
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
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={12}>
                  {m(msg("Allow proactive contact"))}
                </Text>
                <Button
                  compact
                  tone={effectiveAssistance.contact ? "primary" : "secondary"}
                  label={effectiveAssistance.contact ? m(msg("On")) : m(msg("Off"))}
                  onPress={() =>
                    setAssistanceDraft({
                      ...effectiveAssistance,
                      contact: !effectiveAssistance.contact,
                    })
                  }
                />
              </View>
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={12}>
                  {m(msg("Allow unpriced models"))}
                </Text>
                <Button
                  compact
                  tone={effectiveAssistance.allowUnpriced ? "primary" : "secondary"}
                  label={effectiveAssistance.allowUnpriced ? m(msg("On")) : m(msg("Off"))}
                  onPress={() =>
                    setAssistanceDraft({
                      ...effectiveAssistance,
                      allowUnpriced: !effectiveAssistance.allowUnpriced,
                    })
                  }
                />
              </View>
              <View layout={{ flexDirection: "row", gap: 8 }}>
                <View layout={{ flex: 1, gap: 4 }}>
                  <Text color={theme.secondary} fontSize={11}>
                    {m(msg("Daily limit (cents)"))}
                  </Text>
                  <TextInput
                    defaultValue={
                      dailyLimitText ??
                      (effectiveAssistance.dailyLimitCents === null
                        ? ""
                        : String(effectiveAssistance.dailyLimitCents))
                    }
                    placeholder={m(msg("Unlimited"))}
                    onTextChanged={(e) => setDailyLimitText(e.text)}
                    layout={{ minHeight: 34 }}
                  />
                </View>
                <View layout={{ flex: 1, gap: 4 }}>
                  <Text color={theme.secondary} fontSize={11}>
                    {m(msg("Reserve %"))}
                  </Text>
                  <TextInput
                    defaultValue={reservePercentText ?? String(effectiveAssistance.reservePercent)}
                    placeholder="0-100"
                    onTextChanged={(e) => setReservePercentText(e.text)}
                    layout={{ minHeight: 34 }}
                  />
                </View>
              </View>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button
                  compact
                  tone="primary"
                  disabled={busy}
                  label={m(msg("Save assistance settings"))}
                  onPress={() => void handleSaveAssistanceSettings()}
                />
                <Button
                  compact
                  tone="danger"
                  disabled={busy}
                  label={m(msg("Reset assistance"))}
                  onPress={() => void handleResetAssistance()}
                />
              </View>
              {snapshot.assistance.account ? (
                <View layout={{ gap: 6, paddingTop: 4 }}>
                  <Text color={theme.secondary} fontSize={11}>
                    {m(msg("Shared account daily limit (cents)"))}
                  </Text>
                  <View layout={{ flexDirection: "row", gap: 8, alignItems: "center" }}>
                    <TextInput
                      defaultValue={
                        accountLimitText ??
                        (snapshot.assistance.account.dailyLimitCents === null
                          ? ""
                          : String(snapshot.assistance.account.dailyLimitCents))
                      }
                      placeholder={m(msg("Unlimited"))}
                      onTextChanged={(e) => setAccountLimitText(e.text)}
                      layout={{ flex: 1, minHeight: 34 }}
                    />
                    <Button
                      compact
                      tone="secondary"
                      disabled={busy || accountLimitText === null}
                      label={m(msg("Save limit"))}
                      onPress={() => void handleSaveAccountLimit()}
                    />
                  </View>
                </View>
              ) : null}
            </View>
          ) : null}

          {snapshot.assistance.routines.length > 0 ? (
            <View
              layout={{ gap: 8, padding: 10 }}
              style={{ background: theme.subtle, cornerRadius: 10 }}
            >
              <View layout={{ gap: 2 }}>
                <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
                  {m(msg("Independent routines"))}
                </Text>
                <Text color={theme.secondary} fontSize={12} numberOfLines={0}>
                  {m(
                    msg("Scheduled routines on this bot run independently of proactive check-ins."),
                  )}
                </Text>
              </View>
              {snapshot.assistance.routines.map((routine) => (
                <View
                  key={routine.id}
                  layout={{ gap: 2, padding: 8 }}
                  style={{ background: theme.screen, cornerRadius: 8 }}
                >
                  <Text color={theme.foreground} fontSize={12} fontWeight="semibold">
                    {routine.name}
                  </Text>
                  <Text color={theme.secondary} fontSize={11} numberOfLines={0}>
                    {routine.expression
                      ? `${routine.id} · ${routine.expression} · ${routine.timezone}`
                      : `${routine.id} · ${routine.timezone}`}
                  </Text>
                  <Text color={theme.secondary} fontSize={11}>
                    {m(msg`Next run: ${{ date: formatShortTime(routine.nextRunAt) }}`)}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}

      {tab === "settings" ? (
        <View layout={{ gap: 10 }}>
          <View
            layout={{ gap: 8, padding: 10 }}
            style={{ background: theme.subtle, cornerRadius: 10 }}
          >
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text color={theme.foreground} fontSize={13}>
                {m(msg("Include this host in proactivity"))}
              </Text>
              <Button
                compact
                tone={snapshot.included ? "primary" : "secondary"}
                disabled={!canManage || busy}
                label={snapshot.included ? m(msg("Included")) : m(msg("Excluded"))}
                onPress={() =>
                  void dispatch({
                    _tag: "setIncluded",
                    included: !snapshot.included,
                    revision: snapshot.revision,
                  })
                }
              />
            </View>
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text color={theme.foreground} fontSize={13}>
                {m(msg("Enable follow-up reviews"))}
              </Text>
              <Button
                compact
                tone={effectiveSettings.enabled ? "primary" : "secondary"}
                disabled={!canManage || busy}
                label={effectiveSettings.enabled ? m(msg("On")) : m(msg("Off"))}
                onPress={() =>
                  setSettingsDraft({ ...effectiveSettings, enabled: !effectiveSettings.enabled })
                }
              />
            </View>
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text color={theme.foreground} fontSize={13}>
                {m(msg("Alerts"))}
              </Text>
              <Button
                compact
                tone={effectiveSettings.alerts ? "primary" : "secondary"}
                disabled={!canManage || busy}
                label={effectiveSettings.alerts ? m(msg("On")) : m(msg("Off"))}
                onPress={() =>
                  setSettingsDraft({ ...effectiveSettings, alerts: !effectiveSettings.alerts })
                }
              />
            </View>
            {snapshot.githubAvailable ? (
              <View
                layout={{
                  flexDirection: "row",
                  justifyContent: "space-between",
                  alignItems: "center",
                }}
              >
                <Text color={theme.foreground} fontSize={13}>
                  {m(msg("Review GitHub PRs"))}
                </Text>
                <Button
                  compact
                  tone={effectiveSettings.github ? "primary" : "secondary"}
                  disabled={!canManage || busy}
                  label={effectiveSettings.github ? m(msg("On")) : m(msg("Off"))}
                  onPress={() =>
                    setSettingsDraft({ ...effectiveSettings, github: !effectiveSettings.github })
                  }
                />
              </View>
            ) : null}

            <View layout={{ gap: 4 }}>
              <Text color={theme.secondary} fontSize={12}>
                {m(msg("Topics"))}
              </Text>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {OPENBOT_FOLLOW_UP_TOPICS.map((topic) => (
                  <Button
                    key={topic}
                    compact
                    tone={effectiveSettings.topics.includes(topic) ? "primary" : "secondary"}
                    disabled={!canManage || busy}
                    label={topicLabel(topic)}
                    onPress={() => toggleSettingsTopic(topic)}
                  />
                ))}
              </View>
            </View>

            {snapshot.agents.length > 0 ? (
              <View layout={{ gap: 4 }}>
                <Text color={theme.secondary} fontSize={12}>
                  {m(msg("Monitored bots"))}
                </Text>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <Button
                    compact
                    tone={effectiveSettings.agentIds === null ? "primary" : "secondary"}
                    disabled={!canManage || busy}
                    label={m(msg("All bots"))}
                    onPress={() => setSettingsDraft({ ...effectiveSettings, agentIds: null })}
                  />
                  {snapshot.agents.map((agent) => {
                    const included =
                      effectiveSettings.agentIds === null ||
                      effectiveSettings.agentIds.includes(agent.id);
                    return (
                      <Button
                        key={agent.id}
                        compact
                        tone={included ? "primary" : "secondary"}
                        disabled={!canManage || busy}
                        label={agent.name}
                        onPress={() => toggleSettingsAgent(agent.id)}
                      />
                    );
                  })}
                </View>
              </View>
            ) : null}

            {snapshot.mailboxes.length > 0 ? (
              <View layout={{ gap: 4 }}>
                <Text color={theme.secondary} fontSize={12}>
                  {m(msg("Mailbox to review"))}
                </Text>
                <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                  <Button
                    compact
                    tone={effectiveSettings.mailboxId === null ? "primary" : "secondary"}
                    disabled={!canManage || busy}
                    label={m(msg("None"))}
                    onPress={() => setSettingsDraft({ ...effectiveSettings, mailboxId: null })}
                  />
                  {snapshot.mailboxes.map((mailbox) => (
                    <Button
                      key={mailbox.id}
                      compact
                      tone={effectiveSettings.mailboxId === mailbox.id ? "primary" : "secondary"}
                      disabled={!canManage || busy}
                      label={mailbox.address}
                      onPress={() =>
                        setSettingsDraft({ ...effectiveSettings, mailboxId: mailbox.id })
                      }
                    />
                  ))}
                </View>
                {snapshot.agents.length > 0 ? (
                  <View layout={{ gap: 4, paddingTop: 4 }}>
                    <Text color={theme.secondary} fontSize={12}>
                      {m(msg("Bot handling mail follow-ups"))}
                    </Text>
                    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                      <Button
                        compact
                        tone={effectiveSettings.mailAgentId === null ? "primary" : "secondary"}
                        disabled={!canManage || busy}
                        label={m(msg("Auto bot"))}
                        onPress={() =>
                          setSettingsDraft({ ...effectiveSettings, mailAgentId: null })
                        }
                      />
                      {snapshot.agents.map((agent) => (
                        <Button
                          key={agent.id}
                          compact
                          tone={
                            effectiveSettings.mailAgentId === agent.id ? "primary" : "secondary"
                          }
                          disabled={!canManage || busy}
                          label={agent.name}
                          onPress={() =>
                            setSettingsDraft({ ...effectiveSettings, mailAgentId: agent.id })
                          }
                        />
                      ))}
                    </View>
                  </View>
                ) : null}
              </View>
            ) : null}

            <View layout={{ gap: 4 }}>
              <Text color={theme.secondary} fontSize={12}>
                {m(msg("Focus instructions"))}
              </Text>
              <TextInput
                defaultValue={effectiveSettings.focus}
                placeholder={m(msg("What should follow-ups prioritize?"))}
                multiline
                onTextChanged={(e) => setSettingsDraft({ ...effectiveSettings, focus: e.text })}
                layout={{ minHeight: 44 }}
              />
            </View>

            <View layout={{ gap: 4 }}>
              <Text color={theme.secondary} fontSize={12}>
                {m(msg("Timezone"))}
              </Text>
              <TextInput
                defaultValue={effectiveSettings.timezone}
                placeholder="UTC"
                onTextChanged={(e) =>
                  setSettingsDraft({
                    ...effectiveSettings,
                    timezone: e.text.trim() || effectiveSettings.timezone,
                  })
                }
                layout={{ minHeight: 34 }}
              />
            </View>

            <View layout={{ flexDirection: "row", gap: 8 }}>
              <View layout={{ flex: 1, gap: 4 }}>
                <Text color={theme.secondary} fontSize={11}>
                  {m(msg("Start hour (0-23)"))}
                </Text>
                <TextInput
                  defaultValue={startHourText ?? String(effectiveSettings.startHour)}
                  placeholder="8"
                  onTextChanged={(e) => setStartHourText(e.text)}
                  layout={{ minHeight: 34 }}
                />
              </View>
              <View layout={{ flex: 1, gap: 4 }}>
                <Text color={theme.secondary} fontSize={11}>
                  {m(msg("End hour (1-24)"))}
                </Text>
                <TextInput
                  defaultValue={endHourText ?? String(effectiveSettings.endHour)}
                  placeholder="20"
                  onTextChanged={(e) => setEndHourText(e.text)}
                  layout={{ minHeight: 34 }}
                />
              </View>
            </View>

            {canManage ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button
                  compact
                  tone="primary"
                  disabled={busy}
                  label={m(msg("Save settings"))}
                  onPress={() => void handleSaveSettings()}
                />
                {settingsDraft || startHourText !== null || endHourText !== null ? (
                  <Button
                    compact
                    tone="secondary"
                    disabled={busy}
                    label={m(msg("Cancel"))}
                    onPress={() => {
                      setSettingsDraft(null);
                      setStartHourText(null);
                      setEndHourText(null);
                    }}
                  />
                ) : null}
                <Button
                  compact
                  tone="danger"
                  disabled={busy}
                  label={m(msg("Forget all"))}
                  onPress={() => void handleForgetAll()}
                />
              </View>
            ) : null}
          </View>

          <View
            key={`fu-prefs-${formRev}`}
            layout={{ gap: 8, padding: 10 }}
            style={{ background: theme.subtle, cornerRadius: 10 }}
          >
            <Text color={theme.foreground} fontSize={13} fontWeight="semibold">
              {m(msg("Personal preferences override"))}
            </Text>
            <Text color={theme.secondary} fontSize={11} numberOfLines={0}>
              {m(msg("Customize your own active hours, topics, and alert preference."))}
            </Text>
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text color={theme.foreground} fontSize={13}>
                {m(msg("Enable personal follow-ups"))}
              </Text>
              <Button
                compact
                tone={effectivePrefs.enabled ? "primary" : "secondary"}
                disabled={!canManage || busy}
                label={effectivePrefs.enabled ? m(msg("On")) : m(msg("Off"))}
                onPress={() =>
                  setPrefsDraft({ ...effectivePrefs, enabled: !effectivePrefs.enabled })
                }
              />
            </View>
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
              }}
            >
              <Text color={theme.foreground} fontSize={13}>
                {m(msg("Personal alerts"))}
              </Text>
              <Button
                compact
                tone={effectivePrefs.alerts ? "primary" : "secondary"}
                disabled={!canManage || busy}
                label={effectivePrefs.alerts ? m(msg("On")) : m(msg("Off"))}
                onPress={() => setPrefsDraft({ ...effectivePrefs, alerts: !effectivePrefs.alerts })}
              />
            </View>
            <View layout={{ gap: 4 }}>
              <Text color={theme.secondary} fontSize={12}>
                {m(msg("Personal topics"))}
              </Text>
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {OPENBOT_FOLLOW_UP_TOPICS.map((topic) => (
                  <Button
                    key={topic}
                    compact
                    tone={effectivePrefs.topics.includes(topic) ? "primary" : "secondary"}
                    disabled={!canManage || busy}
                    label={topicLabel(topic)}
                    onPress={() => togglePrefsTopic(topic)}
                  />
                ))}
              </View>
            </View>
            <View layout={{ gap: 4 }}>
              <Text color={theme.secondary} fontSize={12}>
                {m(msg("Personal timezone"))}
              </Text>
              <TextInput
                defaultValue={effectivePrefs.timezone}
                placeholder="UTC"
                onTextChanged={(e) =>
                  setPrefsDraft({
                    ...effectivePrefs,
                    timezone: e.text.trim() || effectivePrefs.timezone,
                  })
                }
                layout={{ minHeight: 34 }}
              />
            </View>
            <View layout={{ flexDirection: "row", gap: 8 }}>
              <View layout={{ flex: 1, gap: 4 }}>
                <Text color={theme.secondary} fontSize={11}>
                  {m(msg("Start hour (0-23)"))}
                </Text>
                <TextInput
                  defaultValue={prefsStartHourText ?? String(effectivePrefs.startHour)}
                  placeholder="8"
                  onTextChanged={(e) => setPrefsStartHourText(e.text)}
                  layout={{ minHeight: 34 }}
                />
              </View>
              <View layout={{ flex: 1, gap: 4 }}>
                <Text color={theme.secondary} fontSize={11}>
                  {m(msg("End hour (1-24)"))}
                </Text>
                <TextInput
                  defaultValue={prefsEndHourText ?? String(effectivePrefs.endHour)}
                  placeholder="20"
                  onTextChanged={(e) => setPrefsEndHourText(e.text)}
                  layout={{ minHeight: 34 }}
                />
              </View>
            </View>
            {!prefsHoursValid ? (
              <Text color={theme.danger} fontSize={11}>
                {m(msg("Start hour must be earlier than end hour."))}
              </Text>
            ) : null}
            {canManage ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button
                  compact
                  tone="primary"
                  disabled={busy || !prefsDirty || !prefsHoursValid}
                  label={m(msg("Save preferences"))}
                  onPress={() => void handleSavePreferences(effectivePrefs)}
                />
                {prefsDirty ? (
                  <Button
                    compact
                    tone="secondary"
                    disabled={busy}
                    label={m(msg("Cancel"))}
                    onPress={() => {
                      setPrefsDraft(null);
                      setPrefsStartHourText(null);
                      setPrefsEndHourText(null);
                      setFormRev((r) => r + 1);
                    }}
                  />
                ) : null}
                {snapshot.preferences ? (
                  <Button
                    compact
                    tone="secondary"
                    disabled={busy}
                    label={m(msg("Clear override"))}
                    onPress={() => void handleSavePreferences(null)}
                  />
                ) : null}
              </View>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

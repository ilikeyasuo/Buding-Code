import { useAtomValue } from "@effect/atom-react";
import {
  OPENBOT_ASSISTANCE_FREQUENCIES,
  OPENBOT_FOLLOW_UP_TOPICS,
  type EnvironmentId,
  type OpenBotAssistanceFrequency,
  type OpenBotFollowUpItem,
  type OpenBotFollowUpItemAction,
  type OpenBotFollowUpsAction,
  type OpenBotFollowUpState,
  type OpenBotFollowUpTopic,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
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

function addDaysIso(days: number): string {
  const date = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  return date.toISOString().slice(0, 10);
}

function parseIntOrNull(raw: string, min: number, max: number): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isFinite(parsed)) return null;
  return Math.min(max, Math.max(min, parsed));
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
  const [newDueAt, setNewDueAt] = useState("");

  // Watch PR form
  const [watchRepo, setWatchRepo] = useState("");
  const [watchNumber, setWatchNumber] = useState("");

  // Settings drafts
  const [focusDraft, setFocusDraft] = useState<string | null>(null);
  const [dailyLimitDraft, setDailyLimitDraft] = useState<string | null>(null);
  const [reserveDraft, setReserveDraft] = useState<string | null>(null);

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
  const effectiveAgentId = newAgentId || snapshot.agents[0]?.id || "";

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

  const handleSnooze = (item: OpenBotFollowUpItem) => {
    void Dialog.choose(m(msg("Snooze follow-up")), [
      {
        text: m(msg("Tomorrow")),
        onPress: () => void exec({ _tag: "snoozeItem", id: item.id, until: addDaysIso(1) }),
      },
      {
        text: m(msg("In 3 days")),
        onPress: () => void exec({ _tag: "snoozeItem", id: item.id, until: addDaysIso(3) }),
      },
      {
        text: m(msg("Next week")),
        onPress: () => void exec({ _tag: "snoozeItem", id: item.id, until: addDaysIso(7) }),
      },
    ]);
  };

  const handleEditItem = (item: OpenBotFollowUpItem) => {
    Dialog.prompt({
      title: m(msg("Edit follow-up")),
      initialValue: item.title,
      confirmText: m(msg("Save")),
      onConfirm: (value) => {
        const title = value.trim();
        if (!title) return;
        void exec({
          _tag: "editItem",
          id: item.id,
          title,
          dueAt: item.dueAt,
          updatedAt: item.updatedAt,
        });
      },
    });
  };

  const handleCreateItem = async () => {
    if (!effectiveAgentId || !newTitle.trim()) return;
    const res = await exec({
      _tag: "createItem",
      agentId: effectiveAgentId,
      topic: newTopic,
      title: newTitle.trim(),
      reason: newReason.trim(),
      ...(newDueAt.trim() ? { dueAt: newDueAt.trim() } : {}),
    });
    if (res) {
      setNewTitle("");
      setNewReason("");
      setNewDueAt("");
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
      ...(effectiveAgentId ? { agentId: effectiveAgentId } : {}),
    });
    if (res) {
      setWatchRepo("");
      setWatchNumber("");
    }
  };

  const toggleTopic = (topic: OpenBotFollowUpTopic) => {
    const next = settings.topics.includes(topic)
      ? settings.topics.filter((t) => t !== topic)
      : [...settings.topics, topic];
    void exec({
      _tag: "updateSettings",
      settings: { ...settings, topics: next },
      revision: snapshot.revision,
    });
  };

  const visibleItems = snapshot.items.filter((item) =>
    stateFilter === "all" ? true : item.state === stateFilter,
  );
  const openCount = snapshot.items.filter((item) => item.state === "open").length;
  const offers = assistance.offers;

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
                    value={newDueAt}
                    onChangeText={setNewDueAt}
                    placeholder={m(msg("Due date (YYYY-MM-DD, optional)"))}
                    autoCapitalize="none"
                    className="rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground"
                  />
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
                        {`${agentLabel} · ${item.source}${item.dueAt ? ` · ${item.dueAt}` : ""}${item.snoozedUntil ? ` · ${m(msg`Snoozed until ${{ date: item.snoozedUntil }}`)}` : ""}`}
                      </Text>
                      {item.reason ? (
                        <Text className="text-xs text-foreground">{item.reason}</Text>
                      ) : null}
                      {item.evidence ? (
                        <Text className="text-xs text-foreground-muted">{item.evidence}</Text>
                      ) : null}
                      <View className="flex-row flex-wrap gap-1.5 pt-1">
                        {item.state === "open" ? (
                          <>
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
                                label={m(msg("Snooze"))}
                                disabled={!canOperate || busy}
                                onPress={() => handleSnooze(item)}
                              />
                            )}
                            <Button
                              size="compact"
                              tone="secondary"
                              label={m(msg("Edit"))}
                              disabled={!canOperate || busy}
                              onPress={() => handleEditItem(item)}
                            />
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
                          onPress={() => void exec({ _tag: "deleteItem", id: item.id })}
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
                        {m(msg`Next check: ${{ at: watch.nextCheck }}`)}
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
        <SettingsSection title={m(msg("Proactivity settings"))}>
          <SettingsSwitchRow
            label={m(msg("Enable follow-up reviews"))}
            subtitle={m(msg("Automatically review conversations and surface commitments."))}
            value={settings.enabled}
            disabled={!canOperate || busy}
            onValueChange={(enabled) =>
              void exec({
                _tag: "updateSettings",
                settings: { ...settings, enabled },
                revision: snapshot.revision,
              })
            }
          />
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
            label={m(msg("Follow-up alerts"))}
            value={settings.alerts}
            disabled={!canOperate || busy}
            onValueChange={(alerts) =>
              void exec({
                _tag: "updateSettings",
                settings: { ...settings, alerts },
                revision: snapshot.revision,
              })
            }
          />
          <SettingsSwitchRow
            label={m(msg("Track GitHub pull requests"))}
            value={settings.github}
            disabled={!canOperate || busy || !snapshot.githubAvailable}
            onValueChange={(github) =>
              void exec({
                _tag: "updateSettings",
                settings: { ...settings, github },
                revision: snapshot.revision,
              })
            }
          />
          <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
            <Text className="text-xs font-medium text-foreground">{m(msg("Topics to track"))}</Text>
            <View className="flex-row flex-wrap gap-1.5">
              {OPENBOT_FOLLOW_UP_TOPICS.map((topic) => (
                <Button
                  key={topic}
                  size="compact"
                  tone={settings.topics.includes(topic) ? "primary" : "secondary"}
                  label={m(TOPIC_LABELS[topic])}
                  disabled={!canOperate || busy}
                  onPress={() => toggleTopic(topic)}
                />
              ))}
            </View>
            <Text className="text-xs font-medium text-foreground">
              {m(msg("Focus instructions"))}
            </Text>
            <TextInput
              value={focusDraft ?? settings.focus}
              onChangeText={setFocusDraft}
              placeholder={m(msg("What should follow-up reviews prioritize?"))}
              multiline
              className="min-h-16 rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
            />
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                tone="primary"
                label={m(msg("Save focus"))}
                disabled={!canOperate || busy || focusDraft === null}
                onPress={() => {
                  const focus = (focusDraft ?? settings.focus).trim();
                  void exec({
                    _tag: "updateSettings",
                    settings: { ...settings, focus },
                    revision: snapshot.revision,
                  }).then((res) => {
                    if (res) setFocusDraft(null);
                  });
                }}
              />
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
                    onConfirm: () => void exec({ _tag: "forgetAll", revision: snapshot.revision }),
                  });
                }}
              />
            </View>
          </View>
        </SettingsSection>
      ) : null}

      {tab === "assistance" ? (
        <>
          <SettingsSection title={m(msg("Proactive offers"))}>
            <View className="gap-2.5 px-4 py-3">
              {assistance.issue ? (
                <Text className="text-xs text-danger">
                  {m(msg`Assistance paused: ${{ issue: assistance.issue }}`)}
                </Text>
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
                      {offer.kind}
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
              <Text className="text-xs font-medium text-foreground">{m(msg("Frequency"))}</Text>
              <SegmentedControl<OpenBotAssistanceFrequency>
                selected={assistance.settings.frequency}
                onSelect={(frequency) =>
                  void exec({
                    _tag: "updateAssistanceSettings",
                    settings: { ...assistance.settings, frequency },
                    revision: assistance.revision,
                  })
                }
                options={OPENBOT_ASSISTANCE_FREQUENCIES.map((freq) => ({
                  value: freq,
                  label: m(FREQUENCY_LABELS[freq]),
                }))}
              />
            </View>
            <SettingsSwitchRow
              label={m(msg("Allow proactive contact"))}
              value={assistance.settings.contact}
              disabled={!canOperate || busy}
              onValueChange={(contact) =>
                void exec({
                  _tag: "updateAssistanceSettings",
                  settings: { ...assistance.settings, contact },
                  revision: assistance.revision,
                })
              }
            />
            <SettingsSwitchRow
              label={m(msg("Allow unpriced models"))}
              value={assistance.settings.allowUnpriced}
              disabled={!canOperate || busy}
              onValueChange={(allowUnpriced) =>
                void exec({
                  _tag: "updateAssistanceSettings",
                  settings: { ...assistance.settings, allowUnpriced },
                  revision: assistance.revision,
                })
              }
            />
            <View className="gap-2.5 border-t border-border-subtle px-4 py-3">
              <Text className="text-xs text-foreground-muted">
                {m(msg`Daily budget limit (cents)`)}
              </Text>
              <TextInput
                value={
                  dailyLimitDraft ??
                  (assistance.settings.dailyLimitCents === null
                    ? ""
                    : String(assistance.settings.dailyLimitCents))
                }
                onChangeText={setDailyLimitDraft}
                keyboardType="number-pad"
                placeholder={m(msg("Unlimited"))}
                className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />
              <Text className="text-xs text-foreground-muted">{m(msg("Reserve percent"))}</Text>
              <TextInput
                value={reserveDraft ?? String(assistance.settings.reservePercent)}
                onChangeText={setReserveDraft}
                keyboardType="number-pad"
                className="rounded-lg border border-border bg-background px-3 py-2 text-xs text-foreground"
              />
              <View className="flex-row flex-wrap gap-2">
                <Button
                  size="compact"
                  tone="primary"
                  label={m(msg("Save budget"))}
                  disabled={!canOperate || busy}
                  onPress={() => {
                    const dailyLimitCents = parseIntOrNull(
                      dailyLimitDraft ??
                        (assistance.settings.dailyLimitCents === null
                          ? ""
                          : String(assistance.settings.dailyLimitCents)),
                      1,
                      1_000_000,
                    );
                    const reservePercent =
                      parseIntOrNull(
                        reserveDraft ?? String(assistance.settings.reservePercent),
                        0,
                        100,
                      ) ?? assistance.settings.reservePercent;
                    void exec({
                      _tag: "updateAssistanceSettings",
                      settings: {
                        ...assistance.settings,
                        dailyLimitCents,
                        reservePercent,
                      },
                      revision: assistance.revision,
                    }).then((res) => {
                      if (res) {
                        setDailyLimitDraft(null);
                        setReserveDraft(null);
                      }
                    });
                  }}
                />
                <Button
                  size="compact"
                  tone="secondary"
                  label={m(msg("Reset assistance"))}
                  disabled={!canOperate || busy}
                  onPress={() =>
                    void exec({ _tag: "resetAssistance", revision: assistance.revision })
                  }
                />
              </View>
            </View>
          </SettingsSection>
        </>
      ) : null}
    </View>
  );
}

import { useAtomValue } from "@effect/atom-react";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HomeWidget } from "@t3tools/contracts/homeWidget";
import type { OpenBotCustomWidget } from "@t3tools/contracts/openbotWidgets";
import { StackActions, useNavigation } from "@react-navigation/native";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { getMessages, msg, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { addHomeWidgetToHomeScreen } from "../../widgets/addHomeWidget";
import {
  applyHomeWidgetEdits,
  deleteHomeWidget,
  isUnsupportedServer,
} from "../../widgets/homeWidgetsRuntime";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";

function widgetSummary(widget: HomeWidget): string {
  const label = (element: HomeWidget["elements"][number]): string => {
    switch (element.type) {
      case "text":
        return element.text;
      case "gauge":
      case "button":
        return element.label;
      case "counter":
        return `${element.label} ${element.value}`;
      case "list":
        return element.items.map((item) => item.text).join(", ");
      case "row":
        return element.items.map(label).join(" · ");
    }
  };
  return widget.elements.map(label).join(" · ");
}

function openbotWidgetSummary(widget: OpenBotCustomWidget): string {
  switch (widget.body.layout) {
    case "number":
      return [widget.body.value, widget.body.caption].filter(Boolean).join(" · ");
    case "progress":
      return [`${widget.body.value}/${widget.body.max}`, widget.body.caption]
        .filter(Boolean)
        .join(" · ");
    case "list":
      return widget.body.items
        .map((item) => (item.value ? `${item.label}: ${item.value}` : item.label))
        .join(" · ");
    case "text":
      return widget.body.text;
    case "design":
      return widget.name;
  }
}

export function HomeWidgetsScreen() {
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const targets = [...presentations.entries()].map(([environmentId, presentation]) => ({
    environmentId,
    label: presentation.entry.target.label,
  }));

  return (
    <SettingsScreen title={m(msg("Home Screen widgets"))}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1 bg-screen"
        contentContainerClassName="gap-4 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
      >
        <Text className="text-xs leading-5 text-foreground-muted">
          {m(
            msg(
              "Ask an agent for a widget, such as “a widget with my open PRs”. Then add the Bud Code widget to your Home Screen and pick it.",
            ),
          )}
        </Text>
        {targets.length === 0 ? (
          <SettingsSection>
            <Text className="px-4 py-3 text-sm text-foreground-muted">
              {m(msg("Connect an environment to see its Home Screen widgets."))}
            </Text>
          </SettingsSection>
        ) : (
          targets.map((target) => (
            <EnvironmentWidgets
              key={target.environmentId}
              environmentId={target.environmentId}
              label={target.label}
            />
          ))
        )}
      </ScrollView>
    </SettingsScreen>
  );
}

function EnvironmentWidgets(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
}) {
  const { environmentId, label } = props;
  const m = useMessages();
  const navigation = useNavigation();
  const result = useAtomValue(serverEnvironment.homeWidgetsLive({ environmentId, input: {} }));
  const openbotWidgetsResult = useAtomValue(
    serverEnvironment.openbotWidgets({ environmentId, input: {} }),
  );
  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const widgets = AsyncResult.getOrElse(result, () => null)?.widgets ?? [];
  const openbotWidgets = AsyncResult.getOrElse(openbotWidgetsResult, () => null)?.widgets ?? [];

  const status =
    result._tag === "Failure"
      ? Cause.hasInterruptsOnly(result.cause)
        ? m(msg("The connection dropped before the widgets loaded."))
        : isUnsupportedServer(result.cause)
          ? m(msg("This environment's server does not support Home Screen widgets yet."))
          : (errorDisplayMessage(Cause.squash(result.cause), m) ?? m(msg("An error occurred.")))
      : result._tag === "Initial"
        ? m(msg("Loading widgets…"))
        : widgets.length === 0 && openbotWidgets.length === 0
          ? m(msg("No widgets yet."))
          : null;

  const openThread = (widget: HomeWidget) => {
    if (widget.threadId === undefined) return;
    navigation.dispatch(StackActions.push("Thread", { environmentId, threadId: widget.threadId }));
  };

  const removeWidget = (widget: HomeWidget) => {
    void Dialog.confirm({
      title: m(msg("Delete widget?")),
      message: widget.title,
      confirmText: m(msg("Delete")),
      destructive: true,
      onConfirm: () => {
        void deleteHomeWidget(environmentId, widget.id).then(async (outcome) => {
          if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome)) {
            const resolve = await getMessages();
            Dialog.alert(
              resolve(msg("Could not delete widget")),
              atomCommandFailureMessage(outcome, resolve),
            );
          }
        });
      },
    });
  };

  const refreshOpenBotWidget = async (widget: OpenBotCustomWidget) => {
    const outcome = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotWidgetsAction, {
      environmentId,
      input: { _tag: "refresh", widgetId: widget.id },
    });
    if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome)) {
      const resolve = await getMessages();
      Dialog.alert(
        resolve(msg("Could not refresh widget")),
        atomCommandFailureMessage(outcome, resolve),
      );
    }
  };

  const removeOpenBotWidget = (widget: OpenBotCustomWidget) => {
    void Dialog.confirm({
      title: m(msg("Delete widget?")),
      message: widget.name,
      confirmText: m(msg("Delete")),
      destructive: true,
      onConfirm: () => {
        void runAtomCommand(appAtomRegistry, serverEnvironment.openbotWidgetsAction, {
          environmentId,
          input: { _tag: "remove", widgetId: widget.id },
        }).then(async (outcome) => {
          if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome)) {
            const resolve = await getMessages();
            Dialog.alert(
              resolve(msg("Could not delete widget")),
              atomCommandFailureMessage(outcome, resolve),
            );
          }
        });
      },
    });
  };

  const toggleItem = (
    widget: HomeWidget,
    elementIndex: number,
    itemIndex: number,
    text: string,
    done: boolean,
  ) => {
    if (!canOperate) return;
    void applyHomeWidgetEdits(environmentId, {
      id: widget.id,
      items: [{ element: elementIndex, item: itemIndex, text, done }],
      counters: [],
    });
  };

  const stepCounter = (
    widget: HomeWidget,
    elementIndex: number,
    counterLabel: string,
    value: number,
  ) => {
    if (!canOperate) return;
    void applyHomeWidgetEdits(environmentId, {
      id: widget.id,
      items: [],
      counters: [{ element: elementIndex, label: counterLabel, value }],
    });
  };

  return (
    <SettingsSection title={label}>
      {status !== null ? (
        <Text
          className={`px-4 py-3 text-sm ${
            result._tag === "Failure" ? "text-destructive" : "text-foreground-muted"
          }`}
        >
          {status}
        </Text>
      ) : null}

      {widgets.map((widget, index) => (
        <View key={widget.id}>
          {index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
          <View className="gap-2.5 px-4 py-3">
            <Pressable
              onPress={() => openThread(widget)}
              disabled={widget.threadId === undefined}
              className="gap-0.5"
            >
              <Text className="font-t3-medium text-base text-foreground" numberOfLines={1}>
                {widget.title}
              </Text>
              <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                {widgetSummary(widget)}
              </Text>
            </Pressable>

            {widget.elements.map((element, elIndex) => {
              if (element.type === "list" && element.toggleable) {
                return (
                  <View
                    // oxlint-disable-next-line react/no-array-index-key -- elements are addressed by index
                    key={elIndex}
                    className="gap-1 rounded-lg bg-screen px-2.5 py-2"
                  >
                    {element.items.slice(0, 6).map((item, itemIndex) => {
                      const done = item.done ?? false;
                      return (
                        <Pressable
                          // oxlint-disable-next-line react/no-array-index-key -- list items are addressed by index
                          key={itemIndex}
                          disabled={!canOperate}
                          onPress={() => toggleItem(widget, elIndex, itemIndex, item.text, !done)}
                          className="flex-row items-center gap-2 py-0.5"
                        >
                          <Text className="text-sm text-foreground">{done ? "☑" : "☐"}</Text>
                          <Text
                            className={`flex-1 text-xs ${
                              done ? "text-foreground-muted line-through" : "text-foreground"
                            }`}
                            numberOfLines={1}
                          >
                            {item.text}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                );
              }
              if (element.type === "counter") {
                const step = element.step ?? 1;
                return (
                  <View
                    // oxlint-disable-next-line react/no-array-index-key -- elements are addressed by index
                    key={elIndex}
                    className="flex-row items-center justify-between gap-2 rounded-lg bg-screen px-2.5 py-1.5"
                  >
                    <Text className="flex-1 text-xs text-foreground" numberOfLines={1}>
                      {element.label}
                    </Text>
                    <View className="flex-row items-center gap-1.5">
                      <Button
                        size="compact"
                        tone="secondary"
                        label="−"
                        disabled={!canOperate}
                        onPress={() =>
                          stepCounter(widget, elIndex, element.label, element.value - step)
                        }
                      />
                      <Text className="min-w-7 text-center font-t3-semibold text-xs tabular-nums text-foreground">
                        {String(element.value)}
                      </Text>
                      <Button
                        size="compact"
                        tone="secondary"
                        label="+"
                        disabled={!canOperate}
                        onPress={() =>
                          stepCounter(widget, elIndex, element.label, element.value + step)
                        }
                      />
                    </View>
                  </View>
                );
              }
              return null;
            })}

            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                tone="primary"
                label={m(msg("Add to Home Screen"))}
                onPress={() => addHomeWidgetToHomeScreen(m, environmentId, widget)}
              />
              {widget.threadId !== undefined ? (
                <Button
                  size="compact"
                  tone="secondary"
                  label={m(msg("Open thread"))}
                  onPress={() => openThread(widget)}
                />
              ) : null}
              <Button
                size="compact"
                tone="danger"
                label={m(msg("Delete"))}
                disabled={!canOperate}
                onPress={() => removeWidget(widget)}
              />
            </View>
          </View>
        </View>
      ))}

      {openbotWidgets.map((widget, index) => (
        <View key={`openbot:${widget.id}`}>
          {widgets.length > 0 || index > 0 ? <View className="ml-4 h-px bg-border-subtle" /> : null}
          <View className="gap-2 px-4 py-3">
            <Pressable
              onPress={() =>
                navigation.dispatch(
                  StackActions.push("SettingsOpenBotBot", {
                    environmentId,
                    botId: widget.agentId,
                  }),
                )
              }
              className="gap-0.5"
            >
              <Text className="font-t3-medium text-base text-foreground" numberOfLines={1}>
                {widget.name}
              </Text>
              <Text className="text-xs text-foreground-muted" numberOfLines={2}>
                {openbotWidgetSummary(widget)}
              </Text>
            </Pressable>
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Open bot"))}
                onPress={() =>
                  navigation.dispatch(
                    StackActions.push("SettingsOpenBotBot", {
                      environmentId,
                      botId: widget.agentId,
                    }),
                  )
                }
              />
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Refresh"))}
                disabled={!canOperate}
                onPress={() => void refreshOpenBotWidget(widget)}
              />
              <Button
                size="compact"
                tone="danger"
                label={m(msg("Delete"))}
                disabled={!canOperate}
                onPress={() => removeOpenBotWidget(widget)}
              />
            </View>
          </View>
        </View>
      ))}
    </SettingsSection>
  );
}

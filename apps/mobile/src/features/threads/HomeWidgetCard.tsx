import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { HomeWidget } from "@t3tools/contracts/homeWidget";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { addHomeWidgetToHomeScreen } from "../../widgets/addHomeWidget";
import { applyHomeWidgetEdits } from "../../widgets/homeWidgetsRuntime";

const MAX_PREVIEW_ELEMENTS = 5;

/** A widget an agent saved with `t3_widget_set`, shown live with interactive controls and Home Screen placement. */
export function HomeWidgetCard(props: {
  readonly environmentId: EnvironmentId;
  readonly widgetId: string;
}) {
  const m = useMessages();
  const result = useAtomValue(
    serverEnvironment.homeWidgetsLive({ environmentId: props.environmentId, input: {} }),
  );
  const canOperate = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const widgets = AsyncResult.getOrElse(result, () => null)?.widgets;
  const widget = widgets?.find((candidate) => candidate.id === props.widgetId);

  return (
    <View className="px-4 pb-2 pt-1">
      <View className="gap-2.5 rounded-2xl border border-border bg-surface-elevated p-3.5">
        <View className="flex-row items-center gap-1.5">
          <SymbolView
            name="square.grid.2x2"
            size={14}
            tintColorClassName="accent-foreground-muted"
          />
          <Text className="text-xs text-foreground-muted">{m(msg("Home Screen widget"))}</Text>
        </View>
        {widget === undefined ? (
          <Text className="text-sm text-foreground-muted">
            {result._tag === "Failure"
              ? m(msg("This widget couldn't load. Check that its environment is connected."))
              : widgets === undefined || widgets === null
                ? m(msg("Loading widget…"))
                : m(msg("This widget was deleted."))}
          </Text>
        ) : (
          <>
            <WidgetPreview
              environmentId={props.environmentId}
              widget={widget}
              canOperate={canOperate}
            />
            <Button
              label={m(msg("Add to Home Screen"))}
              tone="primary"
              size="compact"
              onPress={() => addHomeWidgetToHomeScreen(m, props.environmentId, widget)}
            />
          </>
        )}
      </View>
    </View>
  );
}

function WidgetPreview(props: {
  readonly environmentId: EnvironmentId;
  readonly widget: HomeWidget;
  readonly canOperate: boolean;
}) {
  const { environmentId, widget, canOperate } = props;
  return (
    <View className="gap-1.5">
      <Text className="font-t3-semibold text-base text-foreground" numberOfLines={1}>
        {widget.title}
      </Text>
      {widget.elements.slice(0, MAX_PREVIEW_ELEMENTS).map((element, index) => (
        <PreviewElement
          // oxlint-disable-next-line react/no-array-index-key -- elements have no ids and are addressed by index
          key={index}
          environmentId={environmentId}
          widget={widget}
          elementIndex={index}
          element={element}
          canOperate={canOperate}
        />
      ))}
    </View>
  );
}

function PreviewElement(props: {
  readonly environmentId: EnvironmentId;
  readonly widget: HomeWidget;
  readonly elementIndex: number;
  readonly element: HomeWidget["elements"][number];
  readonly canOperate: boolean;
}) {
  const { environmentId, widget, elementIndex, element, canOperate } = props;
  switch (element.type) {
    case "text":
      return (
        <Text
          className={
            element.style === "metric"
              ? "font-t3-bold text-2xl tabular-nums text-foreground"
              : element.style === "title"
                ? "font-t3-semibold text-base text-foreground"
                : element.style === "caption"
                  ? "text-xs text-foreground-muted"
                  : "text-sm text-foreground"
          }
          numberOfLines={2}
        >
          {element.text}
        </Text>
      );
    case "gauge": {
      const percent = Math.round(Math.min(1, Math.max(0, element.value)) * 100);
      return (
        <View className="gap-1">
          <View className="flex-row items-center justify-between gap-2">
            <Text className="flex-1 text-xs text-foreground-muted" numberOfLines={1}>
              {element.label}
            </Text>
            <Text className="font-t3-medium text-xs tabular-nums text-foreground">
              {element.valueText ?? `${percent}%`}
            </Text>
          </View>
          <View className="h-1.5 overflow-hidden rounded-full bg-border">
            <View className="h-full rounded-full bg-primary" style={{ width: `${percent}%` }} />
          </View>
        </View>
      );
    }
    case "list":
      return (
        <View className="gap-1">
          {element.items.slice(0, 4).map((item, itemIndex) => {
            const done = item.done ?? false;
            const row = (
              <View className="flex-row items-center gap-2">
                {item.done === undefined && !element.toggleable ? (
                  <Text className="text-sm text-foreground">{"•"}</Text>
                ) : (
                  <SymbolView
                    name={done ? "checkmark.circle.fill" : "circle"}
                    size={14}
                    tintColorClassName={done ? "accent-foreground-muted" : "accent-foreground"}
                  />
                )}
                <Text
                  className={`flex-1 text-sm ${
                    done ? "text-foreground-muted line-through" : "text-foreground"
                  }`}
                  numberOfLines={1}
                >
                  {item.text}
                </Text>
                {item.detail ? (
                  <Text className="text-xs text-foreground-muted" numberOfLines={1}>
                    {item.detail}
                  </Text>
                ) : null}
              </View>
            );
            if (element.toggleable) {
              return (
                <Pressable
                  // oxlint-disable-next-line react/no-array-index-key -- list items have no ids
                  key={itemIndex}
                  disabled={!canOperate}
                  onPress={() =>
                    void applyHomeWidgetEdits(environmentId, {
                      id: widget.id,
                      items: [
                        { element: elementIndex, item: itemIndex, text: item.text, done: !done },
                      ],
                      counters: [],
                    })
                  }
                >
                  {row}
                </Pressable>
              );
            }
            return (
              <View
                // oxlint-disable-next-line react/no-array-index-key -- list items have no ids
                key={itemIndex}
              >
                {row}
              </View>
            );
          })}
        </View>
      );
    case "counter": {
      const step = element.step ?? 1;
      return (
        <View className="flex-row items-center justify-between gap-2">
          <Text className="flex-1 text-sm text-foreground" numberOfLines={1}>
            {element.label}
          </Text>
          <View className="flex-row items-center gap-1.5">
            <Button
              size="compact"
              tone="secondary"
              label="−"
              disabled={!canOperate}
              onPress={() =>
                void applyHomeWidgetEdits(environmentId, {
                  id: widget.id,
                  items: [],
                  counters: [
                    { element: elementIndex, label: element.label, value: element.value - step },
                  ],
                })
              }
            />
            <Text className="min-w-7 text-center font-t3-semibold text-sm tabular-nums text-foreground">
              {String(element.value)}
            </Text>
            <Button
              size="compact"
              tone="secondary"
              label="+"
              disabled={!canOperate}
              onPress={() =>
                void applyHomeWidgetEdits(environmentId, {
                  id: widget.id,
                  items: [],
                  counters: [
                    { element: elementIndex, label: element.label, value: element.value + step },
                  ],
                })
              }
            />
          </View>
        </View>
      );
    }
    case "button":
      return (
        <Text className="font-t3-medium text-sm text-primary-text" numberOfLines={1}>
          {element.label}
        </Text>
      );
    case "row":
      return (
        <View className="flex-row gap-3">
          {element.items.map((item, subIndex) => (
            <View
              // oxlint-disable-next-line react/no-array-index-key -- row items have no ids
              key={subIndex}
              className="flex-1"
            >
              <PreviewElement
                environmentId={environmentId}
                widget={widget}
                elementIndex={elementIndex}
                element={item}
                canOperate={canOperate}
              />
            </View>
          ))}
        </View>
      );
  }
}

import {
  Box,
  Button,
  Column,
  getMaterialColors,
  LinearProgressIndicator,
  Row,
  Spacer,
  Text,
} from "@expo/ui/jetpack-compose";
import {
  background,
  cornerRadius,
  fillMaxSize,
  fillMaxWidth,
  height,
  padding,
  paddingAll,
  size,
  width,
} from "@expo/ui/jetpack-compose/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import type {
  HomeWidgetDesignBlock,
  HomeWidgetEntry,
  HomeWidgetSnapshotProps,
} from "./homeWidgets";

export type HomeWidgetConfiguration = {
  widgetId?: string;
};

export function HomeWidget(
  publishedProps: Partial<HomeWidgetSnapshotProps> | undefined,
  environment: WidgetEnvironment<HomeWidgetConfiguration>,
) {
  "widget";
  // Evaluated in the Glance widget runtime without app module scope.
  const props = publishedProps ?? {};
  const mode = props.theme?.mode;
  const appearance =
    mode === "light" || mode === "dark"
      ? mode
      : environment.colorScheme === "dark"
        ? "dark"
        : "light";
  const isLight = appearance === "light";
  const palette = props.theme?.[appearance];
  const material = getMaterialColors({ scheme: appearance });
  const colors = palette
    ? {
        surface: palette.background,
        primary: palette.foreground,
        secondary: palette.secondary,
        track: palette.track,
        danger: palette.danger,
      }
    : {
        surface: material.surface,
        primary: material.onSurface,
        secondary: material.onSurfaceVariant,
        track: material.surfaceVariant,
        danger: material.error,
      };
  const accentColor = isLight ? "#0284c7" : "#7dd3fc";
  const toneColor = (tone: string | undefined, fallback?: string): string => {
    switch (tone) {
      case "secondary":
        return colors.secondary;
      case "danger":
        return colors.danger;
      case "accent":
        return accentColor;
      case "success":
        return isLight ? "#059669" : "#6ee7b7";
      case "warning":
        return isLight ? "#d97706" : "#fcd34d";
      case "primary":
        return colors.primary;
      default:
        return fallback ?? colors.primary;
    }
  };

  const widgetHeight = environment.height ?? 180;
  const compact = widgetHeight < 150;
  const listLimit = compact ? 2 : 5;
  const widgets = props.widgets ?? [];
  const rawConfiguredId = environment.configuration?.widgetId ?? props.selectedWidgetId ?? "";
  const configuredId = rawConfiguredId && rawConfiguredId !== "auto" ? rawConfiguredId : "";
  const item: HomeWidgetEntry | undefined =
    (configuredId
      ? widgets.find(
          (entry) =>
            entry.key === configuredId ||
            entry.widgetId === configuredId ||
            entry.title === configuredId,
        )
      : undefined) ?? widgets[0];
  const emptyText = props.text?.empty ?? "Ask an agent in Bud Code to make a widget";

  const designBg = item?.design?.background;
  const bgStops = designBg
    ? ((appearance === "dark" && designBg.darkColors?.length
        ? designBg.darkColors
        : designBg.colors) ?? [])
    : [];
  const surfaceColor = bgStops[0] ?? colors.surface;

  if (!item) {
    return (
      <Column
        modifiers={[fillMaxSize(), background(surfaceColor), cornerRadius(20), paddingAll(14)]}
      >
        <Text color={colors.secondary} maxLines={1} style={{ fontSize: 12, fontWeight: "bold" }}>
          {"Bud Code"}
        </Text>
        <Spacer modifiers={[height(8)]} />
        <Text color={colors.secondary} maxLines={4} style={{ fontSize: 12 }}>
          {emptyText}
        </Text>
      </Column>
    );
  }

  const designAccent = item.design?.accentColor ?? accentColor;

  const renderDesignBlock = (block: HomeWidgetDesignBlock, index: number) => {
    const key = `d-${index}`;
    switch (block.type) {
      case "hero":
        return (
          <Column key={key} modifiers={[fillMaxWidth(), padding(0, 0, 0, 4)]}>
            <Text
              color={block.color ?? colors.primary}
              maxLines={2}
              style={{ fontSize: 15, fontWeight: "bold" }}
            >
              {block.title}
            </Text>
            {block.subtitle ? (
              <Text color={colors.secondary} maxLines={2} style={{ fontSize: 11 }}>
                {block.subtitle}
              </Text>
            ) : null}
          </Column>
        );
      case "metric":
        return (
          <Column key={key} modifiers={[fillMaxWidth(), padding(0, 0, 0, 4)]}>
            <Text
              color={block.color ?? designAccent}
              maxLines={1}
              style={{ fontSize: 26, fontWeight: "bold" }}
            >
              {block.value}
            </Text>
            {block.label ? (
              <Text color={colors.secondary} maxLines={1} style={{ fontSize: 11 }}>
                {block.label}
              </Text>
            ) : null}
          </Column>
        );
      case "rows":
        return (
          <Column key={key} modifiers={[fillMaxWidth()]}>
            {block.items.slice(0, listLimit).map((row, rowIndex) => (
              <Row
                // oxlint-disable-next-line react/no-array-index-key -- widget rows have no ids
                key={`${key}-${rowIndex}`}
                verticalAlignment="center"
                modifiers={[fillMaxWidth(), padding(0, 0, 0, 3)]}
              >
                <Text color={colors.primary} maxLines={1} style={{ fontSize: 12 }}>
                  {row.label}
                </Text>
                {row.value ? (
                  <Text
                    color={row.color ?? colors.secondary}
                    maxLines={1}
                    style={{ fontSize: 12, fontWeight: "bold" }}
                    modifiers={[padding(6, 0, 0, 0)]}
                  >
                    {row.value}
                  </Text>
                ) : null}
              </Row>
            ))}
          </Column>
        );
      case "progress": {
        const ratio = Math.min(1, Math.max(0, block.value));
        return (
          <Column key={key} modifiers={[fillMaxWidth(), padding(0, 0, 0, 4)]}>
            <Row verticalAlignment="center" modifiers={[fillMaxWidth()]}>
              <Text color={colors.secondary} maxLines={1} style={{ fontSize: 11 }}>
                {block.label ?? ""}
              </Text>
              <Spacer modifiers={[width(6)]} />
              <Text
                color={colors.primary}
                maxLines={1}
                style={{ fontSize: 11, fontWeight: "bold" }}
              >
                {block.valueText ?? `${Math.round(ratio * 100)}%`}
              </Text>
            </Row>
            <Spacer modifiers={[height(3)]} />
            <LinearProgressIndicator
              progress={ratio}
              color={block.color ?? designAccent}
              trackColor={colors.track}
              modifiers={[fillMaxWidth(), height(6)]}
            />
          </Column>
        );
      }
      case "badges":
        return (
          <Row key={key} modifiers={[fillMaxWidth(), padding(0, 0, 0, 4)]}>
            {block.items.slice(0, 3).map((badge, badgeIndex) => (
              <Box
                // oxlint-disable-next-line react/no-array-index-key -- widget badges have no ids
                key={`${key}-${badgeIndex}`}
                modifiers={[
                  background(badge.background ?? colors.track),
                  cornerRadius(8),
                  padding(6, 2, 6, 2),
                ]}
              >
                <Text
                  color={badge.color ?? designAccent}
                  maxLines={1}
                  style={{ fontSize: 10, fontWeight: "bold" }}
                >
                  {badge.text}
                </Text>
              </Box>
            ))}
          </Row>
        );
      case "chart":
        return (
          <Row
            key={key}
            verticalAlignment="bottom"
            modifiers={[fillMaxWidth(), padding(0, 0, 0, 4)]}
          >
            {block.shares.slice(0, 10).map((share, barIndex) => (
              <Box
                // oxlint-disable-next-line react/no-array-index-key -- chart bars are addressed by index
                key={`${key}-${barIndex}`}
                modifiers={[
                  size(10, Math.max(3, Math.round(Math.min(1, Math.max(0, share)) * 26))),
                  background(block.color ?? designAccent),
                  cornerRadius(2),
                ]}
              >
                {null}
              </Box>
            ))}
          </Row>
        );
      case "text":
        return (
          <Text
            key={key}
            color={block.color ?? (block.style === "caption" ? colors.secondary : colors.primary)}
            maxLines={3}
            style={{
              fontSize: block.style === "title" ? 15 : block.style === "caption" ? 11 : 13,
              fontWeight: block.style === "title" || block.style === "headline" ? "bold" : "normal",
            }}
          >
            {block.text}
          </Text>
        );
    }
  };

  const renderElement = (element: HomeWidgetEntry["elements"][number], index: number) => {
    const key = `e-${index}`;
    switch (element.type) {
      case "text":
        return (
          <Text
            key={key}
            color={toneColor(
              element.tone,
              element.style === "caption" ? colors.secondary : colors.primary,
            )}
            maxLines={element.style === "metric" ? 1 : 3}
            style={{
              fontSize:
                element.style === "metric"
                  ? 26
                  : element.style === "title"
                    ? 15
                    : element.style === "caption"
                      ? 11
                      : 13,
              fontWeight:
                element.style === "metric" || element.style === "title" ? "bold" : "normal",
            }}
          >
            {element.text}
          </Text>
        );
      case "gauge": {
        const ratio = Math.min(1, Math.max(0, element.value));
        return (
          <Column key={key} modifiers={[fillMaxWidth(), padding(0, 0, 0, 4)]}>
            <Row verticalAlignment="center" modifiers={[fillMaxWidth()]}>
              <Text color={colors.secondary} maxLines={1} style={{ fontSize: 11 }}>
                {element.label}
              </Text>
              <Spacer modifiers={[width(6)]} />
              <Text
                color={colors.primary}
                maxLines={1}
                style={{ fontSize: 11, fontWeight: "bold" }}
              >
                {element.valueText ?? `${Math.round(ratio * 100)}%`}
              </Text>
            </Row>
            <Spacer modifiers={[height(3)]} />
            <LinearProgressIndicator
              progress={ratio}
              color={toneColor(element.tone, accentColor)}
              trackColor={colors.track}
              modifiers={[fillMaxWidth(), height(6)]}
            />
          </Column>
        );
      }
      case "list":
        return (
          <Column key={key} modifiers={[fillMaxWidth()]}>
            {element.items.slice(0, listLimit).map((listItem, itemIndex) => {
              const done = listItem.done ?? false;
              const prefix =
                listItem.done !== undefined || element.toggleable ? (done ? "☑ " : "☐ ") : "• ";
              const line = `${prefix}${listItem.text}${listItem.detail ? `  ${listItem.detail}` : ""}`;
              if (element.toggleable) {
                const targetPayload = JSON.stringify({
                  type: "toggle",
                  key: item.key,
                  element: index,
                  item: itemIndex,
                  text: listItem.text,
                  done: !done,
                });
                const toggleProps = { target: targetPayload } as Record<string, unknown>;
                return (
                  <Button
                    // oxlint-disable-next-line react/no-array-index-key -- list items are addressed by index
                    key={`${key}-${itemIndex}`}
                    {...toggleProps}
                    colors={{
                      containerColor: surfaceColor,
                      contentColor: done ? colors.secondary : colors.primary,
                    }}
                    modifiers={[fillMaxWidth()]}
                  >
                    <Text
                      color={done ? colors.secondary : colors.primary}
                      maxLines={1}
                      style={{ fontSize: 12 }}
                    >
                      {line}
                    </Text>
                  </Button>
                );
              }
              return (
                <Text
                  // oxlint-disable-next-line react/no-array-index-key -- list items are addressed by index
                  key={`${key}-${itemIndex}`}
                  color={done ? colors.secondary : colors.primary}
                  maxLines={1}
                  style={{ fontSize: 12 }}
                >
                  {line}
                </Text>
              );
            })}
          </Column>
        );
      case "counter": {
        const step = element.step ?? 1;
        const decProps = {
          target: JSON.stringify({
            type: "counter",
            key: item.key,
            element: index,
            label: element.label,
            value: element.value - step,
          }),
        } as Record<string, unknown>;
        const incProps = {
          target: JSON.stringify({
            type: "counter",
            key: item.key,
            element: index,
            label: element.label,
            value: element.value + step,
          }),
        } as Record<string, unknown>;
        return (
          <Row key={key} verticalAlignment="center" modifiers={[fillMaxWidth()]}>
            <Text color={colors.primary} maxLines={1} style={{ fontSize: 12 }}>
              {`${element.label}: ${element.value}`}
            </Text>
            <Spacer modifiers={[width(8)]} />
            <Button
              {...decProps}
              colors={{ containerColor: colors.track, contentColor: colors.primary }}
            >
              <Text
                color={colors.primary}
                maxLines={1}
                style={{ fontSize: 12, fontWeight: "bold" }}
              >
                {"−"}
              </Text>
            </Button>
            <Spacer modifiers={[width(4)]} />
            <Button
              {...incProps}
              colors={{ containerColor: colors.track, contentColor: colors.primary }}
            >
              <Text
                color={colors.primary}
                maxLines={1}
                style={{ fontSize: 12, fontWeight: "bold" }}
              >
                {"+"}
              </Text>
            </Button>
          </Row>
        );
      }
      case "button": {
        const actionProps = {
          target: JSON.stringify(
            element.action.type === "url"
              ? { type: "url", url: element.action.url }
              : { type: "link", link: item.link ?? "" },
          ),
        } as Record<string, unknown>;
        return (
          <Button
            key={key}
            {...actionProps}
            colors={{
              containerColor: colors.track,
              contentColor: toneColor(element.tone, accentColor),
            }}
          >
            <Text
              color={toneColor(element.tone, accentColor)}
              maxLines={1}
              style={{ fontSize: 12, fontWeight: "bold" }}
            >
              {element.label}
            </Text>
          </Button>
        );
      }
      case "row":
        return (
          <Row key={key} verticalAlignment="center" modifiers={[fillMaxWidth()]}>
            {element.items.map((subItem, subIndex) =>
              renderElement(subItem, index * 100 + subIndex + 1),
            )}
          </Row>
        );
    }
  };

  return (
    <Column modifiers={[fillMaxSize(), background(surfaceColor), cornerRadius(20), paddingAll(14)]}>
      <Row verticalAlignment="center" modifiers={[fillMaxWidth()]}>
        <Text color={colors.secondary} maxLines={1} style={{ fontSize: 11, fontWeight: "bold" }}>
          {item.title}
        </Text>
        <Spacer modifiers={[width(6)]} />
        <Text color={colors.secondary} maxLines={1} style={{ fontSize: 10 }}>
          {item.environmentLabel}
        </Text>
      </Row>
      <Spacer modifiers={[height(6)]} />
      {item.design && item.design.blocks.length > 0
        ? item.design.blocks.slice(0, compact ? 2 : 5).map(renderDesignBlock)
        : item.elements.slice(0, compact ? 2 : 5).map(renderElement)}
    </Column>
  );
}

export default createWidget<Partial<HomeWidgetSnapshotProps>, HomeWidgetConfiguration>(
  "HomeWidget",
  HomeWidget,
);

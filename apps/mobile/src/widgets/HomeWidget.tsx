import {
  Button,
  HStack,
  Image,
  Link,
  ProgressView,
  RoundedRectangle,
  Spacer,
  Text,
  VStack,
} from "@expo/ui/swift-ui";
import {
  background,
  clipShape,
  containerBackground,
  font,
  foregroundStyle,
  frame,
  lineLimit,
  minimumScaleFactor,
  monospacedDigit,
  padding,
  progressViewStyle,
  tint,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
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
  // Evaluated in the WidgetKit extension without app module scope.
  const props = publishedProps ?? {};
  const family = environment.widgetFamily ?? "systemMedium";
  const small = family === "systemSmall";
  const large = family === "systemLarge";
  const listLimit = small ? 3 : large ? 8 : 4;
  const monochrome =
    environment.widgetRenderingMode === "accented" ||
    environment.widgetRenderingMode === "vibrant" ||
    environment.isLuminanceReduced === true;
  const mode = props.theme?.mode;
  const appearance =
    mode === "light" || mode === "dark"
      ? mode
      : environment.colorScheme === "dark"
        ? "dark"
        : "light";
  const isLight = appearance === "light";
  const palette = !monochrome ? props.theme?.[appearance] : undefined;

  type Foreground = Parameters<typeof foregroundStyle>[0];
  const primary: Foreground = palette
    ? palette.foreground
    : ({ type: "hierarchical", style: "primary" } as const);
  const secondary: Foreground = palette
    ? palette.secondary
    : ({ type: "hierarchical", style: "secondary" } as const);
  const dangerColor: Foreground = palette ? palette.danger : isLight ? "#dc2626" : "#fca5a5";
  const accentColor = isLight ? "#0284c7" : "#7dd3fc";

  const toneColor = (tone: string | undefined, fallback?: Foreground): Foreground => {
    if (monochrome) return tone === "secondary" ? secondary : primary;
    switch (tone) {
      case "secondary":
        return secondary;
      case "danger":
        return dangerColor;
      case "accent":
        return accentColor;
      case "success":
        return isLight ? "#059669" : "#6ee7b7";
      case "warning":
        return isLight ? "#d97706" : "#fcd34d";
      case "primary":
        return primary;
      default:
        return fallback ?? primary;
    }
  };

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

  const defaultBg = palette ? palette.background : isLight ? "#ffffff" : "#1c1c1e";
  const designBg = !monochrome ? item?.design?.background : undefined;
  const bgStops = designBg
    ? ((appearance === "dark" && designBg.darkColors?.length
        ? designBg.darkColors
        : designBg.colors) ?? [])
    : [];
  const rootBg = bgStops[0] ?? defaultBg;
  const deepLink =
    item?.link && item.link.startsWith("/") && !item.link.startsWith("//")
      ? `budcode://${item.link.slice(1)}`
      : null;

  const rootModifiers = [
    containerBackground(rootBg, "widget"),
    ...(deepLink ? [widgetURL(deepLink)] : []),
  ];

  if (!item) {
    return (
      <VStack alignment="leading" spacing={6} modifiers={rootModifiers}>
        <Text
          modifiers={[
            font({ weight: "semibold", size: 12 }),
            foregroundStyle(secondary),
            lineLimit(1),
          ]}
        >
          {"Bud Code"}
        </Text>
        <Spacer minLength={0} />
        <Text modifiers={[font({ size: 13 }), foregroundStyle(secondary), lineLimit(4)]}>
          {emptyText}
        </Text>
      </VStack>
    );
  }

  const designAccent =
    !monochrome && item.design?.accentColor ? item.design.accentColor : accentColor;

  const renderDesignBlock = (block: HomeWidgetDesignBlock, index: number) => {
    const key = `d-${index}`;
    switch (block.type) {
      case "hero":
        return (
          <VStack key={key} alignment="leading" spacing={2}>
            <HStack spacing={6} alignment="center">
              <Text
                modifiers={[
                  font({ weight: "semibold", size: small ? 15 : 18 }),
                  foregroundStyle(!monochrome && block.color ? block.color : primary),
                  lineLimit(2),
                ]}
              >
                {block.title}
              </Text>
              {block.badge ? (
                <>
                  <Spacer minLength={4} />
                  <Text
                    modifiers={[
                      font({ weight: "semibold", size: 10 }),
                      foregroundStyle(designAccent),
                      padding({ horizontal: 6, vertical: 2 }),
                      lineLimit(1),
                    ]}
                  >
                    {block.badge}
                  </Text>
                </>
              ) : null}
            </HStack>
            {block.subtitle ? (
              <Text modifiers={[font({ size: 11 }), foregroundStyle(secondary), lineLimit(2)]}>
                {block.subtitle}
              </Text>
            ) : null}
          </VStack>
        );
      case "metric":
        return (
          <VStack key={key} alignment="leading" spacing={1}>
            <Text
              modifiers={[
                font({ weight: "bold", size: small ? 24 : 30, design: "rounded" }),
                foregroundStyle(!monochrome && block.color ? block.color : designAccent),
                monospacedDigit(),
                lineLimit(1),
                minimumScaleFactor(0.55),
              ]}
            >
              {block.value}
            </Text>
            {block.label ? (
              <Text modifiers={[font({ size: 11 }), foregroundStyle(secondary), lineLimit(1)]}>
                {block.label}
              </Text>
            ) : null}
          </VStack>
        );
      case "rows":
        return (
          <VStack key={key} alignment="leading" spacing={small ? 2 : 4}>
            {block.items.slice(0, listLimit).map((row, rowIndex) => (
              // oxlint-disable-next-line react/no-array-index-key -- widget rows have no ids and are addressed by index
              <HStack key={`${key}-${rowIndex}`} spacing={6} alignment="center">
                <Text
                  modifiers={[
                    font({ size: small ? 11 : 12 }),
                    foregroundStyle(primary),
                    lineLimit(1),
                  ]}
                >
                  {row.label}
                </Text>
                <Spacer minLength={4} />
                {row.value ? (
                  <Text
                    modifiers={[
                      font({ weight: "semibold", size: small ? 11 : 12 }),
                      foregroundStyle(!monochrome && row.color ? row.color : secondary),
                      monospacedDigit(),
                      lineLimit(1),
                    ]}
                  >
                    {row.value}
                  </Text>
                ) : null}
              </HStack>
            ))}
          </VStack>
        );
      case "progress": {
        const ratio = Math.min(1, Math.max(0, block.value));
        const barTint = !monochrome && block.color ? block.color : designAccent;
        return (
          <VStack key={key} alignment="leading" spacing={3}>
            <HStack spacing={4} alignment="center">
              <Text modifiers={[font({ size: 11 }), foregroundStyle(secondary), lineLimit(1)]}>
                {block.label ?? ""}
              </Text>
              <Spacer minLength={2} />
              <Text
                modifiers={[
                  font({ weight: "semibold", size: 11 }),
                  foregroundStyle(primary),
                  monospacedDigit(),
                  lineLimit(1),
                ]}
              >
                {block.valueText ?? `${Math.round(ratio * 100)}%`}
              </Text>
            </HStack>
            <ProgressView
              value={ratio}
              modifiers={[progressViewStyle("linear"), tint(monochrome ? primary : barTint)]}
            />
          </VStack>
        );
      }
      case "badges":
        return (
          <HStack key={key} spacing={4}>
            {block.items.slice(0, small ? 2 : 4).map((badge, badgeIndex) => (
              <Text
                // oxlint-disable-next-line react/no-array-index-key -- widget badges have no ids
                key={`${key}-${badgeIndex}`}
                modifiers={[
                  font({ weight: "semibold", size: 10 }),
                  foregroundStyle(!monochrome && badge.color ? badge.color : designAccent),
                  padding({ horizontal: 6, vertical: 2 }),
                  background(
                    !monochrome && badge.background
                      ? badge.background
                      : isLight
                        ? "#e5e7eb"
                        : "#2c2c2e",
                  ),
                  clipShape("capsule"),
                  lineLimit(1),
                ]}
              >
                {badge.text}
              </Text>
            ))}
          </HStack>
        );
      case "chart": {
        const barTint = !monochrome && block.color ? block.color : designAccent;
        return (
          <HStack key={key} alignment="bottom" spacing={3}>
            {block.shares.slice(0, 12).map((share, barIndex) => (
              <RoundedRectangle
                // oxlint-disable-next-line react/no-array-index-key -- chart bars are addressed by index
                key={`${key}-${barIndex}`}
                cornerRadius={2}
                modifiers={[
                  frame({
                    width: small ? 8 : 12,
                    height: Math.max(
                      3,
                      Math.round(Math.min(1, Math.max(0, share)) * (small ? 22 : 30)),
                    ),
                  }),
                  foregroundStyle(monochrome ? primary : barTint),
                ]}
              />
            ))}
          </HStack>
        );
      }
      case "text":
        return (
          <Text
            key={key}
            modifiers={[
              font({
                size:
                  block.style === "metric"
                    ? small
                      ? 24
                      : 30
                    : block.style === "title"
                      ? 16
                      : block.style === "caption"
                        ? 11
                        : 13,
                weight:
                  block.style === "title" || block.style === "headline" ? "semibold" : "regular",
              }),
              foregroundStyle(
                !monochrome && block.color
                  ? block.color
                  : block.style === "caption"
                    ? secondary
                    : primary,
              ),
              lineLimit(block.style === "title" ? 2 : 3),
            ]}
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
            modifiers={[
              font({
                size:
                  element.style === "metric"
                    ? small
                      ? 24
                      : 30
                    : element.style === "title"
                      ? 16
                      : element.style === "caption"
                        ? 11
                        : 13,
                weight:
                  element.style === "metric"
                    ? "bold"
                    : element.style === "title"
                      ? "semibold"
                      : "regular",
                design: element.style === "metric" ? "rounded" : "default",
              }),
              foregroundStyle(
                toneColor(element.tone, element.style === "caption" ? secondary : primary),
              ),
              lineLimit(element.style === "metric" ? 1 : 3),
              ...(element.style === "metric" ? [monospacedDigit(), minimumScaleFactor(0.55)] : []),
            ]}
          >
            {element.text}
          </Text>
        );
      case "gauge": {
        const ratio = Math.min(1, Math.max(0, element.value));
        return (
          <VStack key={key} alignment="leading" spacing={3}>
            <HStack spacing={4} alignment="center">
              <Text modifiers={[font({ size: 11 }), foregroundStyle(secondary), lineLimit(1)]}>
                {element.label}
              </Text>
              <Spacer minLength={2} />
              <Text
                modifiers={[
                  font({ weight: "semibold", size: 11 }),
                  foregroundStyle(primary),
                  monospacedDigit(),
                  lineLimit(1),
                ]}
              >
                {element.valueText ?? `${Math.round(ratio * 100)}%`}
              </Text>
            </HStack>
            <ProgressView
              value={ratio}
              modifiers={[progressViewStyle("linear"), tint(toneColor(element.tone, accentColor))]}
            />
          </VStack>
        );
      }
      case "list":
        return (
          <VStack key={key} alignment="leading" spacing={small ? 2 : 4}>
            {element.items.slice(0, listLimit).map((listItem, itemIndex) => {
              const done = listItem.done ?? false;
              const rowContent = (
                <HStack spacing={6} alignment="center">
                  {listItem.done !== undefined || element.toggleable ? (
                    <Image
                      systemName={done ? "checkmark.square.fill" : "square"}
                      size={12}
                      modifiers={[foregroundStyle(done ? secondary : primary)]}
                    />
                  ) : (
                    <Text modifiers={[font({ size: 12 }), foregroundStyle(secondary)]}>{"•"}</Text>
                  )}
                  <Text
                    modifiers={[
                      font({ size: small ? 11 : 12 }),
                      foregroundStyle(done ? secondary : primary),
                      lineLimit(1),
                    ]}
                  >
                    {listItem.text}
                  </Text>
                  <Spacer minLength={4} />
                  {listItem.detail ? (
                    <Text
                      modifiers={[
                        font({ weight: "semibold", size: small ? 11 : 12 }),
                        foregroundStyle(secondary),
                        monospacedDigit(),
                        lineLimit(1),
                      ]}
                    >
                      {listItem.detail}
                    </Text>
                  ) : null}
                </HStack>
              );
              if (element.toggleable) {
                return (
                  <Button
                    // oxlint-disable-next-line react/no-array-index-key -- list items are addressed by index
                    key={`${key}-${itemIndex}`}
                    target={JSON.stringify({
                      type: "toggle",
                      key: item.key,
                      element: index,
                      item: itemIndex,
                      text: listItem.text,
                      done: !done,
                    })}
                  >
                    {rowContent}
                  </Button>
                );
              }
              return (
                <VStack
                  // oxlint-disable-next-line react/no-array-index-key -- list items are addressed by index
                  key={`${key}-${itemIndex}`}
                >
                  {rowContent}
                </VStack>
              );
            })}
          </VStack>
        );
      case "counter": {
        const step = element.step ?? 1;
        return (
          <HStack key={key} spacing={6} alignment="center">
            <Text modifiers={[font({ size: 12 }), foregroundStyle(primary), lineLimit(1)]}>
              {element.label}
            </Text>
            <Spacer minLength={4} />
            <Button
              target={JSON.stringify({
                type: "counter",
                key: item.key,
                element: index,
                label: element.label,
                value: element.value - step,
              })}
            >
              <Text
                modifiers={[
                  font({ weight: "bold", size: 12 }),
                  foregroundStyle(toneColor(element.tone, accentColor)),
                  padding({ horizontal: 6, vertical: 2 }),
                ]}
              >
                {"−"}
              </Text>
            </Button>
            <Text
              modifiers={[
                font({ weight: "semibold", size: 13 }),
                foregroundStyle(primary),
                monospacedDigit(),
                lineLimit(1),
              ]}
            >
              {String(element.value)}
            </Text>
            <Button
              target={JSON.stringify({
                type: "counter",
                key: item.key,
                element: index,
                label: element.label,
                value: element.value + step,
              })}
            >
              <Text
                modifiers={[
                  font({ weight: "bold", size: 12 }),
                  foregroundStyle(toneColor(element.tone, accentColor)),
                  padding({ horizontal: 6, vertical: 2 }),
                ]}
              >
                {"+"}
              </Text>
            </Button>
          </HStack>
        );
      }
      case "button": {
        const buttonLabel = (
          <Text
            modifiers={[
              font({ weight: "semibold", size: 11 }),
              foregroundStyle(toneColor(element.tone, accentColor)),
              padding({ horizontal: 8, vertical: 4 }),
              lineLimit(1),
            ]}
          >
            {element.label}
          </Text>
        );
        if (element.action.type === "url" && !small) {
          return (
            <Link key={key} destination={element.action.url}>
              {buttonLabel}
            </Link>
          );
        }
        return (
          <Button
            key={key}
            target={JSON.stringify(
              element.action.type === "url"
                ? { type: "url", url: element.action.url }
                : { type: "link", link: item.link ?? "" },
            )}
          >
            {buttonLabel}
          </Button>
        );
      }
      case "row":
        return (
          <HStack key={key} spacing={8} alignment="top">
            {element.items.map((subItem, subIndex) =>
              renderElement(subItem, index * 100 + subIndex + 1),
            )}
          </HStack>
        );
    }
  };

  return (
    <VStack alignment="leading" spacing={small ? 4 : 6} modifiers={rootModifiers}>
      <HStack spacing={6} alignment="center">
        <Text
          modifiers={[
            font({ weight: "semibold", size: 11 }),
            foregroundStyle(secondary),
            lineLimit(1),
          ]}
        >
          {item.title}
        </Text>
        <Spacer minLength={4} />
        {!small ? (
          <Text modifiers={[font({ size: 10 }), foregroundStyle(secondary), lineLimit(1)]}>
            {item.environmentLabel}
          </Text>
        ) : null}
      </HStack>
      {item.design && item.design.blocks.length > 0
        ? item.design.blocks.slice(0, small ? 3 : 6).map(renderDesignBlock)
        : item.elements.slice(0, small ? 3 : 6).map(renderElement)}
      <Spacer minLength={0} />
    </VStack>
  );
}

export default createWidget<Partial<HomeWidgetSnapshotProps>, HomeWidgetConfiguration>(
  "HomeWidget",
  HomeWidget,
);

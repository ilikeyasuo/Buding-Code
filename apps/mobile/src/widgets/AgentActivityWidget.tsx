import { HStack, Image, Spacer, Text, VStack } from "@expo/ui/swift-ui";
import {
  containerBackground,
  font,
  foregroundStyle,
  frame,
  layoutPriority,
  lineLimit,
  resizable,
  widgetURL,
} from "@expo/ui/swift-ui/modifiers";
import { createWidget, type WidgetEnvironment } from "expo-widgets";

import type {
  AgentActivityOpenBotEntryProps,
  AgentActivityPhase,
  AgentActivityProps,
  AgentActivityRowProps,
} from "./AgentActivity";

// Home-screen and Lock Screen counterpart of the AgentActivity Live Activity.
// It shares the Live Activity's name, but expo-widgets stores widget and Live
// Activity layouts under different keys, so each needs its own registration.
export function AgentActivityWidget(
  publishedProps: Partial<AgentActivityProps> | undefined,
  environment: WidgetEnvironment,
) {
  "widget";
  // The extension evaluates this function without the app's module scope.
  // Before the app's first publish, the embedded layout renders with no props.
  const props = publishedProps ?? {};
  const text = props.text;
  const family = environment.widgetFamily;
  const accessory = family === "accessoryRectangular";
  const small = family === "systemSmall";
  const monochrome =
    environment.widgetRenderingMode === "accented" ||
    environment.widgetRenderingMode === "vibrant" ||
    environment.isLuminanceReduced === true;
  const isLightScheme = environment.colorScheme === "light";

  type Foreground = Parameters<typeof foregroundStyle>[0];
  const primaryForeground = { type: "hierarchical", style: "primary" } as const;
  const secondaryForeground = { type: "hierarchical", style: "secondary" } as const;
  const phaseTint = (phase: AgentActivityPhase): Foreground => {
    if (monochrome) return primaryForeground;
    switch (phase) {
      case "waiting_for_approval":
        return isLightScheme ? "#d97706" : "#fcd34d";
      case "waiting_for_input":
        return isLightScheme ? "#4f46e5" : "#a5b4fc";
      case "failed":
        return isLightScheme ? "#dc2626" : "#fca5a5";
      case "completed":
        return isLightScheme ? "#059669" : "#6ee7b7";
      case "stale":
        return secondaryForeground;
      case "starting":
      case "running":
      default:
        return isLightScheme ? "#0284c7" : "#7dd3fc";
    }
  };
  const phasePriority = (phase: AgentActivityPhase): number => {
    if (phase === "waiting_for_approval" || phase === "waiting_for_input") return 0;
    if (phase === "failed") return 1;
    if (phase === "running" || phase === "starting") return 2;
    return 3;
  };

  const loaded = props.activities !== undefined || props.openbotEntries !== undefined;
  const rows = [...(props.activities ?? [])].sort(
    (a, b) => phasePriority(a.phase) - phasePriority(b.phase),
  );
  const maxRows = accessory || small ? 2 : 4;
  const shown = rows.slice(0, maxRows);
  const openbotEntries = props.openbotEntries ?? [];
  const openbotShown = openbotEntries.slice(0, Math.max(0, maxRows - shown.length));
  const attentionCount = rows.filter(
    (row) => row.phase === "waiting_for_approval" || row.phase === "waiting_for_input",
  ).length;
  const workingCount = rows.filter(
    (row) => row.phase === "running" || row.phase === "starting",
  ).length;
  const activeCount = props.activeCount ?? workingCount;
  const summary =
    attentionCount > 0
      ? ((small ? text?.needYou : text?.needAttention)?.[String(attentionCount)] ??
        `${attentionCount} need${attentionCount === 1 ? "s" : ""} ${small ? "you" : "attention"}`)
      : workingCount > 0
        ? (text?.active[String(activeCount)] ?? `${activeCount} active`)
        : rows.some((row) => row.phase === "stale")
          ? (text?.outOfDate ?? "Out of date")
          : rows.some((row) => row.phase === "failed")
            ? (text?.failed ?? "Failed")
            : rows.length > 0
              ? (text?.done ?? "Done")
              : openbotShown.length > 0
                ? "OpenBot"
                : "";
  const summaryTint = rows[0] ? phaseTint(rows[0].phase) : secondaryForeground;
  const emptyMessage = loaded
    ? (props.subtitle ?? text?.noActiveAgents ?? "No active agents")
    : "Open Bud Code to load agent activity";

  // Widget taps open the containing app, and every build accepts the prod
  // scheme as a link prefix, so dev and preview builds route this too.
  const linkTarget = rows[0]?.deepLink ?? openbotShown[0]?.deepLink ?? null;
  const deepLink =
    linkTarget && linkTarget.startsWith("/") && !linkTarget.startsWith("//")
      ? `budcode://${linkTarget.slice(1)}`
      : null;

  const background = accessory ? "clear" : isLightScheme ? "#ffffff" : "#1c1c1e";
  const rootModifiers = [
    containerBackground(background, "widget"),
    ...(deepLink ? [widgetURL(deepLink)] : []),
  ];

  // The template image ignores frame/foregroundStyle applied to itself; size
  // and tint it through a container the resizable image fills.
  const renderLogo = (height: number) => (
    <HStack
      modifiers={[frame({ width: height * 1.5, height }), foregroundStyle(primaryForeground)]}
    >
      <Image assetName="T3Mark" modifiers={[resizable()]} />
    </HStack>
  );

  const renderRow = (row: AgentActivityRowProps, key: string) =>
    small || accessory ? (
      <VStack key={key} alignment="leading" spacing={1}>
        <Text
          modifiers={[
            font({ weight: "semibold", size: accessory ? 13 : 12 }),
            foregroundStyle(primaryForeground),
            lineLimit(1),
          ]}
        >
          {row.threadTitle}
        </Text>
        <Text
          modifiers={[
            font({ weight: "medium", size: 11 }),
            foregroundStyle(phaseTint(row.phase)),
            lineLimit(1),
          ]}
        >
          {row.status}
        </Text>
      </VStack>
    ) : (
      <HStack key={key} spacing={7} alignment="center">
        <Text
          modifiers={[
            font({ weight: "semibold", size: 13 }),
            foregroundStyle(primaryForeground),
            lineLimit(1),
          ]}
        >
          {row.threadTitle}
        </Text>
        <Text modifiers={[font({ size: 11 }), foregroundStyle(secondaryForeground), lineLimit(1)]}>
          {row.projectTitle}
        </Text>
        <Spacer minLength={8} />
        <Text
          modifiers={[
            font({ weight: "semibold", size: 11 }),
            foregroundStyle(phaseTint(row.phase)),
            layoutPriority(1),
          ]}
        >
          {row.status}
        </Text>
      </HStack>
    );

  const resolveAccentHex = (accent: string | undefined): string | null => {
    if (!accent) return null;
    const trimmed = accent.trim();
    if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
    switch (trimmed.toLowerCase()) {
      case "blue":
        return isLightScheme ? "#0284c7" : "#7dd3fc";
      case "green":
        return isLightScheme ? "#059669" : "#6ee7b7";
      case "orange":
      case "amber":
        return isLightScheme ? "#d97706" : "#fcd34d";
      case "red":
        return isLightScheme ? "#dc2626" : "#fca5a5";
      case "purple":
        return isLightScheme ? "#7c3aed" : "#c4b5fd";
      case "indigo":
        return isLightScheme ? "#4f46e5" : "#a5b4fc";
      case "pink":
        return isLightScheme ? "#db2777" : "#f9a8d4";
      case "teal":
        return isLightScheme ? "#0d9488" : "#5eead4";
      case "gray":
        return isLightScheme ? "#6b7280" : "#9ca3af";
      default:
        return null;
    }
  };

  const openbotTint = (entry: AgentActivityOpenBotEntryProps): Foreground => {
    if (monochrome) return primaryForeground;
    const resolvedAccent = resolveAccentHex(entry.accent);
    if (resolvedAccent) return resolvedAccent;
    if (entry.kind === "custom") return isLightScheme ? "#4f46e5" : "#a5b4fc";
    if (entry.kind === "channel") return isLightScheme ? "#0284c7" : "#7dd3fc";
    return isLightScheme ? "#059669" : "#6ee7b7";
  };

  const renderOpenBotEntry = (entry: AgentActivityOpenBotEntryProps, key: string) =>
    small || accessory ? (
      <VStack key={key} alignment="leading" spacing={1}>
        <Text
          modifiers={[
            font({ weight: "semibold", size: accessory ? 13 : 12 }),
            foregroundStyle(primaryForeground),
            lineLimit(1),
          ]}
        >
          {entry.title}
        </Text>
        <Text
          modifiers={[
            font({ weight: "medium", size: 11 }),
            foregroundStyle(openbotTint(entry)),
            lineLimit(1),
          ]}
        >
          {entry.subtitle || entry.environmentLabel}
        </Text>
      </VStack>
    ) : (
      <HStack key={key} spacing={7} alignment="center">
        <Text
          modifiers={[
            font({ weight: "semibold", size: 13 }),
            foregroundStyle(primaryForeground),
            lineLimit(1),
          ]}
        >
          {entry.title}
        </Text>
        {entry.subtitle ? (
          <Text
            modifiers={[font({ size: 11 }), foregroundStyle(secondaryForeground), lineLimit(1)]}
          >
            {entry.subtitle}
          </Text>
        ) : null}
        <Spacer minLength={8} />
        <Text
          modifiers={[
            font({ weight: "semibold", size: 11 }),
            foregroundStyle(openbotTint(entry)),
            layoutPriority(1),
          ]}
        >
          {entry.kindLabel}
        </Text>
      </HStack>
    );

  return (
    <VStack alignment="leading" spacing={accessory ? 2 : 8} modifiers={rootModifiers}>
      <HStack spacing={6} alignment="center">
        {accessory ? null : renderLogo(13)}
        <Text
          modifiers={[
            font({ weight: "semibold", size: 12 }),
            foregroundStyle(accessory ? primaryForeground : summaryTint),
            lineLimit(1),
          ]}
        >
          {summary || (accessory ? "Bud Code" : "")}
        </Text>
        <Spacer minLength={0} />
      </HStack>
      {shown.length > 0 || openbotShown.length > 0 ? (
        <VStack alignment="leading" spacing={accessory ? 1 : small ? 6 : 5}>
          {shown.map((row, index) => renderRow(row, `${row.threadId}:${index}`))}
          {openbotShown.map((entry, index) => renderOpenBotEntry(entry, `${entry.key}:${index}`))}
        </VStack>
      ) : (
        <Text modifiers={[font({ size: 12 }), foregroundStyle(secondaryForeground), lineLimit(2)]}>
          {emptyMessage}
        </Text>
      )}
      {accessory ? null : <Spacer minLength={0} />}
    </VStack>
  );
}

export default createWidget<Partial<AgentActivityProps>>("AgentActivity", AgentActivityWidget);

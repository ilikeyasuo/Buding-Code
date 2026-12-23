import { msg, useMessages } from "gt-react-native";
import { useEffect, useRef } from "react";
import { Pressable, TextInput, type TextInputInstance, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { cn } from "../../lib/cn";

export interface ChannelSearchBarProps {
  readonly open: boolean;
  readonly query: string;
  readonly currentIndex: number;
  readonly totalMatches: number;
  readonly focusRequestId: number;
  readonly onQueryChange: (query: string) => void;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
}

export function ChannelSearchBar(props: ChannelSearchBarProps) {
  const m = useMessages();
  const inputRef = useRef<TextInputInstance | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses the search input when opened or re-triggered from the header action
  useEffect(() => {
    if (!props.open) return;
    inputRef.current?.focus();
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- focusRequestId bumps on every search tap to refocus an already-open bar
    props.focusRequestId,
    props.open,
  ]);

  if (!props.open) return null;

  const hasQuery = props.query.trim().length > 0;
  const noResults = hasQuery && props.totalMatches === 0;
  const position =
    props.totalMatches > 0
      ? `${props.currentIndex + 1} / ${props.totalMatches}`
      : hasQuery
        ? "0 / 0"
        : "";

  return (
    <View
      accessibilityRole="search"
      accessibilityLabel={m(msg("Search conversation"))}
      className="flex-row items-center gap-1.5 rounded-2xl border border-border bg-card px-2.5 py-1.5 shadow-sm shadow-black/10"
    >
      <SymbolView name="magnifyingglass" size={15} tintColorClassName="accent-foreground-muted" />
      <TextInput
        ref={inputRef}
        accessibilityLabel={m(msg("Search messages"))}
        placeholder={m(msg("Search messages"))}
        placeholderTextColorClassName="accent-placeholder"
        selectionColorClassName="accent-focus/32"
        cursorColorClassName="accent-focus"
        selectionHandleColorClassName="accent-focus"
        className="min-w-0 flex-1 py-1 font-sans text-sm text-foreground"
        value={props.query}
        maxLength={200}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="search"
        onChangeText={props.onQueryChange}
        onSubmitEditing={() => {
          if (props.totalMatches > 0) props.onNext();
        }}
      />
      {position ? (
        <Text
          accessibilityLiveRegion="polite"
          className={cn(
            "min-w-10 text-center text-xs tabular-nums",
            noResults ? "text-danger-foreground" : "text-foreground-muted",
          )}
        >
          {position}
        </Text>
      ) : null}
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={m(msg("Previous match"))}
        disabled={props.totalMatches === 0}
        hitSlop={6}
        onPress={props.onPrevious}
        className={cn(
          "size-7 items-center justify-center rounded-full active:bg-surface-muted",
          props.totalMatches === 0 && "opacity-35",
        )}
      >
        <SymbolView name="chevron.up" size={14} tintColorClassName="accent-foreground" />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={m(msg("Next match"))}
        disabled={props.totalMatches === 0}
        hitSlop={6}
        onPress={props.onNext}
        className={cn(
          "size-7 items-center justify-center rounded-full active:bg-surface-muted",
          props.totalMatches === 0 && "opacity-35",
        )}
      >
        <SymbolView name="chevron.down" size={14} tintColorClassName="accent-foreground" />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={m(msg("Close conversation search"))}
        hitSlop={6}
        onPress={props.onClose}
        className="size-7 items-center justify-center rounded-full active:bg-surface-muted"
      >
        <SymbolView name="xmark" size={13} tintColorClassName="accent-foreground-muted" />
      </Pressable>
    </View>
  );
}

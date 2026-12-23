import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useEffect, useRef, type ComponentRef } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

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
  const theme = useTheme();
  const inputRef = useRef<ComponentRef<typeof TextInput> | null>(null);

  useEffect(() => {
    if (!props.open) return;
    inputRef.current?.focus();
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- focusRequestId bumps on every search tap to refocus an already-open bar
    props.focusRequestId,
    props.open,
  ]);

  useEffect(() => {
    if (!props.open) return;
    if (inputRef.current && inputRef.current.text !== props.query) {
      inputRef.current.setText(props.query);
    }
  }, [props.open, props.query]);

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
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        paddingLeft: 10,
        paddingRight: 6,
        paddingTop: 4,
        paddingBottom: 4,
        borderWidth: 1,
      }}
      style={{
        background: theme.card,
        borderColor: theme.border,
        cornerRadius: 14,
      }}
    >
      <Icon name="magnifyingglass" size={14} color={theme.iconMuted} />
      <View layout={{ flex: 1 }}>
        <TextInput
          ref={inputRef}
          defaultValue={props.query}
          placeholder={m(msg("Search messages"))}
          layout={{ minHeight: 30 }}
          onTextChanged={(event) => {
            const next = event.text.length > 200 ? event.text.slice(0, 200) : event.text;
            props.onQueryChange(next);
          }}
        />
      </View>
      {position ? (
        <Text
          fontSize={12}
          color={noResults ? theme.danger : theme.secondary}
          layout={{ paddingLeft: 2, paddingRight: 2 }}
        >
          {position}
        </Text>
      ) : null}
      <Pressable
        disabled={props.totalMatches === 0}
        onPress={props.onPrevious}
        layout={{
          width: 28,
          height: 28,
          alignItems: "center",
          justifyContent: "center",
        }}
        style={{ opacity: props.totalMatches === 0 ? 0.35 : 1 }}
      >
        <Icon name="chevron.up" size={14} color={theme.foreground} />
      </Pressable>
      <Pressable
        disabled={props.totalMatches === 0}
        onPress={props.onNext}
        layout={{
          width: 28,
          height: 28,
          alignItems: "center",
          justifyContent: "center",
        }}
        style={{ opacity: props.totalMatches === 0 ? 0.35 : 1 }}
      >
        <Icon name="chevron.down" size={14} color={theme.foreground} />
      </Pressable>
      <Pressable
        onPress={props.onClose}
        layout={{
          width: 28,
          height: 28,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Icon name="xmark" size={13} color={theme.iconMuted} />
      </Pressable>
    </View>
  );
}

import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { msg, plural, part, useGT, useMessages } from "gt-react-native";
import { memo, useState, useSyncExternalStore } from "react";
import { type NativeScrollEvent, type NativeSyntheticEvent, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow as SettingsActionRow } from "../../components/ui/ListActionRow";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  formatSupportLogEntry,
  supportLog,
  supportLogExcerpt,
  type SupportLogEntry,
  type SupportLogLevel,
} from "./supportLog";
import { clearSupportLogCache } from "./supportLogCapture";

const LEVEL_CLASS = {
  info: "text-foreground-muted",
  warn: "text-warning-foreground",
  error: "text-danger-foreground",
} as const satisfies Record<SupportLogLevel, string>;
const BLOCK_LINES = 50;
const PAGE_LINES = 500;
const TOP_SLOP = 48;

interface LogBlockProps {
  readonly entries: readonly SupportLogEntry[];
}

function logBlocks(entries: readonly SupportLogEntry[], shown: number): LogBlockProps[] {
  const blocks: LogBlockProps[] = [];
  let lines = 0;
  for (let end = entries.length; end > 0 && lines < shown;) {
    const bucket = Math.floor((entries[end - 1]?.id ?? 0) / BLOCK_LINES);
    let start = end - 1;
    while (start > 0 && Math.floor((entries[start - 1]?.id ?? 0) / BLOCK_LINES) === bucket) {
      start -= 1;
    }
    blocks.push({ entries: entries.slice(start, end) });
    lines += end - start;
    end = start;
  }
  return blocks;
}

const sameBlock = (previous: LogBlockProps, next: LogBlockProps) =>
  previous.entries.length === next.entries.length &&
  previous.entries[0]?.id === next.entries[0]?.id &&
  previous.entries.at(-1)?.id === next.entries.at(-1)?.id;

const LogBlock = memo(function LogBlock({ entries }: LogBlockProps) {
  return (
    <View className="gap-1" collapsable={false}>
      {[...entries].reverse().map((entry) => (
        <Text
          key={entry.id}
          selectable
          className={`font-mono text-[11px] leading-snug ${LEVEL_CLASS[entry.level]}`}
        >
          {formatSupportLogEntry(entry)}
        </Text>
      ))}
    </View>
  );
}, sameBlock);

export function SettingsSupportLogRouteScreen() {
  const gt = useGT();
  const m = useMessages();
  const insets = useSafeAreaInsets();
  const live = useSyncExternalStore(supportLog.subscribe, supportLog.entries);
  const [held, setHeld] = useState<readonly SupportLogEntry[] | null>(null);
  const [shown, setShown] = useState(PAGE_LINES);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  const entries = held ?? live;
  const blocks = logBlocks(entries, shown);
  const showing = blocks.reduce((count, block) => count + block.entries.length, 0);

  const onScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const reading = event.nativeEvent.contentOffset.y > TOP_SLOP;
    if (reading && held === null) setHeld(live);
    else if (!reading && held !== null) setHeld(null);
  };

  const saveLogFile = async () => {
    setSaving(true);
    try {
      const available = await Sharing.isAvailableAsync();
      if (!available) {
        Dialog.alert(m(msg("Support log")), m(msg("Sharing is not available on this phone.")));
        return;
      }
      const timestamp = new Date().toISOString().replace(/[:.]/gu, "-");
      const file = new File(Paths.cache, `bud-code-support-${timestamp}.log`);
      file.write(supportLog.exportText(`Bud Code Support Log (${entries.length} events)`));
      await Sharing.shareAsync(file.uri, {
        mimeType: "text/plain",
        dialogTitle: m(msg("Support log")),
        UTI: "public.plain-text",
      });
    } catch {
      Dialog.alert(m(msg("Support log")), m(msg("Could not save the log file. Try again.")));
    } finally {
      setSaving(false);
    }
  };

  const copyExcerpt = () => {
    const excerpt = supportLogExcerpt(entries) || supportLog.exportText();
    copyTextWithHaptic(excerpt);
    setCopied(true);
  };

  const confirmClear = () => {
    Dialog.alert(
      m(msg("Clear the support log?")),
      m(msg("This removes all events from the log on this phone.")),
      [
        { text: m(msg("Cancel")), style: "cancel" },
        {
          text: m(msg("Clear log")),
          style: "destructive",
          onPress: () => {
            setHeld(null);
            clearSupportLogCache();
            setCopied(false);
          },
        },
      ],
    );
  };

  const eventCountLabel = gt`${plural({ count: entries.length }, { one: part`${{ count: entries.length }} event`, other: part`${{ count: entries.length }} events` })}`;

  return (
    <SettingsScreen title={gt`Support log`}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4"
        contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 18) + 18 }}
        onScroll={onScroll}
        scrollEventThrottle={100}
      >
        <View className="gap-3">
          <SettingsSection title={eventCountLabel}>
            <SettingsActionRow
              icon="square.and.arrow.up"
              label={saving ? gt`Preparing log…` : gt`Save log file`}
              disabled={saving || entries.length === 0}
              onPress={() => void saveLogFile()}
            />
            <SettingsActionRow
              icon={copied ? "checkmark" : "doc.on.doc"}
              label={copied ? gt`Copied` : gt`Copy excerpt`}
              disabled={entries.length === 0}
              onPress={copyExcerpt}
            />
            {entries.length > 0 ? (
              <SettingsActionRow
                icon="trash"
                label={gt`Clear log`}
                tone="danger"
                onPress={confirmClear}
              />
            ) : null}
          </SettingsSection>
          <Text className="px-2 text-sm leading-normal text-foreground-muted">
            {gt`Recent app, network, and connection events stored on this phone. Tokens and secrets are redacted before saving.`}
          </Text>
        </View>

        <SettingsSection title={gt`Events`}>
          <View className="gap-2 p-4">
            {entries.length === 0 ? (
              <Text className="text-sm text-foreground-muted">{gt`No events yet.`}</Text>
            ) : (
              <>
                <Text className="text-xs text-foreground-muted">{gt`Newest first.`}</Text>
                {blocks.map((block) => (
                  <LogBlock key={block.entries[0]?.id} entries={block.entries} />
                ))}
              </>
            )}
          </View>
          {showing < entries.length ? (
            <SettingsActionRow
              icon="arrow.down.circle"
              label={gt`Show older events`}
              onPress={() => setShown((count) => count + PAGE_LINES)}
            />
          ) : null}
        </SettingsSection>
      </ScrollView>
    </SettingsScreen>
  );
}

import { msg, part, plural } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useState, useSyncExternalStore } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { useAppearanceTypography } from "../../ui/fonts.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, copyText, shareFile } from "../../ui/uikit.ts";
import { ActionRow, ConfirmRow, Note, SettingsPage } from "../settings/controls.tsx";
import {
  formatSupportLogEntry,
  supportLog,
  supportLogExcerpt,
  type SupportLogEntry,
  type SupportLogLevel,
} from "./supportLog.ts";
import { clearSupportLogCache } from "./supportLogCapture.ts";

const PAGE_LINES = 500;

export function SupportLogScreen() {
  const m = useMessages();
  const theme = useTheme();
  const typography = useAppearanceTypography();
  const entries = useSyncExternalStore(supportLog.subscribe, supportLog.entries);
  const [shown, setShown] = useState(PAGE_LINES);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);

  const visibleEntries: ReadonlyArray<SupportLogEntry> = entries.slice(-shown).reverse();

  const colorForLevel = (level: SupportLogLevel) => {
    switch (level) {
      case "error":
        return theme.danger;
      case "warn":
        return theme.primaryText;
      default:
        return theme.secondary;
    }
  };

  const saveLogFile = async () => {
    setSaving(true);
    try {
      const timestamp = new Date().toISOString().replace(/[:.]/gu, "-");
      const content = supportLog.exportText(`Bud Code Support Log (${entries.length} events)`);
      const bytes = new TextEncoder().encode(content);
      await shareFile(bytes, `bud-code-support-${timestamp}.log`);
    } catch {
      alert(m(msg("Support log")), m(msg("Could not save the log file. Try again.")));
    } finally {
      setSaving(false);
    }
  };

  const copyExcerpt = () => {
    const excerpt = supportLogExcerpt(entries) || supportLog.exportText();
    copyText(excerpt);
    setCopied(true);
  };

  const eventCountLabel = m(
    msg`${plural({ count: entries.length }, { one: part`${{ count: entries.length }} event`, other: part`${{ count: entries.length }} events` })}`,
  );

  return (
    <SettingsPage>
      <GroupedSection title={eventCountLabel}>
        <ActionRow
          icon="square.and.arrow.up"
          title={m(msg("Save log file"))}
          busyTitle={m(msg("Preparing log…"))}
          busy={saving}
          disabled={entries.length === 0}
          onPress={() => void saveLogFile()}
        />
        <ActionRow
          icon={copied ? "checkmark" : "doc.on.doc"}
          title={copied ? m(msg("Copied")) : m(msg("Copy excerpt"))}
          disabled={entries.length === 0}
          onPress={copyExcerpt}
        />
        {entries.length > 0 ? (
          <ConfirmRow
            icon="trash"
            title={m(msg("Clear log"))}
            confirmTitle={m(msg("Tap again to clear the support log"))}
            destructive
            onConfirm={() => {
              clearSupportLogCache();
              setCopied(false);
            }}
          />
        ) : null}
      </GroupedSection>
      <Note>
        {m(
          msg(
            "Recent app, network, and connection events stored on this phone. Tokens and secrets are redacted before saving.",
          ),
        )}
      </Note>
      <GroupedSection title={m(msg("Events"))}>
        <View layout={{ gap: 6, padding: 14 }}>
          {visibleEntries.length === 0 ? (
            <Text fontSize={13} color={theme.secondary}>
              {m(msg("No events yet."))}
            </Text>
          ) : (
            <>
              <Text fontSize={12} color={theme.tertiary}>
                {m(msg("Newest first."))}
              </Text>
              {visibleEntries.map((entry) => (
                <Text
                  key={entry.id}
                  fontSize={11}
                  lineHeight={16}
                  color={colorForLevel(entry.level)}
                  numberOfLines={0}
                  {...(typography.monoFont ? { font: typography.monoFont } : {})}
                >
                  {formatSupportLogEntry(entry)}
                </Text>
              ))}
            </>
          )}
        </View>
        {visibleEntries.length < entries.length ? (
          <ActionRow
            icon="arrow.down.circle"
            title={m(msg("Show older events"))}
            onPress={() => setShown((count) => count + PAGE_LINES)}
          />
        ) : null}
      </GroupedSection>
    </SettingsPage>
  );
}

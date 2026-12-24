import { useState } from "react";
import { OPENBOT_BOT_MEMORY_MAX_LENGTH } from "@t3tools/contracts/openbot";
import { OPENBOT_CHANNEL_MEMORY_MAX_LENGTH } from "@t3tools/contracts/openbotChannels";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { msg } from "gt-i18n";
import { useMessages } from "../../i18n/messages.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";

export function OpenBotMemoryText({
  text,
  kind,
  onSave,
}: {
  readonly text: string;
  readonly kind: "bot" | "channel";
  readonly onSave: (text: string) => Promise<boolean>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const limit = kind == "bot" ? OPENBOT_BOT_MEMORY_MAX_LENGTH : OPENBOT_CHANNEL_MEMORY_MAX_LENGTH;
  const trimmed = draft?.trim();
  const save = async () => {
    if (!trimmed || saving || trimmed == text || trimmed.length > limit) return;
    setSaving(true);
    const saved = await onSave(trimmed);
    setSaving(false);
    if (saved) setDraft(null);
  };
  if (draft == null)
    return (
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Text fontSize={14} color={theme.foreground} numberOfLines={0} layout={{ flex: 1 }}>
          {text}
        </Text>
        <Button compact tone="text" label={m(msg("Edit"))} onPress={() => setDraft(text)} />
      </View>
    );
  return (
    <View layout={{ gap: 6 }}>
      <TextInput
        multiline
        defaultValue={text}
        onTextChanged={(change) => setDraft(change.text)}
        layout={{ minHeight: 54 }}
      />
      <View
        layout={{ flexDirection: "row", gap: 8, alignItems: "center", justifyContent: "flex-end" }}
      >
        <Text fontSize={12} color={theme.secondary}>{`${draft.length}/${limit}`}</Text>
        <Button
          compact
          tone="text"
          label={m(msg("Cancel"))}
          disabled={saving}
          onPress={() => setDraft(null)}
        />
        <Button
          compact
          tone="secondary"
          label={m(msg("Save"))}
          disabled={saving || !trimmed || trimmed == text || trimmed.length > limit}
          onPress={() => void save()}
        />
      </View>
    </View>
  );
}

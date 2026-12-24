import { useState } from "react";
import { OPENBOT_BOT_MEMORY_MAX_LENGTH } from "@t3tools/contracts/openbot";
import { OPENBOT_CHANNEL_MEMORY_MAX_LENGTH } from "@t3tools/contracts/openbotChannels";
import { TextInput, View } from "react-native";
import { useGT } from "gt-react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";

export function OpenBotMemoryText({
  text,
  kind,
  onSave,
}: {
  readonly text: string;
  readonly kind: "bot" | "channel";
  readonly onSave: (text: string) => Promise<boolean>;
}) {
  const gt = useGT();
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
      <View className="flex-row items-center gap-2">
        <Text className="min-w-0 flex-1 text-sm text-foreground">{text}</Text>
        <Button size="compact" tone="text" label={gt`Edit`} onPress={() => setDraft(text)} />
      </View>
    );
  return (
    <View className="gap-1.5">
      <TextInput
        multiline
        editable={!saving}
        value={draft}
        onChangeText={setDraft}
        className="min-h-14 rounded-xl border border-border-subtle bg-screen px-3 py-2 text-sm text-foreground"
      />
      <View className="flex-row items-center justify-end gap-2">
        <Text className="text-xs text-foreground-muted">
          {draft.length}/{limit}
        </Text>
        <Button
          size="compact"
          tone="text"
          label={gt`Cancel`}
          disabled={saving}
          onPress={() => setDraft(null)}
        />
        <Button
          size="compact"
          tone="secondary"
          label={gt`Save`}
          disabled={saving || !trimmed || trimmed == text || trimmed.length > limit}
          onPress={() => void save()}
        />
      </View>
    </View>
  );
}

import { useAtomValue } from "@effect/atom-react";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BotImportSession, type OpenBotArchive } from "@t3tools/shared/openbotImport";
import { msg, useMessages } from "gt-react-native";
import { useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ThemedSwitch } from "../../components/ui/ThemedSwitch";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

async function pickArchive(): Promise<OpenBotArchive | null> {
  const { getDocumentAsync } = await import("expo-document-picker");
  const result = await getDocumentAsync({
    type: ["application/zip", "application/x-zip-compressed"],
    multiple: false,
    copyToCacheDirectory: true,
  });
  if (result.canceled) return null;
  const { File, FileMode } = await import("expo-file-system");
  const file = new File(result.assets[0]!.uri);
  const handle = file.open(FileMode.ReadOnly);
  return {
    size: file.size,
    read: (_offset, length) => handle.readBytes(length),
    close: () => {
      handle.close();
      file.delete();
    },
  };
}

export function BotImport({
  environmentId,
  openBot,
}: {
  environmentId: EnvironmentId;
  openBot: (id: string) => void;
}) {
  const m = useMessages();
  const allowed = useAtomValue(serverEnvironment.openBotImport.permissionAtom(environmentId));
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const title = m(msg("Import bots"));
  const request = useAtomCommand(serverEnvironment.openBotImport, { reportFailure: false });
  const [session] = useState(
    () =>
      new BotImportSession(async (input) => {
        const result = await request({ environmentId, input });
        if (result._tag == "Success") return result.value;
        reportOpenBotFailure(title, result);
        return null;
      }),
  );
  const page = useSyncExternalStore(session.subscribe, session.snapshot);
  if (!allowed) return null;
  const choose = page._tag == "idle" || page._tag == "error" || page._tag == "review";
  return (
    <SettingsSection title={title}>
      <View className="gap-3 px-4 py-3">
        {choose ? (
          <Button
            size="compact"
            tone="secondary"
            label={m(msg("Choose ZIP file"))}
            onPress={() => void session.choose(pickArchive)}
          />
        ) : null}
        {session.items(page, m, { canManageProviders, openBot }).map((item) => {
          if (item.kind == "note")
            return (
              <Text key={item.key} selectable className="text-xs text-foreground-muted">
                {item.label}
              </Text>
            );
          if (item.kind == "choice")
            return (
              <View key={item.key} className="flex-row items-center gap-3">
                <View className="min-w-0 flex-1 gap-1">
                  <Text className="text-sm font-t3-medium text-foreground">{item.label}</Text>
                  <Text className="text-xs text-foreground-muted">{item.detail}</Text>
                </View>
                <ThemedSwitch
                  accessibilityLabel={item.label}
                  value={item.checked}
                  disabled={item.disabled}
                  onValueChange={item.run}
                />
              </View>
            );
          return (
            <Button
              key={item.key}
              size="compact"
              tone={item.primary ? "primary" : "secondary"}
              label={item.label}
              disabled={item.disabled}
              onPress={item.run}
            />
          );
        })}
      </View>
    </SettingsSection>
  );
}

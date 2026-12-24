import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { BotImportSession, type OpenBotArchive } from "@t3tools/shared/openbotImport";
import { T3UIKit } from "app-t3uikit";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useState, useSyncExternalStore } from "react";
import { useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { ToggleRow } from "../settings/controls.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

async function pickArchive(): Promise<OpenBotArchive | null> {
  const result = await new T3UIKit().pickDocuments({
    selectionLimit: 1,
    includeVideos: false,
    maxImageBytes: 0,
    maxImageEdge: 0,
    imageMimeTypes: [],
    maxVideoBytes: 0,
    shutterLabel: "",
    recordingLabel: "",
    startVideoLabel: "",
    stopVideoLabel: "",
  });
  const picked = result.attachments[0];
  if (!picked) {
    if (result.failedNames.length) throw new Error("Could not read the ZIP file.");
    return null;
  }
  const platform = t3Platform();
  const close = async () => {
    await platform.removeCacheFiles(picked.path);
    if (picked.thumbnailPath) await platform.removeCacheFiles(picked.thumbnailPath);
  };
  if (!picked.name.toLowerCase().endsWith(".zip")) {
    await close();
    throw new Error("Choose a ZIP file.");
  }
  return {
    size: picked.sizeBytes,
    read: async (offset, length) =>
      new Uint8Array(await platform.readCacheFilePart(picked.path, offset, length)),
    close,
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
  const theme = useTheme();
  const allowed = useAtomValue(serverEnvironment.openBotImport.permissionAtom(environmentId));
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const title = m(msg("Import bots"));
  const [session] = useState(
    () =>
      new BotImportSession(async (input) => {
        const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openBotImport, {
          environmentId,
          input,
        });
        if (result._tag == "Success") return result.value;
        reportOpenBotFailure(title, result, m);
        return null;
      }),
  );
  const page = useSyncExternalStore(session.subscribe, session.snapshot);
  if (!allowed) return null;
  const choose = page._tag == "idle" || page._tag == "error" || page._tag == "review";
  return (
    <GroupedSection title={title}>
      <View layout={{ gap: 10, padding: 16 }}>
        {choose ? (
          <Button
            compact
            tone="secondary"
            label={m(msg("Choose ZIP file"))}
            onPress={() => void session.choose(pickArchive)}
          />
        ) : null}
        {session.items(page, m, { canManageProviders, openBot }).map((item) => {
          if (item.kind == "note")
            return (
              <Text key={item.key} fontSize={13} color={theme.secondary} numberOfLines={0}>
                {item.label}
              </Text>
            );
          if (item.kind == "choice")
            return (
              <ToggleRow
                key={item.key}
                title={item.label}
                description={item.detail}
                value={item.checked}
                disabled={item.disabled}
                onChange={item.run}
              />
            );
          return (
            <Button
              key={item.key}
              compact
              tone={item.primary ? "primary" : "secondary"}
              label={item.label}
              disabled={item.disabled}
              onPress={item.run}
            />
          );
        })}
      </View>
    </GroupedSection>
  );
}

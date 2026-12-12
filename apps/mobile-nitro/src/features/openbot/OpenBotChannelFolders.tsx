import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  OPENBOT_CHANNEL_FOLDER_LIMIT,
  type EnvironmentId,
  type OpenBotChannel,
  type OpenBotChannelFolderChange,
  type OpenBotChannelFolderList,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, prompt, showAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

function folderName(folderPath: string): string {
  const trimmed = folderPath.replace(/[\\/]+$/u, "");
  return trimmed.split(/[\\/]/u).at(-1) || folderPath;
}

type FolderEdit =
  | { readonly _tag: "add"; readonly path: string }
  | { readonly _tag: "remove"; readonly path: string };

const ROW = { paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 10 } as const;

/** OpenBot's channel folders: host folders every member can change files and run commands in. */
export function ChannelFoldersSection(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, channel } = props;
  const atom = serverEnvironment.openbotChannelFolders({
    environmentId,
    input: { channelId: channel.id },
  });
  const queried = AsyncResult.getOrElse(useAtomValue(atom), () => null);
  const refresh = useAtomRefresh(atom);
  const [saving, setSaving] = useState(false);
  const [latest, setLatest] = useState<OpenBotChannelFolderList | null>(null);
  const folders =
    latest?.folders ??
    queried?.folders ??
    (channel.folders ?? []).map((path) => ({ path, found: true }));
  const name = channel.name;

  const mutate = async (change: FolderEdit): Promise<OpenBotChannelFolderChange | null> => {
    setSaving(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotChannelFolder,
      { environmentId, input: { channelId: channel.id, change } },
    ).finally(() => setSaving(false));
    if (reportOpenBotFailure(m(msg("Could not change the folders.")), result, m)) return null;
    if (result._tag !== "Success") return null;
    setLatest(result.value.list);
    refresh();
    return result.value;
  };

  const offerUndo = async (title: string) => {
    const index = await showAlert(title, "", [
      { title: m(msg("OK")), style: "cancel" },
      { title: m(msg("Undo")), style: "default" },
    ]);
    return index === 1;
  };

  const report = async (change: OpenBotChannelFolderChange) => {
    const folder = folderName(change.path);
    switch (change._tag) {
      case "added":
        if (
          await offerUndo(
            m(msg`Members of ${{ channel: name }} can now change files in ${{ folder }}`),
          )
        ) {
          await mutate({ _tag: "remove", path: change.path });
          for (const previous of change.replaced) await mutate({ _tag: "add", path: previous });
        }
        return;
      case "removed":
        if (
          await offerUndo(
            m(msg`Members of ${{ channel: name }} can no longer change files in ${{ folder }}`),
          )
        ) {
          await mutate({ _tag: "add", path: change.path });
        }
        return;
      case "covered":
        alert(
          change.folder === change.path
            ? m(msg`${{ folder }} is already added`)
            : m(
                msg`${{ folder }} is in ${{ parent: folderName(change.folder) }}, which is already added`,
              ),
          "",
        );
        return;
      case "refused":
        alert(
          change.refusal === "limit"
            ? m(msg`You can add at most ${{ count: OPENBOT_CHANNEL_FOLDER_LIMIT }} folders`)
            : change.refusal === "protected"
              ? m(msg`You cannot add ${{ folder }}: it holds app data or member workspaces`)
              : m(msg`${{ folder }} is not a folder on this computer`),
          "",
        );
        return;
    }
  };

  const edit = async (change: FolderEdit) => {
    const outcome = await mutate(change);
    if (outcome !== null) await report(outcome);
  };

  const add = async () => {
    const value = await prompt({
      title: m(msg("Folder path")),
      initialValue: "",
      confirmText: m(msg("Add folder")),
    });
    const folderPath = value?.trim();
    if (folderPath) await edit({ _tag: "add", path: folderPath });
  };

  return (
    <GroupedSection title={m(msg("Folders"))}>
      <View layout={ROW}>
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {m(
            msg`All members of ${{ channel: name }} can change files and run commands in these folders.`,
          )}
        </Text>
      </View>
      {folders.length === 0 ? (
        <View layout={ROW}>
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("No folders added yet."))}
          </Text>
        </View>
      ) : (
        folders.map((folder) => (
          <View
            key={folder.path}
            layout={{ ...ROW, flexDirection: "row", alignItems: "center", gap: 10 }}
          >
            <Icon name="folder" size={16} color={theme.secondary} />
            <View layout={{ flex: 1, minWidth: 0 }}>
              <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                <Text fontSize={15} fontWeight="medium" color={theme.foreground} numberOfLines={1}>
                  {folderName(folder.path)}
                </Text>
                {folder.found ? null : (
                  <Text fontSize={12} color={theme.warningForeground}>
                    {m(msg("Not found"))}
                  </Text>
                )}
              </View>
              <Text fontSize={12} color={theme.secondary} numberOfLines={1}>
                {folder.path}
              </Text>
            </View>
            <Button
              compact
              tone="text"
              label={m(msg("Remove"))}
              disabled={saving}
              onPress={() => void edit({ _tag: "remove", path: folder.path })}
            />
          </View>
        ))
      )}
      <View layout={ROW}>
        <Button
          compact
          tone="secondary"
          icon="plus"
          label={m(msg("Add folder…"))}
          disabled={saving || folders.length >= OPENBOT_CHANNEL_FOLDER_LIMIT}
          onPress={() => void add()}
        />
      </View>
    </GroupedSection>
  );
}

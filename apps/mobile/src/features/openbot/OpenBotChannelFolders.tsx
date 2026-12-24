import { useAtomValue } from "@effect/atom-react";
import {
  HOST_FOLDER_LIMIT,
  type HostFolderLocation,
  hostFolderListing,
  hostFolderTarget,
} from "@t3tools/client-runtime/state/filesystem";
import { ensureBrowseDirectoryPath } from "@t3tools/client-runtime/state/projects";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  openBotFolderOwner,
  type OpenBotFolderOwner,
  type OpenBotChannelFolderChange,
  type OpenBotChannelFolderList,
  type OpenBotChannelFolderInput,
} from "@t3tools/contracts/openbotChannels";
import { T, useGT, Var } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { ListRow } from "../../components/ui/ListRow";
import { filesystemEnvironment } from "../../state/filesystem";
import { useEnvironmentScope } from "../../state/session";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";

function folderName(folderPath: string): string {
  const trimmed = folderPath.replace(/[\\/]+$/u, "");
  return trimmed.split(/[\\/]/u).at(-1) || folderPath;
}

type FolderEdit = OpenBotChannelFolderInput["change"];
type FolderPicker = { readonly replace?: string };

export function ChannelFoldersSection(
  props: OpenBotFolderOwner & { readonly environmentId: EnvironmentId },
) {
  const { environmentId } = props;
  const {
    target,
    name,
    personal,
    exclusions,
    limit,
    folders: initialFolders,
  } = openBotFolderOwner(props);
  const canEdit = useAtomValue(
    serverEnvironment.changeOpenBotChannelFolder.permissionAtom(environmentId),
  );
  const gt = useGT();
  const query = useEnvironmentQuery(
    serverEnvironment.openbotChannelFolders({ environmentId, input: target }),
  );
  const changeFolder = useAtomCommand(serverEnvironment.changeOpenBotChannelFolder, {
    reportFailure: false,
  });
  const canBrowse = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const [picker, setPicker] = useState<FolderPicker | null>(null);
  const [saving, setSaving] = useState(false);
  const [latest, setLatest] = useState<OpenBotChannelFolderList | null>(null);
  const folders =
    latest?.folders ?? query.data?.folders ?? initialFolders.map((path) => ({ path, found: true }));

  const mutate = async (change: FolderEdit): Promise<OpenBotChannelFolderChange | null> => {
    setSaving(true);
    const result = await changeFolder({
      environmentId,
      input: { ...target, change },
    }).finally(() => setSaving(false));
    if (reportOpenBotFailure(gt`Could not change the folders.`, result)) return null;
    if (result._tag !== "Success") return null;
    setLatest(result.value.list);
    query.refresh();
    return result.value;
  };

  const report = (change: OpenBotChannelFolderChange) => {
    const folder = folderName(change.path);
    switch (change._tag) {
      case "replaced":
        Dialog.alert(
          exclusions ? gt`Excluded ${{ folder }}` : gt`Added ${{ folder }} to ${{ bot: name }}`,
        );
        return;
      case "added":
        Dialog.confirm({
          title: personal
            ? exclusions
              ? gt`Excluded ${{ folder }}`
              : gt`Added ${{ folder }} to ${{ bot: name }}`
            : gt`Members of ${{ channel: name }} can now change files in ${{ folder }}`,
          confirmText: gt`Undo`,
          cancelText: gt`OK`,
          onConfirm: async () => {
            await mutate({ _tag: "remove", path: change.path });
            for (const previous of change.replaced) await mutate({ _tag: "add", path: previous });
          },
        });
        return;
      case "removed":
        Dialog.confirm({
          title: personal
            ? exclusions
              ? gt`Included ${{ folder }}`
              : gt`Removed ${{ folder }} from ${{ bot: name }}`
            : gt`Members of ${{ channel: name }} can no longer change files in ${{ folder }}`,
          confirmText: gt`Undo`,
          cancelText: gt`OK`,
          onConfirm: () => void mutate({ _tag: "add", path: change.path }),
        });
        return;
      case "covered":
        Dialog.alert(
          change.folder === change.path
            ? gt`${{ folder }} is already added`
            : gt`${{ folder }} is in ${{ parent: folderName(change.folder) }}, which is already added`,
        );
        return;
      case "refused":
        Dialog.alert(
          change.refusal == "outside" || change.refusal == "root"
            ? gt`Choose a subfolder of the workspace, the shared folder or an added folder.`
            : change.refusal === "limit"
              ? gt`You can add at most ${{ count: limit }} folders`
              : change.refusal === "protected"
                ? gt`You cannot add ${{ folder }}: it holds app data or member workspaces`
                : gt`${{ folder }} is not a folder on this computer`,
        );
        return;
    }
  };

  const edit = async (change: FolderEdit) => {
    const outcome = await mutate(change);
    if (outcome?._tag == "added" || outcome?._tag == "replaced") setPicker(null);
    if (outcome != null) report(outcome);
  };

  const remove = (path: string) => {
    const folder = folderName(path);
    Dialog.confirm({
      title: gt`Remove ${{ folder }}?`,
      message: personal
        ? path
        : gt`Members of ${{ channel: name }} can no longer change files in ${{ folder }}`,
      confirmText: gt`Remove`,
      destructive: true,
      onConfirm: () => void edit({ _tag: "remove", path }),
    });
  };

  const enterPath = (selection: FolderPicker) =>
    Dialog.prompt({
      title: exclusions
        ? gt`Exclude folder`
        : selection.replace
          ? gt`Locate folder`
          : gt`Add folder`,
      message: exclusions
        ? gt`Choose a subfolder of the workspace, the shared folder or an added folder.`
        : personal
          ? gt`Choose a folder on this machine for this bot.`
          : gt`Choose a folder on this machine to share with every member of the channel.`,
      placeholder: gt`Folder path`,
      initialValue: selection.replace ?? "",
      confirmText: exclusions
        ? gt`Exclude folder`
        : selection.replace
          ? gt`Locate folder`
          : gt`Add folder`,
      onConfirm: (value) => {
        const folderPath = value.trim();
        if (folderPath) void edit({ _tag: "add", path: folderPath, ...selection });
      },
    });

  const choose = (selection: FolderPicker) => {
    if (canBrowse) setPicker(selection);
    else void enterPath(selection);
  };

  return (
    <SettingsSection title={exclusions ? gt`Excluded folders` : gt`Folders`}>
      <View className="border-b border-border-subtle px-4 py-3">
        <Text className="text-xs text-foreground-muted">
          {exclusions ? (
            gt`This bot can read these folders but cannot write to them.`
          ) : personal ? (
            <T>
              <Var>{name}</Var> can change files and run commands in these folders.
            </T>
          ) : (
            <T>
              All members of <Var>{name}</Var> can change files and run commands in these folders.
            </T>
          )}
        </Text>
      </View>
      {folders.length === 0 ? (
        <View className="border-b border-border-subtle px-4 py-3">
          <Text className="text-sm text-foreground-muted">
            <T>No folders added yet.</T>
          </Text>
        </View>
      ) : (
        folders.map((folder) => {
          const label = folderName(folder.path);
          return (
            <View
              key={folder.path}
              className="flex-row items-center gap-2 border-b border-border-subtle px-4 py-2.5"
            >
              <SymbolView name="folder" size={16} tintColorClassName="accent-foreground-muted" />
              <View className="min-w-0 flex-1">
                <View className="flex-row items-center gap-2">
                  <Text className="font-t3-medium text-sm text-foreground" numberOfLines={1}>
                    {label}
                  </Text>
                  {folder.found ? null : (
                    <Text className="text-xs text-warning-foreground">
                      <T>Not found</T>
                    </Text>
                  )}
                </View>
                <Text className="font-mono text-xs text-foreground-muted" numberOfLines={1}>
                  {folder.path}
                </Text>
              </View>
              {personal && !exclusions && !folder.found ? (
                <Button
                  size="compact"
                  tone="text"
                  label={gt`Locate folder`}
                  disabled={!canEdit || saving}
                  onPress={() => choose({ replace: folder.path })}
                />
              ) : null}
              <Button
                size="compact"
                tone="text"
                label={gt`Remove`}
                accessibilityLabel={gt`Remove ${{ folder: label }}`}
                disabled={!canEdit || saving}
                onPress={() => remove(folder.path)}
              />
            </View>
          );
        })
      )}
      {picker && canBrowse ? (
        <HostFolderBrowser
          key={picker.replace}
          selection={picker}
          exclusions={exclusions}
          environmentId={environmentId}
          saving={saving}
          onAdd={(path) => void edit({ _tag: "add", path, ...picker })}
          onCancel={() => setPicker(null)}
        />
      ) : (
        <View className="px-4 py-3">
          <Button
            size="compact"
            tone="secondary"
            icon="plus"
            label={exclusions ? gt`Exclude folder` : gt`Add folder…`}
            disabled={!canEdit || saving || folders.length >= limit}
            onPress={() => choose({})}
          />
        </View>
      )}
    </SettingsSection>
  );
}

function HostFolderBrowser(props: {
  readonly environmentId: EnvironmentId;
  readonly saving: boolean;
  readonly selection: FolderPicker;
  readonly exclusions: boolean;
  readonly onAdd: (path: string) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const { environmentId, saving } = props;
  const [location, setLocation] = useState<HostFolderLocation | null>(null);
  const [typed, setTyped] = useState<string | null>(props.selection.replace ?? null);
  const query = useEnvironmentQuery(
    filesystemEnvironment.browse({
      environmentId,
      input: location
        ? { partialPath: ensureBrowseDirectoryPath(location.path) }
        : { partialPath: "~", includeVolumes: true },
    }),
  );
  const listing = query.data && hostFolderListing(query.data);
  const home = location ? location.home : listing?.path;
  const volumes = location ? location.volumes : listing?.volumes;
  const busy = query.isPending || saving;
  const path = listing?.path;
  const target = path && home ? hostFolderTarget(typed ?? path, path, home) : null;
  const go = (next: string) => {
    if (!home || busy) return;
    setLocation({ path: next, home, volumes });
    setTyped(null);
  };
  return (
    <View className="gap-2 py-3">
      <View className="gap-2 px-4">
        <View className="flex-row flex-wrap gap-2">
          <Button
            size="compact"
            tone="text"
            label={gt`Cancel`}
            disabled={saving}
            onPress={props.onCancel}
          />
          <Button
            size="compact"
            tone="primary"
            label={
              props.exclusions
                ? gt`Exclude folder`
                : props.selection.replace
                  ? gt`Locate folder`
                  : gt`Add folder`
            }
            disabled={busy || !target}
            onPress={() => {
              if (target) props.onAdd(target);
            }}
          />
        </View>
        {home ? (
          <View className="flex-row flex-wrap gap-1">
            <Button size="compact" label={gt`Home`} disabled={busy} onPress={() => go(home)} />
            {volumes?.map((entry) => (
              <Button
                key={entry.fullPath}
                size="compact"
                label={entry.name}
                disabled={busy}
                onPress={() => go(entry.fullPath)}
              />
            ))}
          </View>
        ) : null}
        {path ? (
          <TextInput
            accessibilityLabel={gt`Folder path`}
            value={typed ?? path}
            editable={!busy}
            autoCapitalize="none"
            autoCorrect={false}
            returnKeyType="go"
            onChangeText={setTyped}
            onSubmitEditing={() => {
              if (target && target != path) go(target);
            }}
            className="min-h-10 rounded-xl border border-border-subtle bg-screen px-3 py-2 font-mono text-sm text-foreground"
          />
        ) : null}
        {query.error ? (
          <>
            <Text className="text-sm text-danger-foreground">{query.error}</Text>
            <Button size="compact" label={gt`Retry`} disabled={busy} onPress={query.refresh} />
          </>
        ) : query.isPending ? (
          <Text className="text-sm text-foreground-muted">
            <T>Loading folders…</T>
          </Text>
        ) : null}
      </View>
      {listing?.parent ? (
        <ListRow
          label=".."
          icon="arrow.turn.left.up"
          disabled={busy}
          onPress={() => {
            if (listing.parent) go(listing.parent);
          }}
        />
      ) : null}
      {listing?.entries.map((entry) => (
        <ListRow
          key={entry.fullPath}
          label={entry.name}
          icon="folder"
          disabled={busy}
          onPress={() => go(entry.fullPath)}
        />
      ))}
      {listing?.entries.length == 0 ? (
        <Text className="px-4 text-sm text-foreground-muted">
          <T>No subfolders.</T>
        </Text>
      ) : null}
      {listing?.truncated ? (
        <Text className="px-4 text-xs text-foreground-muted">
          <T>
            Showing the first <Var>{HOST_FOLDER_LIMIT}</Var> folders.
          </T>
        </Text>
      ) : null}
    </View>
  );
}

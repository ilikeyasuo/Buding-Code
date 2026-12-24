import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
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
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { useState } from "react";
import { Text, TextInput, View } from "nitro-ui-renderer";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { filesystemEnvironment } from "../../state/filesystem.ts";
import { formatQueryError } from "../../state/forge.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection, GroupedRow } from "../../ui/Grouped.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert, prompt, showAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

function folderName(folderPath: string): string {
  const trimmed = folderPath.replace(/[\\/]+$/u, "");
  return trimmed.split(/[\\/]/u).at(-1) || folderPath;
}

type FolderEdit = OpenBotChannelFolderInput["change"];
type FolderPicker = { readonly replace?: string };

const ROW = { paddingLeft: 18, paddingRight: 18, paddingTop: 10, paddingBottom: 10 } as const;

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
  const m = useMessages();
  const theme = useTheme();
  const atom = serverEnvironment.openbotChannelFolders({
    environmentId,
    input: target,
  });
  const queried = AsyncResult.getOrElse(useAtomValue(atom), () => null);
  const refresh = useAtomRefresh(atom);
  const canBrowse = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const [picker, setPicker] = useState<FolderPicker | null>(null);
  const [saving, setSaving] = useState(false);
  const [latest, setLatest] = useState<OpenBotChannelFolderList | null>(null);
  const folders =
    latest?.folders ?? queried?.folders ?? initialFolders.map((path) => ({ path, found: true }));

  const mutate = async (change: FolderEdit): Promise<OpenBotChannelFolderChange | null> => {
    setSaving(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotChannelFolder,
      { environmentId, input: { ...target, change } },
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
      case "replaced":
        alert(
          exclusions
            ? m(msg`Excluded ${{ folder }}`)
            : m(msg`Added ${{ folder }} to ${{ bot: name }}`),
          "",
        );
        return;
      case "added":
        if (
          await offerUndo(
            personal
              ? exclusions
                ? m(msg`Excluded ${{ folder }}`)
                : m(msg`Added ${{ folder }} to ${{ bot: name }}`)
              : m(msg`Members of ${{ channel: name }} can now change files in ${{ folder }}`),
          )
        ) {
          await mutate({ _tag: "remove", path: change.path });
          for (const previous of change.replaced) await mutate({ _tag: "add", path: previous });
        }
        return;
      case "removed":
        if (
          await offerUndo(
            personal
              ? exclusions
                ? m(msg`Included ${{ folder }}`)
                : m(msg`Removed ${{ folder }} from ${{ bot: name }}`)
              : m(msg`Members of ${{ channel: name }} can no longer change files in ${{ folder }}`),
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
          change.refusal == "outside" || change.refusal == "root"
            ? m(msg("Choose a subfolder of the workspace, the shared folder or an added folder."))
            : change.refusal === "limit"
              ? m(msg`You can add at most ${{ count: limit }} folders`)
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
    if (outcome?._tag == "added" || outcome?._tag == "replaced") setPicker(null);
    if (outcome != null) await report(outcome);
  };

  const remove = async (path: string) => {
    const folder = folderName(path);
    const confirmed = await confirmAlert({
      title: m(msg`Remove ${{ folder }}?`),
      message: personal
        ? path
        : m(msg`Members of ${{ channel: name }} can no longer change files in ${{ folder }}`),
      confirmTitle: m(msg("Remove")),
      destructive: true,
    });
    if (confirmed) await edit({ _tag: "remove", path });
  };

  const enterPath = async (selection: FolderPicker) => {
    const value = await prompt({
      title: m(msg("Folder path")),
      initialValue: selection.replace ?? "",
      confirmText: exclusions
        ? m(msg("Exclude folder"))
        : selection.replace
          ? m(msg("Locate folder"))
          : m(msg("Add folder")),
    });
    const folderPath = value?.trim();
    if (folderPath) await edit({ _tag: "add", path: folderPath, ...selection });
  };

  const choose = (selection: FolderPicker) => {
    if (canBrowse) setPicker(selection);
    else void enterPath(selection);
  };

  return (
    <GroupedSection title={exclusions ? m(msg("Excluded folders")) : m(msg("Folders"))}>
      <View layout={ROW}>
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {exclusions
            ? m(msg("This bot can read these folders but cannot write to them."))
            : personal
              ? m(msg`${{ bot: name }} can change files and run commands in these folders.`)
              : m(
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
            {personal && !exclusions && !folder.found ? (
              <Button
                compact
                tone="text"
                label={m(msg("Locate folder"))}
                disabled={!canEdit || saving}
                onPress={() => choose({ replace: folder.path })}
              />
            ) : null}
            <Button
              compact
              tone="text"
              label={m(msg("Remove"))}
              disabled={!canEdit || saving}
              onPress={() => void remove(folder.path)}
            />
          </View>
        ))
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
        <View layout={ROW}>
          <Button
            compact
            tone="secondary"
            icon="plus"
            label={exclusions ? m(msg("Exclude folder")) : m(msg("Add folder…"))}
            disabled={!canEdit || saving || folders.length >= limit}
            onPress={() => choose({})}
          />
        </View>
      )}
    </GroupedSection>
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
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, saving } = props;
  const [location, setLocation] = useState<HostFolderLocation | null>(null);
  const [typed, setTyped] = useState<string | null>(props.selection.replace ?? null);
  const atom = filesystemEnvironment.browse({
    environmentId,
    input: location
      ? { partialPath: ensureBrowseDirectoryPath(location.path) }
      : { partialPath: "~", includeVolumes: true },
  });
  const query = useAtomValue(atom);
  const refresh = useAtomRefresh(atom);
  const listing = query._tag == "Success" ? hostFolderListing(query.value) : null;
  const home = location ? location.home : listing?.path;
  const volumes = location ? location.volumes : listing?.volumes;
  const busy = query.waiting || saving;
  const path = listing?.path;
  const target = path && home ? hostFolderTarget(typed ?? path, path, home) : null;
  const go = (next: string) => {
    if (!home || busy) return;
    setLocation({ path: next, home, volumes });
    setTyped(null);
  };
  return (
    <View layout={{ gap: 8, paddingTop: 12, paddingBottom: 12 }}>
      <View layout={{ gap: 8, paddingLeft: 18, paddingRight: 18 }}>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            compact
            tone="text"
            label={m(msg("Cancel"))}
            disabled={saving}
            onPress={props.onCancel}
          />
          <Button
            compact
            tone="primary"
            label={
              props.exclusions
                ? m(msg("Exclude folder"))
                : props.selection.replace
                  ? m(msg("Locate folder"))
                  : m(msg("Add folder"))
            }
            disabled={busy || !target}
            onPress={() => {
              if (target) props.onAdd(target);
            }}
          />
        </View>
        {home ? (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 4 }}>
            <Button compact label={m(msg("Home"))} disabled={busy} onPress={() => go(home)} />
            {volumes?.map((entry) => (
              <Button
                key={entry.fullPath}
                compact
                label={entry.name}
                disabled={busy}
                onPress={() => go(entry.fullPath)}
              />
            ))}
          </View>
        ) : null}
        {path ? (
          <View
            style={{ background: theme.screen, cornerRadius: 10 }}
            layout={{ paddingLeft: 10, paddingRight: 10 }}
          >
            <TextInput
              key={path}
              defaultValue={path}
              placeholder={m(msg("Folder path"))}
              multiline
              onTextChanged={(change) => setTyped(change.text)}
              onBeforeTextChange={(edit) => {
                if (!edit.proposedText.includes("\n")) return edit.proposedText;
                if (target && target != path) go(target);
                return edit.text;
              }}
              layout={{ minHeight: 44, paddingTop: 10, paddingBottom: 10 }}
            />
          </View>
        ) : null}
        {query._tag == "Failure" ? (
          <>
            <Text fontSize={14} color={theme.danger} numberOfLines={0}>
              {formatQueryError(query.cause, m)}
            </Text>
            <Button compact label={m(msg("Retry"))} disabled={busy} onPress={refresh} />
          </>
        ) : query.waiting ? (
          <Text fontSize={14} color={theme.secondary}>
            {m(msg("Loading folders…"))}
          </Text>
        ) : null}
      </View>
      {listing?.parent ? (
        <GroupedRow
          title=".."
          icon="arrow.turn.left.up"
          disabled={busy}
          onPress={() => {
            if (listing.parent) go(listing.parent);
          }}
        />
      ) : null}
      {listing?.entries.map((entry) => (
        <GroupedRow
          key={entry.fullPath}
          title={entry.name}
          icon="folder"
          disabled={busy}
          onPress={() => go(entry.fullPath)}
        />
      ))}
      {listing?.entries.length == 0 ? (
        <Text layout={ROW} fontSize={14} color={theme.secondary}>
          {m(msg("No subfolders."))}
        </Text>
      ) : null}
      {listing?.truncated ? (
        <Text layout={ROW} fontSize={12} color={theme.secondary} numberOfLines={0}>
          {m(msg`Showing the first ${{ count: HOST_FOLDER_LIMIT }} folders.`)}
        </Text>
      ) : null}
    </View>
  );
}

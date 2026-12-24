import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import {
  PROJECT_SPACE_NAME_MAX_LENGTH,
  type ProjectSpace,
  type ProjectSpaceId,
  type ProjectSpaceSettings,
} from "@t3tools/contracts/projectSpaces";
import {
  assignProjectsToSpace,
  createProjectSpace,
  deleteProjectSpace,
  isProjectSpaceNameTaken,
  liveProjectSpaces,
  moveProjectSpace,
  renameProjectSpace,
  resolveGroupSpaceId,
  UNASSIGNED_SPACE_KEY,
} from "@t3tools/client-runtime/state/project-spaces";
import { supportsSharedSettingsSync } from "@t3tools/client-runtime/state/shared-settings";
import { useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";

import * as Dialog from "../../components/ui/Dialog";
import type { MenuProps } from "../../components/ui/Menu.types";
import { uuidv4 } from "../../lib/uuid";
import { useEnvironments } from "../../state/environments";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentsWithScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useMobileProjectSpaceSettings } from "./projectSpaces";

const nowIso = () => new Date().toISOString();
const MOVE_ACTION_PREFIX = "move-to-space:";
const NEW_SPACE_ACTION = "move-to-new-space";

/** Space edits on mobile, written like web: to every connected host, which merges them. */
export function useProjectSpaceActions() {
  const gt = useGT();
  const settings = useMobileProjectSpaceSettings();
  const { environments } = useEnvironments();
  const targets = environments.filter(supportsSharedSettingsSync);
  const writable = useEnvironmentsWithScope(targets, AuthSettingsWriteScope);
  const writeTargets = targets.filter((target) => writable.has(target.environmentId));
  const updateSettings = useAtomCommand(serverEnvironment.updateSettings, {
    label: "project spaces update",
    reportFailure: true,
  });
  const spaces = liveProjectSpaces(settings);
  const unassignedLabel = gt({ context: "projects in no space" })`Unassigned`;

  const write = async (next: ProjectSpaceSettings) => {
    await Promise.all(
      writeTargets.map((target) =>
        updateSettings({
          environmentId: target.environmentId,
          input: { patch: { projectSpaces: next } },
        }),
      ),
    );
  };

  const promptName = (input: {
    readonly title: string;
    readonly confirmText: string;
    readonly initialValue: string;
    readonly exceptId?: ProjectSpaceId;
    readonly onName: (name: string) => void;
  }) =>
    Dialog.prompt({
      title: input.title,
      placeholder: gt`Space name`,
      initialValue: input.initialValue,
      confirmText: input.confirmText,
      onConfirm: (value) => {
        const name = value.trim().slice(0, PROJECT_SPACE_NAME_MAX_LENGTH);
        if (name.length === 0 || name === input.initialValue) return;
        if (isProjectSpaceNameTaken(settings, name, input.exceptId)) {
          Dialog.alert(gt`A space with this name already exists.`);
          return;
        }
        input.onName(name);
      },
    });

  const createSpace = (assignTo?: ReadonlyArray<ScopedProjectRef>) =>
    promptName({
      title: gt`New space`,
      confirmText: gt({ context: "verb, creates a project space" })`Create`,
      initialValue: "",
      onName: (name) => {
        const now = nowIso();
        const id = uuidv4() as ProjectSpaceId;
        const created = createProjectSpace(settings, { id, name, now });
        void write(
          assignTo
            ? assignProjectsToSpace(created, { memberRefs: assignTo, spaceId: id, now })
            : created,
        );
      },
    });

  const renameSpace = (space: ProjectSpace) =>
    promptName({
      title: gt`Rename space`,
      confirmText: gt({ context: "verb, confirms renaming a project space" })`Rename`,
      initialValue: space.name,
      exceptId: space.id,
      onName: (name) =>
        void write(renameProjectSpace(settings, { id: space.id, name, now: nowIso() })),
    });

  const deleteSpace = (space: ProjectSpace) =>
    Dialog.confirm({
      title: gt`Delete the space ${{ space: space.name }}? Its projects move to Unassigned.`,
      confirmText: gt({ context: "verb, deletes a project space" })`Delete`,
      destructive: true,
      onConfirm: () => void write(deleteProjectSpace(settings, { id: space.id, now: nowIso() })),
    });

  const currentSpaceKey = (memberRefs: ReadonlyArray<ScopedProjectRef>) =>
    resolveGroupSpaceId(memberRefs, settings) ?? UNASSIGNED_SPACE_KEY;

  /** Each space, Unassigned and New space; pass the chosen id to `onProjectMenuAction`. */
  const spaceChoiceActions = (
    memberRefs: ReadonlyArray<ScopedProjectRef>,
  ): MenuProps["actions"] => {
    const current = currentSpaceKey(memberRefs);
    const choice = (key: string, title: string) => ({
      id: `${MOVE_ACTION_PREFIX}${key}`,
      title,
      state: key === current ? ("on" as const) : ("off" as const),
    });
    return [
      ...spaces.map((space) => choice(space.id, space.name)),
      ...(spaces.length > 0 ? [choice(UNASSIGNED_SPACE_KEY, unassignedLabel)] : []),
      { id: NEW_SPACE_ACTION, title: gt`New space…`, image: "plus" },
    ];
  };

  /** Long-press actions for a project row; pass the event to `onProjectMenuAction`. */
  const projectMenuActions = (
    memberRefs: ReadonlyArray<ScopedProjectRef>,
  ): MenuProps["actions"] => [
    {
      id: "move-to-space",
      title: gt`Move to space`,
      image: "folder",
      subactions: spaceChoiceActions(memberRefs),
    },
  ];

  const spaceName = (memberRefs: ReadonlyArray<ScopedProjectRef>) => {
    const key = currentSpaceKey(memberRefs);
    return spaces.find((space) => space.id === key)?.name ?? unassignedLabel;
  };

  const moveSpace = (space: ProjectSpace, direction: "up" | "down") =>
    void write(moveProjectSpace(settings, { id: space.id, direction, now: nowIso() }));

  const onProjectMenuAction = (memberRefs: ReadonlyArray<ScopedProjectRef>, actionId: string) => {
    if (actionId === NEW_SPACE_ACTION) return createSpace(memberRefs);
    if (!actionId.startsWith(MOVE_ACTION_PREFIX)) return;
    const spaceKey = actionId.slice(MOVE_ACTION_PREFIX.length);
    if (spaceKey === currentSpaceKey(memberRefs)) return;
    void write(
      assignProjectsToSpace(settings, {
        memberRefs,
        spaceId: spaceKey === UNASSIGNED_SPACE_KEY ? null : (spaceKey as ProjectSpaceId),
        now: nowIso(),
      }),
    );
  };

  return {
    settings,
    spaces,
    unassignedLabel,
    canWrite: writeTargets.length > 0,
    createSpace,
    renameSpace,
    deleteSpace,
    moveSpace,
    spaceName,
    spaceChoiceActions,
    projectMenuActions,
    onProjectMenuAction,
  };
}

/** Collapsed spaces in the project picker, per device like the thread list's folders. */
export function useCollapsedProjectSpaces() {
  const preferencesResult = useAtomValue(mobilePreferencesAtom);
  const savePreferences = useAtomCommand(saveMobilePreferences);
  const loaded = AsyncResult.isSuccess(preferencesResult);
  const collapsed = new Set(loaded ? (preferencesResult.value.collapsedProjectSpaces ?? []) : []);
  const toggle = (spaceKey: string) => {
    if (!loaded) return;
    // Transforms read optimistic state so same-frame presses toggle twice.
    void savePreferences({
      transform: (current) => {
        const next = new Set(current.collapsedProjectSpaces ?? []);
        if (!next.delete(spaceKey)) next.add(spaceKey);
        return { collapsedProjectSpaces: [...next] };
      },
    });
  };
  return { collapsed, toggle };
}

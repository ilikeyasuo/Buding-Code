import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ProjectSpaceId, ProjectSpaceSettings } from "@t3tools/contracts/projectSpaces";
import {
  assignProjectsToSpace,
  deleteProjectSpace,
  liveProjectSpaces,
  moveProjectSpace,
  resolveGroupSpaceId,
  UNASSIGNED_SPACE_KEY,
} from "@t3tools/client-runtime/state/project-spaces";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";

import { openProjectSpaceNamePalette } from "../../commandPaletteBus";
import { useProjectSpaces } from "../../hooks/useProjectSpaces";
import { readLocalApi } from "../../localApi";
import { useProjectSpaceUiStore } from "../../projectSpaceUiStore";
import { buildSpacedProjectScopeItems } from "./projectScopeSpaces.logic";

const nowIso = () => new Date().toISOString();

/** Everything the project picker needs for spaces, so the sidebar only wires it in. */
export function useProjectSpaceControls(options: {
  readonly closePicker: () => void;
  readonly spaces?: {
    readonly settings: ProjectSpaceSettings;
    readonly write: (next: ProjectSpaceSettings) => void;
  };
}) {
  const gt = useGT();
  const defaultSpaces = useProjectSpaces();
  const { settings, write } = options.spaces ?? defaultSpaces;
  const collapsedSpaceKeys = useProjectSpaceUiStore((state) => state.collapsedSpaceKeys);
  const toggleSpaceCollapsed = useProjectSpaceUiStore((state) => state.toggleSpaceCollapsed);
  const spaces = liveProjectSpaces(settings);
  const unassignedLabel = gt({ context: "projects in no space" })`Unassigned`;

  const buildItems = (input: {
    readonly lookupItems: ReadonlyArray<{ readonly value: string; readonly label: string }>;
    readonly groupByKey: ReadonlyMap<
      string,
      { readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef> }
    >;
    readonly searching: boolean;
  }) =>
    buildSpacedProjectScopeItems({
      actions: input.lookupItems.filter((item) => !input.groupByKey.has(item.value)),
      projects: input.lookupItems.flatMap((item) => {
        const group = input.groupByKey.get(item.value);
        return group ? [{ ...item, memberRefs: group.memberProjectRefs }] : [];
      }),
      settings,
      collapsedSpaceKeys: new Set(collapsedSpaceKeys),
      unassignedLabel,
      newSpaceLabel: gt`New space`,
      searching: input.searching,
    });

  const openCreateSpace = (assignTo?: ReadonlyArray<ScopedProjectRef>) => {
    options.closePicker();
    openProjectSpaceNamePalette(assignTo ? { kind: "create", assignTo } : { kind: "create" });
  };

  const spaceActions = (spaceKey: string) => {
    const index = spaces.findIndex((space) => space.id === spaceKey);
    const space = spaces[index];
    if (space === undefined) return null;
    return {
      canMoveUp: index > 0,
      canMoveDown: index < spaces.length - 1,
      rename: () => {
        options.closePicker();
        openProjectSpaceNamePalette({ kind: "rename", id: space.id, name: space.name });
      },
      move: (direction: "up" | "down") =>
        write(moveProjectSpace(settings, { id: space.id, direction, now: nowIso() })),
      remove: async () => {
        const api = readLocalApi();
        if (!api) return;
        // The confirm dialog would open underneath the picker's popup.
        options.closePicker();
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            gt`Delete the space ${{ space: space.name }}? Its projects move to Unassigned.`,
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
        write(deleteProjectSpace(settings, { id: space.id, now: nowIso() }));
      },
    };
  };

  const currentSpaceKey = (memberRefs: ReadonlyArray<ScopedProjectRef>) =>
    resolveGroupSpaceId(memberRefs, settings) ?? UNASSIGNED_SPACE_KEY;

  const moveToSpace = (memberRefs: ReadonlyArray<ScopedProjectRef>, spaceKey: string) => {
    if (spaceKey === currentSpaceKey(memberRefs)) return;
    write(
      assignProjectsToSpace(settings, {
        memberRefs,
        spaceId: spaceKey === UNASSIGNED_SPACE_KEY ? null : (spaceKey as ProjectSpaceId),
        now: nowIso(),
      }),
    );
  };

  return {
    hasSpaces: spaces.length > 0,
    spaces,
    unassignedLabel,
    buildItems,
    toggleSpaceCollapsed,
    openCreateSpace,
    spaceActions,
    currentSpaceKey,
    moveToSpace,
  };
}

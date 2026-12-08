import type { ContextMenuSource, ProjectSpaceId, ScopedProjectRef } from "@t3tools/contracts";
import {
  assignProjectsToSpace,
  createProjectSpace,
  deleteProjectSpace,
  liveProjectSpaces,
  moveProjectSpace,
  renameProjectSpace,
  resolveGroupSpaceId,
  UNASSIGNED_SPACE_KEY,
} from "@t3tools/client-runtime/state/project-spaces";
import { settlePromise } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react";
import { useState } from "react";

import { useProjectSpaces } from "../../hooks/useProjectSpaces";
import { randomUUID } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { useProjectSpaceUiStore } from "../../projectSpaceUiStore";
import {
  ProjectSpaceNameDialog,
  type ProjectSpaceNameDialogTarget,
} from "./ProjectSpaceNameDialog";
import { buildSpacedProjectScopeItems } from "./projectScopeSpaces.logic";

type MenuPosition = { readonly x: number; readonly y: number };

const nowIso = () => new Date().toISOString();

/** Everything the project picker needs for spaces, so the sidebar only wires it in. */
export function useProjectSpaceControls(options: { readonly onBeforeDialog: () => void }) {
  const gt = useGT();
  const { settings, write } = useProjectSpaces();
  const collapsedSpaceKeys = useProjectSpaceUiStore((state) => state.collapsedSpaceKeys);
  const toggleSpaceCollapsed = useProjectSpaceUiStore((state) => state.toggleSpaceCollapsed);
  const [dialog, setDialog] = useState<{
    readonly target: ProjectSpaceNameDialogTarget;
    // A space created from "Move to space" takes the project in the same write.
    readonly assignTo: ReadonlyArray<ScopedProjectRef> | null;
  } | null>(null);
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

  const openDialog = (
    target: ProjectSpaceNameDialogTarget,
    assignTo: ReadonlyArray<ScopedProjectRef> | null = null,
  ) => {
    options.onBeforeDialog();
    setDialog({ target, assignTo });
  };

  const openSpaceMenu = async (
    spaceKey: string,
    position: MenuPosition,
    source: ContextMenuSource,
  ) => {
    const api = readLocalApi();
    if (!api) return;
    const spaces = liveProjectSpaces(settings);
    const index = spaces.findIndex((space) => space.id === spaceKey);
    const space = spaces[index];
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [
          { id: "new", label: gt`New space…` },
          ...(space === undefined
            ? []
            : [
                { id: "rename", label: gt`Rename…` },
                { id: "up", label: gt`Move up`, disabled: index === 0 },
                { id: "down", label: gt`Move down`, disabled: index === spaces.length - 1 },
                {
                  id: "delete",
                  label: gt`Delete space`,
                  destructive: true,
                  separatorBefore: true,
                },
              ]),
        ],
        position,
        source,
      ),
    );
    if (clicked._tag === "Failure") return;
    switch (clicked.value) {
      case "new":
        openDialog({ kind: "create" });
        return;
      case "rename":
        if (space) openDialog({ kind: "rename", id: space.id, name: space.name });
        return;
      case "up":
      case "down":
        if (space)
          write(
            moveProjectSpace(settings, { id: space.id, direction: clicked.value, now: nowIso() }),
          );
        return;
      case "delete": {
        if (!space) return;
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            gt`Delete the space ${{ space: space.name }}? Its projects move to Unassigned.`,
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
        write(deleteProjectSpace(settings, { id: space.id, now: nowIso() }));
        return;
      }
    }
  };

  const openMoveToSpaceMenu = async (
    memberRefs: ReadonlyArray<ScopedProjectRef>,
    position: MenuPosition,
    source: ContextMenuSource,
  ) => {
    const api = readLocalApi();
    if (!api) return;
    const current = resolveGroupSpaceId(memberRefs, settings) ?? UNASSIGNED_SPACE_KEY;
    const clicked = await settlePromise(() =>
      api.contextMenu.show(
        [
          ...liveProjectSpaces(settings).map((space) => ({
            id: space.id as string,
            label: space.name,
            checked: current === space.id,
          })),
          {
            id: UNASSIGNED_SPACE_KEY,
            label: unassignedLabel,
            checked: current === UNASSIGNED_SPACE_KEY,
          },
          { id: "new", label: gt`New space…`, separatorBefore: true },
        ],
        position,
        source,
      ),
    );
    if (clicked._tag === "Failure" || clicked.value === current) return;
    if (clicked.value === "new") {
      openDialog({ kind: "create" }, memberRefs);
      return;
    }
    write(
      assignProjectsToSpace(settings, {
        memberRefs,
        spaceId: clicked.value === UNASSIGNED_SPACE_KEY ? null : (clicked.value as ProjectSpaceId),
        now: nowIso(),
      }),
    );
  };

  const submitName = (target: ProjectSpaceNameDialogTarget, name: string) => {
    const now = nowIso();
    if (target.kind === "rename") {
      write(renameProjectSpace(settings, { id: target.id, name, now }));
      return;
    }
    const id = randomUUID() as ProjectSpaceId;
    const created = createProjectSpace(settings, { id, name, now });
    write(
      dialog?.assignTo
        ? assignProjectsToSpace(created, { memberRefs: dialog.assignTo, spaceId: id, now })
        : created,
    );
  };

  const nameDialog = (
    <ProjectSpaceNameDialog
      target={dialog?.target ?? null}
      settings={settings}
      onClose={() => setDialog(null)}
      onSubmit={submitName}
    />
  );

  return {
    settings,
    hasSpaces: liveProjectSpaces(settings).length > 0,
    buildItems,
    toggleSpaceCollapsed,
    openSpaceMenu,
    openMoveToSpaceMenu,
    openCreateSpace: () => openDialog({ kind: "create" }),
    nameDialog,
  };
}

import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ProjectSpaceSettings } from "@t3tools/contracts/projectSpaces";
import {
  liveProjectSpaces,
  resolveGroupSpaceId,
  UNASSIGNED_SPACE_KEY,
} from "@t3tools/client-runtime/state/project-spaces";

const SPACE_SCOPE_ITEM_PREFIX = "space:";
export const NEW_SPACE_SCOPE_ITEM_VALUE = "new-space";

export type SpacedProjectScopeItem =
  | { readonly kind: "action"; readonly value: string; readonly label: string }
  | {
      readonly kind: "project";
      readonly value: string;
      readonly label: string;
      readonly spaceKey: string;
    }
  | {
      readonly kind: "space";
      readonly value: string;
      readonly label: string;
      readonly spaceKey: string;
      readonly projectKeys: readonly string[];
      readonly collapsed: boolean;
    };

/**
 * Space headers are items in the picker's flat list, so the combobox keeps one keyboard
 * order. Without live spaces, or while searching, the list matches the plain picker.
 */
export function buildSpacedProjectScopeItems(input: {
  readonly actions: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  readonly projects: ReadonlyArray<{
    readonly value: string;
    readonly label: string;
    readonly memberRefs: ReadonlyArray<ScopedProjectRef>;
  }>;
  readonly settings: ProjectSpaceSettings;
  readonly collapsedSpaceKeys: ReadonlySet<string>;
  readonly unassignedLabel: string;
  readonly newSpaceLabel: string;
  readonly searching: boolean;
}): SpacedProjectScopeItem[] {
  const leading = input.actions.map((action) => ({ kind: "action" as const, ...action }));
  const actions = input.searching
    ? leading
    : [
        ...leading.slice(0, 1),
        { kind: "action" as const, value: NEW_SPACE_SCOPE_ITEM_VALUE, label: input.newSpaceLabel },
        ...leading.slice(1),
      ];
  const spaces = liveProjectSpaces(input.settings);
  const projects = input.projects.map((project) => ({
    kind: "project" as const,
    value: project.value,
    label: project.label,
    spaceKey: resolveGroupSpaceId(project.memberRefs, input.settings) ?? UNASSIGNED_SPACE_KEY,
  }));
  if (spaces.length === 0 || input.searching) return [...actions, ...projects];
  const sections = [
    ...spaces.map((space) => ({ spaceKey: space.id as string, label: space.name })),
    { spaceKey: UNASSIGNED_SPACE_KEY, label: input.unassignedLabel },
  ];
  return [
    ...actions,
    ...sections.flatMap(({ spaceKey, label }) => {
      const members = projects.filter((project) => project.spaceKey === spaceKey);
      if (spaceKey === UNASSIGNED_SPACE_KEY && members.length === 0) return [];
      const collapsed = input.collapsedSpaceKeys.has(spaceKey);
      return [
        {
          kind: "space" as const,
          value: `${SPACE_SCOPE_ITEM_PREFIX}${spaceKey}`,
          label,
          spaceKey,
          projectKeys: members.map((project) => project.value),
          collapsed,
        },
        ...(collapsed ? [] : members),
      ];
    }),
  ];
}

export function isSpaceItemSelected(
  item: { readonly projectKeys: readonly string[] },
  scopeKeys: readonly string[],
): boolean {
  return item.projectKeys.length > 0 && item.projectKeys.every((key) => scopeKeys.includes(key));
}

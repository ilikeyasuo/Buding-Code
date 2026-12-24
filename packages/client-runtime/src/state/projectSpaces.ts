import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type {
  ProjectSpace,
  ProjectSpaceId,
  ProjectSpaceSettings,
} from "@t3tools/contracts/projectSpaces";
import { DEFAULT_PROJECT_SPACE_SETTINGS } from "@t3tools/contracts/projectSpaces";
import { mergeProjectSpaceSettings } from "@t3tools/shared/projectSpaces";

import type { HomeProjectScope } from "./homeProjectScopes.ts";

/** The scope key of projects that belong to no space. */
export const UNASSIGNED_SPACE_KEY = "none";

export function projectSpaceMemberKey(ref: {
  readonly environmentId: string;
  readonly projectId: string;
}): string {
  return `${ref.environmentId}:${ref.projectId}`;
}

/** Hosts that predate spaces report `undefined` and are skipped. */
export function resolveProjectSpaceSettings(
  settingsList: ReadonlyArray<ProjectSpaceSettings | undefined>,
): ProjectSpaceSettings {
  return settingsList.reduce<ProjectSpaceSettings>(
    (merged, settings) =>
      settings === undefined ? merged : mergeProjectSpaceSettings(merged, settings),
    DEFAULT_PROJECT_SPACE_SETTINGS,
  );
}

export function liveProjectSpaces(settings: ProjectSpaceSettings): ReadonlyArray<ProjectSpace> {
  return settings.spaces
    .filter((space) => space.deletedAt === null)
    .sort((left, right) => left.order - right.order || left.id.localeCompare(right.id));
}

export function resolveGroupSpaceId(
  memberRefs: ReadonlyArray<ScopedProjectRef>,
  settings: ProjectSpaceSettings,
): ProjectSpaceId | null {
  let newest: ProjectSpaceSettings["assignments"][string] | undefined;
  for (const ref of memberRefs) {
    const assignment = settings.assignments[projectSpaceMemberKey(ref)];
    if (
      assignment !== undefined &&
      (newest === undefined || assignment.updatedAt > newest.updatedAt)
    ) {
      newest = assignment;
    }
  }
  const spaceId = newest?.spaceId ?? null;
  if (spaceId === null) return null;
  return settings.spaces.some((space) => space.id === spaceId && space.deletedAt === null)
    ? spaceId
    : null;
}

/**
 * A project list split into its spaces, in space order, then the projects in no space.
 * Empty sections are dropped. With no live spaces the list stays one ungrouped section.
 */
export function sectionProjectsBySpace<Item>(
  items: ReadonlyArray<Item>,
  memberRefsOf: (item: Item) => ReadonlyArray<ScopedProjectRef>,
  settings: ProjectSpaceSettings,
): {
  readonly grouped: boolean;
  readonly sections: ReadonlyArray<{
    readonly spaceKey: string;
    readonly spaceName: string | null;
    readonly items: ReadonlyArray<Item>;
  }>;
} {
  const spaces = liveProjectSpaces(settings);
  if (spaces.length === 0) {
    return {
      grouped: false,
      sections: [{ spaceKey: UNASSIGNED_SPACE_KEY, spaceName: null, items }],
    };
  }
  const keyed = items.map((item) => ({
    item,
    spaceKey: resolveGroupSpaceId(memberRefsOf(item), settings) ?? UNASSIGNED_SPACE_KEY,
  }));
  const sections = [
    ...spaces.map((space) => ({ spaceKey: space.id as string, spaceName: space.name })),
    { spaceKey: UNASSIGNED_SPACE_KEY, spaceName: null },
  ].flatMap((section) => {
    const members = keyed.filter((entry) => entry.spaceKey === section.spaceKey);
    return members.length === 0 ? [] : [{ ...section, items: members.map((entry) => entry.item) }];
  });
  return { grouped: true, sections };
}

const normalizeName = (name: string) => name.trim();

const updateSpace = (
  settings: ProjectSpaceSettings,
  id: ProjectSpaceId,
  update: (space: ProjectSpace) => ProjectSpace,
): ProjectSpaceSettings => ({
  ...settings,
  spaces: settings.spaces.map((space) => (space.id === id ? update(space) : space)),
});

export function createProjectSpace(
  settings: ProjectSpaceSettings,
  input: { readonly id: ProjectSpaceId; readonly name: string; readonly now: string },
): ProjectSpaceSettings {
  const order = settings.spaces.reduce((highest, space) => Math.max(highest, space.order + 1), 0);
  return {
    ...settings,
    spaces: [
      ...settings.spaces,
      {
        id: input.id,
        name: normalizeName(input.name),
        order,
        updatedAt: input.now,
        deletedAt: null,
      },
    ],
  };
}

export function renameProjectSpace(
  settings: ProjectSpaceSettings,
  input: { readonly id: ProjectSpaceId; readonly name: string; readonly now: string },
): ProjectSpaceSettings {
  return updateSpace(settings, input.id, (space) => ({
    ...space,
    name: normalizeName(input.name),
    updatedAt: input.now,
  }));
}

/** Assignments stay; projects pointing at a deleted space read as unassigned. */
export function deleteProjectSpace(
  settings: ProjectSpaceSettings,
  input: { readonly id: ProjectSpaceId; readonly now: string },
): ProjectSpaceSettings {
  return updateSpace(settings, input.id, (space) => ({
    ...space,
    deletedAt: input.now,
    updatedAt: input.now,
  }));
}

export function moveProjectSpace(
  settings: ProjectSpaceSettings,
  input: {
    readonly id: ProjectSpaceId;
    readonly direction: "up" | "down";
    readonly now: string;
  },
): ProjectSpaceSettings {
  const live = [...liveProjectSpaces(settings)];
  const index = live.findIndex((space) => space.id === input.id);
  const target = input.direction === "up" ? index - 1 : index + 1;
  if (index === -1 || target < 0 || target >= live.length) return settings;
  [live[index], live[target]] = [live[target]!, live[index]!];
  // Renumbering first lets spaces created offline with the same order be told apart.
  const orderById = new Map(live.map((space, position) => [space.id, position]));
  return {
    ...settings,
    spaces: settings.spaces.map((space) => {
      const order = orderById.get(space.id);
      return order === undefined || order === space.order
        ? space
        : { ...space, order, updatedAt: input.now };
    }),
  };
}

export function assignProjectsToSpace(
  settings: ProjectSpaceSettings,
  input: {
    readonly memberRefs: ReadonlyArray<ScopedProjectRef>;
    readonly spaceId: ProjectSpaceId | null;
    readonly now: string;
  },
): ProjectSpaceSettings {
  const assignments = { ...settings.assignments };
  for (const ref of input.memberRefs) {
    assignments[projectSpaceMemberKey(ref)] = { spaceId: input.spaceId, updatedAt: input.now };
  }
  return { ...settings, assignments };
}

export function isProjectSpaceNameTaken(
  settings: ProjectSpaceSettings,
  name: string,
  exceptId?: ProjectSpaceId,
): boolean {
  const wanted = normalizeName(name).toLocaleLowerCase();
  return liveProjectSpaces(settings).some(
    (space) => space.id !== exceptId && space.name.toLocaleLowerCase() === wanted,
  );
}

const SPACE_SCOPE_KEY_PREFIX = "space:";

/**
 * A filter key `space:<id>` (or `space:none`) stands for every project in that space,
 * so a single-key filter such as mobile's can scope to a whole space.
 */
export function resolveSpaceHomeProjectScope(
  scopes: ReadonlyArray<HomeProjectScope>,
  selectedProjectKey: string | null,
  settings: ProjectSpaceSettings,
  unassignedTitle: string,
): HomeProjectScope | null {
  if (selectedProjectKey === null || !selectedProjectKey.startsWith(SPACE_SCOPE_KEY_PREFIX)) {
    return null;
  }
  const spaceKey = selectedProjectKey.slice(SPACE_SCOPE_KEY_PREFIX.length);
  const members = scopes.filter(
    (scope) =>
      !scope.archived &&
      (resolveGroupSpaceId(scope.projectRefs, settings) ?? UNASSIGNED_SPACE_KEY) === spaceKey,
  );
  const representative = members[0]?.representative;
  if (representative === undefined) return null;
  const title =
    spaceKey === UNASSIGNED_SPACE_KEY
      ? unassignedTitle
      : (liveProjectSpaces(settings).find((space) => space.id === spaceKey)?.name ??
        unassignedTitle);
  return {
    key: selectedProjectKey,
    title,
    representative,
    projects: members.flatMap((scope) => scope.projects),
    projectRefs: members.flatMap((scope) => scope.projectRefs),
    pinned: false,
    archived: false,
  };
}

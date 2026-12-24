import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ProjectSpaceSettings } from "@t3tools/contracts/projectSpaces";
import {
  liveProjectSpaces,
  resolveGroupSpaceId,
  resolveProjectSpaceSettings,
  sectionProjectsBySpace,
} from "@t3tools/client-runtime/state/project-spaces";
import { useGT } from "gt-react";

import type { SpaceTag } from "../components/SpaceHeadings";

import { useEnvironments } from "../state/environments";
import { useUpdatePrimarySettings } from "./useSettings";

/** Read-only: spaces merged from every connected host. */
export function useProjectSpaceSettings(): ProjectSpaceSettings {
  const { environments } = useEnvironments();
  return resolveProjectSpaceSettings(
    environments.map((environment) => environment.serverConfig?.settings.projectSpaces),
  );
}

/**
 * Spaces plus a writer. Writes go through the shared-settings path, which sends them to
 * every host, and each host merges them per entry.
 */
export function useProjectSpaces() {
  const settings = useProjectSpaceSettings();
  const updateSettings = useUpdatePrimarySettings();
  const write = (next: ProjectSpaceSettings) => updateSettings({ projectSpaces: next });
  return { settings, write };
}

/**
 * Returns a function that reorders projects into their spaces and tags each with its space.
 * Without spaces the order is kept and nothing is tagged.
 */
export function useTagProjectsBySpace() {
  const gt = useGT();
  const settings = useProjectSpaceSettings();
  const unassignedLabel = gt({ context: "projects in no space" })`Unassigned`;
  return <Item>(
    items: ReadonlyArray<Item>,
    memberRefsOf: (item: Item) => ReadonlyArray<ScopedProjectRef>,
  ): Array<{ readonly item: Item; readonly space: SpaceTag | undefined }> => {
    const { grouped, sections } = sectionProjectsBySpace(items, memberRefsOf, settings);
    return sections.flatMap((section) =>
      section.items.map((item) => ({
        item,
        space: grouped
          ? { key: section.spaceKey, label: section.spaceName ?? unassignedLabel }
          : undefined,
      })),
    );
  };
}

/** Space names for project lookups keyed the same way as `groups`. */
export function spaceNamesByKey(
  groups: ReadonlyMap<string, { readonly memberProjectRefs: ReadonlyArray<ScopedProjectRef> }>,
  settings: ProjectSpaceSettings,
): ReadonlyMap<string, string> {
  const names = new Map(
    liveProjectSpaces(settings).map((space) => [space.id as string, space.name]),
  );
  const result = new Map<string, string>();
  for (const [key, group] of groups) {
    const spaceId = resolveGroupSpaceId(group.memberProjectRefs, settings);
    const name = spaceId === null ? undefined : names.get(spaceId);
    if (name !== undefined) result.set(key, name);
  }
  return result;
}

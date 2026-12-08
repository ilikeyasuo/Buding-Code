import type { ProjectSpaceSettings, ScopedProjectRef } from "@t3tools/contracts";
import {
  liveProjectSpaces,
  resolveGroupSpaceId,
  resolveProjectSpaceSettings,
} from "@t3tools/client-runtime/state/project-spaces";

import { useEnvironments } from "../state/environments";
import { useUpdatePrimarySettings } from "./useSettings";

/**
 * Spaces merged from every connected host. Writes go through the shared-settings path,
 * which sends them to every host, and each host merges them per entry.
 */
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

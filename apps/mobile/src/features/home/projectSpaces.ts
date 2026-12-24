import { useAtomValue } from "@effect/atom-react";
import {
  liveProjectSpaces,
  resolveGroupSpaceId,
  resolveProjectSpaceSettings,
  UNASSIGNED_SPACE_KEY,
} from "@t3tools/client-runtime/state/project-spaces";
import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ProjectSpaceSettings } from "@t3tools/contracts/projectSpaces";

import { environmentServerConfigsAtom } from "../../state/server";

/** Spaces merged from every connected host; edits happen on web and desktop. */
export function useMobileProjectSpaceSettings(): ProjectSpaceSettings {
  const configs = useAtomValue(environmentServerConfigsAtom);
  return resolveProjectSpaceSettings(
    [...configs.values()].map((config) => config?.settings.projectSpaces),
  );
}

export function projectFilterSpaces(settings: ProjectSpaceSettings) {
  return liveProjectSpaces(settings).map((space) => ({
    key: space.id as string,
    label: space.name,
  }));
}

export function projectFilterSpaceKey(
  projectRefs: ReadonlyArray<ScopedProjectRef>,
  settings: ProjectSpaceSettings,
): string {
  return resolveGroupSpaceId(projectRefs, settings) ?? UNASSIGNED_SPACE_KEY;
}

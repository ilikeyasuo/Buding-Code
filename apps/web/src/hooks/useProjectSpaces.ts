import type { ProjectSpaceSettings } from "@t3tools/contracts";
import { resolveProjectSpaceSettings } from "@t3tools/client-runtime/state/project-spaces";

import { useEnvironments } from "../state/environments";
import { useUpdatePrimarySettings } from "./useSettings";

/**
 * Spaces merged from every connected host. Writes go through the shared-settings path,
 * which sends them to every host, and each host merges them per entry.
 */
export function useProjectSpaces() {
  const { environments } = useEnvironments();
  const updateSettings = useUpdatePrimarySettings();
  const settings = resolveProjectSpaceSettings(
    environments.map((environment) => environment.serverConfig?.settings.projectSpaces),
  );
  const write = (next: ProjectSpaceSettings) => updateSettings({ projectSpaces: next });
  return { settings, write };
}

import type {
  ProjectSpace,
  ProjectSpaceAssignment,
  ProjectSpaceSettings,
} from "@t3tools/contracts/projectSpaces";

// Ties keep the existing entry so replaying an identical write is a no-op.
const newer = <T extends { readonly updatedAt: string }>(current: T | undefined, incoming: T) =>
  current === undefined || incoming.updatedAt > current.updatedAt ? incoming : current;

/**
 * Merges two hosts' copies per space id and per project key, keeping the newer entry.
 * Writes from different devices then add up instead of replacing each other.
 */
export function mergeProjectSpaceSettings(
  current: ProjectSpaceSettings,
  incoming: ProjectSpaceSettings,
): ProjectSpaceSettings {
  const spaces = new Map<string, ProjectSpace>();
  for (const space of [...current.spaces, ...incoming.spaces]) {
    spaces.set(space.id, newer(spaces.get(space.id), space));
  }
  const assignments: Record<string, ProjectSpaceAssignment> = { ...current.assignments };
  for (const [key, assignment] of Object.entries(incoming.assignments)) {
    assignments[key] = newer(assignments[key], assignment);
  }
  return {
    spaces: [...spaces.values()].sort(
      (left, right) => left.order - right.order || left.id.localeCompare(right.id),
    ),
    assignments,
  };
}

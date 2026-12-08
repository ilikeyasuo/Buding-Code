import * as Schema from "effect/Schema";

import { IsoDateTime, TrimmedNonEmptyString } from "./baseSchemas.ts";

export const MAX_PROJECT_SPACES = 100;
export const PROJECT_SPACE_NAME_MAX_LENGTH = 40;

export const ProjectSpaceId = TrimmedNonEmptyString.pipe(Schema.brand("ProjectSpaceId"));
export type ProjectSpaceId = typeof ProjectSpaceId.Type;

/** A named shelf of projects. `deletedAt` is a tombstone so a delete wins over older copies on other hosts. */
export const ProjectSpace = Schema.Struct({
  id: ProjectSpaceId,
  name: TrimmedNonEmptyString,
  order: Schema.Int,
  updatedAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type ProjectSpace = typeof ProjectSpace.Type;

/** `spaceId: null` moves the project back to unassigned. */
export const ProjectSpaceAssignment = Schema.Struct({
  spaceId: Schema.NullOr(ProjectSpaceId),
  updatedAt: IsoDateTime,
});
export type ProjectSpaceAssignment = typeof ProjectSpaceAssignment.Type;

/** Assignments are keyed by `${environmentId}:${projectId}`, one entry per project on one host. */
export const ProjectSpaceSettings = Schema.Struct({
  spaces: Schema.Array(ProjectSpace).check(Schema.isMaxLength(MAX_PROJECT_SPACES)),
  assignments: Schema.Record(Schema.String, ProjectSpaceAssignment),
});
export type ProjectSpaceSettings = typeof ProjectSpaceSettings.Type;

export const DEFAULT_PROJECT_SPACE_SETTINGS: ProjectSpaceSettings = {
  spaces: [],
  assignments: {},
};

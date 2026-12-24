import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import type { ProjectSpaceId } from "@t3tools/contracts/projectSpaces";
import {
  assignProjectsToSpace,
  liveProjectSpaces,
  resolveGroupSpaceId,
  UNASSIGNED_SPACE_KEY,
} from "@t3tools/client-runtime/state/project-spaces";
import { useGT } from "gt-react";

import { useProjectSpaces } from "../../hooks/useProjectSpaces";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SettingsRow } from "./settingsLayout";

/** Spaces are shared settings, so this stays editable without project write access. */
export function ProjectSpaceSettingsRow(props: {
  readonly memberRefs: ReadonlyArray<ScopedProjectRef>;
}) {
  const gt = useGT();
  const { settings, write } = useProjectSpaces();
  const spaces = liveProjectSpaces(settings);
  if (spaces.length === 0) return null;
  const selection = resolveGroupSpaceId(props.memberRefs, settings) ?? UNASSIGNED_SPACE_KEY;
  const unassignedLabel = gt({ context: "projects in no space" })`Unassigned`;
  const labelOf = (value: string) =>
    spaces.find((space) => space.id === value)?.name ?? unassignedLabel;
  return (
    <SettingsRow
      title={gt({ context: "project space setting" })`Space`}
      description={gt`Groups this project in the sidebar's project picker.`}
      control={
        <Select
          value={selection}
          onValueChange={(value) => {
            if (typeof value !== "string" || value === selection) return;
            write(
              assignProjectsToSpace(settings, {
                memberRefs: props.memberRefs,
                spaceId: value === UNASSIGNED_SPACE_KEY ? null : (value as ProjectSpaceId),
                now: new Date().toISOString(),
              }),
            );
          }}
        >
          <SelectTrigger size="sm" aria-label={gt({ context: "project space setting" })`Space`}>
            <SelectValue>{labelOf(selection)}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {spaces.map((space) => (
              <SelectItem key={space.id} hideIndicator value={space.id}>
                {space.name}
              </SelectItem>
            ))}
            <SelectItem hideIndicator value={UNASSIGNED_SPACE_KEY}>
              {unassignedLabel}
            </SelectItem>
          </SelectPopup>
        </Select>
      }
    />
  );
}

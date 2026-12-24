import { orderPinnedEnvironmentsFirst } from "@t3tools/client-runtime/state/presentation";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentMachineKind } from "@t3tools/contracts/environment";
import * as Arr from "effect/Array";
import * as Order from "effect/Order";

import { mSource, msg } from "gt-react-native";

import { ENVIRONMENT_MACHINE_SYMBOLS } from "../../components/environmentMachineSymbols";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import type { MessageResolver } from "../../i18n/messages";
import type { WorkspaceEnvironment } from "../../state/workspaceModel";

export interface HomeListFilterMenuEnvironment {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly icon: (typeof ENVIRONMENT_MACHINE_SYMBOLS)[EnvironmentMachineKind];
}

export function homeListFilterEnvironments(
  environments: ReadonlyArray<WorkspaceEnvironment>,
  machineByEnvironmentId: ReadonlyMap<EnvironmentId, EnvironmentMachineKind>,
) {
  return orderPinnedEnvironmentsFirst(
    Arr.sort(
      environments
        .filter((environment) => environment.isEnabled)
        .map((environment) => ({
          environmentId: environment.environmentId,
          label: environment.environmentLabel,
          icon: ENVIRONMENT_MACHINE_SYMBOLS[
            machineByEnvironmentId.get(environment.environmentId) ?? "server"
          ],
          connectionState: environment.connectionState,
          isPinned: environment.isPinned,
        })),
      Order.mapInput(Order.String, (environment: { readonly label: string }) => environment.label),
    ),
    (environment) => environment.isPinned,
  );
}

export interface HomeListFilterMenuProject {
  readonly key: string;
  readonly label: string;
  /** A space id, or `none` for projects in no space. */
  readonly spaceKey?: string;
}

const UNASSIGNED_SPACE_KEY = "none";

export function buildHomeListFilterMenuItems(
  props: {
    readonly environments: ReadonlyArray<HomeListFilterMenuEnvironment>;
    readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
    readonly selectedEnvironmentId: EnvironmentId | null;
    readonly selectedProjectKey: string | null;
    readonly onEnvironmentChange: (environmentId: EnvironmentId | null) => void;
    readonly onProjectChange: (projectKey: string | null) => void;
    readonly onSelectThreads?: () => void;
    readonly spaces?: ReadonlyArray<{ readonly key: string; readonly label: string }>;
  },
  resolve: MessageResolver = mSource,
): AppBarMenuItem[] {
  const items: AppBarMenuItem[] = [
    ...(props.onSelectThreads
      ? [
          {
            id: "select-threads",
            title: resolve(msg("Select threads")),
            icon: "checkmark.circle",
            onPress: props.onSelectThreads,
          },
        ]
      : []),
    {
      id: "environment",
      title: resolve(msg({ context: "filter menu heading" })`Environment`),
      items: [
        {
          id: "all-environments",
          title: resolve(msg("All environments")),
          selected: props.selectedEnvironmentId === null,
          onPress: () => props.onEnvironmentChange(null),
        },
        ...props.environments.map((environment) => ({
          id: `environment:${environment.environmentId}`,
          title: environment.label,
          icon: environment.icon,
          selected: props.selectedEnvironmentId === environment.environmentId,
          onPress: () => props.onEnvironmentChange(environment.environmentId),
        })),
      ],
    },
  ];

  if (props.projects.length > 0) {
    items.push({
      id: "project",
      title: resolve(msg({ context: "filter menu heading" })`Project`),
      items: [
        {
          id: "project:all",
          title: resolve(msg("All projects")),
          selected: props.selectedProjectKey === null,
          onPress: () => props.onProjectChange(null),
        },
        ...projectMenuItems(props, resolve),
      ],
    });
  }

  return items;
}

function projectMenuItems(
  props: {
    readonly projects: ReadonlyArray<HomeListFilterMenuProject>;
    readonly selectedProjectKey: string | null;
    readonly onProjectChange: (projectKey: string | null) => void;
    readonly spaces?: ReadonlyArray<{ readonly key: string; readonly label: string }>;
  },
  resolve: MessageResolver,
): AppBarMenuItem[] {
  const projectItem = (project: HomeListFilterMenuProject): AppBarMenuItem => ({
    id: `project:${project.key}`,
    title: project.label,
    selected: props.selectedProjectKey === project.key,
    onPress: () => props.onProjectChange(project.key),
  });
  if (!props.spaces || props.spaces.length === 0) return props.projects.map(projectItem);
  const sections = [
    ...props.spaces,
    {
      key: UNASSIGNED_SPACE_KEY,
      label: resolve(msg({ context: "projects in no space" })`Unassigned`),
    },
  ];
  return sections.flatMap((space) => {
    const projects = props.projects.filter(
      (project) => (project.spaceKey ?? UNASSIGNED_SPACE_KEY) === space.key,
    );
    if (projects.length === 0) return [];
    const scopeKey = `space:${space.key}`;
    return [
      {
        id: `space-menu:${space.key}`,
        title: space.label,
        items: [
          {
            id: `project:${scopeKey}`,
            title: resolve(msg({ context: "filter by every project in a space" })`Whole space`),
            selected: props.selectedProjectKey === scopeKey,
            onPress: () => props.onProjectChange(scopeKey),
          },
          ...projects.map(projectItem),
        ],
      },
    ];
  });
}

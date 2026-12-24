import { isDraftThreadRoute } from "./thread-route-state";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { msg, T, useGT, useMessages, plural, part } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { Menu } from "../../components/ui/Menu";
import { NavigationRow } from "../../components/ui/NavigationRow";
import { AppBar } from "../../components/ui/AppBar";
import {
  StackActions,
  useFocusEffect,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { SymbolView } from "../../components/ui/AppSymbol";
import {
  groupIconFallbacks,
  pickableProjectGroups,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  sectionProjectsBySpace,
  UNASSIGNED_SPACE_KEY,
} from "@t3tools/client-runtime/state/project-spaces";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import type { HomeProjectScope } from "@t3tools/client-runtime/state/home-project-scopes";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { ProjectSpace } from "@t3tools/contracts/projectSpaces";
import { type ReactElement, useCallback, useEffect, useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { cn } from "../../lib/cn";
import { runtimeConnectionErrorText } from "../connection/environmentStatusText";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { AppText as Text } from "../../components/ui/AppText";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { useProjects, useServerConfigs } from "../../state/entities";
import { readNewThreadProject } from "../../state/new-thread-project";
import { projectEnvironment } from "../../state/projects";
import { useAtomCommand } from "../../state/use-atom-command";
import { retargetSavedNewTaskDraft } from "../../state/use-composer-drafts";
import { useRemoteConnectionStatus } from "../../state/use-remote-environment-registry";
import type { WorkspaceState } from "../../state/workspaceModel";
import type { MessageResolver } from "../../i18n/messages";
import { useWorkspaceState } from "../../state/workspace";

import { useCollapsedProjectSpaces, useProjectSpaceActions } from "../home/useProjectSpaceActions";
import { useIncomingShare } from "../sharing/IncomingShareProvider";
import { useNewTaskFlow } from "./new-task-flow-provider";
import {
  filterProjectScopes,
  getProjectScopeSelectionTarget,
  resolveNewTaskScratchOption,
} from "./new-task-project-selection";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";

type NewTaskRouteParams = {
  readonly incomingShareId?: string | string[];
  /** An existing draft whose project is gone; the chosen project takes it over. */
  readonly draftId?: string | string[];
  readonly prompt?: string | string[];
  readonly repo?: string | string[];
  readonly pr?: string | string[];
  readonly provider?: string | string[];
  readonly model?: string | string[];
};

function deriveProjectEmptyState(
  catalogState: WorkspaceState,
  resolve: MessageResolver,
): {
  readonly title: string;
  readonly detail: string;
  readonly loading: boolean;
} {
  if (catalogState.isLoadingConnections) {
    return {
      title: resolve(msg("Loading environments")),
      detail: resolve(msg("Checking saved environments on this device.")),
      loading: true,
    };
  }

  if (!catalogState.hasConnections) {
    return {
      title: resolve(msg("No environments connected")),
      detail: resolve(msg("Add an environment before creating a task.")),
      loading: false,
    };
  }

  if (
    (catalogState.connectionState === "available" ||
      catalogState.connectionState === "offline" ||
      catalogState.connectionState === "error" ||
      catalogState.connectionState === "unsupported") &&
    !catalogState.hasLoadedShellSnapshot
  ) {
    return {
      title:
        catalogState.connectionState === "unsupported"
          ? resolve(msg("Client not supported"))
          : resolve(msg("Environment unavailable")),
      detail:
        runtimeConnectionErrorText(catalogState, resolve) ??
        resolve(
          msg(
            "The saved environment is offline. Check the URL or start the environment, then retry.",
          ),
        ),
      loading: false,
    };
  }

  if (
    catalogState.hasConnectingEnvironment &&
    !catalogState.hasLoadedShellSnapshot &&
    catalogState.connectionError === null
  ) {
    return {
      title: resolve(msg("Connecting to environment")),
      detail: resolve(msg("Loading projects from the saved environment.")),
      loading: true,
    };
  }

  return {
    title: resolve(msg("No projects found")),
    detail: resolve(msg("The connected environment did not report any projects.")),
    loading: false,
  };
}

function NewTaskHeader(props: {
  readonly title: string;
  readonly subtitle: string | null;
  readonly canAddProject: boolean;
  readonly onCreateSpace: (() => void) | null;
  readonly searchText: string;
  readonly onSearchTextChange: (text: string) => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const goBack = () => {
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.getParent()?.goBack();
  };
  return (
    <>
      <AppBar
        title={props.title}
        subtitle={props.subtitle ?? undefined}
        hideBottomBorder
        onBack={goBack}
        actions={[
          ...(props.onCreateSpace
            ? [
                {
                  accessibilityLabel: gt`New space`,
                  icon: "folder.badge.plus" as const,
                  onPress: props.onCreateSpace,
                },
              ]
            : []),
          ...(props.canAddProject
            ? [
                {
                  accessibilityLabel: gt`Add project`,
                  icon: "plus" as const,
                  onPress: () => navigation.dispatch(StackActions.push("AddProject")),
                },
              ]
            : []),
        ]}
        search={{
          value: props.searchText,
          onChangeText: props.onSearchTextChange,
          placeholder: gt`Search projects`,
        }}
      />
    </>
  );
}

export function NewTaskRouteScreen({ route }: StaticScreenProps<NewTaskRouteParams | undefined>) {
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects();
  const [searchText, setSearchText] = useState("");
  const { projectScopes, selectedEnvironmentId, setProject } = useNewTaskFlow();
  const { state: catalogState } = useWorkspaceState();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const isFocused = useIsFocused();
  const insets = useSafeAreaInsets();
  const { getShare, releaseShareReservation } = useIncomingShare();
  const routeShareId = Array.isArray(route.params?.incomingShareId)
    ? route.params.incomingShareId[0]
    : route.params?.incomingShareId;
  const incomingShare = routeShareId ? getShare(routeShareId) : null;
  const routeDraftId = Array.isArray(route.params?.draftId)
    ? route.params.draftId[0]
    : route.params?.draftId;
  const incomingShareSubtitle = incomingShare
    ? incomingShare.attachments.length === 0
      ? gt`Choose a project for what you shared`
      : incomingShare.attachments.length === 1
        ? incomingShare.attachments[0]?.type === "image"
          ? gt`Choose a project for the image you shared`
          : gt`Choose a project for the file you shared`
        : incomingShare.attachments.every((attachment) => attachment.type === "image")
          ? gt`${plural(
              { count: incomingShare.attachments.length },
              {
                other: part`Choose a project for the ${{ count: incomingShare.attachments.length }} images you shared`,
              },
            )}`
          : gt`${plural(
              { count: incomingShare.attachments.length },
              {
                other: part`Choose a project for the ${{ count: incomingShare.attachments.length }} files you shared`,
              },
            )}`
    : null;
  const screenTitle = incomingShare ? gt`Start a task` : gt`Choose project`;
  const projectEmptyState = deriveProjectEmptyState(catalogState, m);
  const serverConfigs = useServerConfigs();
  const listScopes = pickableProjectGroups(projectScopes).filter(
    (scope) =>
      !scope.projects.every((project) =>
        isScratchProject(project, serverConfigs.get(project.environmentId)?.scratchWorkspaceRoot),
      ),
  );
  const visibleScopes = filterProjectScopes(listScopes, searchText);
  const spaceActions = useProjectSpaceActions();
  const collapsedSpaces = useCollapsedProjectSpaces();
  const searching = searchText.trim().length > 0;
  const sectioned = sectionProjectsBySpace(
    visibleScopes,
    (scope) => scope.projectRefs,
    spaceActions.settings,
  );
  const grouped = sectioned.grouped;
  // Empty spaces stay visible outside search, or a new space could not be found to fill it.
  const sections =
    grouped && !searching
      ? [
          ...spaceActions.spaces.map(
            (space) =>
              sectioned.sections.find((section) => section.spaceKey === space.id) ?? {
                spaceKey: space.id as string,
                spaceName: space.name,
                items: [],
              },
          ),
          ...sectioned.sections.filter((section) => section.spaceKey === UNASSIGNED_SPACE_KEY),
        ]
      : sectioned.sections;
  const withProjectMenu = (scope: HomeProjectScope, row: ReactElement) =>
    spaceActions.canWrite && reservedDestinationProject === null ? (
      <Menu
        key={scope.key}
        shouldOpenOnLongPress
        title={scope.title}
        actions={spaceActions.projectMenuActions(scope.projectRefs)}
        onPressAction={({ nativeEvent }) =>
          spaceActions.onProjectMenuAction(scope.projectRefs, nativeEvent.event)
        }
      >
        {row}
      </Menu>
    ) : (
      row
    );
  const resumedDestinationKeyRef = useRef<string | null>(null);
  const reservedDestinationProject = incomingShare?.destination
    ? (projects.find(
        (project) =>
          project.environmentId === incomingShare.destination?.environmentId &&
          project.id === incomingShare.destination?.projectId,
      ) ?? null)
    : null;
  const { connectedEnvironments } = useRemoteConnectionStatus();
  const connectedEnvironmentIds = new Set(
    connectedEnvironments
      .filter((environment) => environment.connectionState === "connected")
      .map((environment) => environment.environmentId),
  );
  const openScratch = useAtomCommand(projectEnvironment.openScratch, {
    reportFailure: false,
  });
  const scratchOption =
    reservedDestinationProject === null
      ? resolveNewTaskScratchOption({
          environments: connectedEnvironments,
          serverConfigs,
          selectedEnvironmentId,
        })
      : null;
  const canStartScratch = scratchOption?.ready === true;
  const pendingScratchRef = useRef<AbortController | null>(null);
  const cancelPendingScratch = useCallback(() => {
    pendingScratchRef.current?.abort();
    pendingScratchRef.current = null;
  }, []);
  useFocusEffect(useCallback(() => cancelPendingScratch, [cancelPendingScratch]));

  async function selectProject(project: EnvironmentProject, signal?: AbortSignal): Promise<void> {
    if (incomingShare?.destination && !reservedDestinationProject) {
      try {
        await releaseShareReservation(incomingShare.id, incomingShare.destination);
      } catch (error) {
        if (signal?.aborted) return;
        Dialog.alert(
          gt`Could not change project`,
          errorDisplayMessage(error, m) ?? gt`The shared content reservation could not be updated.`,
        );
        return;
      }
      if (signal?.aborted) return;
    }
    const root = navigation.getState()?.routeNames.includes("NewTaskProject")
      ? navigation
      : navigation.getParent();
    const rootState = root?.getState();
    const threadRoute = rootState?.routes[rootState.index - 1];
    if (routeDraftId === undefined && isDraftThreadRoute(threadRoute)) {
      setProject(project);
      root?.goBack();
      return;
    }
    // Restamp only on choice, so backing out leaves the draft as it was.
    const retargeted =
      routeDraftId === undefined
        ? false
        : await retargetSavedNewTaskDraft(
            routeDraftId,
            { environmentId: project.environmentId, projectId: project.id },
            signal,
          ).then(
            (found) => found,
            () => null,
          );
    if (signal?.aborted) return;
    if (retargeted === null) {
      Dialog.alert(gt`Could not change project`, gt`Saved drafts could not be loaded. Try again.`);
      return;
    }
    const draftId = retargeted ? routeDraftId : undefined;
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          environmentId: String(project.environmentId),
          projectId: String(project.id),
          draftId,
          incomingShareId: incomingShare?.id,
        },
      },
    });
  }

  function chooseProject(project: EnvironmentProject): void {
    cancelPendingScratch();
    void selectProject(readNewThreadProject(project));
  }

  async function startScratch(): Promise<void> {
    if (!canStartScratch || !scratchOption || pendingScratchRef.current) return;
    const environmentId = scratchOption.environmentId;
    const request = new AbortController();
    pendingScratchRef.current = request;
    const result = await openScratch({ environmentId, input: {} });
    if (request.signal.aborted) return;
    if (result._tag === "Failure") {
      pendingScratchRef.current = null;
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        Dialog.alert(
          gt`Could not start without a project`,
          errorDisplayMessage(error, m) ??
            gt`The folder for threads without a project could not be created.`,
        );
      }
      return;
    }
    await selectProject(result.value, request.signal);
    if (pendingScratchRef.current === request) pendingScratchRef.current = null;
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- navigates to the incoming share's reserved destination draft once its project loads and the screen is focused
  useEffect(() => {
    const destination = incomingShare?.destination;
    if (!destination) {
      resumedDestinationKeyRef.current = null;
      return;
    }
    if (!isFocused) {
      // Reset on return so reserved-draft resume can retry without leaving project rows disabled.
      resumedDestinationKeyRef.current = null;
      return;
    }
    const destinationKey = `${incomingShare.id}:${destination.environmentId}:${destination.projectId}`;
    if (resumedDestinationKeyRef.current === destinationKey) {
      return;
    }
    if (!reservedDestinationProject) {
      return;
    }
    resumedDestinationKeyRef.current = destinationKey;
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          environmentId: reservedDestinationProject.environmentId,
          projectId: reservedDestinationProject.id,
          title: reservedDestinationProject.title,
          incomingShareId: incomingShare.id,
        },
      },
    });
  }, [incomingShare, isFocused, reservedDestinationProject, selectDetail]);

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <NewTaskHeader
        title={screenTitle}
        subtitle={incomingShareSubtitle}
        canAddProject={catalogState.hasReadyEnvironment}
        onCreateSpace={spaceActions.canWrite ? () => spaceActions.createSpace() : null}
        searchText={searchText}
        onSearchTextChange={setSearchText}
      />

      <ScreenContent avoidsKeyboard>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          className="flex-1"
          contentContainerStyle={{
            gap: Platform.OS === "android" ? 8 : 12,
            paddingBottom: Math.max(insets.bottom, 18) + 18,
            paddingHorizontal: Platform.OS === "android" ? 16 : 20,
            paddingTop: Platform.OS === "android" ? 16 : 8,
            ...(Platform.OS === "android" && visibleScopes.length === 0
              ? { flexGrow: 1, justifyContent: "center" as const }
              : {}),
          }}
        >
          {scratchOption !== null && listScopes.length > 0 ? (
            Platform.OS === "android" ? (
              <View collapsable={false} className="overflow-hidden rounded-[28px] bg-grouped-card">
                <NavigationRow
                  className="bg-grouped-card"
                  title={gt`No project`}
                  subtitle={gt`Start a task without a project`}
                  disabled={!canStartScratch}
                  onPress={() => void startScratch()}
                  leading={
                    <SymbolView
                      name="text.bubble"
                      size={22}
                      tintColorClassName="accent-icon-muted"
                      type="monochrome"
                    />
                  }
                />
              </View>
            ) : (
              <View collapsable={false} className="overflow-hidden rounded-[24px] bg-grouped-card">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`No project`}
                  disabled={!canStartScratch}
                  onPress={() => void startScratch()}
                  className={cn(
                    "flex-row items-center gap-3 bg-grouped-card px-4 py-3.5",
                    !canStartScratch && "opacity-45",
                  )}
                >
                  <View className="h-7 w-7 items-center justify-center">
                    <SymbolView
                      name="text.bubble"
                      size={18}
                      tintColorClassName="accent-icon-muted"
                      type="monochrome"
                    />
                  </View>
                  <View className="min-w-0 flex-1">
                    <Text className="text-base font-t3-bold leading-snug">
                      <T>No project</T>
                    </Text>
                    <Text className="text-xs leading-snug text-foreground-muted" numberOfLines={1}>
                      <T>Start a task without a project</T>
                    </Text>
                  </View>
                  <SymbolView
                    name="chevron.right"
                    size={14}
                    tintColorClassName="accent-chevron"
                    type="monochrome"
                  />
                </Pressable>
              </View>
            )
          ) : null}
          {listScopes.length === 0 ? (
            <View
              collapsable={false}
              className={cn(
                "items-center gap-3 px-6 py-8",
                Platform.OS !== "android" && "rounded-[24px] bg-grouped-card",
              )}
            >
              {projectEmptyState.loading ? (
                <AppActivityIndicator colorClassName="accent-icon-muted" />
              ) : null}
              <Text className="text-center text-lg font-t3-bold text-foreground">
                {projectEmptyState.title}
              </Text>
              <Text className="text-center text-sm leading-normal text-foreground-muted">
                {projectEmptyState.detail}
              </Text>
              {Platform.OS === "android" ? (
                <>
                  <View>
                    <Button
                      label={
                        catalogState.hasReadyEnvironment ? gt`Add new project` : gt`Add environment`
                      }
                      tone="primary"
                      onPress={() =>
                        catalogState.hasReadyEnvironment
                          ? navigation.dispatch(StackActions.push("AddProject"))
                          : navigation.navigate("ConnectionsNew")
                      }
                    />
                  </View>
                  {canStartScratch ? (
                    <View>
                      <Button
                        label={gt`Start without a project`}
                        tone="secondary"
                        onPress={() => void startScratch()}
                      />
                    </View>
                  ) : null}
                </>
              ) : !catalogState.hasReadyEnvironment ? (
                <View className="mt-1">
                  <Button
                    label={gt`Add environment`}
                    tone="primary"
                    onPress={() => navigation.navigate("ConnectionsNew")}
                  />
                </View>
              ) : (
                <>
                  <View className="mt-1">
                    <Button
                      label={gt`Add new project`}
                      tone="primary"
                      onPress={() => navigation.dispatch(StackActions.push("AddProject"))}
                    />
                  </View>
                  {canStartScratch ? (
                    <View>
                      <Button
                        label={gt`Start without a project`}
                        tone="secondary"
                        onPress={() => void startScratch()}
                      />
                    </View>
                  ) : null}
                </>
              )}
            </View>
          ) : visibleScopes.length === 0 ? (
            <View className="items-center gap-2 px-6 py-8">
              <Text className="text-center text-lg font-t3-bold text-foreground">
                <T>No matching projects</T>
              </Text>
              <Text className="text-center text-sm leading-normal text-foreground-muted">
                <T>Try a different project name or workspace path.</T>
              </Text>
            </View>
          ) : (
            sections.map((section) => (
              <View key={section.spaceKey} collapsable={false} className="gap-2">
                {grouped ? (
                  <SpaceSectionHeader
                    title={section.spaceName ?? spaceActions.unassignedLabel}
                    space={
                      spaceActions.spaces.find((space) => space.id === section.spaceKey) ?? null
                    }
                    canWrite={spaceActions.canWrite}
                    collapsed={!searching && collapsedSpaces.collapsed.has(section.spaceKey)}
                    onToggle={() => collapsedSpaces.toggle(section.spaceKey)}
                    onRename={spaceActions.renameSpace}
                    onDelete={spaceActions.deleteSpace}
                    onMove={spaceActions.moveSpace}
                    canMoveUp={spaceActions.spaces[0]?.id !== section.spaceKey}
                    canMoveDown={spaceActions.spaces.at(-1)?.id !== section.spaceKey}
                  />
                ) : null}
                {grouped &&
                !searching &&
                collapsedSpaces.collapsed.has(section.spaceKey) ? null : section.items.length ===
                  0 ? (
                  <Text className="px-4 text-xs text-foreground-muted">
                    <T>No projects yet. Long-press a project to move it here.</T>
                  </Text>
                ) : (
                  <View
                    collapsable={false}
                    className={
                      Platform.OS === "android"
                        ? "overflow-hidden rounded-[28px] bg-grouped-card"
                        : "overflow-hidden rounded-[24px] bg-grouped-card"
                    }
                  >
                    {section.items.map((scope, scopeIndex) => {
                      const hasMultipleProjects = scope.projects.length > 1;
                      const selectionTarget = getProjectScopeSelectionTarget(
                        scope,
                        selectedEnvironmentId,
                        connectedEnvironmentIds,
                      );
                      if (Platform.OS === "android") {
                        return withProjectMenu(
                          scope,
                          <NavigationRow
                            className="bg-grouped-card"
                            key={scope.key}
                            title={scope.title}
                            subtitle={
                              hasMultipleProjects
                                ? gt`${plural(
                                    { count: scope.projects.length },
                                    {
                                      other: part`${{ count: scope.projects.length }} workspaces`,
                                    },
                                  )}`
                                : selectionTarget.workspaceRoot
                            }
                            subtitleNumberOfLines={1}
                            subtitleEllipsizeMode="middle"
                            disabled={reservedDestinationProject !== null}
                            onPress={() => chooseProject(selectionTarget)}
                            leading={
                              <ProjectFavicon
                                environmentId={scope.representative.environmentId}
                                faviconPath={scope.representative.faviconPath}
                                projectIcon={scope.representative.projectIcon}
                                size={24}
                                projectTitle={scope.representative.title}
                                workspaceRoot={scope.representative.workspaceRoot}
                                fallbackProjects={groupIconFallbacks(
                                  scope.projects,
                                  scope.representative,
                                )}
                              />
                            }
                          />,
                        );
                      }
                      return (
                        <View
                          key={scope.key}
                          className={cn(scopeIndex > 0 && "border-t border-border-subtle")}
                        >
                          {withProjectMenu(
                            scope,
                            <Pressable
                              accessibilityRole="button"
                              accessibilityLabel={scope.title}
                              disabled={reservedDestinationProject !== null}
                              onPress={() => chooseProject(selectionTarget)}
                              className="flex-row items-center gap-3 bg-grouped-card px-4 py-3.5"
                            >
                              <View className="h-7 w-7 items-center justify-center">
                                <ProjectFavicon
                                  environmentId={scope.representative.environmentId}
                                  faviconPath={scope.representative.faviconPath}
                                  projectIcon={scope.representative.projectIcon}
                                  size={20}
                                  projectTitle={scope.representative.title}
                                  workspaceRoot={scope.representative.workspaceRoot}
                                  fallbackProjects={groupIconFallbacks(
                                    scope.projects,
                                    scope.representative,
                                  )}
                                />
                              </View>
                              <View className="min-w-0 flex-1">
                                <Text className={cn("text-base leading-snug", "font-t3-bold")}>
                                  {scope.title}
                                </Text>
                                <Text
                                  className="text-xs leading-snug text-foreground-muted"
                                  ellipsizeMode="middle"
                                  numberOfLines={1}
                                >
                                  {hasMultipleProjects
                                    ? gt`${plural(
                                        { count: scope.projects.length },
                                        {
                                          other: part`${{ count: scope.projects.length }} workspaces`,
                                        },
                                      )}`
                                    : selectionTarget.workspaceRoot}
                                </Text>
                              </View>
                              <SymbolView
                                name="chevron.right"
                                size={14}
                                tintColorClassName="accent-chevron"
                                type="monochrome"
                              />
                            </Pressable>,
                          )}
                        </View>
                      );
                    })}
                  </View>
                )}
              </View>
            ))
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}

function SpaceSectionHeader(props: {
  readonly title: string;
  /** Null for the unassigned section, which has nothing to rename or delete. */
  readonly space: ProjectSpace | null;
  readonly canWrite: boolean;
  readonly collapsed: boolean;
  readonly onToggle: () => void;
  readonly onRename: (space: ProjectSpace) => void;
  readonly onDelete: (space: ProjectSpace) => void;
  readonly onMove: (space: ProjectSpace, direction: "up" | "down") => void;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
}) {
  const gt = useGT();
  const { space } = props;
  return (
    <View className="min-h-7 flex-row items-center justify-between px-4">
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={props.title}
        accessibilityState={{ expanded: !props.collapsed }}
        hitSlop={6}
        onPress={props.onToggle}
        className="min-w-0 flex-1 flex-row items-center gap-1.5 active:opacity-65"
      >
        <SymbolView
          name={props.collapsed ? "chevron.right" : "chevron.down"}
          size={11}
          tintColorClassName="accent-icon-muted"
          type="monochrome"
        />
        <Text
          className="flex-1 text-xs font-t3-bold uppercase text-foreground-muted"
          numberOfLines={1}
        >
          {props.title}
        </Text>
      </Pressable>
      {space !== null && props.canWrite ? (
        <Menu
          title={space.name}
          actions={[
            { id: "rename", title: gt`Rename space`, image: "pencil" },
            ...(props.canMoveUp ? [{ id: "up", title: gt`Move up`, image: "arrow.up" }] : []),
            ...(props.canMoveDown
              ? [{ id: "down", title: gt`Move down`, image: "arrow.down" }]
              : []),
            {
              id: "delete",
              title: gt`Delete space`,
              image: "trash",
              attributes: { destructive: true },
            },
          ]}
          onPressAction={({ nativeEvent }) => {
            const action = nativeEvent.event;
            if (action === "rename") props.onRename(space);
            else if (action === "up" || action === "down") props.onMove(space, action);
            else if (action === "delete") props.onDelete(space);
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={gt`Space actions`}
            hitSlop={8}
            className="h-7 w-7 items-center justify-center"
          >
            <SymbolView
              name="ellipsis"
              size={14}
              tintColorClassName="accent-icon-muted"
              type="monochrome"
            />
          </Pressable>
        </Menu>
      ) : null}
    </View>
  );
}

import { useAtomValue } from "@effect/atom-react";
import { AuthFilesystemReadScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts/chatAttachment";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotChannelSummary } from "@t3tools/contracts/openbotChannels";
import type { OpenBotWorkflowFileResult } from "@t3tools/contracts/openbotWorkflowFiles";
import type {
  OpenBotWorkflowConcurrencyMode,
  OpenBotWorkflowDetail,
  OpenBotWorkflowQueuePage,
  OpenBotWorkflowResult,
  OpenBotWorkflowRuns,
} from "@t3tools/contracts/openbotWorkflows";
import {
  ADD_KEYS,
  WORKFLOW_PORTS,
  WORKFLOW_FILE_MAX_BYTES,
  type WorkflowFile,
  type WorkflowFileCandidate,
  WORKFLOW_PICTURE_TYPES,
  workflowAssetClipMedia,
  isWorkflowGraph,
  linkType,
  newWorkflowNode,
  placeAfter,
  placeKeys,
  setWorkflowField,
  workflowFields,
  workflowGraph,
  workflowNodeLabels,
  workflowStatus,
  workflowStepName,
  type GraphPlace,
  type WorkflowGraph,
  type WorkflowModels,
  type WorkflowNode,
  type WorkflowBranch,
} from "@t3tools/shared/openbotWorkflows";
import {
  addWorkflowStep,
  connectWorkflowStep,
  deleteWorkflowStep,
  duplicateWorkflowStep,
  editWorkflow,
  latestWorkflowSteps,
  moveWorkflowStep,
  redoWorkflow,
  undoWorkflow,
  workflowDraft,
  workflowProblem,
  workflowRows,
  workflowRunPages,
  type WorkflowCommand,
  type WorkflowStep,
  type WorkflowSummary,
} from "@t3tools/shared/openbotWorkflowDraft";
import {
  ROUTINE_DRAFT_KINDS,
  ROUTINE_KINDS,
  routineScheduleFields,
  routineScheduleFromDraft,
  routineScheduleHint,
  routineScheduleToDraft,
  switchDraftKind,
  webhookMessages as wh,
} from "@t3tools/shared/openbotRoutineSchedule";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { resolveAssetUrl } from "@t3tools/client-runtime/state/assets";
import {
  readWorkflowFile,
  workflowReferences,
  workflowReferenceLabel,
  fileMessages as filesCopy,
  importWorkflowFile,
  exportWorkflowFile,
  type WorkflowUploadedFiles,
} from "@t3tools/client-runtime/state/openbot-workflow-files";
import { runAtomCommand, settlePromise } from "@t3tools/client-runtime/state/runtime";
import { IMAGE_ATTACHMENT_MAX_EDGE } from "@t3tools/client-runtime/image-attachment-size";
import { T3UIKit } from "app-t3uikit";
import { discardAttachmentFiles } from "../../state/attachmentCache.ts";
import { uploadAttachmentsForSend } from "../../state/composerAttachments.ts";
import { msg } from "gt-i18n";
import { Platform } from "nitro-ui-core";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useLocale, useMessages } from "../../i18n/messages.ts";
import { randomUUID as uuid, t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { refreshAssetUrl } from "../../state/assets.ts";
import { connectionAtomRuntime } from "../../connection/runtime.ts";
import { createAttachmentEnvironmentAtoms } from "@t3tools/client-runtime/state/attachments";
import { platformFetch as requestFile } from "../../platform/globals.ts";
import { serverEnvironment, environmentSession, useEnvironmentScope } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { confirmAlert, copyText, shareFile } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";
import { WorkflowFlowCanvas } from "./WorkflowFlowCanvas.tsx";

function Field({ label, value, change, multi, limit }: FieldProps) {
  const theme = useTheme();
  return (
    <View layout={{ gap: 4 }}>
      <Caption>{label}</Caption>
      <View layout={{ padding: 8 }} style={{ background: theme.screen, cornerRadius: 10 }}>
        <TextInput
          defaultValue={value}
          placeholder={label}
          multiline={multi}
          onBeforeTextChange={(edit) =>
            limit != null && edit.proposedText.length > limit ? edit.text : edit.proposedText
          }
          onTextChanged={(event) => change(event.text)}
          layout={{ minHeight: multi ? 76 : 28 }}
        />
      </View>
    </View>
  );
}

function Caption({ children, tone }: CaptionProps) {
  const theme = useTheme();
  return (
    <Text
      fontSize={tone == "title" ? 16 : tone == "body" ? 15 : 13}
      numberOfLines={0}
      fontWeight={tone == "title" ? "semibold" : "regular"}
      color={tone == "danger" ? theme.danger : tone ? theme.foreground : theme.secondary}
    >
      {children}
    </Text>
  );
}

function Path({ children, depth = 0, flow }: PathProps) {
  const theme = useTheme();
  return (
    <View
      layout={{ marginLeft: Math.min(depth, 5) * 13, gap: 5, padding: flow ? 10 : 0 }}
      style={flow ? { background: theme.screen, cornerRadius: 12 } : undefined}
    >
      {children}
    </View>
  );
}

async function confirmAction(
  title: string,
  message: string,
  confirmTitle: string,
  onConfirm: () => void,
  destructive = true,
) {
  if (await confirmAlert({ title, message, confirmTitle, destructive })) onConfirm();
}

async function pickImage(environmentId: EnvironmentId, invalid: string) {
  const picker = new T3UIKit();
  const selection = await picker.pickMedia({
    selectionLimit: 1,
    includeVideos: false,
    maxImageBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
    maxImageEdge: IMAGE_ATTACHMENT_MAX_EDGE,
    imageMimeTypes: [...WORKFLOW_PICTURE_TYPES],
    maxVideoBytes: 0,
    shutterLabel: "",
    recordingLabel: "",
    startVideoLabel: "",
    stopVideoLabel: "",
  });
  const image = selection.attachments[0];
  if (!image) return null;
  const item = { ...image, id: uuid(), kind: "image" as const };
  try {
    if (!WORKFLOW_PICTURE_TYPES.has(image.mimeType)) throw new Error(invalid);
    const result = await uploadAttachmentsForSend(environmentId, [item]);
    if (result._tag == "Failed") throw new Error(result.message);
    return result.references[0];
  } finally {
    discardAttachmentFiles([item]);
  }
}

const readPins = (key: string) => t3Platform().getSecureItem(key);
const writePins = (key: string, value: string) => t3Platform().setSecureItem(key, value);

const attachmentEnvironment = createAttachmentEnvironmentAtoms(connectionAtomRuntime);

async function pickWorkflow(m: ReturnType<typeof useMessages>) {
  const picker = new T3UIKit();
  const picked = await picker.pickDocuments({
    selectionLimit: 1,
    includeVideos: false,
    maxImageBytes: 0,
    maxImageEdge: 0,
    imageMimeTypes: [],
    maxVideoBytes: 0,
    shutterLabel: "",
    recordingLabel: "",
    startVideoLabel: "",
    stopVideoLabel: "",
  });
  const file = picked.attachments[0];
  if (!file) {
    if (picked.failedNames.length) throw new Error(m(filesCopy.cannotRead));
    return null;
  }
  try {
    if (file.sizeBytes > WORKFLOW_FILE_MAX_BYTES) throw new Error(m(filesCopy.invalid));
    const text = await t3Platform().readCacheFile(file.path);
    if (text == null) throw new Error(m(filesCopy.cannotRead));
    return readWorkflowFile(text, m);
  } finally {
    discardAttachmentFiles([file]);
  }
}

async function shareWorkflow(name: string, bytes: Uint8Array, m: ReturnType<typeof useMessages>) {
  const shared = await shareFile(bytes, name);
  // iOS also returns false when the user dismisses the share sheet.
  if (!shared && Platform.OS == "android") throw new Error(m(filesCopy.unavailable));
}

type FieldProps = {
  label: string;
  value: string;
  change: (text: string) => void;
  multi?: boolean;
  limit?: number;
};
type CaptionProps = { children: string; tone?: "title" | "body" | "danger" };
type PathProps = { children: ReactNode; depth?: number; flow?: boolean };
type Action = { title: string; run: () => void; destructive?: boolean };
type Props = {
  environmentId: EnvironmentId;
  bots: readonly OpenBotBot[];
  channels: readonly OpenBotChannelSummary[];
  menu: (title: string, actions: Action[]) => ReactNode;
};
type Session = Props & {
  act: WorkflowCommand;
  allowed: boolean;
  busy: boolean;
};
type NameEdit =
  | { kind: "folder"; id?: string; name: string }
  | { kind: "copy" | "rename"; id: string; name: string };

export function BotWorkflows(props: Props) {
  const m = useMessages();
  return (
    <GroupedSection title={m(msg("Workflows"))}>
      <View layout={{ padding: 16, gap: 12 }}>
        <WorkflowLibrary {...props} />
      </View>
    </GroupedSection>
  );
}

function useWorkflowActions(environmentId: EnvironmentId) {
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const allowed = useAtomValue(
    serverEnvironment.openbotWorkflowAction.permissionAtom(environmentId),
  );

  const act: WorkflowCommand = async (input) => {
    if (inFlight.current || !allowed) return null;
    inFlight.current = true;
    setBusy(true);
    const response = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotWorkflowAction,
      { environmentId, input },
    );
    inFlight.current = false;
    setBusy(false);
    if (response._tag == "Success") return response.value;
    reportOpenBotFailure(m(msg("Workflows")), response, m);
    return null;
  };

  return { act, allowed, busy };
}

function WorkflowLibrary(props: Props) {
  const { environmentId, menu } = props;
  const m = useMessages();
  const locale = useLocale();
  const [selected, select] = useState<{ id: string | null; mode?: "edit" | "runs" } | null>(null);
  const [collapsed, collapse] = useState<string[]>([]);
  const [editing, editName] = useState<NameEdit | null>(null);
  const [review, read] = useState<WorkflowFile | null>(null);
  const [choosing, choose] = useState(false);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const [query, search] = useState("");
  const pinKey =
    "t3code.workflow-pins." +
    environmentId.replace(/[^a-z0-9_-]/giu, (c) => "." + c.codePointAt(0) + ".");
  const [pins, pin] = useState(() => readPins(pinKey)?.split("\n").filter(Boolean) ?? []);
  const result = useAtomValue(serverEnvironment.openbotWorkflows({ environmentId, input: {} }));
  const { act, allowed, busy } = useWorkflowActions(environmentId);
  const session = { ...props, act, allowed, busy };
  const back = () => select(null);
  const pick = async () => {
    choose(true);
    const result = await settlePromise(() => pickWorkflow(m));
    choose(false);
    if (AsyncResult.isSuccess(result)) read(result.value);
    else reportOpenBotFailure(m(filesCopy.cannotRead), result, m);
  };
  if (review && allowed && canRead)
    return (
      <ImportReview
        {...session}
        file={review}
        close={() => read(null)}
        saved={(id) => {
          read(null);
          select({ id });
        }}
      />
    );
  if (selected?.id)
    return (
      <WorkflowDetail
        key={selected.id}
        {...session}
        workflowId={selected.id}
        mode={selected.mode}
        back={back}
      />
    );
  if (selected && allowed)
    return <Editor {...session} detail={null} back={back} saved={(id) => select({ id })} />;
  const list = AsyncResult.getOrElse(result, () => null);
  const notice = list?.notice;
  const nameAction = async (item: NameEdit) => {
    const name = item.name.trim();
    const response =
      item.kind == "folder"
        ? await act({
            _tag: "folder",
            action: item.id
              ? { _tag: "rename", folderId: item.id, name }
              : { _tag: "create", id: uuid(), name },
          })
        : await act({ _tag: item.kind, workflowId: item.id, title: name });
    if (!response) return;
    editName(null);
    if (response._tag == "created") select({ id: response.workflowId });
  };
  const entry = (item: WorkflowSummary) => {
    const { id: workflowId, title } = item;
    const folderId = list?.folders.placement[workflowId];
    const move = (id: string | null) =>
      void act({
        _tag: "folder",
        action: { _tag: "place", folderId: id, workflowIds: [workflowId] },
      });
    const pinned = pins.includes(workflowId);
    const togglePin = () => {
      const next = pinned ? pins.filter((id) => id != workflowId) : [...pins, workflowId];
      writePins(pinKey, next.join("\n"));
      pin(next);
    };
    const run = async () => {
      if (await act({ _tag: "start", workflowId, requestId: uuid() }))
        select({ id: workflowId, mode: "runs" });
    };
    const actions: Action[] = [
      { title: m(pinned ? msg("Unpin") : msg("Pin")), run: togglePin },
      { title: m(msg("Run")), run: () => void run() },
      { title: m(msg("Edit")), run: () => select({ id: workflowId, mode: "edit" }) },
      {
        title: m(msg("Rename")),
        run: () => editName({ kind: "rename", id: workflowId, name: title }),
      },
      {
        title: m(msg("Make a copy")),
        run: () => editName({ kind: "copy", id: workflowId, name: title + " · " + m(msg("Copy")) }),
      },
      {
        title: m(item.paused ? msg("Resume") : msg("Pause")),
        run: () => void act({ _tag: "pause", workflowId, paused: !item.paused }),
      },
      ...(list?.folders.folders ?? [])
        .filter((folder) => folder.id != folderId)
        .map((folder) => ({
          title: m(msg("Move to folder")) + " · " + folder.name,
          run: () => move(folder.id),
        })),
    ];
    if (folderId) actions.push({ title: m(msg("Remove from folder")), run: () => move(null) });
    actions.push({
      title: m(msg("Delete")),
      destructive: true,
      run: () =>
        void confirmAction(
          m(msg("Delete workflow?")),
          title,
          m(msg("Delete")),
          () => void act({ _tag: "delete", workflowId }),
        ),
    });
    return (
      <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }} key={workflowId}>
        <Pressable
          layout={{ flex: 1, gap: 4, paddingTop: 8, paddingBottom: 8 }}
          onPress={() => select({ id: workflowId })}
        >
          <Caption tone="title">{(pinned ? "★ " : "") + title}</Caption>
          <Caption>
            {[
              m(msg("Steps")) + " · " + item.steps,
              item.paused ? m(msg("Paused")) : null,
              item.lastRun ? workflowStatus(item.lastRun.status, m) : null,
              new Date(item.updatedAt).toLocaleDateString(locale),
            ]
              .filter(Boolean)
              .join(" · ")}
          </Caption>
        </Pressable>
        {!busy ? menu(title, allowed ? actions : actions.slice(0, 1)) : null}
      </View>
    );
  };
  const rank = (item: WorkflowSummary) => {
    const state = item.lastRun?.status;
    if (state == "approval" || state == "running" || state == "stopping") return -1;
    const index = pins.indexOf(item.id);
    return index < 0 ? pins.length : index;
  };
  const filtered =
    list?.items
      .filter((item) => item.title.toLowerCase().includes(query.trim().toLowerCase()))
      .sort((a, b) => rank(a) - rank(b)) ?? [];
  return (
    <>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {allowed ? (
          <>
            <Button
              compact
              tone="primary"
              label={m(msg("New workflow"))}
              onPress={() => select({ id: null })}
            />
            {canRead ? (
              <Button
                compact
                label={m(filesCopy.open)}
                disabled={choosing || busy}
                onPress={() => void pick()}
              />
            ) : null}
            <Button
              compact
              label={m(msg("New folder"))}
              onPress={() => editName({ kind: "folder", name: "" })}
            />
          </>
        ) : null}
      </View>
      {!list ? (
        <Caption>
          {m(AsyncResult.isFailure(result) ? msg("Could not load workflows.") : msg("Loading…"))}
        </Caption>
      ) : null}
      {notice ? (
        <Path flow>
          <Caption tone="title">{notice.workflowTitle}</Caption>
          <Caption tone="body">{notice.text}</Caption>
          <Button
            compact
            label={m(notice.kind == "approval" ? msg("Review request") : msg("View output"))}
            onPress={() => select({ id: notice.workflowId })}
          />
        </Path>
      ) : null}
      {editing && allowed ? (
        <Path key={editing.kind + editing.id} flow>
          <Field
            label={m(editing.kind == "folder" ? msg("Folder name") : msg("Workflow name"))}
            limit={editing.kind == "folder" ? 80 : 160}
            value={editing.name}
            change={(name) => editName({ ...editing, name })}
          />
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Button
              compact
              tone="primary"
              label={m(msg("Save"))}
              disabled={busy || !editing.name.trim()}
              onPress={() => void nameAction(editing)}
            />
            <Button compact label={m(msg("Cancel"))} onPress={() => editName(null)} />
          </View>
        </Path>
      ) : null}
      {list?.items.length ? (
        <Field label={m(msg("Search workflows"))} value={query} change={search} />
      ) : null}
      {list?.folders.folders.map(({ id, name }) => {
        const items = filtered.filter((item) => list.folders.placement[item.id] == id);
        if (query && !items.length) return null;
        const closed = collapsed.includes(id);
        return (
          <View layout={{ gap: 4 }} key={id}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Pressable
                layout={{ flex: 1, gap: 4, paddingTop: 8, paddingBottom: 8 }}
                onPress={() =>
                  collapse(closed ? collapsed.filter((key) => key != id) : [...collapsed, id])
                }
              >
                <Caption tone="title">
                  {(closed ? "▸ " : "▾ ") + name + " · " + items.length}
                </Caption>
              </Pressable>
              {allowed && !busy
                ? menu(name, [
                    {
                      title: m(msg("Rename folder")),
                      run: () => editName({ kind: "folder", id, name }),
                    },
                    {
                      title: m(msg("Delete folder")),
                      destructive: true,
                      run: () =>
                        void confirmAction(
                          m(msg("Delete folder?")),
                          m(msg("The workflows in this folder will be kept.")),
                          m(msg("Delete")),
                          () =>
                            void act({ _tag: "folder", action: { _tag: "delete", folderId: id } }),
                        ),
                    },
                  ])
                : null}
            </View>
            {!closed ? items.map(entry) : null}
          </View>
        );
      })}
      {filtered.filter((item) => !list?.folders.placement[item.id]).map(entry)}
      {list && !filtered.length ? (
        <Caption>{m(query ? msg("No results") : msg("No workflows yet."))}</Caption>
      ) : null}
    </>
  );
}

function WorkflowDetail(
  props: Session & { workflowId: string; mode?: "edit" | "runs" | undefined; back: () => void },
) {
  const { environmentId, workflowId, allowed, busy, act, back } = props;
  const m = useMessages();
  const locale = useLocale();
  const input = { workflowId };
  const detail = useAtomValue(serverEnvironment.openbotWorkflowDetail({ environmentId, input }));
  const runs = useAtomValue(serverEnvironment.openbotWorkflowRuns({ environmentId, input }));
  const [editing, edit] = useState<{ readonly initialNodeId?: string } | null>(
    props.mode == "edit" ? {} : null,
  );
  const [pane, setPane] = useState<"flow" | "list" | "builder" | "runs" | "queue" | "versions">(
    props.mode == "runs" ? "runs" : "flow",
  );
  const [spotClientId] = useState(() => uuid());
  const [spot, setSpot] = useState<{
    readonly nodeId: string | null;
    readonly x?: number | undefined;
    readonly y?: number | undefined;
  }>({ nodeId: null });
  const lastSyncedSpotKeyRef = useRef<string | null>(null);
  const sendSpot = useEffectEvent(
    (next: {
      readonly nodeId: string | null;
      readonly x?: number | undefined;
      readonly y?: number | undefined;
    }) => {
      void runAtomCommand(
        appAtomRegistry,
        serverEnvironment.openbotWorkflowAction,
        {
          environmentId,
          input: {
            _tag: "setSpot",
            workflowId,
            nodeId: next.nodeId,
            clientId: spotClientId,
            ...(next.x !== undefined ? { x: next.x } : {}),
            ...(next.y !== undefined ? { y: next.y } : {}),
          },
        },
        { reportFailure: false, reportDefect: false },
      );
    },
  );
  const effectiveNodeId = !editing && pane !== "flow" ? null : spot.nodeId;
  const effectiveX = effectiveNodeId !== null ? spot.x : undefined;
  const effectiveY = effectiveNodeId !== null ? spot.y : undefined;
  const spotKey =
    effectiveNodeId === null ? null : `${effectiveNodeId}:${effectiveX ?? ""}:${effectiveY ?? ""}`;

  useEffect(() => {
    if (!allowed) return;
    if (spotKey === lastSyncedSpotKeyRef.current) return;
    const timer = setTimeout(() => {
      lastSyncedSpotKeyRef.current = spotKey;
      sendSpot({
        nodeId: effectiveNodeId,
        ...(effectiveX !== undefined ? { x: effectiveX } : {}),
        ...(effectiveY !== undefined ? { y: effectiveY } : {}),
      });
    }, 120);
    return () => {
      clearTimeout(timer);
    };
  }, [allowed, effectiveNodeId, effectiveX, effectiveY, spotKey]);

  useEffect(
    () => () => {
      if (lastSyncedSpotKeyRef.current === null) return;
      lastSyncedSpotKeyRef.current = null;
      sendSpot({ nodeId: null });
    },
    [],
  );

  const info = AsyncResult.getOrElse(detail, () => null);
  const live = AsyncResult.getOrElse(runs, () => null);
  const editable = allowed && !info?.needsNewerApp;
  const closeEditor = () => {
    setSpot({ nodeId: null });
    edit(null);
  };
  const infoGraph = info ? workflowGraph(info.graph) : null;
  const collaboratorSpots = new Map<string, number>();
  if (info?.spots && infoGraph) {
    const nodeIds = new Set(infoGraph.nodes.map((node) => node.id));
    for (const [clientId, nodeId] of Object.entries(info.spots)) {
      if (clientId === spotClientId || !nodeIds.has(nodeId)) continue;
      collaboratorSpots.set(nodeId, (collaboratorSpots.get(nodeId) ?? 0) + 1);
    }
  }
  const updateSpot = (nodeId: string | null, at?: { readonly x: number; readonly y: number }) => {
    setSpot({ nodeId, ...(at ? { x: at.x, y: at.y } : {}) });
  };
  if (editing && editable && info)
    return (
      <Editor
        {...props}
        detail={info}
        initialNodeId={editing.initialNodeId}
        collaboratorSpots={collaboratorSpots}
        onSpotChange={updateSpot}
        back={closeEditor}
        saved={closeEditor}
      />
    );
  const start = async (fromNodeId?: string) => {
    const started = await act({
      _tag: "start",
      workflowId,
      requestId: uuid(),
      ...(fromNodeId ? { fromNodeId } : {}),
    });
    if (started) setPane("runs");
  };
  const step = async (nodeId: string) => {
    const started = await act({ _tag: "step", workflowId, nodeId, requestId: uuid() });
    if (started) setPane("runs");
  };
  const controls = <Button compact label={m(msg("Back"))} onPress={back} />;
  if (!info)
    return (
      <>
        {controls}
        <Caption>
          {m(AsyncResult.isFailure(detail) ? msg("Could not load workflow.") : msg("Loading…"))}
        </Caption>
      </>
    );
  const { summary, triggers } = info;
  const latest = live?.runs[0];
  const activeRunCount =
    live?.runs.filter(({ run }) => run.status == "running" || run.status == "approval").length ?? 0;
  const queuedCount = live?.queuedTotal ?? live?.queued?.length ?? 0;
  const concurrencyMode: OpenBotWorkflowConcurrencyMode = summary.concurrency?.mode ?? "skip";
  const concurrencyLimit = summary.concurrency?.limit ?? 2;
  const graph = infoGraph ?? workflowGraph(info.graph);
  const collaboratorCount = info.spots
    ? Object.keys(info.spots).filter((clientId) => clientId !== spotClientId).length
    : 0;
  return (
    <>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {controls}
        {editable ? (
          <>
            <Button
              compact
              tone="primary"
              label={m(msg("Run"))}
              disabled={busy}
              onPress={() => void start()}
            />
            <Button compact label={m(msg("Edit"))} disabled={busy} onPress={() => edit({})} />
            <ExportWorkflow {...props} />
            <Button
              compact
              label={m(summary.paused ? msg("Resume") : msg("Pause"))}
              disabled={busy}
              onPress={() => void act({ _tag: "pause", workflowId, paused: !summary.paused })}
            />
            {activeRunCount > 0 ? (
              <Button
                compact
                tone="danger"
                label={m(msg("Stop all runs"))}
                disabled={busy}
                onPress={() => void act({ _tag: "stopAllRuns", workflowId })}
              />
            ) : null}
          </>
        ) : null}
      </View>
      <Caption tone="title">{summary.title}</Caption>
      {info.needsNewerApp ? (
        <Caption>{m(msg("Update the host to edit this workflow."))}</Caption>
      ) : null}
      {latest ? (
        <Caption>
          {[
            "#" + latest.run.number,
            workflowStatus(latest.run.status, m),
            new Date(latest.run.startedAt).toLocaleString(locale),
          ].join(" · ")}
        </Caption>
      ) : null}
      {editable ? (
        <Path flow>
          <Caption tone="title">{m(msg("Concurrency"))}</Caption>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            {(
              [
                ["skip", m(msg("Skip"))],
                ["queue", m(msg("Queue"))],
                ["parallel", m(msg("Parallel"))],
              ] as const
            ).map(([mode, label]) => (
              <Button
                key={mode}
                compact
                tone={concurrencyMode === mode ? "primary" : "secondary"}
                disabled={busy}
                label={label}
                onPress={() =>
                  void act({
                    _tag: "setConcurrency",
                    workflowId,
                    mode,
                    ...(mode === "parallel" ? { limit: concurrencyLimit } : {}),
                  })
                }
              />
            ))}
          </View>
          {concurrencyMode === "parallel" ? (
            <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
              <Caption>{m(msg("Max parallel runs"))}</Caption>
              {[2, 3, 4, 5, 6, 8, 10].map((limit) => (
                <Button
                  key={limit}
                  compact
                  tone={concurrencyLimit === limit ? "primary" : "secondary"}
                  disabled={busy}
                  label={String(limit)}
                  onPress={() =>
                    void act({ _tag: "setConcurrency", workflowId, mode: "parallel", limit })
                  }
                />
              ))}
            </View>
          ) : null}
        </Path>
      ) : null}
      {collaboratorCount > 0 ? (
        <Caption>{`${m(msg("Active viewers on canvas"))}: ${collaboratorCount}`}</Caption>
      ) : null}
      <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {(
          [
            ["flow", m(msg("Flow"))],
            ["list", m(msg("List"))],
            ...(editable ? ([["builder", m(msg("AI Builder"))]] as const) : []),
            ["runs", m(msg("Runs"))],
            ["queue", queuedCount > 0 ? `${m(msg("Queue"))} (${queuedCount})` : m(msg("Queue"))],
            ["versions", m(msg("Versions"))],
          ] as const
        ).map(([value, label]) => (
          <Button
            key={value}
            compact
            tone={value == pane ? "primary" : "secondary"}
            label={label}
            onPress={() => setPane(value)}
          />
        ))}
      </View>
      {pane == "builder" ? (
        <WorkflowAiBuilder {...props} workflowId={workflowId} />
      ) : pane == "versions" ? (
        <Versions {...props} detail={info} />
      ) : pane == "queue" ? (
        <WaitingQueue {...props} workflowId={workflowId} live={live} />
      ) : pane == "runs" ? (
        live ? (
          <Runs {...props} graph={graph} live={live} />
        ) : (
          <Caption>
            {m(AsyncResult.isFailure(runs) ? msg("Could not load runs.") : msg("Loading…"))}
          </Caption>
        )
      ) : (
        <>
          {live?.runs
            .filter(({ run }) => run.status == "approval")
            .map(({ run, steps }) => (
              <View key={run.id} layout={{ gap: 8 }}>
                {steps
                  .filter((item) => item.status == "approval")
                  .map((item) => (
                    <StepResult key={item.id} {...props} graph={graph} step={item} />
                  ))}
              </View>
            ))}
          {pane == "flow" ? (
            <WorkflowFlowCanvas
              graph={graph}
              bots={props.bots}
              latest={latest?.steps}
              collaboratorSpots={collaboratorSpots}
              editable={editable}
              busy={busy}
              onSelectNode={allowed ? updateSpot : undefined}
              onOpenStep={editable ? (node) => edit({ initialNodeId: node.id }) : undefined}
              onRunFrom={editable ? (nodeId) => void start(nodeId) : undefined}
              onRunStep={editable ? (nodeId) => void step(nodeId) : undefined}
              actions={(node) =>
                editable && !busy
                  ? props.menu(workflowStepName(node, m), [
                      {
                        title:
                          node.kind == "trigger"
                            ? m(msg("Configure trigger"))
                            : m(msg("Edit step")),
                        run: () => edit({ initialNodeId: node.id }),
                      },
                      ...(node.kind != "trigger"
                        ? [
                            { title: m(msg("Run from here")), run: () => void start(node.id) },
                            ...(node.kind == "approval"
                              ? []
                              : [
                                  {
                                    title: m(msg("Run this step")),
                                    run: () => void step(node.id),
                                  },
                                ]),
                          ]
                        : []),
                    ])
                  : null
              }
            />
          ) : (
            <Flow
              graph={graph}
              flow={false}
              latest={latest?.steps}
              actions={(node) =>
                editable && !busy && node.kind != "trigger"
                  ? props.menu(workflowStepName(node, m), [
                      { title: m(msg("Run from here")), run: () => void start(node.id) },
                      ...(node.kind == "approval"
                        ? []
                        : [{ title: m(msg("Run this step")), run: () => void step(node.id) }]),
                    ])
                  : null
              }
            />
          )}
          {triggers.map((trigger) => (
            <Trigger key={trigger.nodeId} {...props} trigger={trigger} />
          ))}
        </>
      )}
    </>
  );
}

type FlowProps = {
  graph: WorkflowGraph;
  flow: boolean;
  latest?: readonly WorkflowStep[] | undefined;
  actions?: (node: WorkflowNode) => ReactNode;
  add?: (place: GraphPlace) => void;
};

function Flow({ graph, flow, latest, actions, add }: FlowProps) {
  const m = useMessages();
  const [opened, open] = useState<string | null>(null);
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const statuses = latestWorkflowSteps(latest ?? []);
  return workflowRows(graph, flow).map((row) => {
    const depth = row.depth;
    if (row.type == "step") {
      const node = nodes.get(row.id)!;
      const status = statuses.get(row.id);
      const expanded = opened == row.id;
      const fields = Object.entries(node.fields).filter(([key]) => key != "stepName");
      return (
        <Path key={node.id} depth={depth} flow={flow}>
          <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
            <Pressable
              layout={{ flex: 1, gap: 4, paddingTop: 8, paddingBottom: 8 }}
              onPress={() => open(expanded ? null : row.id)}
            >
              <Caption tone="title">{workflowStepName(node, m)}</Caption>
              <Caption>
                {[
                  node.fields.stepName ? m(workflowNodeLabels[node.kind]) : null,
                  status ? workflowStatus(status.waiting ? "waiting" : status.status, m) : null,
                  status?.branch ? m(status.branch == "yes" ? msg("Yes") : msg("No")) : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Caption>
            </Pressable>
            {actions?.(node)}
          </View>
          {expanded
            ? fields.map(([name, value]) => (
                <Caption key={name} tone="body">
                  {name + " · " + String(value)}
                </Caption>
              ))
            : null}
        </Path>
      );
    }
    if (row.type == "add")
      return (
        <Path key={row.key} depth={depth}>
          {add && placeKeys(graph, row.place).length ? (
            <Button
              compact
              tone="text"
              label={m(msg("＋ Add step"))}
              onPress={() => add(row.place)}
            />
          ) : (
            <Caption>{"↓"}</Caption>
          )}
        </Path>
      );
    if (row.type == "loose")
      return (
        <Caption key="loose" tone="title">
          {m(msg("Unconnected steps"))}
        </Caption>
      );
    const target = row.type == "jump" ? nodes.get(row.to) : null;
    const label =
      row.type == "path"
        ? "↳ " +
          (row.branch
            ? m(row.branch == "yes" ? msg("Yes") : msg("No"))
            : m(msg("Path")) + " " + (row.index + 1))
        : row.type == "jump"
          ? (row.loop ? "↶ " : "→ ") + (target ? workflowStepName(target, m) : row.to)
          : row.type == "join" || row.goesOn
            ? "↓ " + m(msg("Continue"))
            : m(msg("End"));
    return (
      <Path key={row.key} depth={depth}>
        <Caption tone="body">{label}</Caption>
      </Path>
    );
  });
}

function triggerTypeLabel(
  type: OpenBotWorkflowDetail["triggers"][number]["type"],
  m: ReturnType<typeof useMessages>,
): string {
  switch (type) {
    case "manual":
      return m(msg("Manual"));
    case "schedule":
      return m(msg("Schedule"));
    case "webhook":
      return m(msg("Webhook"));
    case "email":
      return m(msg("New email"));
    case "message":
      return m(msg("Message"));
    case "github":
      return m(msg("GitHub"));
    case "discord":
      return m(msg("Discord"));
    case "telegram":
      return m(msg("Telegram"));
    case "slack":
      return m(msg("Slack"));
  }
}

function WaitingQueue({
  workflowId,
  live,
  act,
  allowed,
  busy,
}: Session & { workflowId: string; live: OpenBotWorkflowRuns | null }) {
  const m = useMessages();
  const locale = useLocale();
  const [query, setQuery] = useState("");
  const [loaded, setLoaded] = useState<OpenBotWorkflowQueuePage | null>(null);
  const refresh = async (nextQuery = query) => {
    const trimmed = nextQuery.trim();
    const res = await act({
      _tag: "queue",
      workflowId,
      limit: 50,
      ...(trimmed.length > 0 ? { query: trimmed } : {}),
    });
    if (res?._tag === "queue") setLoaded(res.page);
  };
  const items = loaded?.items ?? live?.queued ?? [];
  const total = loaded?.total ?? live?.queuedTotal ?? items.length;
  return (
    <View layout={{ gap: 8 }}>
      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <Caption tone="title">{`${m(msg("Waiting queue"))} (${total})`}</Caption>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
          <Button
            compact
            tone="secondary"
            disabled={busy}
            label={m(msg("Refresh"))}
            onPress={() => void refresh()}
          />
          {allowed && total > 0 ? (
            <Button
              compact
              tone="danger"
              disabled={busy}
              label={m(msg("Clear queue"))}
              onPress={() =>
                void confirmAction(
                  m(msg("Clear waiting queue?")),
                  m(msg("All queued triggers for this workflow will be removed.")),
                  m(msg("Clear queue")),
                  () => {
                    void act({ _tag: "clearQueue", workflowId }).then(() => void refresh());
                  },
                )
              }
            />
          ) : null}
        </View>
      </View>
      <Field label={m(msg("Filter queue"))} value={query} change={setQuery} />
      {items.length === 0 ? (
        <Caption>{m(msg("No queued events."))}</Caption>
      ) : (
        items.map((item) => (
          <Path key={item.id} flow>
            <Caption tone="title">{`${item.source} · ${new Date(item.receivedAt).toLocaleString(locale)}`}</Caption>
            {item.item ? <Caption tone="body">{item.item}</Caption> : null}
            {allowed ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                <Button
                  compact
                  tone="primary"
                  disabled={busy}
                  label={m(msg("Run now"))}
                  onPress={() => {
                    void act({ _tag: "runQueued", workflowId, queueId: item.id }).then(
                      () => void refresh(),
                    );
                  }}
                />
                <Button
                  compact
                  tone="danger"
                  disabled={busy}
                  label={m(msg("Remove"))}
                  onPress={() => {
                    void act({ _tag: "removeQueued", workflowId, queueId: item.id }).then(
                      () => void refresh(),
                    );
                  }}
                />
              </View>
            ) : null}
          </Path>
        ))
      )}
    </View>
  );
}

function WorkflowAiBuilder({
  workflowId,
  bots,
  act,
  busy,
  allowed,
}: Session & { workflowId: string }) {
  const m = useMessages();
  const [selectedBotId, setSelectedBotId] = useState<string>(bots[0]?.id ?? "");
  const [prompt, setPrompt] = useState("");
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [messages, setMessages] = useState<
    ReadonlyArray<{
      readonly id: string;
      readonly role: "user" | "assistant";
      readonly text: string;
      readonly appliedRevision: number | null;
    }>
  >([]);

  const applyState = (result: Awaited<ReturnType<typeof act>>) => {
    if (result?._tag == "builderState") {
      setLoaded(true);
      setMessages(result.messages);
      setError(result.error);
    }
  };

  const openBuilder = async () => {
    const res = await act({ _tag: "builderOpen", workflowId });
    applyState(res);
  };

  const sendBuilder = async () => {
    const trimmed = prompt.trim();
    if (!trimmed) return;
    setPrompt("");
    const res = await act({
      _tag: "builderSend",
      workflowId,
      text: trimmed,
      ...(selectedBotId ? { agentId: selectedBotId } : {}),
    });
    applyState(res);
  };

  const resetBuilder = async () => {
    const res = await act({ _tag: "builderReset", workflowId });
    applyState(res);
  };

  return (
    <Path flow>
      <Caption tone="title">{m(msg("AI Workflow Builder"))}</Caption>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <Button
          compact
          tone="secondary"
          disabled={busy}
          label={loaded ? m(msg("Refresh conversation")) : m(msg("Load conversation"))}
          onPress={() => void openBuilder()}
        />
        {allowed && messages.length > 0 ? (
          <Button
            compact
            tone="secondary"
            disabled={busy}
            label={m(msg("Reset"))}
            onPress={() => void resetBuilder()}
          />
        ) : null}
      </View>
      {bots.length > 0 ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {bots.map((bot) => (
            <Button
              key={bot.id}
              compact
              tone={selectedBotId === bot.id ? "primary" : "secondary"}
              label={bot.name}
              onPress={() => setSelectedBotId(bot.id)}
            />
          ))}
        </View>
      ) : null}
      {error ? <Caption tone="danger">{error}</Caption> : null}
      {messages.map((entry) => (
        <View key={entry.id} layout={{ gap: 4, paddingVertical: 4 }}>
          <Caption tone="title">
            {entry.role === "user" ? m(msg("You")) : m(msg("AI Builder"))}
          </Caption>
          <Caption tone="body">{entry.text}</Caption>
          {entry.appliedRevision !== null ? (
            <Caption>{`${m(msg("Applied revision"))} #${entry.appliedRevision}`}</Caption>
          ) : null}
        </View>
      ))}
      {allowed ? (
        <View layout={{ gap: 8 }}>
          <Field
            label={m(msg("Describe workflow changes"))}
            value={prompt}
            change={setPrompt}
            multi
          />
          <Button
            compact
            tone="primary"
            disabled={busy || !prompt.trim()}
            label={m(msg("Send to AI Builder"))}
            onPress={() => void sendBuilder()}
          />
        </View>
      ) : null}
    </Path>
  );
}

function Trigger({
  trigger,
  workflowId,
  act,
  allowed,
  busy,
}: Session & { trigger: OpenBotWorkflowDetail["triggers"][number]; workflowId: string }) {
  const m = useMessages();
  const locale = useLocale();
  const [secret, show] = useState<string | null>(null);
  const [githubEvents, setGithubEvents] = useState<
    ReadonlyArray<{
      readonly id: string;
      readonly event: string;
      readonly repo: string;
      readonly summary: string;
      readonly receivedAt: string;
    }>
  >([]);
  const rotate = async () => {
    const result = await act({ _tag: "rotate", workflowId, nodeId: trigger.nodeId });
    if (result?._tag == "rotated") show(result.secret);
  };
  const loadGithubHistory = async () => {
    const result = await act({ _tag: "githubHistory", workflowId, limit: 10 });
    if (result?._tag == "githubHistory") setGithubEvents(result.events);
  };
  const replayGithubEvent = async () => {
    await act({
      _tag: "githubRunLastEvent",
      workflowId,
      nodeId: trigger.nodeId,
      requestId: uuid(),
    });
    await loadGithubHistory();
  };
  return (
    <Path flow>
      <Caption tone="title">
        {m(msg("Trigger")) + " · " + triggerTypeLabel(trigger.type, m)}
      </Caption>
      {trigger.nextDueAt ? (
        <Caption>
          {m(msg("Next run")) + " · " + new Date(trigger.nextDueAt).toLocaleString(locale)}
        </Caption>
      ) : null}
      {trigger.webhookUrl ? (
        <Button
          compact
          label={m(msg("Copy webhook URL"))}
          onPress={() => void copyText(trigger.webhookUrl!)}
        />
      ) : null}
      {trigger.type == "github" ? (
        <View layout={{ gap: 8 }}>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              compact
              tone="secondary"
              disabled={busy}
              label={m(msg("GitHub history"))}
              onPress={() => void loadGithubHistory()}
            />
            {allowed ? (
              <Button
                compact
                tone="primary"
                disabled={busy}
                label={m(msg("Replay last event"))}
                onPress={() => void replayGithubEvent()}
              />
            ) : null}
          </View>
          {githubEvents.map((ev) => (
            <Caption key={ev.id}>
              {`${ev.repo} · ${ev.event}: ${ev.summary} (${new Date(ev.receivedAt).toLocaleString(locale)})`}
            </Caption>
          ))}
        </View>
      ) : null}
      {trigger.type == "webhook" && allowed ? (
        secret ? (
          <>
            <Caption>{m(wh.once)}</Caption>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              <Button compact label={m(wh.copySecret)} onPress={() => void copyText(secret)} />
              <Button compact label={m(wh.close)} onPress={() => show(null)} />
            </View>
          </>
        ) : (
          <Button
            compact
            label={m(msg("Rotate secret"))}
            disabled={busy}
            onPress={() =>
              void confirmAction(
                m(msg("Rotate webhook secret?")),
                m(msg("The previous secret will stop working.")),
                m(msg("Rotate secret")),
                () => void rotate(),
              )
            }
          />
        )
      ) : null}
    </Path>
  );
}

function Versions({ detail, act, busy, allowed }: Session & { detail: OpenBotWorkflowDetail }) {
  const m = useMessages();
  const locale = useLocale();
  const workflowId = detail.summary.id;
  const [selected, select] = useState<{ id: string; graph: WorkflowGraph } | null>(null);
  const open = async (versionId: string) => {
    if (selected?.id == versionId) return select(null);
    const result = await act({ _tag: "version", workflowId, versionId });
    if (result?._tag == "version") select({ id: versionId, graph: workflowGraph(result.graph) });
  };
  const restore = async (versionId: string) => {
    if (await act({ _tag: "restore", workflowId, versionId })) select(null);
  };
  if (!detail.versions.length) return <Caption>{m(msg("No saved versions yet."))}</Caption>;
  return detail.versions.map(({ id, kind, at, revision }) => (
    <Path key={id} flow>
      <Caption tone="title">
        {[
          "v" + revision,
          m(kind == "auto" ? msg("Automatic save") : kind == "run" ? msg("Run") : msg("Restored")),
          new Date(at).toLocaleString(locale),
        ].join(" · ")}
      </Caption>
      {allowed ? (
        <Button
          compact
          disabled={busy}
          label={m(selected?.id == id ? msg("Collapse") : msg("Preview"))}
          onPress={() => void open(id)}
        />
      ) : null}
      {selected?.id == id ? (
        <>
          <Flow key={id} graph={selected.graph} flow={false} />
          {allowed && !detail.needsNewerApp ? (
            <Button
              compact
              disabled={busy}
              label={m(msg("Restore version"))}
              onPress={() =>
                void confirmAction(
                  m(msg("Restore this version?")),
                  detail.summary.title,
                  m(msg("Restore")),
                  () => void restore(id),
                )
              }
            />
          ) : null}
        </>
      ) : null}
    </Path>
  ));
}

function Runs(
  props: Session & { graph: WorkflowGraph; workflowId: string; live: OpenBotWorkflowRuns },
) {
  const m = useMessages();
  const locale = useLocale();
  const { allowed, act, busy, workflowId, live } = props;
  const [older, extend] = useState<OpenBotWorkflowRuns[]>([]);
  const [expanded, toggle] = useState<string | null>(null);
  const { runs, nextBefore } = workflowRunPages(live, older);
  const more = async () => {
    if (!nextBefore) return;
    const response = await act({ _tag: "older", workflowId, before: nextBefore });
    if (response?._tag == "older") extend([...older, response.page]);
  };
  const solo = [...latestWorkflowSteps(live.soloSteps).values()];
  return (
    <>
      {solo.length ? <Caption tone="title">{m(msg("Individual steps"))}</Caption> : null}
      {solo.map((step) => (
        <StepResult {...props} key={step.id} step={step} />
      ))}
      {runs.map(({ run, steps }, index) => {
        const open = expanded == null ? index == 0 : expanded == run.id;
        const canStop = run.status == "running" || run.status == "approval";
        const latest = latestWorkflowSteps(steps);
        return (
          <View key={run.id} layout={{ gap: 8 }}>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Pressable
                layout={{ flex: 1, gap: 4, paddingTop: 8, paddingBottom: 8 }}
                onPress={() => toggle(open ? "" : run.id)}
              >
                <Caption tone="title">
                  {(open ? "▾ " : "▸ ") + "#" + run.number + " · " + workflowStatus(run.status, m)}
                </Caption>
                <Caption>
                  {[
                    run.source,
                    new Date(run.startedAt).toLocaleString(locale),
                    run.endedAt ? new Date(run.endedAt).toLocaleTimeString(locale) : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </Caption>
              </Pressable>
              {allowed && canStop ? (
                <Button
                  compact
                  tone="danger"
                  label={m(msg("Stop run"))}
                  disabled={busy}
                  onPress={() => void act({ _tag: "stopRun", runId: run.id })}
                />
              ) : null}
            </View>
            {open && run.error ? <Caption tone="danger">{run.error}</Caption> : null}
            {open
              ? steps.map((step) => (
                  <StepResult
                    {...props}
                    key={step.id}
                    step={step}
                    allowed={allowed && latest.get(step.nodeId)?.id == step.id}
                  />
                ))
              : null}
          </View>
        );
      })}
      {nextBefore && allowed ? (
        <Button compact label={m(msg("Older runs"))} disabled={busy} onPress={() => void more()} />
      ) : null}
      {!runs.length && !solo.length ? <Caption>{m(msg("No runs yet."))}</Caption> : null}
    </>
  );
}

function StepResult({
  graph,
  step,
  allowed,
  busy,
  act,
}: Session & { graph: WorkflowGraph; step: WorkflowStep }) {
  const m = useMessages();
  const [output, toggle] = useState(false);
  const [settings, inspect] = useState<Extract<OpenBotWorkflowResult, { _tag: "settings" }> | null>(
    null,
  );
  const node = graph.nodes.find((item) => item.id == step.nodeId);
  const stepId = step.id;
  const showSettings = async () => {
    if (settings) return inspect(null);
    const result = await act({ _tag: "settings", stepId });
    if (result?._tag == "settings") inspect(result);
  };
  const question = node?.fields.question;
  return (
    <Path flow>
      <Caption tone="title">
        {(node ? workflowStepName(node, m) : step.nodeId) +
          " · " +
          workflowStatus(step.waiting ? "waiting" : step.status, m)}
      </Caption>
      <Caption>
        {[
          m(msg("Attempt")) + " " + step.attempt,
          step.branch ? m(step.branch == "yes" ? msg("Yes") : msg("No")) : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      </Caption>
      {step.error ? <Caption tone="danger">{step.error}</Caption> : null}
      {step.status == "approval" && typeof question == "string" ? (
        <Caption tone="body">{question}</Caption>
      ) : null}
      <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        {step.status == "approval" && allowed ? (
          <>
            <Button
              compact
              tone="primary"
              disabled={busy}
              label={m(msg("Approve"))}
              onPress={() => void act({ _tag: "decide", stepId, approved: true })}
            />
            <Button
              compact
              tone="danger"
              disabled={busy}
              label={m(msg("Decline"))}
              onPress={() => void act({ _tag: "decide", stepId, approved: false })}
            />
          </>
        ) : null}
        {step.status == "failed" && allowed ? (
          <Button
            compact
            disabled={busy}
            label={m(msg("Retry"))}
            onPress={() => void act({ _tag: "retry", stepId, requestId: uuid() })}
          />
        ) : null}
        {step.status == "running" && allowed ? (
          <Button
            compact
            disabled={busy}
            tone="danger"
            label={m(msg("Stop step"))}
            onPress={() => void act({ _tag: "stopStep", stepId })}
          />
        ) : null}
        {step.output ? (
          <Button
            compact
            label={m(output ? msg("Hide output") : msg("Show output"))}
            onPress={() => toggle(!output)}
          />
        ) : null}
        {allowed ? (
          <Button
            compact
            disabled={busy}
            label={m(settings ? msg("Hide inputs") : msg("Show inputs"))}
            onPress={() => void showSettings()}
          />
        ) : null}
      </View>
      {output && step.output ? (
        <>
          <Caption tone="body">{step.output}</Caption>
          <Button
            compact
            label={m(msg("Copy output"))}
            onPress={() => void copyText(step.output!)}
          />
        </>
      ) : null}
      {settings ? (
        <>
          {Object.entries(settings.settings ?? {}).map(([name, value]) => (
            <Caption key={name}>{name + " · " + String(value)}</Caption>
          ))}
          {settings.sources?.map((source) => (
            <Caption key={[source.from, source.type, source.stepId, source.attachmentId].join("/")}>
              {[source.from, source.type, source.stepId, source.attachmentId]
                .filter(Boolean)
                .join(" · ")}
            </Caption>
          ))}
          {!settings.settings && !settings.sources?.length ? (
            <Caption>{m(msg("No saved inputs."))}</Caption>
          ) : null}
        </>
      ) : null}
    </Path>
  );
}

const startGraph: WorkflowGraph = {
  nodes: [newWorkflowNode("trigger", "trigger-start", { x: 0, y: 0 })],
  edges: [],
  strokes: [],
};
type EditedNode = { id: string; graph: WorkflowGraph };

function Editor(
  props: Session & {
    detail: OpenBotWorkflowDetail | null;
    initialNodeId?: string | undefined;
    collaboratorSpots?: ReadonlyMap<string, number> | undefined;
    onSpotChange?: (nodeId: string | null, at?: { readonly x: number; readonly y: number }) => void;
    back: () => void;
    saved: (id: string) => void;
  },
) {
  const {
    detail,
    initialNodeId,
    collaboratorSpots,
    onSpotChange,
    saved,
    back,
    busy,
    act,
    menu,
    bots,
  } = props;
  const m = useMessages();
  const [draft, update] = useState(() =>
    workflowDraft(detail ?? { revision: 0, graph: startGraph }),
  );
  const [original, remember] = useState(draft.graph);
  const [originalName, savedName] = useState(detail?.summary.title ?? "");
  const [name, setName] = useState(originalName);
  const [selection, select] = useState<EditedNode | null>(() => {
    if (!initialNodeId) return null;
    return draft.graph.nodes.some((node) => node.id == initialNodeId)
      ? { id: initialNodeId, graph: draft.graph }
      : null;
  });
  const [adding, add] = useState<{ place: GraphPlace | null } | null>(null);
  const [conflict, resolve] = useState<Extract<OpenBotWorkflowResult, { _tag: "conflict" }> | null>(
    null,
  );
  const [flow, setFlow] = useState(true);
  const { graph, baseRevision } = draft;
  const title = name.trim();
  const titleChanged = originalName != title;
  const changed = graph != original || titleChanged;
  const problem = workflowProblem(graph, bots, m);
  const save = async (revision: number) => {
    if (!changed || problem || !title || busy) return;
    if (!detail) {
      const response = await act({ _tag: "create", title, graph });
      if (response?._tag == "created") saved(response.workflowId);
      return;
    }
    const workflowId = detail.summary.id;
    if (graph != original) {
      const response = await act({ _tag: "save", workflowId, graph, baseRevision: revision });
      if (response?._tag == "conflict") return resolve(response);
      if (response?._tag != "saved") return;
      remember(graph);
      resolve(null);
      update({ ...draft, baseRevision: response.revision });
    }
    if (titleChanged && !(await act({ _tag: "rename", workflowId, title }))) return;
    saved(workflowId);
  };
  const loadSaved = () => {
    if (!conflict || !detail) return;
    const next = workflowDraft(conflict);
    update(next);
    remember(next.graph);
    setName(detail.summary.title);
    savedName(detail.summary.title);
    resolve(null);
  };
  const selectStep = (next: EditedNode | null) => {
    select(next);
    const activeNode = next ? next.graph.nodes.find((item) => item.id === next.id) : undefined;
    onSpotChange?.(next?.id ?? null, activeNode?.at);
  };
  const edit = (next: WorkflowGraph) => {
    update(editWorkflow(draft, next));
    selectStep(null);
    add(null);
  };
  const actions = (node: WorkflowNode) => {
    const items: Action[] = [
      { title: m(msg("Edit step")), run: () => selectStep({ id: node.id, graph }) },
    ];
    const insert = (branch?: WorkflowBranch) => add({ place: placeAfter(graph, node.id, branch) });
    if (node.kind == "condition")
      items.push(
        { title: m(msg("Add on Yes")), run: () => insert("yes") },
        { title: m(msg("Add on No")), run: () => insert("no") },
      );
    else if (WORKFLOW_PORTS[node.kind].out.length)
      items.push({ title: m(msg("Add after")), run: () => insert() });
    if (node.kind != "trigger") {
      for (const direction of [-1, 1] as const) {
        const moved = moveWorkflowStep(graph, node, direction);
        if (moved)
          items.push({
            title: m(direction < 0 ? msg("Move up") : msg("Move down")),
            run: () => {
              const movedNode = moved.nodes.find((item) => item.id === node.id);
              edit(moved);
              onSpotChange?.(node.id, movedNode?.at);
            },
          });
      }
      if (node.kind != "condition")
        items.push({
          title: m(msg("Duplicate step")),
          run: () => {
            const copy = duplicateWorkflowStep(graph, node, uuid);
            if (copy) edit(copy.graph);
          },
        });
      items.push({
        title: m(msg("Delete step")),
        destructive: true,
        run: () =>
          void confirmAction(
            m(msg("Delete step?")),
            workflowStepName(node, m),
            m(msg("Delete")),
            () => edit(deleteWorkflowStep(graph, node)),
          ),
      });
    }
    return busy ? null : menu(workflowStepName(node, m), items);
  };
  if (selection)
    return (
      <NodeEditor
        {...props}
        key={selection.id}
        selection={selection}
        apply={edit}
        close={() => selectStep(null)}
      />
    );
  if (adding)
    return (
      <>
        <Caption tone="title">{m(msg("Add step"))}</Caption>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          {(adding.place ? placeKeys(graph, adding.place) : ADD_KEYS).map((key) => (
            <Button
              key={key}
              compact
              label={m(workflowNodeLabels[key])}
              onPress={() => {
                const node = addWorkflowStep(graph, key, adding.place, uuid);
                if (node) {
                  add(null);
                  selectStep(node);
                }
              }}
            />
          ))}
          <Button compact tone="text" label={m(msg("Cancel"))} onPress={() => add(null)} />
        </View>
      </>
    );
  return (
    <>
      <Field
        key={baseRevision}
        label={m(msg("Workflow name"))}
        value={name}
        change={setName}
        limit={160}
      />
      {conflict ? (
        <Path flow>
          <Caption tone="danger">{m(msg("This workflow was changed on another device."))}</Caption>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            <Button
              compact
              disabled={busy}
              label={m(msg("Keep my changes"))}
              onPress={() => void save(conflict.revision)}
            />
            <Button
              compact
              disabled={busy}
              label={m(msg("Load saved version"))}
              onPress={loadSaved}
            />
          </View>
        </Path>
      ) : null}
      {problem ? <Caption tone="danger">{problem}</Caption> : null}
      <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Button
          compact
          tone="primary"
          disabled={busy || !changed || !title || !!problem || !!conflict}
          label={m(msg("Save"))}
          onPress={() => void save(baseRevision)}
        />
        <Button
          compact
          disabled={busy}
          label={m(msg("Cancel"))}
          onPress={() =>
            changed && (detail || title || graph != original)
              ? void confirmAction(m(msg("Discard changes?")), title, m(msg("Discard")), back)
              : back()
          }
        />
        <Button
          compact
          disabled={busy || !draft.undo.length}
          label={m(msg("Undo"))}
          onPress={() => update(undoWorkflow(draft))}
        />
        <Button
          compact
          disabled={busy || !draft.redo.length}
          label={m(msg("Redo"))}
          onPress={() => update(redoWorkflow(draft))}
        />
        <Button
          compact
          label={m(flow ? msg("List") : msg("Canvas"))}
          onPress={() => setFlow(!flow)}
        />
        <Button
          compact
          disabled={busy}
          label={m(msg("Add step"))}
          onPress={() => add({ place: null })}
        />
      </View>
      {flow ? (
        <WorkflowFlowCanvas
          graph={graph}
          bots={bots}
          collaboratorSpots={collaboratorSpots}
          editable
          busy={busy}
          actions={actions}
          onAdd={(place) => add({ place })}
          onSelectNode={onSpotChange}
          onOpenStep={(node) => selectStep({ id: node.id, graph })}
        />
      ) : (
        <Flow graph={graph} flow={false} actions={actions} add={(place) => add({ place })} />
      )}
    </>
  );
}

function GitHubTriggerPicker({
  node,
  act,
  busy,
  update,
}: {
  node: WorkflowNode;
  act: WorkflowCommand;
  busy: boolean;
  update: (next: WorkflowNode) => void;
}) {
  const m = useMessages();
  const [repos, setRepos] = useState<
    ReadonlyArray<{ readonly fullName: string; readonly canWrite: boolean }>
  >([]);
  const [labels, setLabels] = useState<readonly string[]>([]);
  const [assignees, setAssignees] = useState<readonly string[]>([]);
  const activeRepo = typeof node.fields.repo === "string" ? node.fields.repo.trim() : "";

  const loadCatalog = async () => {
    const res = await act({ _tag: "githubCatalog" });
    if (res?._tag == "githubCatalog") {
      setRepos(res.repositories);
    }
  };

  const loadOptions = async () => {
    if (!activeRepo) return;
    const res = await act({ _tag: "githubOptions", repo: activeRepo });
    if (res?._tag == "githubOptions") {
      setLabels(res.labels);
      setAssignees(res.assignees);
    }
  };

  return (
    <View layout={{ gap: 8, paddingVertical: 4 }}>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        <Button
          compact
          tone="secondary"
          disabled={busy}
          label={m(msg("Load GitHub repos"))}
          onPress={() => void loadCatalog()}
        />
        {activeRepo ? (
          <Button
            compact
            tone="secondary"
            disabled={busy}
            label={m(msg("Load labels & assignees"))}
            onPress={() => void loadOptions()}
          />
        ) : null}
      </View>
      {repos.length > 0 ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {repos.slice(0, 12).map((repo) => (
            <Button
              key={repo.fullName}
              compact
              tone={activeRepo === repo.fullName ? "primary" : "secondary"}
              label={repo.fullName}
              onPress={() => update(setWorkflowField(node, "repo", repo.fullName))}
            />
          ))}
        </View>
      ) : null}
      {labels.length > 0 ? (
        <Caption>{`${m(msg("Labels"))}: ${labels.slice(0, 12).join(", ")}`}</Caption>
      ) : null}
      {assignees.length > 0 ? (
        <Caption>{`${m(msg("Assignees"))}: ${assignees.slice(0, 12).join(", ")}`}</Caption>
      ) : null}
    </View>
  );
}

function NodeEditor(
  props: Session & {
    selection: EditedNode;
    apply: (graph: WorkflowGraph) => void;
    close: () => void;
  },
) {
  const { selection, apply, close, bots, channels, act, busy, menu } = props;
  const { id, graph } = selection;
  const m = useMessages();
  const locale = useLocale();
  const [node, update] = useState(() => graph.nodes.find((item) => item.id == id)!);
  const [models, setModels] = useState<WorkflowModels>();
  const [estimate, setEstimate] = useState<{
    /** The exact fields submitted, so a late response cannot price a newer edit. */
    fields: WorkflowNode["fields"];
    quote: Extract<OpenBotWorkflowResult, { _tag: "quote" }>;
  }>();
  const quote = estimate?.fields == node.fields ? estimate.quote : null;
  const credits = (value: number | null) =>
    value == null ? m(msg("Unavailable")) : value.toLocaleString(locale);
  const loadModels = async () => {
    const result = await act({ _tag: "models", media: node.kind == "image" });
    if (result?._tag == "models") {
      setModels(result);
      setEstimate(undefined);
    }
  };
  const estimateCost = async () => {
    setEstimate(undefined);
    const result = await act({ _tag: "quote", fields: node.fields });
    if (result?._tag == "quote") setEstimate({ fields: node.fields, quote: result });
  };
  const [edges, connect] = useState(graph.edges);
  const [schedule, changeSchedule] = useState(() => routineScheduleToDraft(node.schedule));
  const scheduled = node.kind == "trigger" && node.fields.trigger == "schedule";
  const scheduleFields = scheduled ? routineScheduleFields(schedule, m) : [];
  const valid = scheduleFields.every((field) => field.type == "choices" || field.valid);
  const hint = scheduled ? routineScheduleHint(schedule, m) : null;
  const fields = workflowFields(node, bots, channels, m, models);
  const next = { ...graph, edges, nodes: graph.nodes.map((item) => (item.id == id ? node : item)) };
  const output = (branch?: WorkflowBranch) => {
    const label = branch ? m(branch == "yes" ? msg("Yes") : msg("No")) : m(msg("Connect to step"));
    const items = graph.nodes.filter(
      (target) =>
        target.id != id &&
        linkType(node, target) &&
        !edges.some((edge) => edge.from == id && edge.to == target.id && edge.branch == branch),
    );
    if (!items.length) return null;
    return (
      <View key={label} layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
        <Caption tone="body">{label}</Caption>
        {menu(
          label,
          items.map((target) => ({
            title: workflowStepName(target, m),
            run: () => {
              const joined = connectWorkflowStep(next, node, target, uuid(), branch);
              if (joined) connect(joined.edges);
            },
          })),
        )}
      </View>
    );
  };
  const save = () => {
    const updated = scheduled
      ? {
          ...next,
          nodes: next.nodes.map((item) =>
            item.id == id ? { ...item, schedule: routineScheduleFromDraft(schedule) } : item,
          ),
        }
      : next;
    if (isWorkflowGraph(updated)) apply(updated);
  };
  return (
    <>
      <Caption tone="title">{workflowStepName(node, m)}</Caption>
      {node.kind == "trigger" && node.fields.trigger == "github" ? (
        <GitHubTriggerPicker node={node} act={act} busy={busy} update={update} />
      ) : null}
      {node.kind == "llm" || node.kind == "condition" || node.kind == "image" ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
          <Button
            compact
            disabled={busy}
            label={m(msg("Load models"))}
            onPress={() => void loadModels()}
          />
          {node.kind == "image" &&
          typeof node.fields.model == "string" &&
          node.fields.model.trim() ? (
            <Button
              compact
              disabled={busy}
              label={m(msg("Estimate cost"))}
              onPress={() => void estimateCost()}
            />
          ) : null}
        </View>
      ) : null}
      {quote ? (
        <Caption
          tone={
            quote.credits != null && quote.available != null && quote.credits > quote.available
              ? "danger"
              : "body"
          }
        >
          {m(msg("Credits")) +
            " · " +
            credits(quote.credits) +
            "\n" +
            m(msg("Available credits")) +
            " · " +
            credits(quote.available)}
        </Caption>
      ) : null}
      {fields.map((field) => {
        const value = field.value ?? String(node.fields[field.key] ?? "");
        const change = (text: string) => update(setWorkflowField(node, field.key, text));
        if (field.key == "fileId")
          return <Assets key={field.key} {...props} node={node} update={update} />;
        if (!field.options)
          return (
            <Field
              key={field.key}
              label={field.label}
              value={value}
              change={change}
              multi={field.multi}
            />
          );
        const current = field.options.find((option) => option.value == value);
        if (field.key == "model" || field.key == "provider")
          return (
            <View
              key={field.key}
              layout={{
                flexDirection: "row",
                alignItems: "center",
                justifyContent: "space-between",
                gap: 8,
              }}
            >
              <View layout={{ flex: 1, gap: 4 }}>
                <Caption>{field.label}</Caption>
                <Caption tone="body">{current ? current.label : value}</Caption>
              </View>
              {menu(
                field.label,
                field.options.map((option) => ({
                  title: option.label,
                  run: () => change(option.value),
                })),
              )}
            </View>
          );
        return (
          <View key={field.key} layout={{ gap: 4 }}>
            <Caption>{field.label}</Caption>
            {value && !current ? <Caption tone="body">{value}</Caption> : null}
            <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
              {field.options.map((option) => (
                <Button
                  key={option.value}
                  compact
                  tone={option.value == value ? "primary" : "secondary"}
                  label={option.label}
                  onPress={() => change(option.value)}
                />
              ))}
            </View>
          </View>
        );
      })}
      {scheduled ? (
        <>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
            {ROUTINE_DRAFT_KINDS.map((kind) => (
              <Button
                key={kind}
                compact
                label={m(ROUTINE_KINDS[kind])}
                tone={schedule.kind == kind ? "primary" : "secondary"}
                onPress={() => {
                  if (schedule.kind != kind)
                    changeSchedule(switchDraftKind(schedule, kind, new Date()));
                }}
              />
            ))}
          </View>
          {scheduleFields.map((field) =>
            field.type == "choices" ? (
              <View key={field.label} layout={{ gap: 4 }}>
                <Caption>{field.label}</Caption>
                <View
                  layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}
                >
                  {field.options.map((choice) => (
                    <Button
                      key={choice.value}
                      compact
                      label={choice.label}
                      tone={choice.selected ? "primary" : "secondary"}
                      onPress={() => {
                        if (field.multiple || !choice.selected) changeSchedule(choice.select());
                      }}
                    />
                  ))}
                </View>
              </View>
            ) : (
              <Field
                key={schedule.kind + field.label}
                value={field.value}
                label={field.label}
                limit={field.maxLength}
                change={(value) => changeSchedule(field.change(value))}
              />
            ),
          )}
          {hint ? <Caption>{hint}</Caption> : null}
        </>
      ) : null}
      {edges
        .filter((edge) => edge.from == id || edge.to == id)
        .map((edge) => {
          const other = graph.nodes.find(
            (item) => item.id == (edge.from == id ? edge.to : edge.from),
          )!;
          return (
            <View
              key={edge.id}
              layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}
            >
              <Caption>
                {[
                  edge.from == id ? "→" : "←",
                  edge.branch ? m(edge.branch == "yes" ? msg("Yes") : msg("No")) : null,
                  workflowStepName(other, m),
                ]
                  .filter(Boolean)
                  .join(" ")}
              </Caption>
              <Button
                compact
                tone="text"
                label={m(msg("Disconnect"))}
                onPress={() => connect(edges.filter((item) => item.id != edge.id))}
              />
            </View>
          );
        })}
      {node.kind == "condition" ? [output("yes"), output("no")] : output()}
      <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Button
          compact
          tone="primary"
          label={m(msg("Apply"))}
          disabled={busy || !valid || !isWorkflowGraph(next)}
          onPress={save}
        />
        <Button compact label={m(msg("Cancel"))} onPress={close} />
      </View>
    </>
  );
}

type LibraryImage = Extract<OpenBotWorkflowFileResult, { _tag: "gallery" }>["files"][number];

function Assets({
  environmentId,
  node,
  update,
  act,
  busy,
}: Session & { node: WorkflowNode; update: (node: WorkflowNode) => void }) {
  const m = useMessages();
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const [files, show] = useState<readonly LibraryImage[] | null>(null);
  const [uploading, setUploading] = useState(false);
  const select = (image: LibraryImage) => {
    const fields: WorkflowNode["fields"] = { ...node.fields, fileId: image.id, file: image.name };
    const media = workflowAssetClipMedia(image.mimeType);
    if (media) fields.media = media;
    else delete fields.media;
    update({ ...node, fields });
    show(null);
  };
  const upload = async () => {
    setUploading(true);
    const image = await settlePromise(() =>
      pickImage(environmentId, m(msg("Choose a JPEG, PNG or WebP image."))),
    );
    if (AsyncResult.isSuccess(image) && image.value) {
      const result = await act({ _tag: "file", input: { _tag: "asset", attachment: image.value } });
      if (result?._tag == "file" && result.result._tag == "asset") select(result.result);
    } else reportOpenBotFailure(m(msg("Could not attach image")), image, m);
    setUploading(false);
  };
  const gallery = async () => {
    if (files) return show(null);
    const result = await act({ _tag: "file", input: { _tag: "gallery" } });
    if (result?._tag == "file" && result.result._tag == "gallery") show(result.result.files);
  };
  if (!canRead) return null;
  return (
    <View layout={{ gap: 8 }}>
      {node.fields.file ? <Caption>{String(node.fields.file)}</Caption> : null}
      <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Button
          compact
          disabled={busy || uploading}
          label={m(msg("Choose a photo"))}
          onPress={() => void upload()}
        />
        <Button
          compact
          disabled={busy || uploading}
          label={m(files ? msg("Close library") : msg("Asset library"))}
          onPress={() => void gallery()}
        />
      </View>
      {files && !files.length ? <Caption>{m(msg("No assets yet."))}</Caption> : null}
      {files?.map((item) => (
        <Button
          compact
          key={item.id}
          tone={item.id == node.fields.fileId ? "primary" : "secondary"}
          label={item.name}
          onPress={() => select(item)}
        />
      ))}
    </View>
  );
}

function ImportReview({
  file,
  environmentId,
  bots,
  channels,
  menu,
  act,
  close,
  saved,
}: Session & { file: WorkflowFile; close: () => void; saved: (id: string) => void }) {
  const m = useMessages();
  const [importing, setImporting] = useState(false);
  const [choices, choose] = useState(new Map<string, string>());
  const uploaded = useRef<WorkflowUploadedFiles>(new Map());
  const candidates: Record<"agent" | "channel", readonly WorkflowFileCandidate[]> = {
    agent: bots,
    channel: channels,
  };
  const references = workflowReferences(file, candidates, choices);
  const confirm = async () => {
    setImporting(true);
    const result = await settlePromise(() =>
      importWorkflowFile({
        file,
        environmentId,
        references,
        act,
        m,
        uploaded: uploaded.current,
        request: requestFile,
        registry: appAtomRegistry,
        createUploadUrl: attachmentEnvironment.createUploadUrl,
        remove: attachmentEnvironment.remove,
        resolveUploadUrl: (relativeUrl) => {
          const current = appAtomRegistry.get(
            environmentSession.preparedConnectionValueAtom(environmentId),
          );
          return current._tag == "Some"
            ? resolveAssetUrl(current.value.httpBaseUrl, relativeUrl)
            : null;
        },
      }),
    );
    setImporting(false);
    if (AsyncResult.isSuccess(result)) {
      if (result.value) saved(result.value);
    } else reportOpenBotFailure(m(filesCopy.cannotImport), result, m);
  };
  const assets = Object.entries(file.assets);
  return (
    <>
      <Caption tone="title">{file.title}</Caption>
      <Caption>{m(filesCopy.paused)}</Caption>
      <Flow graph={file.graph} flow={false} />
      {Object.entries(file.references).map(([key, ref]) => {
        const options = candidates[ref.kind];
        const selected = options.find((item) => item.id == references.get(key));
        const name = workflowReferenceLabel(ref);
        return (
          <Path key={key} flow>
            <Caption>{m(ref.kind == "agent" ? msg("Bot") : msg("Channel")) + " · " + name}</Caption>
            <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
              <Caption tone="body">
                {selected ? workflowReferenceLabel(selected) : m(filesCopy.later)}
              </Caption>
              {importing
                ? null
                : menu(name, [
                    { title: m(filesCopy.later), run: () => choose(new Map(choices).set(key, "")) },
                    ...options.map((item) => ({
                      title: workflowReferenceLabel(item),
                      run: () => choose(new Map(choices).set(key, item.id)),
                    })),
                  ])}
            </View>
          </Path>
        );
      })}
      {file.links.length ? <Caption tone="title">{m(filesCopy.links)}</Caption> : null}
      {file.links.map(({ node, app }) => {
        const step = file.graph.nodes.find((item) => item.id == node);
        return (
          <Caption key={node}>{(step ? workflowStepName(step, m) : node) + " · " + app}</Caption>
        );
      })}
      {assets.length ? (
        <Caption tone="title">{m(filesCopy.files) + " · " + assets.length}</Caption>
      ) : null}
      {assets.map(([key, asset]) => (
        <Caption key={key}>{asset.name}</Caption>
      ))}
      <View layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 8 }}>
        <Button
          compact
          tone="primary"
          disabled={importing}
          label={m(importing ? filesCopy.importing : filesCopy.open)}
          onPress={() => void confirm()}
        />
        <Button compact disabled={importing} label={m(msg("Cancel"))} onPress={close} />
      </View>
    </>
  );
}

function ExportWorkflow({
  environmentId,
  act,
  workflowId,
  busy,
}: Session & { workflowId: string }) {
  const m = useMessages();
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const [working, setWorking] = useState(false);
  const share = async () => {
    setWorking(true);
    const result = await settlePromise(async () => {
      const source = await act({ _tag: "file", input: { _tag: "export", workflowId } });
      if (source?._tag != "file" || source.result._tag != "export") return;
      const file = await exportWorkflowFile(
        source.result,
        async (attachmentId) => {
          const url = await refreshAssetUrl(environmentId, { _tag: "attachment", attachmentId });
          if (!url) return null;
          const response = await requestFile(url);
          return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
        },
        m,
      );
      await shareWorkflow(file.name, file.bytes, m);
    });
    setWorking(false);
    reportOpenBotFailure(m(filesCopy.cannotExport), result, m);
  };
  return canRead ? (
    <Button
      compact
      disabled={working || busy}
      label={m(filesCopy.share)}
      onPress={() => void share()}
    />
  ) : null;
}

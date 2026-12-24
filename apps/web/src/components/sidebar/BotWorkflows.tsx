import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  type WorkflowCommand,
  type WorkflowDraft,
  type WorkflowSummary,
} from "@t3tools/shared/openbotWorkflowDraft";
import { workflowStatus } from "@t3tools/shared/openbotWorkflows";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages } from "gt-react";
import {
  ArrowLeftIcon,
  FolderPlusIcon,
  GitForkIcon,
  MoreHorizontalIcon,
  PlusIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";
import { requestConfirmDialog } from "../../confirmDialog";
import { randomUUID } from "../../lib/utils";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { formatEnvironmentQueryError } from "../../state/query";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { WorkflowEditor } from "./WorkflowEditor";
import { WorkflowFileMenu } from "./WorkflowFiles";
import { WorkflowSelect } from "./WorkflowInspector";

export type LocalWorkflow = { draft: WorkflowDraft; dirty: boolean };
type Selection = { environmentId: EnvironmentId; workflowId: string; title?: string };
export default function BotWorkflows({
  environments,
  close,
}: {
  environments: readonly OpenBotEnvironment[];
  close: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState<Selection | null>(null);
  const [openTabs, setOpenTabs] = useState<readonly Selection[]>([]);
  const [choice, setChoice] = useState<string | null>(null);
  const [local, setLocal] = useState<LocalWorkflow | null>(null);
  const [busy, setBusy] = useState(false);
  const environment = open
    ? environments.find((e) => e.environmentId == open.environmentId)
    : choice == null
      ? environments[0]
      : environments.find((e) => e.environmentId == choice);

  const confirmDiscardIfDirty = async (): Promise<boolean> => {
    if (!local?.dirty) return true;
    return Boolean(
      await requestConfirmDialog(gt`Discard unsaved workflow changes?`, {
        variant: "destructive",
      }),
    );
  };

  const openWorkflowTab = (environmentId: EnvironmentId, workflowId: string, title?: string) => {
    setLocal(null);
    const next: Selection = { environmentId, workflowId, ...(title ? { title } : {}) };
    setOpen(next);
    setOpenTabs((current) => {
      const existing = current.find(
        (tab) => tab.environmentId === environmentId && tab.workflowId === workflowId,
      );
      if (existing) {
        return title && existing.title !== title
          ? current.map((tab) =>
              tab.environmentId === environmentId && tab.workflowId === workflowId ? next : tab,
            )
          : current;
      }
      return [...current, next];
    });
  };

  const switchWorkflowTab = async (tab: Selection) => {
    if (
      busy ||
      (open?.environmentId === tab.environmentId && open?.workflowId === tab.workflowId)
    ) {
      return;
    }
    if (!(await confirmDiscardIfDirty())) return;
    setLocal(null);
    setOpen(tab);
  };

  const closeWorkflowTab = async (tab: Selection) => {
    if (busy) return;
    const isCurrent =
      open?.environmentId === tab.environmentId && open?.workflowId === tab.workflowId;
    if (isCurrent && !(await confirmDiscardIfDirty())) return;
    const remaining = openTabs.filter(
      (entry) =>
        !(entry.environmentId === tab.environmentId && entry.workflowId === tab.workflowId),
    );
    setOpenTabs(remaining);
    if (isCurrent) {
      setLocal(null);
      setOpen(remaining.at(-1) ?? null);
    }
  };

  const leave = async (exit: boolean) => {
    if (busy || !(await confirmDiscardIfDirty())) return;
    setLocal(null);
    setOpen(null);
    if (exit) close();
  };
  return (
    <Dialog
      open
      onOpenChange={(value) => {
        if (!value) void leave(true);
      }}
    >
      <DialogPopup className={open ? "sm:max-w-7xl" : "sm:max-w-6xl"}>
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              {open ? (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={gt`Back to workflows`}
                  disabled={busy}
                  onClick={() => void leave(false)}
                >
                  <ArrowLeftIcon />
                </Button>
              ) : null}
              <T>Workflows</T>
              {environments.length > 1 && !open ? (
                <WorkflowSelect
                  label={gt`Environment`}
                  options={environments.map((e) => ({ value: e.environmentId, label: e.label }))}
                  value={environment?.environmentId ?? ""}
                  change={setChoice}
                />
              ) : null}
            </span>
          </DialogTitle>
          {openTabs.length > 0 ? (
            <div
              role="tablist"
              aria-label={gt`Open workflows`}
              className="mt-2 flex flex-wrap items-center gap-1 border-t border-border/60 pt-2"
            >
              <Button
                type="button"
                size="xs"
                variant={open === null ? "secondary" : "ghost"}
                disabled={busy}
                onClick={() => void leave(false)}
              >
                <T>All workflows</T>
              </Button>
              {openTabs.map((tab) => {
                const isActive =
                  open?.environmentId === tab.environmentId && open?.workflowId === tab.workflowId;
                const displayTitle = tab.title || tab.workflowId;
                return (
                  <div
                    key={`${tab.environmentId}:${tab.workflowId}`}
                    className={`inline-flex max-w-52 items-center gap-1 rounded-md border px-2 py-0.5 text-xs ${
                      isActive
                        ? "border-primary bg-secondary text-foreground"
                        : "border-border bg-muted/40 text-muted-foreground"
                    }`}
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      disabled={busy}
                      className="inline-flex min-w-0 items-center gap-1 truncate"
                      onClick={() => void switchWorkflowTab(tab)}
                    >
                      <GitForkIcon className="size-3 shrink-0" aria-hidden />
                      <span className="truncate">{displayTitle}</span>
                      {isActive && local?.dirty ? (
                        <span className="text-primary" aria-hidden>
                          •
                        </span>
                      ) : null}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      aria-label={gt`Close workflow tab ${{ title: displayTitle }}`}
                      onClick={() => void closeWorkflowTab(tab)}
                      className="rounded p-0.5 hover:bg-accent"
                    >
                      <XIcon className="size-3" aria-hidden />
                    </button>
                  </div>
                );
              })}
            </div>
          ) : null}
        </DialogHeader>
        <DialogPanel>
          {environment ? (
            <Host
              key={environment.environmentId}
              environment={environment}
              workflowId={open?.workflowId ?? null}
              select={(workflowId, title) =>
                openWorkflowTab(environment.environmentId, workflowId, title)
              }
              local={local}
              update={setLocal}
              busy={busy}
              setBusy={setBusy}
            />
          ) : (
            <p role="alert">
              <T>Environment disconnected.</T>
            </p>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

type HostProps = {
  environment: OpenBotEnvironment;
  workflowId: string | null;
  select: (id: string, title?: string) => void;
  local: LocalWorkflow | null;
  update: (value: LocalWorkflow | null) => void;
  busy: boolean;
  setBusy: (pending: boolean) => void;
};
function Host(props: HostProps) {
  const {
    environment: { environmentId },
    workflowId,
    busy,
    setBusy,
  } = props;
  const allowed = useAtomValue(
    serverEnvironment.openbotWorkflowAction.permissionAtom(environmentId),
  );
  const command = useAtomCommand(serverEnvironment.openbotWorkflowAction);
  if (!allowed)
    return (
      <p role="alert">
        <T>You need permission to manage workflows on this environment.</T>
      </p>
    );
  const act: WorkflowCommand = async (input) => {
    const isNonBlocking =
      input._tag === "builderOpen" ||
      input._tag === "builderSend" ||
      input._tag === "builderRuntime" ||
      input._tag === "builderReset" ||
      input._tag === "setSpot";
    if (isNonBlocking) {
      const result = await command({ environmentId, input });
      return result._tag == "Success" ? result.value : null;
    }
    if (busy) return null;
    setBusy(true);
    const result = await command({ environmentId, input });
    setBusy(false);
    return result._tag == "Success" ? result.value : null;
  };
  return (
    <fieldset className="min-w-0" disabled={busy} aria-busy={busy}>
      {workflowId ? (
        <EditorData
          key={workflowId}
          {...props}
          workflowId={workflowId}
          act={act}
          canEdit={allowed}
        />
      ) : (
        <Catalog environmentId={environmentId} act={act} select={props.select} />
      )}
    </fieldset>
  );
}
function EditorData({
  environment,
  workflowId,
  act,
  canEdit,
  local,
  update,
  select,
  busy,
}: HostProps & { workflowId: string; act: WorkflowCommand; canEdit: boolean }) {
  const m = useMessages();
  const params = { environmentId: environment.environmentId, input: { workflowId } };
  const detail = useAtomValue(serverEnvironment.openbotWorkflowDetail(params));
  const runs = useAtomValue(serverEnvironment.openbotWorkflowRuns(params));
  if (AsyncResult.isFailure(detail))
    return <p role="alert">{formatEnvironmentQueryError(detail.cause, m)}</p>;
  if (AsyncResult.isFailure(runs))
    return <p role="alert">{formatEnvironmentQueryError(runs.cause, m)}</p>;
  if (!AsyncResult.isSuccess(detail) || !AsyncResult.isSuccess(runs)) return <T>Loading…</T>;
  if (detail.value.needsNewerApp)
    return (
      <p role="alert">
        <T>Update the host to edit this workflow.</T>
      </p>
    );
  return (
    <WorkflowEditor
      environment={environment}
      detail={detail.value}
      page={runs.value}
      local={local}
      update={update}
      onCreated={select}
      act={act}
      busy={busy}
      canEdit={canEdit}
    />
  );
}

type Naming = { kind: "new" | "folder" } | { kind: "rename" | "copy" | "renameFolder"; id: string };
function Catalog({
  environmentId,
  act,
  select,
}: {
  environmentId: EnvironmentId;
  act: WorkflowCommand;
  select: (id: string, title?: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const snapshot = useAtomValue(serverEnvironment.openbotWorkflows({ environmentId, input: {} }));
  const [naming, setNaming] = useState<Naming | null>(null);
  const [title, setTitle] = useState("");
  const [query, search] = useState("");
  if (AsyncResult.isFailure(snapshot)) return <WorkspaceQueryFailure cause={snapshot.cause} />;
  if (!AsyncResult.isSuccess(snapshot)) return <T>Loading…</T>;
  const { items, folders, notice } = snapshot.value;
  function name(action: Naming, value = "") {
    setTitle(value);
    setNaming(action);
  }
  async function submit(action: Naming) {
    const value = title.trim();
    if (!value) return;
    const result =
      action.kind == "folder"
        ? await act({ _tag: "folder", action: { _tag: "create", id: randomUUID(), name: value } })
        : action.kind == "renameFolder"
          ? await act({
              _tag: "folder",
              action: { _tag: "rename", folderId: action.id, name: value },
            })
          : action.kind == "rename" || action.kind == "copy"
            ? await act({ _tag: action.kind, workflowId: action.id, title: value })
            : await act({ _tag: "create", title: value });
    if (!result) return;
    setNaming(null);
    if (result._tag == "created") select(result.workflowId);
  }
  async function remove(id: string, folder: boolean) {
    if (
      !(await requestConfirmDialog(
        folder
          ? gt`Remove this folder and keep its workflows?`
          : gt`Delete this workflow and its runs?`,
        { variant: "destructive" },
      ))
    )
      return;
    await act(
      folder
        ? { _tag: "folder", action: { _tag: "delete", folderId: id } }
        : { _tag: "delete", workflowId: id },
    );
  }
  function row(item: WorkflowSummary) {
    const workflowId = item.id;
    return (
      <div
        key={item.id}
        className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-1 hover:bg-accent/50"
      >
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-3 py-1.5 text-left"
          onClick={() => select(item.id, item.title)}
        >
          <GitForkIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{item.title}</span>
            <span className="block truncate text-xs text-muted-foreground">
              {item.steps} <T>steps</T> · {new Date(item.updatedAt).toLocaleString()}
            </span>
          </span>
          {item.paused ? (
            <span className="text-xs text-muted-foreground">
              <T>Paused</T>
            </span>
          ) : null}
          {item.lastRun ? (
            <span className="text-xs">{workflowStatus(item.lastRun.status, m)}</span>
          ) : null}
        </button>
        <Menu>
          <MenuTrigger
            render={<Button size="icon-sm" variant="ghost" aria-label={gt`Workflow actions`} />}
          >
            <MoreHorizontalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={() => name({ kind: "rename", id: item.id }, item.title)}>
              <T>Rename</T>
            </MenuItem>
            <MenuItem
              onClick={() => name({ kind: "copy", id: item.id }, item.title + " " + gt`Copy`)}
            >
              <T>Duplicate</T>
            </MenuItem>
            <MenuItem onClick={() => void act({ _tag: "pause", workflowId, paused: !item.paused })}>
              {item.paused ? gt`Resume` : gt`Pause`}
            </MenuItem>
            {folders.folders
              .filter((f) => f.id != folders.placement[item.id])
              .map((f) => (
                <MenuItem
                  key={f.id}
                  onClick={() =>
                    void act({
                      _tag: "folder",
                      action: { _tag: "place", workflowIds: [item.id], folderId: f.id },
                    })
                  }
                >
                  <T>Move to</T> {f.name}
                </MenuItem>
              ))}
            {folders.placement[item.id] ? (
              <MenuItem
                onClick={() =>
                  void act({
                    _tag: "folder",
                    action: { _tag: "place", workflowIds: [item.id], folderId: null },
                  })
                }
              >
                <T>Remove from folder</T>
              </MenuItem>
            ) : null}
            <MenuItem onClick={() => void remove(item.id, false)}>
              <T>Delete</T>
            </MenuItem>
          </MenuPopup>
        </Menu>
      </div>
    );
  }
  const groups = new Map<string | undefined, WorkflowSummary[]>();
  const needle = query.trim().toLocaleLowerCase();
  for (const item of items) {
    if (!item.title.toLocaleLowerCase().includes(needle)) continue;
    const folder = folders.placement[item.id];
    const group = groups.get(folder);
    if (group) group.push(item);
    else groups.set(folder, [item]);
  }
  const folderName = naming?.kind == "folder" || naming?.kind == "renameFolder";
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-40 flex-1">
          <Input
            size="sm"
            aria-label={gt`Search workflows`}
            placeholder={gt`Search workflows`}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        </div>
        <WorkflowFileMenu environmentId={environmentId} workflowId={null} onCreated={select} />
        <Button variant="outline" size="sm" onClick={() => name({ kind: "folder" })}>
          <FolderPlusIcon />
          <T>New folder</T>
        </Button>
        <Button size="sm" onClick={() => name({ kind: "new" })}>
          <PlusIcon />
          <T>New workflow</T>
        </Button>
      </div>
      {naming ? (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            void submit(naming);
          }}
        >
          <div className="min-w-40 flex-1">
            <Input
              autoFocus
              size="sm"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={folderName ? gt`Folder name` : gt`Workflow name`}
              aria-label={folderName ? gt`Folder name` : gt`Workflow name`}
            />
          </div>
          <Button size="sm" type="submit" disabled={!title.trim()}>
            <T>Save</T>
          </Button>
          <Button size="sm" variant="ghost" type="button" onClick={() => setNaming(null)}>
            <T>Cancel</T>
          </Button>
        </form>
      ) : null}
      {notice ? (
        <button
          type="button"
          onClick={() => select(notice.workflowId)}
          className="truncate rounded-lg border bg-muted/50 px-3 py-2 text-left text-sm"
        >
          {notice.workflowTitle} · {notice.kind == "approval" ? gt`Needs approval` : gt`Output`} ·{" "}
          {notice.text}
        </button>
      ) : null}
      {folders.folders.map((f) => (
        <details key={f.id} open className="min-w-0">
          <summary className="cursor-pointer rounded-md bg-muted/50 px-2 py-1.5 text-xs font-medium">
            {f.name} · {groups.get(f.id)?.length ?? 0}
            <span className="float-right flex gap-3">
              <button
                type="button"
                onClick={() => name({ kind: "renameFolder", id: f.id }, f.name)}
              >
                <T>Rename</T>
              </button>
              <button type="button" onClick={() => void remove(f.id, true)}>
                <T>Delete</T>
              </button>
            </span>
          </summary>
          {groups.get(f.id)?.map(row)}
        </details>
      ))}
      <div className="min-w-0">{groups.get(undefined)?.map(row)}</div>
      {!groups.size ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          {needle ? gt`No matching workflows.` : gt`Create or import a workflow to get started.`}
        </p>
      ) : null}
    </div>
  );
}

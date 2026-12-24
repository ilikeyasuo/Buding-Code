import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  decodeWorkflowFile,
  fillWorkflowFileExport,
  matchWorkflowFileReferences,
  WORKFLOW_FILE_MAX_BYTES,
  workflowFileAssetBytes,
  workflowFromFile,
  workflowStepName,
  type WorkflowFile,
  type WorkflowFileCandidate,
  type WorkflowFileExportProblem,
  type WorkflowFileImportProblem,
} from "@t3tools/shared/openbotWorkflows";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, type M } from "gt-react";
import { DownloadIcon, FileJsonIcon, UploadIcon } from "lucide-react";
import { useRef, useState } from "react";

import { resolveAssetUrl } from "../../assets/assetUrls";
import { assetEnvironment } from "../../state/assets";
import { serverEnvironment } from "../../state/server";
import { readPreparedConnection } from "../../state/session";
import { useAtomQueryRunner } from "../../state/use-atom-query-runner";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogAction,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import { useWorkflowFiles } from "./WorkflowAssets";

export { WorkflowAssetPicker } from "./WorkflowAssets";

type Props = {
  environmentId: EnvironmentId;
  workflowId: string | null;
  onCreated: (workflowId: string) => void;
};
type Candidates = Record<"agent" | "channel", readonly WorkflowFileCandidate[]>;
const label = (candidate: Pick<WorkflowFileCandidate, "name" | "title">) =>
  candidate.title ? candidate.name + " · " + candidate.title : candidate.name;

function listed(items: readonly string[], m: M) {
  const first = items.slice(0, 6);
  const count = items.length - first.length;
  if (count > 0) first.push(m(msg`and ${{ count }} more`));
  return first.join(", ");
}

function importProblem(problem: WorkflowFileImportProblem, m: M) {
  switch (problem.kind) {
    case "not-file":
      return m(msg("Choose an OpenBot workflow file."));
    case "invalid":
      return m(msg("This workflow file is invalid or too large."));
    case "newer": {
      const version = problem.minAppVersion;
      const message = version
        ? m(msg`This workflow requires version ${{ version }} or later.`)
        : m(msg("Update the app to open this workflow."));
      return problem.steps.length
        ? message + " " + m(msg`Unsupported steps include ${{ names: listed(problem.steps, m) }}.`)
        : message;
    }
  }
}

const fields = new Map([
  ["stepName", msg("Step name")],
  ["prompt", msg("Prompt")],
  ["system", msg("System prompt")],
  ["task", msg("Task")],
  ["rule", msg("Rule")],
  ["question", msg("Question")],
  ["title", msg("Title")],
  ["message", msg("Message")],
  ["path", msg("Path")],
  ["text", msg("Text")],
]);
function exportProblem(problem: WorkflowFileExportProblem, m: M) {
  switch (problem.kind) {
    case "secret": {
      const names = problem.fields.map(({ node, step, field }) => {
        const key = fields.get(field);
        const name = key ? m(key) : field;
        return node ? step + " · " + name : name;
      });
      return m(msg`Remove possible secrets from ${{ names: listed(names, m) }} before exporting.`);
    }
    case "asset-missing":
      return m(msg`The file for ${{ step: problem.step }} is unavailable.`);
    case "asset-too-large":
      return m(msg`The file for ${{ step: problem.step }} is too large to export.`);
    case "too-large":
      return m(msg("This workflow is too large to export."));
  }
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.click();
  // The browser opens the download stream after the click handler returns.
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}

async function fileOperation(
  setBusy: (busy: boolean) => void,
  error: string,
  run: () => Promise<void>,
) {
  setBusy(true);
  try {
    await run();
  } catch {
    toastManager.add({ type: "error", title: error });
  } finally {
    setBusy(false);
  }
}

export function WorkflowFileMenu({ environmentId, workflowId, onCreated }: Props) {
  const m = useMessages();
  const gt = useGT();
  const { allowed, run } = useWorkflowFiles(environmentId);
  const createAssetUrl = useAtomQueryRunner(assetEnvironment.createUrl, {
    refresh: true,
    reportFailure: false,
  });
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<WorkflowFile | null>(null);
  if (!allowed) return null;
  const choose = async (picked: File) => {
    await fileOperation(setBusy, gt`Could not read the workflow file.`, async () => {
      const result =
        picked.size <= WORKFLOW_FILE_MAX_BYTES
          ? decodeWorkflowFile(await picked.text())
          : ({ ok: false, problem: { kind: "invalid" } } as const);
      if (result.ok) setFile(result.file);
      else toastManager.add({ type: "error", title: importProblem(result.problem, m) });
    });
  };
  const exportFile = async () => {
    if (!workflowId || busy) return;
    await fileOperation(setBusy, gt`Could not export this workflow.`, async () => {
      const source = await run({ _tag: "export", workflowId });
      if (source?._tag != "export") return;
      const result = await fillWorkflowFileExport(source, async (attachmentId) => {
        const asset = await createAssetUrl({
          environmentId,
          input: { resource: { _tag: "attachment", attachmentId } },
        });
        const connection = readPreparedConnection(environmentId);
        if (asset._tag != "Success" || !connection) return null;
        const url = resolveAssetUrl(connection.httpBaseUrl, asset.value.relativeUrl);
        if (!url) return null;
        const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
        return response.ok ? new Uint8Array(await response.arrayBuffer()) : null;
      });
      if (result.ok) download(result.name, result.text);
      else toastManager.add({ type: "error", title: exportProblem(result.problem, m) });
    });
  };
  return (
    <>
      <input
        type="file"
        hidden
        ref={input}
        accept=".openbot-workflow.json,.json,application/json"
        onChange={(event) => {
          const picked = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (picked) void choose(picked);
        }}
      />
      <Menu>
        <MenuTrigger
          render={
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={busy}
              aria-label={gt`Workflow files`}
            />
          }
        >
          <FileJsonIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuItem onClick={() => input.current?.click()}>
            <UploadIcon aria-hidden /> <T>Import workflow</T>
          </MenuItem>
          {workflowId && (
            <MenuItem onClick={() => void exportFile()}>
              <DownloadIcon aria-hidden /> <T>Export workflow</T>
            </MenuItem>
          )}
        </MenuPopup>
      </Menu>
      {file && (
        <ImportDialog
          environmentId={environmentId}
          file={file}
          onClose={() => setFile(null)}
          onCreated={onCreated}
        />
      )}
    </>
  );
}

function ImportDialog({
  environmentId,
  file,
  onClose,
  onCreated,
}: Pick<Props, "environmentId" | "onCreated"> & { file: WorkflowFile; onClose: () => void }) {
  const gt = useGT();
  const m = useMessages();
  const { act, upload } = useWorkflowFiles(environmentId);
  const bots = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const channels = useAtomValue(
    serverEnvironment.openbotChannelsLive({ environmentId, input: {} }),
  );
  const [busy, setBusy] = useState(false);
  const [choices, setChoices] = useState(new Map<string, string>());
  const uploaded = useRef(new Map<string, { id: string; name: string }>());
  const assets = Object.entries(file.assets);
  const rows = Object.entries(file.references);
  const waiting = rows.some(([, ref]) => (ref.kind == "agent" ? bots : channels)._tag == "Initial");
  const candidates: Candidates = {
    agent: AsyncResult.isSuccess(bots) ? bots.value.bots : [],
    channel: AsyncResult.isSuccess(channels)
      ? channels.value.channels.filter((channel) => !channel.archived)
      : [],
  };
  const references = matchWorkflowFileReferences(file, candidates);
  for (const [key, value] of choices) {
    if (value) references.set(key, value);
    else references.delete(key);
  }
  const confirm = async () => {
    await fileOperation(setBusy, gt`Could not import this workflow.`, async () => {
      for (const [key, asset] of assets) {
        if (uploaded.current.has(key)) continue;
        const saved = await upload(
          new File([new Uint8Array(workflowFileAssetBytes(asset))], asset.name, {
            type: asset.type,
          }),
        );
        if (!saved) return;
        uploaded.current.set(key, { id: saved.id, name: saved.name });
      }
      const graph = workflowFromFile(file, { references, assets: uploaded.current });
      const result = await act({
        environmentId,
        input: { _tag: "create", ...graph, paused: true },
      });
      if (result._tag == "Success" && result.value._tag == "created") {
        onClose();
        onCreated(result.value.workflowId);
      }
    });
  };
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogPopup showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>{gt`Import ${{ title: file.title }}`}</DialogTitle>
          <DialogDescription>
            <T>The workflow starts paused. Review its steps before resuming it.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {waiting && (
            <p className="text-sm">
              <T>Loading…</T>
            </p>
          )}
          {(["agent", "channel"] as const).map((kind) => {
            const group = rows.filter(([, ref]) => ref.kind == kind);
            if (!group.length) return null;
            const options = [{ id: "", name: gt`Choose later` }, ...candidates[kind]];
            return (
              <section key={kind} className="grid gap-2">
                <h3 className="text-sm font-medium">{kind == "agent" ? gt`Bots` : gt`Channels`}</h3>
                {group.map(([key, ref]) => {
                  const value = references.get(key) ?? "";
                  const selected = options.find((row) => row.id == value);
                  return (
                    <div className="grid min-w-0 grid-cols-2 items-center gap-2 text-sm" key={key}>
                      <span className="wrap-anywhere">{label(ref)}</span>
                      <Select
                        disabled={busy || waiting}
                        value={value}
                        onValueChange={(id) => {
                          if (id != null) setChoices(new Map(choices).set(key, id));
                        }}
                      >
                        <SelectTrigger aria-label={label(ref)} size="sm">
                          <SelectValue>{selected ? label(selected) : gt`Choose later`}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup align="start" alignItemWithTrigger={false}>
                          {options.map((row) => (
                            <SelectItem key={row.id} value={row.id}>
                              {label(row)}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
                    </div>
                  );
                })}
              </section>
            );
          })}
          {file.links.length > 0 && (
            <section className="grid gap-2 text-sm">
              <h3 className="font-medium">
                <T>Reconnect after import</T>
              </h3>
              <ul className="list-inside list-disc">
                {file.links.map(({ node, app }) => {
                  const step = file.graph.nodes.find((item) => item.id == node);
                  return (
                    <li key={node}>
                      {step ? workflowStepName(step, m) : node} · {app}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {assets.length > 0 && (
            <p className="text-sm text-muted-foreground">
              {gt`Files to upload`} · {assets.length}
            </p>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={busy}>
            <T>Cancel</T>
          </Button>
          <DialogAction type="button" onClick={() => void confirm()} disabled={busy || waiting}>
            {busy ? gt`Importing…` : gt`Import workflow`}
          </DialogAction>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

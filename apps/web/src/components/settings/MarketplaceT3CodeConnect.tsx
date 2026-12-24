import { useAtomValue } from "@effect/atom-react";
import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_OPENBOT_MCP_SERVER_ACCESS } from "@t3tools/contracts/openbotMcpAccess";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, PlugIcon, SearchIcon } from "lucide-react";
import { useId, useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { toastManager } from "../ui/toast";
import type { MarketplaceSelectableBot } from "./MarketplaceAppAccess";

export interface T3CodeFound {
  readonly mcpUrl: string;
  readonly version: string | null;
}

export type T3CodeAddress =
  | { readonly url: string }
  | { readonly problem: "invalid" | "notSecure" };

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);
export const T3_CODE_MCP_SERVER_ID = "t3-code";

function t3CodeAddress(value: string): T3CodeAddress {
  const parsed = URL.parse(value.trim());
  if (!parsed) return { problem: "invalid" };
  if (
    (parsed.protocol !== "https:" && parsed.protocol !== "http:") ||
    parsed.username ||
    parsed.password
  ) {
    return { problem: "invalid" };
  }
  if (parsed.protocol === "http:" && !LOOPBACK_HOSTS.has(parsed.hostname)) {
    return { problem: "notSecure" };
  }
  parsed.hash = "";
  if (parsed.pathname === "/") parsed.pathname = "/mcp";
  return { url: parsed.href };
}

function displayAddress(url: string): string {
  return url.replace(/^https?:\/\//u, "");
}

function T3CodeStepHeader({ current }: { readonly current: 0 | 1 | 2 }) {
  const gt = useGT();
  const steps = [gt`Location`, gt`Connect`, gt`Bots`];
  return (
    <ol aria-label={gt`Setup steps`} className="flex items-center gap-2 text-xs">
      {steps.map((label, index) => {
        const done = index < current;
        const active = index === current;
        return (
          <li key={label} className="flex items-center gap-1.5">
            <span
              className={
                done
                  ? "inline-flex size-5 items-center justify-center rounded-full bg-primary text-primary-foreground"
                  : active
                    ? "inline-flex size-5 items-center justify-center rounded-full border border-primary text-primary font-medium"
                    : "inline-flex size-5 items-center justify-center rounded-full border border-border text-muted-foreground"
              }
            >
              {done ? <CheckIcon className="size-3" aria-hidden /> : index + 1}
            </span>
            <span
              className={active || done ? "font-medium text-foreground" : "text-muted-foreground"}
            >
              {label}
            </span>
            {index < steps.length - 1 ? (
              <span className="text-muted-foreground/50" aria-hidden>
                /
              </span>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}

function T3CodeWhereDialog({
  open,
  found,
  finding = false,
  hostName,
  busy = false,
  onContinue,
  onCancel,
}: {
  readonly open: boolean;
  readonly found: T3CodeFound | null;
  readonly finding?: boolean;
  readonly hostName?: string | undefined;
  readonly busy?: boolean;
  readonly onContinue: (mcpUrl: string) => void;
  readonly onCancel: () => void;
}) {
  const gt = useGT();
  const addressId = useId();
  const [choiceState, setChoiceState] = useState<"here" | "other">("here");
  const [address, setAddress] = useState("");
  const [problem, setProblem] = useState("");

  const choice = choiceState === "here" && !found && !finding ? "other" : choiceState;

  const submit = () => {
    if (choice === "here") {
      if (found) onContinue(found.mcpUrl);
      return;
    }
    const read = t3CodeAddress(address);
    if ("url" in read) {
      onContinue(read.url);
      return;
    }
    setProblem(
      read.problem === "notSecure"
        ? gt`Remote connections must use https:// (http:// is only allowed for localhost).`
        : gt`Enter a valid http:// or https:// MCP address.`,
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onCancel();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <span className="inline-flex items-center gap-2">
              <PlugIcon className="size-4" aria-hidden />
              <T>Connect T3 Code</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>Choose where T3 Code is running so your bots can connect over MCP.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            id="t3code-where-form"
            className="space-y-4"
            onSubmit={(event) => {
              event.preventDefault();
              submit();
            }}
          >
            <T3CodeStepHeader current={0} />
            <RadioGroup
              aria-label={gt`T3 Code location`}
              value={choice}
              onValueChange={(value) => {
                setChoiceState(value === "here" ? "here" : "other");
                setProblem("");
              }}
            >
              <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 hover:bg-accent/30">
                <Radio value="here" disabled={!found || busy} />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-sm font-medium text-foreground">
                    <span>
                      {hostName ? (
                        <T>
                          On <Var>{hostName}</Var>
                        </T>
                      ) : (
                        <T>This computer</T>
                      )}
                    </span>
                    {found ? (
                      <Badge variant="success" size="sm">
                        <T>Found</T>
                      </Badge>
                    ) : (
                      <Badge variant="secondary" size="sm">
                        {finding ? <T>Looking…</T> : <T>Not running</T>}
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {found ? (
                      found.version ? (
                        <T>
                          <Var>{displayAddress(found.mcpUrl)}</Var> · v<Var>{found.version}</Var>
                        </T>
                      ) : (
                        displayAddress(found.mcpUrl)
                      )
                    ) : hostName ? (
                      <T>
                        Enable the MCP server on <Var>{hostName}</Var> or enter a remote URL below.
                      </T>
                    ) : (
                      <T>No local MCP endpoint detected yet. You can enter a URL below.</T>
                    )}
                  </p>
                </div>
              </label>

              <label className="flex cursor-pointer items-start gap-3 rounded-lg border p-3 hover:bg-accent/30">
                <Radio value="other" disabled={busy} />
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="text-sm font-medium text-foreground">
                    <T>Another computer or custom URL</T>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    <T>Connect to a remote T3 Code MCP server over HTTPS or a localhost port.</T>
                  </p>
                </div>
              </label>
            </RadioGroup>

            {choice === "other" ? (
              <div className="grid gap-1.5">
                <Label htmlFor={addressId}>
                  <T>MCP server address</T>
                </Label>
                <Input
                  id={addressId}
                  type="url"
                  value={address}
                  disabled={busy}
                  placeholder="https://example.com/mcp"
                  aria-invalid={problem.length > 0}
                  onChange={(event) => {
                    setAddress(event.target.value);
                    setProblem("");
                  }}
                />
                {problem ? (
                  <p role="alert" className="text-xs text-destructive">
                    {problem}
                  </p>
                ) : null}
              </div>
            ) : null}
          </form>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>
            <T>Cancel</T>
          </Button>
          <Button
            type="submit"
            form="t3code-where-form"
            disabled={busy || (choice === "here" && !found)}
          >
            {busy ? <T>Connecting…</T> : <T>Continue</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function T3CodeAgentsDialog({
  open,
  environmentId,
  bots,
  busy,
  onDone,
  onClose,
}: {
  readonly open: boolean;
  readonly environmentId: EnvironmentId;
  readonly bots: readonly MarketplaceSelectableBot[];
  readonly busy: boolean;
  readonly onDone: (agentIds: readonly string[] | null) => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [search, setSearch] = useState("");
  const [off, setOff] = useState<ReadonlySet<string>>(() => new Set());

  const needle = search.trim().toLowerCase();
  const shown = needle
    ? bots.filter((bot) => `${bot.name} ${bot.title ?? ""}`.toLowerCase().includes(needle))
    : bots;
  const allShownOn = shown.length > 0 && shown.every((bot) => !off.has(bot.id));

  const setMany = (targets: readonly MarketplaceSelectableBot[], enabled: boolean) => {
    setOff((current) => {
      const next = new Set(current);
      for (const bot of targets) {
        if (enabled) next.delete(bot.id);
        else next.add(bot.id);
      }
      return next;
    });
  };

  const handleDone = () => {
    const chosen = bots.filter((bot) => !off.has(bot.id)).map((bot) => bot.id);
    onDone(chosen.length === bots.length ? null : chosen);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>Choose bots for T3 Code</T>
          </DialogTitle>
          <DialogDescription>
            <T>Select which bots are allowed to use the T3 Code MCP connection.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            <T3CodeStepHeader current={2} />
            {bots.length > 4 ? (
              <InputGroup>
                <InputGroupAddon align="inline-start">
                  <SearchIcon className="size-3.5 text-muted-foreground" aria-hidden />
                </InputGroupAddon>
                <InputGroupInput
                  type="search"
                  size="sm"
                  value={search}
                  disabled={busy}
                  aria-label={gt`Search bots`}
                  placeholder={gt`Search bots…`}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </InputGroup>
            ) : null}

            {shown.length > 1 ? (
              <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-2 text-xs">
                <span className="flex items-center gap-2 font-medium">
                  <Checkbox
                    checked={allShownOn}
                    disabled={busy}
                    onCheckedChange={(checked) => setMany(shown, checked === true)}
                  />
                  <span>
                    <T>Allow all bots</T>
                  </span>
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {bots.length - off.size}/{bots.length}
                </span>
              </label>
            ) : null}

            {shown.length === 0 ? (
              <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
                <T>No bots available yet.</T>
              </p>
            ) : (
              <ul
                aria-label={gt`Bots with access to T3 Code`}
                className="max-h-64 divide-y overflow-y-auto rounded-lg border"
              >
                {shown.map((bot) => (
                  <li key={bot.id}>
                    <label className="flex cursor-pointer items-center gap-2.5 px-3 py-2 text-sm hover:bg-accent/40">
                      <Checkbox
                        checked={!off.has(bot.id)}
                        disabled={busy}
                        onCheckedChange={(checked) => setMany([bot], checked === true)}
                      />
                      <MemberAvatar
                        id={bot.id}
                        name={bot.name}
                        environmentId={environmentId}
                        avatarUrl={bot.avatarUrl ?? null}
                        {...(bot.avatarSeed ? { avatarSeed: bot.avatarSeed } : {})}
                        avatarHue={bot.avatarHue ?? null}
                        className="size-5 shrink-0"
                      />
                      <span className="min-w-0 flex-1 truncate font-medium">{bot.name}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" disabled={busy} onClick={handleDone}>
            {busy ? <T>Saving…</T> : <T>Done</T>}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function T3CodeConnectWizard({
  environmentId,
  bots,
  open,
  onClose,
  onConnected,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly MarketplaceSelectableBot[];
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onConnected?: (() => void) | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const mcpAccessResult = useAtomValue(
    serverEnvironment.openbotMcpAccess({ environmentId, input: {} }),
  );
  const canUpdateSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  const canManageMcp = useAtomValue(
    serverEnvironment.openbotMcpAccessAction.permissionAtom(environmentId),
  );
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const runMcpAction = useAtomCommand(serverEnvironment.openbotMcpAccessAction, {
    reportFailure: false,
  });

  const [step, setStep] = useState<"where" | "agents">("where");
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const mcpAccess = AsyncResult.getOrElse(mcpAccessResult, () => null);
  const found: T3CodeFound | null = mcpAccess?.endpointUrl
    ? { mcpUrl: mcpAccess.endpointUrl, version: null }
    : null;

  const handleSaveServer = async (mcpUrl: string) => {
    if (!canUpdateSettings || busy) return;
    setBusy(true);
    const config: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: mcpUrl,
        headers: [],
      },
    };
    const result = await saveSettings({
      environmentId,
      input: { patch: { mcpServers: { [T3_CODE_MCP_SERVER_ID]: config } } },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not connect T3 Code`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
      return;
    }
    toastManager.add({
      type: "success",
      title: gt`T3 Code MCP server added`,
    });
    if (bots.length > 0 && canManageMcp) {
      setStep("agents");
    } else {
      onConnected?.();
      onClose();
    }
  };

  const handleSaveAgents = async (agentIds: readonly string[] | null) => {
    if (!canManageMcp) {
      onConnected?.();
      onClose();
      return;
    }
    setBusy(true);
    const current =
      mcpAccess?.serverAccess?.servers?.[T3_CODE_MCP_SERVER_ID] ??
      DEFAULT_OPENBOT_MCP_SERVER_ACCESS;
    const result = await runMcpAction({
      environmentId,
      input: {
        _tag: "setServerAccess",
        mcpServerId: T3_CODE_MCP_SERVER_ID,
        revision: mcpAccess?.serverAccess?.revision ?? 0,
        access: {
          agents: agentIds === null ? null : [...agentIds],
          everyone: current.everyone,
          roles: { ...current.roles },
        },
      },
    });
    setBusy(false);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not save bot access`,
        description: formatEnvironmentQueryError(result.cause, m),
      });
      return;
    }
    onConnected?.();
    onClose();
  };

  if (step === "agents") {
    return (
      <T3CodeAgentsDialog
        open
        environmentId={environmentId}
        bots={bots}
        busy={busy}
        onDone={(agentIds) => void handleSaveAgents(agentIds)}
        onClose={() => {
          setStep("where");
          onClose();
        }}
      />
    );
  }

  return (
    <T3CodeWhereDialog
      open
      found={found}
      busy={busy}
      onContinue={(mcpUrl) => void handleSaveServer(mcpUrl)}
      onCancel={onClose}
    />
  );
}

import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages, Var } from "gt-react";
import { CameraIcon, MonitorIcon } from "lucide-react";
import { useState } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";

export function BotComputerUsePanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const m = useMessages();
  const stateResult = useAtomValue(
    serverEnvironment.openbotComputerUse({ environmentId, input: {} }),
  );
  const canManage = useAtomValue(
    serverEnvironment.openbotComputerUseAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotComputerUseAction);
  const [busy, setBusy] = useState(false);
  const [apps, setApps] = useState<readonly string[]>([]);
  const [frontmost, setFrontmost] = useState<string | null>(null);
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);

  if (AsyncResult.isFailure(stateResult)) {
    return (
      <p className="text-sm text-destructive">
        {formatEnvironmentQueryError(stateResult.cause, m) ??
          gt`Could not load Computer Use status.`}
      </p>
    );
  }

  const snapshot = AsyncResult.getOrElse(stateResult, () => null);
  if (!snapshot) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading Computer Use status…</T>
      </p>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MonitorIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">
            <T>Enable Host Computer Use</T>
          </span>
          <Badge variant={snapshot.enabled ? "secondary" : "outline"}>
            <Var>{snapshot.platform}</Var>
          </Badge>
        </div>
        <Switch
          checked={snapshot.enabled}
          disabled={!canManage || !snapshot.supported}
          onCheckedChange={(enabled) => {
            void runAction({
              environmentId,
              input: {
                _tag: "setSettings",
                enabled,
                allowScreenCapture: enabled ? snapshot.allowScreenCapture : false,
                allowInputControl: enabled ? snapshot.allowInputControl : false,
              },
            });
          }}
        />
      </div>

      {snapshot.enabled ? (
        <div className="space-y-2.5 rounded-lg border border-border p-3">
          <div className="flex items-center justify-between text-xs">
            <span>
              <T>Allow screen capture (screenshots)</T>
            </span>
            <Switch
              checked={snapshot.allowScreenCapture}
              disabled={!canManage}
              onCheckedChange={(allowScreenCapture) => {
                void runAction({
                  environmentId,
                  input: {
                    _tag: "setSettings",
                    enabled: true,
                    allowScreenCapture,
                    allowInputControl: snapshot.allowInputControl,
                  },
                });
              }}
            />
          </div>
          <div className="flex items-center justify-between text-xs">
            <span>
              <T>Allow desktop input control (activate apps, type, keystrokes)</T>
            </span>
            <Switch
              checked={snapshot.allowInputControl}
              disabled={!canManage}
              onCheckedChange={(allowInputControl) => {
                void runAction({
                  environmentId,
                  input: {
                    _tag: "setSettings",
                    enabled: true,
                    allowScreenCapture: snapshot.allowScreenCapture,
                    allowInputControl,
                  },
                });
              }}
            />
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !canManage}
              onClick={async () => {
                setBusy(true);
                const res = await runAction({ environmentId, input: { _tag: "listWindows" } });
                setBusy(false);
                if (res._tag === "Success" && res.value._tag === "windows") {
                  setApps(res.value.apps);
                  setFrontmost(res.value.frontmost);
                }
              }}
            >
              <T>List open apps</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={busy || !canManage || !snapshot.allowScreenCapture}
              onClick={async () => {
                setBusy(true);
                const res = await runAction({ environmentId, input: { _tag: "captureScreen" } });
                setBusy(false);
                if (res._tag === "Success" && res.value._tag === "screenshot") {
                  setPreviewSrc(`data:${res.value.mimeType};base64,${res.value.dataBase64}`);
                  toastManager.add({ type: "success", title: gt`Screen captured` });
                }
              }}
            >
              <CameraIcon className="size-3.5" />
              <T>Test screenshot</T>
            </Button>
          </div>
          {apps.length > 0 ? (
            <p className="text-xs text-muted-foreground">
              {frontmost ? `${frontmost} · ` : ""}
              {apps.join(", ")}
            </p>
          ) : null}
          {previewSrc ? (
            <img
              src={previewSrc}
              alt={gt`Host screen capture`}
              className="max-h-48 rounded border border-border object-contain"
            />
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          <T>
            Off by default. Turn on only when you want bots to inspect host windows, capture
            screenshots, or automate macOS desktop applications.
          </T>
        </p>
      )}
    </div>
  );
}

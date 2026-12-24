import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react";
import { ShieldAlertIcon } from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

export function OpenBotSafeModeBanner({
  environmentId,
  label = null,
  compact = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const accessResult = useAtomValue(serverEnvironment.openbotAccess({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotAccessAction.permissionAtom(environmentId),
  );
  const runAccess = useAtomCommand(serverEnvironment.openbotAccessAction);
  const [exiting, setExiting] = useState(false);

  const snapshot = AsyncResult.getOrElse(accessResult, () => null);
  if (!snapshot?.safeMode.active) return null;

  const reason = snapshot.safeMode.reason?.reason ?? null;

  const handleExit = async () => {
    setExiting(true);
    const result = await runAccess({
      environmentId,
      input: { _tag: "exitSafeMode" },
    });
    setExiting(false);
    if (result._tag === "Success") {
      toastManager.add({ type: "success", title: gt`Exited Server Safe Mode` });
    }
  };

  return (
    <div
      role="alert"
      data-openbot-safe-mode-banner="true"
      className={
        compact
          ? "mx-2 mt-1.5 flex flex-col gap-1.5 rounded-lg border border-warning/50 bg-warning/12 px-2.5 py-2 text-2xs"
          : "flex flex-wrap items-center justify-between gap-2 border-b border-warning/40 bg-warning/12 px-4 py-2 text-xs"
      }
    >
      <div className="flex min-w-0 items-start gap-2">
        <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
        <div className="min-w-0 space-y-0.5">
          <div className="font-semibold text-foreground">
            {label ? (
              <T>
                Safe Mode active (<Var>{label}</Var>)
              </T>
            ) : (
              <T>Server Safe Mode active</T>
            )}
          </div>
          <p className="text-muted-foreground">
            {reason ? (
              <T>
                Automated runs and privileged bot tools are paused: <Var>{reason}</Var>
              </T>
            ) : (
              <T>Automated runs and privileged bot tools are paused until Safe Mode is exited.</T>
            )}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          type="button"
          size="xs"
          variant="outline"
          onClick={() => void navigate({ to: "/settings/platform" })}
        >
          <T>Manage</T>
        </Button>
        {canManage ? (
          <Button
            type="button"
            size="xs"
            variant="default"
            disabled={exiting}
            onClick={() => void handleExit()}
          >
            <T>Exit Safe Mode</T>
          </Button>
        ) : null}
      </div>
    </div>
  );
}

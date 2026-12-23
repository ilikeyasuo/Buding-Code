import { T, useGT } from "gt-react";
import { RotateCcwIcon, Trash2Icon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useEnvironments } from "../../state/environments";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";

const RECOVERY_STORAGE_KEY = "t3code:openbot-default-server-recovery:v1";

interface RecoveryRecord {
  readonly deletedAt: string;
  readonly label: string;
}

function readRecoveryRecord(): RecoveryRecord | null {
  try {
    const raw = window.localStorage.getItem(RECOVERY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<RecoveryRecord>;
    if (typeof parsed.deletedAt !== "string") return null;
    return {
      deletedAt: parsed.deletedAt,
      label: typeof parsed.label === "string" && parsed.label ? parsed.label : "",
    };
  } catch {
    return null;
  }
}

export function markDefaultServerDeleted(label: string): void {
  try {
    window.localStorage.setItem(
      RECOVERY_STORAGE_KEY,
      JSON.stringify({ deletedAt: new Date().toISOString(), label }),
    );
  } catch {}
}

export function DefaultServerRecovery({
  compact = false,
  onRestoreDefault,
  onDiscardDefault,
}: {
  readonly compact?: boolean | undefined;
  readonly onRestoreDefault?: (() => Promise<void> | void) | undefined;
  readonly onDiscardDefault?: (() => Promise<void> | void) | undefined;
}) {
  const gt = useGT();
  const { environments } = useEnvironments();
  const [record, setRecord] = useState<RecoveryRecord | null>(() => readRecoveryRecord());
  const [busy, setBusy] = useState(false);

  const hasConnectedLocal = environments.some(
    (entry) =>
      entry.entry.target._tag === "PrimaryConnectionTarget" &&
      entry.connection.phase === "connected",
  );

  if (record === null && hasConnectedLocal) {
    return null;
  }

  const clearRecovery = () => {
    try {
      window.localStorage.removeItem(RECOVERY_STORAGE_KEY);
    } catch {}
    setRecord(null);
  };

  const handleRestore = async () => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Restore the default local server? Its bots, channels, and workspace state will be reconnected.`,
      ),
    );
    if (!confirmed) return;
    setBusy(true);
    await Promise.resolve(onRestoreDefault?.()).catch(() => undefined);
    clearRecovery();
    setBusy(false);
    toastManager.add({ type: "success", title: gt`Default local server restored` });
  };

  const handleDiscard = async () => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Permanently discard the deleted default server backup? This cannot be undone.`,
        { variant: "destructive" },
      ),
    );
    if (!confirmed) return;
    setBusy(true);
    await Promise.resolve(onDiscardDefault?.()).catch(() => undefined);
    clearRecovery();
    setBusy(false);
    toastManager.add({ type: "info", title: gt`Deleted server backup discarded` });
  };

  if (compact) {
    return (
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={() => void handleRestore()}
      >
        <RotateCcwIcon className="size-3.5" aria-hidden />
        <T>Restore default server</T>
      </Button>
    );
  }

  return (
    <SettingsSection
      id="default-server-recovery"
      title={gt`Deleted default server`}
      description={<T>Your previous local server data can be restored or permanently discarded.</T>}
    >
      <SettingsRow
        title={gt`Restore default server`}
        description={
          record
            ? gt`Local server "${{ label: record.label }}" is retained for recovery until discarded.`
            : gt`Reconnect or recover the default local server on this computer.`
        }
        control={
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={busy}
              onClick={() => void handleRestore()}
            >
              <RotateCcwIcon className="size-3.5" aria-hidden />
              <T>Restore</T>
            </Button>
            {record ? (
              <Button
                type="button"
                size="sm"
                variant="destructive-outline"
                disabled={busy}
                onClick={() => void handleDiscard()}
              >
                <Trash2Icon className="size-3.5" aria-hidden />
                <T>Discard</T>
              </Button>
            ) : null}
          </div>
        }
      />
    </SettingsSection>
  );
}

import type * as Cause from "effect/Cause";
import { T, useMessages } from "gt-react";
import { LockIcon } from "lucide-react";

import { formatEnvironmentQueryError } from "../../state/query";

function isPermissionDeniedMessage(message: string | null | undefined): boolean {
  if (!message) return false;
  const lower = message.toLowerCase();
  return (
    lower.includes("permission") ||
    lower.includes("forbidden") ||
    lower.includes("unauthorized") ||
    lower.includes("write scope") ||
    lower.includes("access denied") ||
    lower.includes("not allowed") ||
    lower.includes("admin") ||
    lower.includes("scope")
  );
}

export function WorkspaceQueryFailure({
  cause,
  fallback,
}: {
  readonly cause: Cause.Cause<unknown>;
  readonly fallback?: string | undefined;
}) {
  const messages = useMessages();
  const formatted = formatEnvironmentQueryError(cause, messages) ?? fallback ?? null;

  if (isPermissionDeniedMessage(formatted)) {
    return (
      <div
        role="status"
        className="flex items-start gap-2.5 rounded-lg border border-border bg-muted/30 px-3.5 py-3 text-xs text-muted-foreground"
      >
        <LockIcon className="mt-0.5 size-4 shrink-0 text-foreground" aria-hidden />
        <div className="space-y-0.5">
          <p className="font-medium text-foreground">
            <T>Read-only connection</T>
          </p>
          <p>
            <T>
              This paired client does not have host admin permissions for this workspace tool. Ask
              the host owner to grant access or manage it directly from the host machine.
            </T>
          </p>
        </div>
      </div>
    );
  }

  return (
    <p role="alert" className="text-sm text-destructive">
      {formatted ?? <T>Could not load workspace data.</T>}
    </p>
  );
}

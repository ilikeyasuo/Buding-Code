import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { CheckIcon, CopyIcon, ServerIcon, ShieldAlertIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { useEnvironments } from "../../../state/environments";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";
import { OpenBotChatCard, type OpenBotCardStatus } from "./OpenBotChatCard";
import type { OpenBotServerInstallCardData } from "./parseOpenBotChatCards";

export interface ServerInstallChatCardProps {
  readonly data: OpenBotServerInstallCardData;
}

export function ServerInstallChatCard({ data }: ServerInstallChatCardProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Install command copied` }),
  });

  const { environments } = useEnvironments();
  const [expired, setExpired] = useState(
    () => typeof data.expiresAt === "number" && Date.now() >= data.expiresAt,
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Expire one-time server install token status when its wall-clock deadline passes.
  useEffect(() => {
    if (typeof data.expiresAt !== "number") return;
    const remaining = Math.max(0, data.expiresAt - Date.now());
    const timer = window.setTimeout(() => setExpired(true), remaining);
    return () => window.clearTimeout(timer);
  }, [data.expiresAt]);

  const normalizedName = data.name?.trim().toLowerCase() ?? null;
  const normalizedUrl = data.url?.trim().toLowerCase() ?? null;
  const matchedEnvironment = environments.find((env) => {
    if (normalizedName && env.label.trim().toLowerCase() === normalizedName) return true;
    if (normalizedUrl && env.displayUrl?.trim().toLowerCase() === normalizedUrl) return true;
    return false;
  });

  const liveStep = matchedEnvironment
    ? matchedEnvironment.connection.phase === "connected"
      ? "connected"
      : expired ||
          matchedEnvironment.connection.phase === "error" ||
          matchedEnvironment.connection.phase === "offline"
        ? "offline"
        : "starting"
    : null;

  const effectiveStep =
    liveStep ?? (expired && (!data.step || data.step === "waiting") ? "expired" : data.step);

  const displayName = matchedEnvironment?.label ?? data.name ?? "";

  const stepStatus: OpenBotCardStatus | undefined =
    effectiveStep === "connected"
      ? { kind: "done", text: gt`${{ name: displayName }} is connected` }
      : effectiveStep === "starting"
        ? { kind: "busy", text: gt`Starting ${{ name: displayName }}…` }
        : effectiveStep === "offline"
          ? { kind: "error", text: gt`${{ name: displayName }} is offline` }
          : effectiveStep === "expired"
            ? { kind: "error", text: gt`This install command has expired.` }
            : effectiveStep === "waiting"
              ? { kind: "note", text: gt`Waiting for server to connect…` }
              : effectiveStep
                ? { kind: "note", text: effectiveStep }
                : undefined;

  const badgeVariant =
    effectiveStep === "connected"
      ? "success"
      : effectiveStep === "starting"
        ? "info"
        : effectiveStep === "offline" || effectiveStep === "expired"
          ? "error"
          : "secondary";

  const badgeLabel =
    effectiveStep === "connected" ? (
      <T>Connected</T>
    ) : effectiveStep === "starting" ? (
      <T>Starting</T>
    ) : effectiveStep === "offline" ? (
      <T>Offline</T>
    ) : effectiveStep === "expired" ? (
      <T>Expired</T>
    ) : effectiveStep === "waiting" ? (
      <T>Waiting</T>
    ) : (
      effectiveStep
    );

  return (
    <OpenBotChatCard
      icon={<ServerIcon className="size-4" />}
      eyebrow={<T>Server install</T>}
      title={displayName}
      subtitle={
        effectiveStep || data.url ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {effectiveStep ? (
              <Badge size="sm" variant={badgeVariant}>
                {badgeLabel}
              </Badge>
            ) : null}
            {data.url ? (
              <span className="truncate font-mono text-2xs text-muted-foreground">{data.url}</span>
            ) : null}
          </div>
        ) : undefined
      }
      onOpen={() => void navigate({ to: "/settings/connections" })}
      openLabel={gt`Open server connections`}
      status={stepStatus}
    >
      {data.command ? (
        <div className="flex items-start justify-between gap-2 rounded-lg border border-border/70 bg-muted/40 px-2.5 py-2">
          <pre className="min-w-0 flex-1 overflow-x-auto font-mono text-xs leading-relaxed text-foreground">
            <code>{data.command}</code>
          </pre>
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={effectiveStep === "expired"}
            aria-label={gt`Copy install command`}
            onClick={() => copyToClipboard(data.command!, undefined)}
          >
            {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            {isCopied ? <T>Copied</T> : <T>Copy</T>}
          </Button>
        </div>
      ) : null}

      <div
        role="note"
        className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-2 text-xs text-muted-foreground"
      >
        <ShieldAlertIcon className="mt-0.5 size-3.5 shrink-0 text-warning" aria-hidden />
        <span>
          {data.safetyNotice ? (
            <Var>{data.safetyNotice}</Var>
          ) : (
            <T>
              Review this command carefully before running it on a remote host. Only run install
              commands from hosts you trust.
            </T>
          )}
        </span>
      </div>
    </OpenBotChatCard>
  );
}

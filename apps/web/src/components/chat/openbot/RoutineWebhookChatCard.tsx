import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, Var } from "gt-react";
import {
  CheckIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  RefreshCwIcon,
  WebhookIcon,
  ZapIcon,
} from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { openOpenBotWorkspaceModal } from "../../sidebar/OpenBotWorkspaceModalsHost";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { toastManager } from "../../ui/toast";
import { OpenBotChatCard, type OpenBotCardStatus } from "./OpenBotChatCard";
import type { OpenBotRoutineWebhookCardData } from "./parseOpenBotChatCards";

export interface RoutineWebhookChatCardProps {
  readonly environmentId: EnvironmentId;
  readonly data: OpenBotRoutineWebhookCardData;
  readonly botId?: string | null | undefined;
  readonly channelId?: string | null | undefined;
}

const EMPTY_WEBHOOKS_ATOM = Atom.make<null>(null).pipe(
  Atom.withLabel("openbot-webhook-card-empty"),
);

export function RoutineWebhookChatCard({
  environmentId,
  data,
  botId,
  channelId,
}: RoutineWebhookChatCardProps) {
  const gt = useGT();
  const { copyToClipboard: copyUrl, isCopied: urlCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Webhook URL copied` }),
  });
  const { copyToClipboard: copySecret, isCopied: secretCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Signing secret copied` }),
  });

  const targetBotId = data.agentId ?? botId ?? null;
  const targetChannelId = data.channelId ?? channelId ?? null;
  const webhookTarget = targetChannelId
    ? ({ channelId: targetChannelId } as const)
    : targetBotId
      ? ({ botId: targetBotId } as const)
      : null;

  const webhooksResult = useAtomValue(
    webhookTarget
      ? serverEnvironment.openbotWebhooks({ environmentId, input: { target: webhookTarget } })
      : EMPTY_WEBHOOKS_ATOM,
  );
  const canManage = useAtomValue(
    serverEnvironment.changeOpenBotWebhook.permissionAtom(environmentId),
  );
  const changeWebhook = useAtomCommand(serverEnvironment.changeOpenBotWebhook, {
    label: "manage routine webhook",
    reportFailure: false,
  });

  const [revealedSecret, setRevealedSecret] = useState<string | null>(data.secret ?? null);
  const [showSecret, setShowSecret] = useState(false);
  const [busyAction, setBusyAction] = useState<"rotate" | "test" | null>(null);
  const [statusMessage, setStatusMessage] = useState<OpenBotCardStatus | undefined>(undefined);

  const liveWebhook =
    webhooksResult && AsyncResult.isSuccess(webhooksResult)
      ? webhooksResult.value.routines.find((entry) => entry.id === data.routineId)
      : undefined;

  const webhookUrl = liveWebhook?.url ?? data.url;
  const routineName = liveWebhook?.name ?? data.routineName;
  const eventType = liveWebhook?.trigger.eventType ?? data.eventType ?? null;
  const connected =
    webhooksResult && AsyncResult.isSuccess(webhooksResult)
      ? webhooksResult.value.enabled
      : data.connected;

  const handleRotateSecret = async () => {
    if (!webhookTarget || !canManage || busyAction !== null) return;
    setBusyAction("rotate");
    setStatusMessage({ kind: "busy", text: gt`Rotating signing secret…` });
    const result = await changeWebhook({
      environmentId,
      input: {
        target: webhookTarget,
        change: { _tag: "rotate", routineId: data.routineId },
      },
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      if (result.value._tag === "saved" && result.value.secret) {
        setRevealedSecret(result.value.secret);
        setShowSecret(true);
      }
      setStatusMessage({ kind: "done", text: gt`Signing secret rotated` });
      return;
    }
    setStatusMessage({ kind: "error", text: gt`Could not rotate signing secret.` });
  };

  const handleTestWebhook = async () => {
    if (!webhookTarget || !canManage || busyAction !== null) return;
    setBusyAction("test");
    setStatusMessage({ kind: "busy", text: gt`Sending test webhook…` });
    const result = await changeWebhook({
      environmentId,
      input: {
        target: webhookTarget,
        change: { _tag: "sendTest", routineId: data.routineId },
      },
    });
    setBusyAction(null);
    if (result._tag === "Success") {
      setStatusMessage({ kind: "done", text: gt`Test webhook delivered` });
      toastManager.add({
        type: "success",
        title: gt`Delivered test webhook for "${{ name: routineName }}"`,
      });
      return;
    }
    setStatusMessage({ kind: "error", text: gt`Could not send test webhook.` });
  };

  const footerStatus: OpenBotCardStatus | undefined =
    statusMessage ??
    (!revealedSecret
      ? {
          kind: "note",
          text: gt`Signing secrets are shown once. Rotate to generate a new secret.`,
        }
      : undefined);

  return (
    <OpenBotChatCard
      icon={<WebhookIcon className="size-4" />}
      eyebrow={
        data.action === "updated" ? (
          <T>Webhook routine updated</T>
        ) : data.action === "created" ? (
          <T>Webhook routine created</T>
        ) : (
          (data.action ?? "")
        )
      }
      title={routineName}
      subtitle={
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {connected === true ? (
            <Badge size="sm" variant="success">
              <T>Connected</T>
            </Badge>
          ) : connected === false ? (
            <Badge size="sm" variant="warning">
              <T>Offline</T>
            </Badge>
          ) : null}
          {eventType ? (
            <Badge size="sm" variant="outline">
              <T>
                Event: <Var>{eventType}</Var>
              </T>
            </Badge>
          ) : null}
          {(data.filters ?? []).map((filter) => (
            <Badge key={filter} size="sm" variant="secondary">
              {filter}
            </Badge>
          ))}
        </div>
      }
      onOpen={() => openOpenBotWorkspaceModal("schedule")}
      openLabel={gt`Open webhook routine ${{ name: routineName }}`}
      status={footerStatus}
    >
      <div className="space-y-2">
        {webhookUrl ? (
          <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/40 px-2.5 py-1.5">
            <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
              {webhookUrl}
            </code>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-label={gt`Copy webhook URL`}
              onClick={() => copyUrl(webhookUrl, undefined)}
            >
              {urlCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
              {urlCopied ? <T>Copied</T> : <T>Copy URL</T>}
            </Button>
          </div>
        ) : (
          <p className="text-xs text-muted-foreground">
            <T>Webhook endpoint URL is not yet provisioned.</T>
          </p>
        )}

        {revealedSecret ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-2.5 py-1.5">
            <div className="min-w-0 flex-1">
              <div className="text-2xs font-medium text-muted-foreground">
                <T>Signing secret</T>
              </div>
              <code className="block truncate font-mono text-xs text-foreground">
                {showSecret ? revealedSecret : "••••••••••••••••••••••••"}
              </code>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={showSecret ? gt`Hide signing secret` : gt`Reveal signing secret`}
                onClick={() => setShowSecret((value) => !value)}
              >
                {showSecret ? <EyeOffIcon aria-hidden /> : <EyeIcon aria-hidden />}
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => copySecret(revealedSecret, undefined)}
              >
                {secretCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
                {secretCopied ? <T>Copied</T> : <T>Copy secret</T>}
              </Button>
            </div>
          </div>
        ) : null}

        {webhookTarget ? (
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={!canManage || busyAction !== null}
              onClick={() => void handleRotateSecret()}
            >
              {busyAction === "rotate" ? (
                <Spinner className="size-3" />
              ) : (
                <RefreshCwIcon aria-hidden />
              )}
              <T>Rotate secret</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={!canManage || busyAction !== null}
              onClick={() => void handleTestWebhook()}
            >
              {busyAction === "test" ? <Spinner className="size-3" /> : <ZapIcon aria-hidden />}
              <T>Send test</T>
            </Button>
          </div>
        ) : null}
      </div>
    </OpenBotChatCard>
  );
}

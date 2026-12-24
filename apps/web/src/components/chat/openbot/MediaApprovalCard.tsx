import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { T, useGT, Var } from "gt-react";
import {
  CheckIcon,
  FileIcon,
  FilmIcon,
  ImageIcon,
  Volume2Icon,
  VolumeXIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Spinner } from "../../ui/spinner";
import { toastManager } from "../../ui/toast";
import { OpenBotChatCard, type OpenBotCardStatus } from "./OpenBotChatCard";
import type { OpenBotMediaApprovalCardData } from "./parseOpenBotChatCards";

export interface MediaApprovalCardProps {
  readonly environmentId: EnvironmentId;
  readonly data: OpenBotMediaApprovalCardData;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean) | undefined;
}

function formatByteSize(bytes: number | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function MediaApprovalCard({ environmentId, data, onReply }: MediaApprovalCardProps) {
  const gt = useGT();
  const canRespondAskUi = useAtomValue(
    serverEnvironment.openbotAskUiAction.permissionAtom(environmentId),
  );
  const runAskUi = useAtomCommand(serverEnvironment.openbotAskUiAction, {
    label: "respond to media approval",
    reportFailure: false,
  });

  const models = data.models ?? [];
  const [selectedModelId, setSelectedModelId] = useState(data.model ?? models[0]?.id ?? "");
  const activeModel = models.find((entry) => entry.id === selectedModelId) ?? models[0];

  const aspectOptions = activeModel?.aspects ?? (data.aspect ? [data.aspect] : []);
  const resolutionOptions = activeModel?.resolutions ?? (data.resolution ? [data.resolution] : []);
  const durationOptions =
    activeModel?.durations ?? (typeof data.duration === "number" ? [data.duration] : []);

  const [aspect, setAspect] = useState(data.aspect ?? aspectOptions[0] ?? "");
  const [resolution, setResolution] = useState(data.resolution ?? resolutionOptions[0] ?? "");
  const [duration, setDuration] = useState<string>(
    typeof data.duration === "number"
      ? String(data.duration)
      : durationOptions[0] !== undefined
        ? String(durationOptions[0])
        : "",
  );
  const [audio, setAudio] = useState(data.audio ?? activeModel?.audio ?? false);
  const [decision, setDecision] = useState<"pending" | "submitting" | "approved" | "denied">(
    "pending",
  );
  const [errorText, setErrorText] = useState<string | null>(null);

  const effectiveCredits = activeModel?.credits ?? data.costCredits ?? null;
  const formattedSize = formatByteSize(data.sizeBytes);

  const title =
    data.mediaKind === "image"
      ? gt`Image generation approval`
      : data.mediaKind === "video"
        ? gt`Video generation approval`
        : data.mediaKind === "file"
          ? gt`Media & file confirmation`
          : (data.mediaKind ?? "");

  const icon =
    data.mediaKind === "image" ? (
      <ImageIcon className="size-4" />
    ) : data.mediaKind === "video" ? (
      <FilmIcon className="size-4" />
    ) : (
      <FileIcon className="size-4" />
    );

  const handleDecision = async (approved: boolean) => {
    if (decision !== "pending") return;
    setErrorText(null);
    setDecision("submitting");

    const choiceValues: Record<string, string> = {};
    if (selectedModelId) choiceValues.model = selectedModelId;
    if (aspect) choiceValues.aspect = aspect;
    if (resolution) choiceValues.resolution = resolution;
    if (duration) choiceValues.duration = duration;
    if (data.mediaKind === "video") choiceValues.audio = audio ? "true" : "false";

    if (data.requestId && canRespondAskUi) {
      const result = await runAskUi({
        environmentId,
        input: {
          _tag: "respond",
          requestId: data.requestId,
          actionId: approved ? "allow" : "deny",
          ...(Object.keys(choiceValues).length > 0 ? { values: choiceValues } : {}),
        },
      });
      if (result._tag === "Success") {
        setDecision(approved ? "approved" : "denied");
        toastManager.add({
          type: approved ? "success" : "info",
          title: approved ? gt`Media request approved` : gt`Media request denied`,
        });
        return;
      }
      setDecision("pending");
      setErrorText(gt`Could not submit media approval decision.`);
      return;
    }

    if (onReply) {
      const targetLabel = data.fileName ?? data.prompt ?? data.mediaKind ?? "";
      const kindPrefix = data.mediaKind ? `${data.mediaKind} ` : "";
      const summary = approved
        ? `Approved ${kindPrefix}request (${targetLabel})${selectedModelId ? ` using ${selectedModelId}` : ""}.`
        : `Denied ${kindPrefix}request (${targetLabel}).`;
      const ok = await Promise.resolve(onReply(summary)).catch(() => false);
      if (ok) {
        setDecision(approved ? "approved" : "denied");
        return;
      }
      setDecision("pending");
      setErrorText(gt`Could not send approval response.`);
      return;
    }

    setDecision(approved ? "approved" : "denied");
  };

  const disabled = decision !== "pending";

  const status: OpenBotCardStatus | undefined = errorText
    ? { kind: "error", text: errorText }
    : decision === "submitting"
      ? { kind: "busy", text: gt`Submitting decision…` }
      : decision === "approved"
        ? { kind: "done", text: gt`Approved` }
        : decision === "denied"
          ? { kind: "note", text: gt`Denied` }
          : undefined;

  return (
    <OpenBotChatCard
      icon={icon}
      eyebrow={
        data.agentName ? (
          <T>
            Approval requested by <Var>{data.agentName}</Var>
          </T>
        ) : (
          <T>Approval required</T>
        )
      }
      title={data.fileName ?? title}
      subtitle={
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {data.mediaKind ? (
            <Badge size="sm" variant="secondary">
              {data.mediaKind === "image" ? (
                <T>Image</T>
              ) : data.mediaKind === "video" ? (
                <T>Video</T>
              ) : data.mediaKind === "file" ? (
                <T>File</T>
              ) : (
                data.mediaKind
              )}
            </Badge>
          ) : null}
          {data.mimeType ? (
            <Badge size="sm" variant="outline">
              {data.mimeType}
            </Badge>
          ) : null}
          {formattedSize ? (
            <span className="text-2xs text-muted-foreground">{formattedSize}</span>
          ) : null}
          {effectiveCredits !== null ? (
            <Badge size="sm" variant="warning">
              <T>
                <Var>{effectiveCredits}</Var> credits
              </T>
            </Badge>
          ) : null}
        </div>
      }
      status={status}
    >
      {data.prompt ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{data.prompt}</p>
      ) : null}

      {data.destination || data.reason ? (
        <div className="space-y-1 rounded-lg border border-border/60 bg-muted/30 px-2.5 py-2 text-xs text-muted-foreground">
          {data.destination ? (
            <div>
              <T>
                Destination: <Var>{data.destination}</Var>
              </T>
            </div>
          ) : null}
          {data.reason ? <div>{data.reason}</div> : null}
        </div>
      ) : null}

      {models.length > 0 ||
      aspectOptions.length > 0 ||
      resolutionOptions.length > 0 ||
      durationOptions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2">
          {models.length > 0 ? (
            <Select
              value={selectedModelId}
              disabled={disabled}
              onValueChange={(next) => {
                if (!next) return;
                setSelectedModelId(next);
                const matched = models.find((entry) => entry.id === next);
                if (matched?.aspects?.[0]) setAspect(matched.aspects[0]);
                if (matched?.resolutions?.[0]) setResolution(matched.resolutions[0]);
                if (matched?.durations?.[0] !== undefined)
                  setDuration(String(matched.durations[0]));
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Media model`}>
                <SelectValue>{activeModel ? activeModel.name : selectedModelId}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {models.map((option) => (
                  <SelectItem key={option.id} value={option.id}>
                    {option.name}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}

          {aspectOptions.length > 0 ? (
            <Select
              value={aspect}
              disabled={disabled || aspectOptions.length <= 1}
              onValueChange={(next) => {
                if (next) setAspect(next);
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Aspect ratio`}>
                <SelectValue>{aspect}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {aspectOptions.map((option) => (
                  <SelectItem key={option} value={option}>
                    {option}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}

          {resolutionOptions.length > 0 ? (
            <Select
              value={resolution}
              disabled={disabled || resolutionOptions.length <= 1}
              onValueChange={(next) => {
                if (next) setResolution(next);
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Resolution`}>
                <SelectValue>{resolution}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {resolutionOptions.map((option) => (
                  <SelectItem key={option} value={option}>
                    {option}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}

          {durationOptions.length > 0 ? (
            <Select
              value={duration}
              disabled={disabled || durationOptions.length <= 1}
              onValueChange={(next) => {
                if (next) setDuration(next);
              }}
            >
              <SelectTrigger size="xs" aria-label={gt`Duration`}>
                <SelectValue>{duration ? gt`${{ seconds: duration }}s` : ""}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {durationOptions.map((seconds) => (
                  <SelectItem key={seconds} value={String(seconds)}>
                    {gt`${{ seconds }}s`}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : null}

          {data.mediaKind === "video" && activeModel?.audio ? (
            <Button
              type="button"
              size="xs"
              variant={audio ? "secondary" : "outline"}
              disabled={disabled}
              aria-pressed={audio}
              onClick={() => setAudio((value) => !value)}
            >
              {audio ? <Volume2Icon aria-hidden /> : <VolumeXIcon aria-hidden />}
              {audio ? <T>Sound on</T> : <T>Silent</T>}
            </Button>
          ) : null}
        </div>
      ) : null}

      {decision === "pending" || decision === "submitting" ? (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={disabled}
            onClick={() => void handleDecision(false)}
          >
            <XIcon aria-hidden />
            <T>Deny</T>
          </Button>
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={disabled}
            onClick={() => void handleDecision(true)}
          >
            {decision === "submitting" ? (
              <Spinner className="size-3.5" />
            ) : (
              <CheckIcon aria-hidden />
            )}
            <T>Allow</T>
          </Button>
        </div>
      ) : null}
    </OpenBotChatCard>
  );
}

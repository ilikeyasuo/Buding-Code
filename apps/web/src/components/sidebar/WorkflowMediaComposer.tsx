import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotWorkflowResult } from "@t3tools/contracts/openbotWorkflows";
import type { WorkflowCommand } from "@t3tools/shared/openbotWorkflowDraft";
import {
  setWorkflowField,
  workflowStepName,
  type WorkflowGraph,
  type WorkflowNode,
} from "@t3tools/shared/openbotWorkflows";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  ChevronDownIcon,
  CoinsIcon,
  FilmIcon,
  ImageIcon,
  Maximize2Icon,
  PlayIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { useAssetUrls } from "../../assets/assetUrls";
import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

export interface WorkflowMediaTake {
  readonly stepId: string;
  readonly attachmentId: string;
  readonly attempt: number;
}

type WorkflowModelsResult = Extract<OpenBotWorkflowResult, { _tag: "models" }>;
type WorkflowQuoteResult = Extract<OpenBotWorkflowResult, { _tag: "quote" }>;

const DEFAULT_ASPECTS = ["1:1", "16:9", "9:16", "4:3", "3:4", "4:5", "5:4", "21:9"] as const;
const DEFAULT_VIDEO_DURATIONS = [4, 5, 8, 10] as const;
const MEDIA_BATCH_SIZES = [1, 2, 3, 4] as const;
const CUSTOM_ASPECT = "custom";
const MIN_MEDIA_SIZE = 256;
const MAX_MEDIA_SIZE = 4096;

const VIDEO_VOICE_PRESETS = [
  { id: "auto", label: msg("Auto") },
  { id: "narrator", label: msg("Narrator") },
  { id: "conversational", label: msg("Conversational") },
  { id: "cinematic", label: msg("Cinematic") },
] as const;

function parseOptionsJson(raw: unknown): Record<string, string> {
  if (typeof raw !== "string" || !raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === "string",
      ),
    );
  } catch {
    return {};
  }
}

function writeOptionInFields(
  fields: WorkflowNode["fields"],
  name: string,
  value: string,
): WorkflowNode["fields"] {
  const current = parseOptionsJson(fields.options);
  const next = { ...fields };
  if (!value) {
    const { [name]: _removed, ...rest } = current;
    if (Object.keys(rest).length === 0) {
      delete next.options;
    } else {
      next.options = JSON.stringify(rest);
    }
  } else {
    next.options = JSON.stringify({ ...current, [name]: value });
  }
  return next;
}

function clampMediaSide(raw: string, fallback: number): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.max(MIN_MEDIA_SIZE, Math.min(MAX_MEDIA_SIZE, parsed));
}

function readableOptionLabel(raw: string): string {
  return raw.replaceAll(/[_-]+/gu, " ").replace(/\b\w/gu, (ch) => ch.toUpperCase());
}

function readBatchCount(node: WorkflowNode): number {
  const raw = node.fields.batch;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 4 ? raw : 1;
}

function readCustomSize(
  node: WorkflowNode,
): { readonly width: number; readonly height: number } | null {
  const w = node.fields.width;
  const h = node.fields.height;
  if (
    typeof w === "number" &&
    typeof h === "number" &&
    w >= MIN_MEDIA_SIZE &&
    h >= MIN_MEDIA_SIZE
  ) {
    return { width: Math.round(w), height: Math.round(h) };
  }
  return null;
}

interface ReferenceInputItem {
  readonly nodeId: string;
  readonly name: string;
  readonly attachmentId: string;
  readonly media: "image" | "video" | "audio";
  readonly role: "first" | "last" | "both" | "clip" | "reference";
}

function collectReferenceInputs(
  node: WorkflowNode,
  graph: WorkflowGraph,
  takesByNode: ReadonlyMap<string, readonly WorkflowMediaTake[]> | undefined,
  messages: ReturnType<typeof useMessages>,
): readonly ReferenceInputItem[] {
  const isVideo = node.fields.media === "video";
  const firstFrame = typeof node.fields.firstFrame === "string" ? node.fields.firstFrame : "";
  const lastFrame = typeof node.fields.lastFrame === "string" ? node.fields.lastFrame : "";
  const seen = new Set<string>();
  const items: ReferenceInputItem[] = [];

  for (const edge of graph.edges) {
    if (edge.to !== node.id || (edge.type !== "image" && edge.type !== "file")) continue;
    if (seen.has(edge.from)) continue;
    seen.add(edge.from);
    const source = graph.nodes.find((candidate) => candidate.id === edge.from);
    if (!source) continue;

    let attachmentId = "";
    let media: "image" | "video" | "audio" = "image";
    if (
      source.kind === "asset" &&
      typeof source.fields.fileId === "string" &&
      source.fields.fileId
    ) {
      attachmentId = source.fields.fileId;
      if (source.fields.media === "video") media = "video";
      else if (source.fields.media === "audio") media = "audio";
    } else if (source.kind === "image") {
      const latestTake = takesByNode?.get(source.id)?.[0];
      if (latestTake) {
        attachmentId = latestTake.attachmentId;
        media = source.fields.media === "video" ? "video" : "image";
      }
    }
    if (!attachmentId) continue;

    let role: ReferenceInputItem["role"] = "reference";
    if (isVideo) {
      if (firstFrame === source.id && lastFrame === source.id) role = "both";
      else if (firstFrame === source.id) role = "first";
      else if (lastFrame === source.id) role = "last";
      else if (edge.type === "file" || media !== "image") role = "clip";
    }

    items.push({
      nodeId: source.id,
      name: workflowStepName(source, messages),
      attachmentId,
      media,
      role,
    });
  }
  return items;
}

function ComposerSelect({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly disabled: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="grid gap-1">
      <span className="text-2xs font-medium text-muted-foreground">{label}</span>
      <Select
        value={value}
        disabled={disabled}
        onValueChange={(next) => {
          if (next != null) onChange(next);
        }}
      >
        <SelectTrigger size="xs" aria-label={label}>
          <SelectValue>{options.find((opt) => opt.value === value)?.label ?? value}</SelectValue>
        </SelectTrigger>
        <SelectPopup align="start">
          {options.map((opt) => (
            <SelectItem key={opt.value} value={opt.value}>
              {opt.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

export function WorkflowMediaComposer({
  environmentId,
  node,
  graph,
  takes = [],
  takesByNode,
  pickedTakeId,
  onPickTake,
  onUpdateNode,
  onRunStep,
  act,
  models: externalModels,
  onModelsLoaded,
  disabled = false,
  compact = false,
}: {
  readonly environmentId: EnvironmentId;
  readonly node: WorkflowNode;
  readonly graph: WorkflowGraph;
  readonly takes?: readonly WorkflowMediaTake[];
  readonly takesByNode?: ReadonlyMap<string, readonly WorkflowMediaTake[]>;
  readonly pickedTakeId?: string | undefined;
  readonly onPickTake?: (stepId: string) => void;
  readonly onUpdateNode: (next: WorkflowNode) => void;
  readonly onRunStep?: () => void;
  readonly act?: WorkflowCommand | undefined;
  readonly models?: WorkflowModelsResult | undefined;
  readonly onModelsLoaded?: (models: WorkflowModelsResult) => void;
  readonly disabled?: boolean;
  readonly compact?: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const fallbackRunAction = useAtomCommand(serverEnvironment.openbotWorkflowAction, {
    reportFailure: false,
  });
  const [localModels, setLocalModels] = useState<WorkflowModelsResult | undefined>(undefined);
  const [loadingModels, setLoadingModels] = useState(false);
  const [quote, setQuote] = useState<{
    readonly fieldsKey: string;
    readonly result: WorkflowQuoteResult;
  } | null>(null);
  const [loadingQuote, setLoadingQuote] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [lightboxIndex, setLightboxIndex] = useState<number | null>(null);

  const isVideo = node.fields.media === "video";
  const mediaKind: "image" | "video" = isVideo ? "video" : "image";
  const locked = Boolean(node.locked) || disabled;
  const modelsCatalog = externalModels ?? localModels;
  const availableModels = (modelsCatalog?.media ?? []).filter((entry) =>
    entry.kinds.includes(mediaKind),
  );
  const selectedModelId = typeof node.fields.model === "string" ? node.fields.model : "";
  const selectedModel = availableModels.find((entry) => entry.id === selectedModelId) ?? null;
  const promptValue = typeof node.fields.prompt === "string" ? node.fields.prompt : "";
  const customSize = readCustomSize(node);
  const aspectValue =
    typeof node.fields.aspect === "string" && node.fields.aspect ? node.fields.aspect : "1:1";
  const durationValue =
    typeof node.fields.duration === "number"
      ? node.fields.duration
      : (selectedModel?.defaultDuration ?? DEFAULT_VIDEO_DURATIONS[1]);
  const resolutionValue = typeof node.fields.resolution === "string" ? node.fields.resolution : "";
  const transparentValue = node.fields.transparent === true;
  const batchCount = readBatchCount(node);
  const parsedOptions = parseOptionsJson(node.fields.options);
  const modeValue = parsedOptions.mode ?? "auto";
  const voiceValue = parsedOptions.voice ?? "auto";
  const fieldsKey = JSON.stringify(node.fields);
  const activeQuote = quote?.fieldsKey === fieldsKey ? quote.result : null;

  const referenceInputs = collectReferenceInputs(node, graph, takesByNode, messages);
  const refUrls = useAssetUrls(
    environmentId,
    referenceInputs.map((item) => ({
      _tag: "attachment" as const,
      attachmentId: item.attachmentId,
      fileName: item.name,
      disposition: "inline" as const,
    })),
  );
  const takeUrls = useAssetUrls(
    environmentId,
    takes.map((take, index) => ({
      _tag: "attachment" as const,
      attachmentId: take.attachmentId,
      fileName: isVideo ? `video-${index + 1}.mp4` : `image-${index + 1}.png`,
      disposition: "inline" as const,
    })),
  );

  const activeTakeIndex = Math.max(
    0,
    takes.findIndex((take) => take.stepId === pickedTakeId),
  );

  const runWorkflowAction = async (
    input: Parameters<WorkflowCommand>[0],
  ): Promise<OpenBotWorkflowResult | null | undefined> => {
    if (act) return act(input);
    const res = await fallbackRunAction({ environmentId, input });
    return res._tag === "Success" ? res.value : undefined;
  };

  const handleLoadModels = async () => {
    if (loadingModels) return;
    setLoadingModels(true);
    const result = await runWorkflowAction({ _tag: "models", media: true });
    setLoadingModels(false);
    if (result?._tag === "models") {
      setLocalModels(result);
      onModelsLoaded?.(result);
    }
  };

  const handleEstimateCost = async () => {
    if (loadingQuote || !selectedModelId) return;
    setLoadingQuote(true);
    const result = await runWorkflowAction({ _tag: "quote", fields: node.fields });
    setLoadingQuote(false);
    if (result?._tag === "quote") {
      setQuote({ fieldsKey, result });
    }
  };

  const updateFields = (patch: Record<string, string | number | boolean | undefined>) => {
    const nextFields: WorkflowNode["fields"] = { ...node.fields };
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined || value === "") {
        delete nextFields[key];
      } else {
        nextFields[key] = value;
      }
    }
    onUpdateNode({ ...node, fields: nextFields });
  };

  const handleChooseAspect = (nextAspect: string) => {
    if (nextAspect === CUSTOM_ASPECT) {
      updateFields({
        width: customSize?.width ?? 1024,
        height: customSize?.height ?? 1024,
      });
      return;
    }
    const nextFields: WorkflowNode["fields"] = { ...node.fields, aspect: nextAspect };
    delete nextFields.width;
    delete nextFields.height;
    onUpdateNode({ ...node, fields: nextFields });
  };

  const handleCycleVideoRole = (sourceNodeId: string, currentRole: ReferenceInputItem["role"]) => {
    if (!isVideo || locked || currentRole === "clip") return;
    const first = typeof node.fields.firstFrame === "string" ? node.fields.firstFrame : "";
    const last = typeof node.fields.lastFrame === "string" ? node.fields.lastFrame : "";
    if (currentRole === "reference") {
      updateFields({ firstFrame: sourceNodeId });
    } else if (currentRole === "first") {
      updateFields({
        firstFrame: first === sourceNodeId ? undefined : first || undefined,
        lastFrame: sourceNodeId,
      });
    } else if (currentRole === "last") {
      updateFields({ firstFrame: sourceNodeId, lastFrame: sourceNodeId });
    } else {
      updateFields({
        firstFrame: first === sourceNodeId ? undefined : first || undefined,
        lastFrame: last === sourceNodeId ? undefined : last || undefined,
      });
    }
  };

  const aspectChoices = [
    ...(selectedModel?.aspects && selectedModel.aspects.length > 0
      ? selectedModel.aspects
      : DEFAULT_ASPECTS
    ).map((value) => ({ value, label: value })),
    ...(!isVideo ? [{ value: CUSTOM_ASPECT, label: gt`Custom size` }] : []),
  ];
  const durationChoices = (
    selectedModel?.durations && selectedModel.durations.length > 0
      ? selectedModel.durations
      : DEFAULT_VIDEO_DURATIONS
  ).map((seconds) => ({
    value: String(seconds),
    label: gt`${{ seconds }}s`,
  }));
  const resolutionChoices = (selectedModel?.resolutions ?? []).map((res) => ({
    value: res,
    label: res,
  }));
  const modelOptions = availableModels.map((entry) => ({
    value: entry.id,
    label: `${entry.name} (${entry.maker})`,
  }));
  if (selectedModelId && !modelOptions.some((opt) => opt.value === selectedModelId)) {
    modelOptions.unshift({ value: selectedModelId, label: selectedModelId });
  }
  const summaryParts = [
    customSize ? `${customSize.width}×${customSize.height}` : aspectValue,
    isVideo ? `${durationValue}s` : null,
    !customSize && resolutionValue ? resolutionValue : null,
    !isVideo && transparentValue ? gt`Transparent` : null,
    isVideo && modeValue !== "auto" ? modeValue.toUpperCase() : null,
    batchCount > 1 ? `×${batchCount}` : null,
  ].filter((part): part is string => Boolean(part));
  const settingsSummary = summaryParts.join(" · ");

  const roleBadgeLabel = (role: ReferenceInputItem["role"]): string | null => {
    switch (role) {
      case "first":
        return gt`First`;
      case "last":
        return gt`Last`;
      case "both":
        return gt`First & last`;
      case "clip":
        return gt`Clip`;
      case "reference":
        return null;
    }
  };

  const lightboxImages = takes.flatMap((take, index) => {
    const src = takeUrls[index];
    if (!src) return [];
    return [
      {
        name: isVideo ? `video-${index + 1}.mp4` : `image-${index + 1}.png`,
        src,
        ...(isVideo ? { type: "video" as const } : {}),
      },
    ];
  });

  return (
    <section
      aria-label={isVideo ? gt`Video composer` : gt`Image composer`}
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-xl border bg-background/95 p-2.5 text-xs shadow-md backdrop-blur-xs",
        compact && "bg-muted/20 shadow-none",
      )}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          {isVideo ? (
            <FilmIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
          ) : (
            <ImageIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
          )}
          <span className="truncate font-medium text-foreground">
            {isVideo ? <T>Video composer</T> : <T>Image composer</T>}
          </span>
          {takes.length > 0 ? (
            <Badge size="sm" variant="secondary">
              <T>
                <Var>{takes.length}</Var> takes
              </T>
            </Badge>
          ) : null}
        </div>
        {activeQuote ? (
          <span className="shrink-0 text-2xs text-muted-foreground tabular-nums">
            {activeQuote.credits != null ? (
              <T>
                <Var>{activeQuote.credits}</Var> credits
              </T>
            ) : (
              <T>Credits unavailable</T>
            )}
          </span>
        ) : null}
      </div>

      {referenceInputs.length > 0 ? (
        <div className="space-y-1">
          <span className="text-2xs font-medium text-muted-foreground">
            <T>Reference inputs</T>
          </span>
          <ul
            aria-label={gt`Reference inputs`}
            className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
          >
            {referenceInputs.map((item, index) => {
              const src = refUrls[index];
              const badge = roleBadgeLabel(item.role);
              return (
                <li key={item.nodeId} className="shrink-0">
                  <Tooltip>
                    <TooltipTrigger
                      render={
                        <button
                          type="button"
                          disabled={!isVideo || locked || item.role === "clip"}
                          onClick={() => handleCycleVideoRole(item.nodeId, item.role)}
                          className="group relative flex size-12 items-center justify-center overflow-hidden rounded-lg border bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                        >
                          {src && item.media === "image" ? (
                            <img src={src} alt={item.name} className="size-full object-cover" />
                          ) : item.media === "video" ? (
                            <FilmIcon className="size-4 text-muted-foreground" aria-hidden />
                          ) : (
                            <ImageIcon className="size-4 text-muted-foreground" aria-hidden />
                          )}
                          {badge ? (
                            <span className="absolute right-0.5 bottom-0.5 rounded bg-background/90 px-1 py-0 text-3xs font-medium text-foreground shadow-xs">
                              {badge}
                            </span>
                          ) : null}
                        </button>
                      }
                    />
                    <TooltipPopup>
                      {isVideo && item.role !== "clip"
                        ? gt`Click to cycle frame role for ${{ name: item.name }}`
                        : item.name}
                    </TooltipPopup>
                  </Tooltip>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      <Textarea
        size="sm"
        rows={compact ? 2 : 3}
        readOnly={locked}
        aria-label={isVideo ? gt`Video prompt` : gt`Image prompt`}
        placeholder={
          isVideo
            ? gt`Describe the motion, camera movement, and scene…`
            : gt`Describe the image to generate…`
        }
        value={promptValue}
        onChange={(event) => onUpdateNode(setWorkflowField(node, "prompt", event.target.value))}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.currentTarget.blur();
            return;
          }
          if (
            event.key === "Enter" &&
            (event.metaKey || event.ctrlKey) &&
            !event.nativeEvent.isComposing &&
            !locked &&
            onRunStep
          ) {
            event.preventDefault();
            onRunStep();
          }
        }}
      />

      <div className="flex flex-wrap items-center gap-1.5">
        <div className="flex min-w-36 flex-1 items-center gap-1">
          {modelOptions.length > 0 ? (
            <div className="min-w-0 flex-1">
              <Select
                value={selectedModelId}
                disabled={locked}
                onValueChange={(nextId) => {
                  if (nextId != null) {
                    const matched = availableModels.find((entry) => entry.id === nextId);
                    const account = matched
                      ? modelsCatalog?.accounts.find((acc) => acc.provider === matched.provider)?.id
                      : undefined;
                    updateFields({
                      model: nextId,
                      ...(account ? { account } : {}),
                    });
                  }
                }}
              >
                <SelectTrigger size="xs" aria-label={gt`Media model`}>
                  <SelectValue placeholder={gt`Choose model…`}>
                    {(val: string) =>
                      modelOptions.find((opt) => opt.value === val)?.label ?? (val || gt`Model`)
                    }
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup align="start">
                  {modelOptions.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            </div>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={locked || loadingModels}
            onClick={() => void handleLoadModels()}
          >
            <RefreshCwIcon className={cn("size-3", loadingModels && "animate-spin")} aria-hidden />
            {modelOptions.length > 0 ? <T>Models</T> : <T>Load models</T>}
          </Button>
        </div>

        <Popover open={settingsOpen} onOpenChange={setSettingsOpen}>
          <PopoverTrigger
            render={
              <Button
                type="button"
                size="xs"
                variant="outline"
                disabled={locked}
                aria-label={gt`Media settings: ${{ value: settingsSummary }}`}
              />
            }
          >
            <SlidersHorizontalIcon className="size-3" aria-hidden />
            <span className="max-w-36 truncate tabular-nums">{settingsSummary}</span>
            <ChevronDownIcon className="size-3 opacity-70" aria-hidden />
          </PopoverTrigger>
          <PopoverPopup align="start" side="top" width="sm" padding="compact">
            <div className="grid gap-2.5 text-xs">
              <ComposerSelect
                label={gt`Aspect ratio`}
                value={customSize ? CUSTOM_ASPECT : aspectValue}
                options={aspectChoices}
                disabled={locked}
                onChange={handleChooseAspect}
              />

              {customSize ? (
                <fieldset className="grid gap-1">
                  <legend className="text-2xs font-medium text-muted-foreground">
                    <T>Custom dimensions (px)</T>
                  </legend>
                  <div className="flex items-center gap-1.5">
                    <Input
                      size="sm"
                      type="number"
                      min={MIN_MEDIA_SIZE}
                      max={MAX_MEDIA_SIZE}
                      disabled={locked}
                      aria-label={gt`Width`}
                      value={String(customSize.width)}
                      onChange={(event) =>
                        updateFields({
                          width: clampMediaSide(event.target.value, customSize.width),
                          height: customSize.height,
                        })
                      }
                    />
                    <XIcon className="size-3 shrink-0 text-muted-foreground" aria-hidden />
                    <Input
                      size="sm"
                      type="number"
                      min={MIN_MEDIA_SIZE}
                      max={MAX_MEDIA_SIZE}
                      disabled={locked}
                      aria-label={gt`Height`}
                      value={String(customSize.height)}
                      onChange={(event) =>
                        updateFields({
                          width: customSize.width,
                          height: clampMediaSide(event.target.value, customSize.height),
                        })
                      }
                    />
                  </div>
                </fieldset>
              ) : null}

              {isVideo ? (
                <ComposerSelect
                  label={gt`Duration`}
                  value={String(durationValue)}
                  options={durationChoices}
                  disabled={locked}
                  onChange={(next) => {
                    const seconds = Number(next);
                    if (Number.isFinite(seconds) && seconds > 0) {
                      updateFields({ duration: seconds });
                    }
                  }}
                />
              ) : null}

              {!customSize && resolutionChoices.length > 0 ? (
                <ComposerSelect
                  label={gt`Resolution`}
                  value={resolutionValue || resolutionChoices[0]!.value}
                  options={resolutionChoices}
                  disabled={locked}
                  onChange={(next) => updateFields({ resolution: next })}
                />
              ) : null}

              {isVideo ? (
                <ComposerSelect
                  label={gt`Mode`}
                  value={modeValue}
                  options={[
                    { value: "auto", label: gt`Auto` },
                    { value: "t2v", label: gt`Text to video` },
                    { value: "i2v", label: gt`Image to video` },
                    { value: "r2v", label: gt`Reference to video` },
                  ]}
                  disabled={locked}
                  onChange={(nextMode) =>
                    onUpdateNode({
                      ...node,
                      fields: writeOptionInFields(
                        node.fields,
                        "mode",
                        nextMode === "auto" ? "" : nextMode,
                      ),
                    })
                  }
                />
              ) : null}

              {isVideo && selectedModel?.voices ? (
                <ComposerSelect
                  label={gt`Voice`}
                  value={voiceValue}
                  options={VIDEO_VOICE_PRESETS.map((preset) => ({
                    value: preset.id,
                    label: messages(preset.label),
                  }))}
                  disabled={locked}
                  onChange={(nextVoice) =>
                    onUpdateNode({
                      ...node,
                      fields: writeOptionInFields(
                        node.fields,
                        "voice",
                        nextVoice === "auto" ? "" : nextVoice,
                      ),
                    })
                  }
                />
              ) : null}

              {!isVideo && selectedModel?.transparent ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-2xs font-medium text-muted-foreground">
                    <T>Transparent background</T>
                  </span>
                  <Switch
                    checked={transparentValue}
                    disabled={locked}
                    aria-label={gt`Transparent background`}
                    onCheckedChange={(checked) =>
                      updateFields({ transparent: checked ? true : undefined })
                    }
                  />
                </div>
              ) : null}

              {(selectedModel?.options ?? []).map((opt) => {
                const currentValue = parsedOptions[opt.name] ?? opt.default;
                const label = readableOptionLabel(opt.name);
                if (opt.kind === "switch") {
                  return (
                    <div key={opt.name} className="flex items-center justify-between gap-2">
                      <span className="text-2xs font-medium text-muted-foreground">{label}</span>
                      <Switch
                        checked={currentValue === "on" || currentValue === "true"}
                        disabled={locked}
                        aria-label={label}
                        onCheckedChange={(checked) =>
                          onUpdateNode({
                            ...node,
                            fields: writeOptionInFields(
                              node.fields,
                              opt.name,
                              checked ? "on" : "off",
                            ),
                          })
                        }
                      />
                    </div>
                  );
                }
                return (
                  <ComposerSelect
                    key={opt.name}
                    label={label}
                    value={currentValue}
                    options={opt.values.map((val) => ({
                      value: val,
                      label: readableOptionLabel(val),
                    }))}
                    disabled={locked}
                    onChange={(nextVal) =>
                      onUpdateNode({
                        ...node,
                        fields: writeOptionInFields(node.fields, opt.name, nextVal),
                      })
                    }
                  />
                );
              })}

              <ComposerSelect
                label={gt`Batch takes`}
                value={String(batchCount)}
                options={MEDIA_BATCH_SIZES.map((count) => ({
                  value: String(count),
                  label: isVideo ? gt`${{ count }} video takes` : gt`${{ count }} image takes`,
                }))}
                disabled={locked}
                onChange={(nextBatch) => {
                  const parsed = Number(nextBatch);
                  updateFields({
                    batch: Number.isInteger(parsed) && parsed > 1 ? parsed : undefined,
                  });
                }}
              />
            </div>
          </PopoverPopup>
        </Popover>

        {selectedModelId ? (
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            disabled={locked || loadingQuote}
            aria-label={gt`Estimate cost`}
            onClick={() => void handleEstimateCost()}
          >
            <CoinsIcon className="size-3.5" aria-hidden />
          </Button>
        ) : null}

        {onRunStep ? (
          <Button
            type="button"
            size="xs"
            disabled={locked}
            aria-keyshortcuts="Meta+Enter Control+Enter"
            onClick={onRunStep}
          >
            <PlayIcon className="size-3" aria-hidden />
            {batchCount > 1 ? (
              <T>
                Generate ×<Var>{batchCount}</Var>
              </T>
            ) : (
              <T>Generate</T>
            )}
          </Button>
        ) : null}
      </div>

      {takes.length > 0 ? (
        <div className="space-y-1 border-t pt-2">
          <div className="flex items-center justify-between gap-2">
            <span className="text-2xs font-medium text-muted-foreground">
              <T>
                Takes (<Var>{activeTakeIndex + 1}</Var>/<Var>{takes.length}</Var>)
              </T>
            </span>
            {lightboxImages.length > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() =>
                  setLightboxIndex(Math.min(activeTakeIndex, lightboxImages.length - 1))
                }
              >
                <Maximize2Icon className="size-3" aria-hidden />
                <T>Expand</T>
              </Button>
            ) : null}
          </div>
          <ul
            aria-label={gt`Generated takes`}
            className="flex items-center gap-1.5 overflow-x-auto pb-0.5"
          >
            {takes.map((take, index) => {
              const src = takeUrls[index];
              const active = index === activeTakeIndex;
              return (
                <li key={take.stepId} className="shrink-0">
                  <button
                    type="button"
                    aria-label={gt`Take ${{ index: index + 1 }}`}
                    aria-pressed={active}
                    onClick={() => onPickTake?.(take.stepId)}
                    onDoubleClick={() => {
                      if (lightboxImages.length > 0) {
                        setLightboxIndex(Math.min(index, lightboxImages.length - 1));
                      }
                    }}
                    className={cn(
                      "relative flex size-14 items-center justify-center overflow-hidden rounded-lg border bg-muted transition-all",
                      active
                        ? "border-primary ring-2 ring-primary/40"
                        : "border-border hover:border-ring",
                    )}
                  >
                    {src && !isVideo ? (
                      <img
                        src={src}
                        alt={gt`Take ${{ index: index + 1 }}`}
                        className="size-full object-cover"
                      />
                    ) : src && isVideo ? (
                      <video
                        src={src}
                        muted
                        playsInline
                        preload="metadata"
                        className="size-full object-cover"
                      />
                    ) : isVideo ? (
                      <FilmIcon className="size-4 text-muted-foreground" aria-hidden />
                    ) : (
                      <ImageIcon className="size-4 text-muted-foreground" aria-hidden />
                    )}
                    <span className="absolute top-0.5 left-0.5 rounded bg-background/85 px-1 text-3xs font-semibold text-foreground tabular-nums">
                      #{index + 1}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {lightboxIndex !== null && lightboxImages.length > 0 ? (
        <ExpandedImageDialog
          onClose={() => setLightboxIndex(null)}
          preview={{
            index: lightboxIndex,
            images: lightboxImages,
          }}
        />
      ) : null}
    </section>
  );
}

import { T, Var, useGT } from "gt-react";
import {
  AlertTriangleIcon,
  DownloadIcon,
  FilmIcon,
  ImageIcon,
  Maximize2Icon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import { useRef, useState } from "react";

import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Spinner } from "../../ui/spinner";

export type MediaGenerationAspectRatio = "square" | "portrait" | "landscape";
export type MediaGenerationStatus = "generating" | "completed" | "failed" | "interrupted";

export interface OpenBotInlineMediaCardData {
  readonly kind: "inline-media";
  readonly mediaKind: "image" | "video" | "audio";
  readonly status?: string | undefined;
  readonly src?: string | undefined;
  readonly poster?: string | undefined;
  readonly title?: string | undefined;
  readonly prompt?: string | undefined;
  readonly mimeType?: string | undefined;
  readonly resolution?: string | undefined;
  readonly aspectRatio?: string | undefined;
  readonly durationSeconds?: number | undefined;
  readonly peaks?: ReadonlyArray<number> | undefined;
  readonly error?: string | undefined;
  readonly attachmentId?: string | undefined;
}

const PLAYBACK_SPEEDS = [1, 1.5, 2, 0.5] as const;
const IN_PAGE_URL = /^(?:blob|data):/u;
const MAX_MEDIA_SIZE_MEMORY = 128;

export const FAILED_MEDIA_RATIO = "3 / 1";

const mediaSizeMemory = new Map<string, { readonly width: number; readonly height: number }>();

function rememberMediaSize(
  key: string | undefined,
  size: { readonly width: number; readonly height: number },
): void {
  if (!key || size.width <= 0 || size.height <= 0) return;
  if (mediaSizeMemory.size >= MAX_MEDIA_SIZE_MEMORY) {
    const oldest = mediaSizeMemory.keys().next().value;
    if (oldest !== undefined) mediaSizeMemory.delete(oldest);
  }
  mediaSizeMemory.set(key, size);
}

function rememberedMediaSize(
  key: string | undefined,
): { readonly width: number; readonly height: number } | null {
  if (!key) return null;
  return mediaSizeMemory.get(key) ?? null;
}

export function normalizeAspectRatio(raw: string | undefined): MediaGenerationAspectRatio {
  const lowered = raw?.trim().toLowerCase();
  if (lowered === "portrait" || lowered === "9:16" || lowered === "4:5" || lowered === "3:4") {
    return "portrait";
  }
  if (lowered === "landscape" || lowered === "16:9" || lowered === "4:3" || lowered === "3:2") {
    return "landscape";
  }
  return "square";
}

export function mediaRatioValue(
  aspectRatio: MediaGenerationAspectRatio,
  kind: "image" | "video",
): "4 / 5" | "4 / 3" | "1 / 1" | "9 / 16" | "16 / 9" {
  if (kind === "video") {
    if (aspectRatio === "portrait") return "9 / 16";
    return aspectRatio === "square" ? "1 / 1" : "16 / 9";
  }
  if (aspectRatio === "portrait") return "4 / 5";
  if (aspectRatio === "landscape") return "4 / 3";
  return "1 / 1";
}

function parsePixelSize(
  resolution: string | undefined,
): { readonly width: number; readonly height: number } | null {
  if (!resolution) return null;
  const match = /^(\d{2,5})\s*[x×]\s*(\d{2,5})$/iu.exec(resolution.trim());
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  return width > 0 && height > 0 ? { width, height } : null;
}

function attemptUrl(url: string | undefined, attempt: number): string | undefined {
  if (!url || attempt === 0 || IN_PAGE_URL.test(url)) return url;
  try {
    const parsed = new URL(
      url,
      typeof window !== "undefined" ? window.location.origin : "http://localhost",
    );
    parsed.searchParams.set("attempt", String(attempt));
    return url.startsWith("/")
      ? `${parsed.pathname}${parsed.search}${parsed.hash}`
      : parsed.toString();
  } catch {
    return url;
  }
}

function formatClock(seconds: number): string {
  const whole = Math.max(0, Math.round(seconds));
  const mins = Math.floor(whole / 60);
  const secs = String(whole % 60).padStart(2, "0");
  return `${mins}:${secs}`;
}

function safeMediaUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  if (raw.startsWith("blob:") || raw.startsWith("data:") || raw.startsWith("/")) return raw;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : undefined;
  } catch {
    return undefined;
  }
}

function MediaGenerationSpecs({ values }: { readonly values: ReadonlyArray<string | undefined> }) {
  const shown = values.filter((value): value is string => Boolean(value));
  if (shown.length === 0) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-background/85 px-1.5 py-0.5 font-mono text-2xs text-muted-foreground backdrop-blur-xs">
      {shown.join(" · ")}
    </span>
  );
}

function MediaGenerationStageCanvas({
  label,
  specs,
}: {
  readonly label: string;
  readonly specs: ReadonlyArray<string | undefined>;
}) {
  return (
    <div
      role="img"
      aria-label={label}
      aria-busy="true"
      className="relative flex h-full min-h-40 w-full items-center justify-center bg-muted/30"
    >
      <div className="flex items-center gap-2 rounded-full border border-border/70 bg-background/80 px-3 py-1.5 text-xs text-muted-foreground backdrop-blur-xs">
        <Spinner className="size-3.5" />
        <span>{label}</span>
      </div>
      {specs.some(Boolean) ? (
        <div className="absolute top-2 right-2">
          <MediaGenerationSpecs values={specs} />
        </div>
      ) : null}
    </div>
  );
}

function MediaGenerationStageFailure({
  message,
  onRetry,
}: {
  readonly message: string;
  readonly onRetry?: (() => void) | undefined;
}) {
  return (
    <div
      role="alert"
      className="flex h-full min-h-28 w-full flex-col items-center justify-center gap-2 bg-muted/25 px-4 py-4 text-center text-xs text-destructive"
    >
      <AlertTriangleIcon className="size-4 shrink-0" aria-hidden />
      <span>{message}</span>
      {onRetry ? (
        <Button type="button" size="xs" variant="outline" onClick={onRetry}>
          <RotateCcwIcon aria-hidden />
          <T>Retry</T>
        </Button>
      ) : null}
    </div>
  );
}

export function ImageGenerationCard({ data }: { readonly data: OpenBotInlineMediaCardData }) {
  const gt = useGT();
  const memoryKey = data.attachmentId ?? data.src;
  const [lightbox, setLightbox] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [dimensions, setDimensions] = useState<{
    readonly width: number;
    readonly height: number;
  } | null>(() => rememberedMediaSize(memoryKey));

  const src = safeMediaUrl(data.src);
  const normalizedAspect = normalizeAspectRatio(data.aspectRatio);
  const isGenerating =
    data.status === "generating" || (data.status === "completed" && !src && !data.error);
  const isInterrupted = data.status === "interrupted";
  const isFailed = data.status === "failed" || isInterrupted || imgError || (!isGenerating && !src);
  const hasImage = !isGenerating && !isFailed && Boolean(src);

  const knownSize = dimensions ?? parsePixelSize(data.resolution);
  const sizeLabel = knownSize ? `${knownSize.width}×${knownSize.height}` : data.resolution;
  const metaParts = [sizeLabel, data.aspectRatio].filter((part): part is string => Boolean(part));

  const statusLabel = isGenerating
    ? gt`Generating image`
    : isInterrupted
      ? gt`Image generation interrupted`
      : data.status === "failed"
        ? gt`Image generation failed`
        : imgError || !src
          ? gt`Image unavailable`
          : gt`Generated image`;

  const failureMessage =
    data.error ??
    (isInterrupted
      ? gt`Image generation was interrupted.`
      : data.status === "failed"
        ? gt`Image generation did not complete.`
        : gt`The generated image preview is unavailable.`);

  const stageRatio =
    isFailed && !imgError
      ? FAILED_MEDIA_RATIO
      : hasImage && knownSize
        ? `${knownSize.width} / ${knownSize.height}`
        : mediaRatioValue(normalizedAspect, "image");

  const resolvedSrc = attemptUrl(src, attempt);

  return (
    <figure
      data-status={
        isGenerating ? "generating" : (data.status ?? (hasImage ? "completed" : "failed"))
      }
      aria-label={hasImage ? statusLabel : gt`Image generation`}
      aria-live={isGenerating ? "polite" : undefined}
      className="m-0 flex w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border/80 bg-card text-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate text-xs font-medium text-foreground">
            {data.title ?? statusLabel}
          </span>
          {data.status ? (
            <Badge
              size="sm"
              variant={
                data.status === "completed" && hasImage ? "success" : isFailed ? "error" : "info"
              }
            >
              {statusLabel}
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {hasImage && src ? (
            <>
              <a
                href={src}
                download={data.title ?? true}
                aria-label={gt`Download generated image`}
                className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <DownloadIcon className="size-3.5" aria-hidden />
              </a>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Preview generated image`}
                onClick={() => setLightbox(true)}
              >
                <Maximize2Icon aria-hidden />
              </Button>
            </>
          ) : null}
        </div>
      </header>

      <div
        className="relative max-h-96 w-full overflow-hidden bg-muted/20"
        style={{ aspectRatio: stageRatio }}
      >
        {isGenerating ? (
          <MediaGenerationStageCanvas label={gt`Generating image…`} specs={[data.resolution]} />
        ) : isFailed ? (
          <MediaGenerationStageFailure
            message={failureMessage}
            onRetry={
              src && imgError
                ? () => {
                    setImgError(false);
                    setAttempt((count) => count + 1);
                  }
                : undefined
            }
          />
        ) : (
          <button
            type="button"
            className="block h-full w-full cursor-zoom-in"
            aria-label={gt`Preview generated image`}
            onClick={() => setLightbox(true)}
          >
            <img
              src={resolvedSrc}
              alt={data.prompt ?? data.title ?? gt`Generated image`}
              loading="lazy"
              decoding="async"
              className="h-full max-h-96 w-full object-contain"
              onLoad={(event) => {
                const img = event.currentTarget;
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  const next = { width: img.naturalWidth, height: img.naturalHeight };
                  setDimensions(next);
                  rememberMediaSize(memoryKey, next);
                }
              }}
              onError={() => setImgError(true)}
            />
          </button>
        )}
      </div>

      {data.prompt || metaParts.length > 0 ? (
        <figcaption className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-3 py-2 text-xs text-muted-foreground">
          {data.prompt ? (
            <span className="line-clamp-2 flex-1">
              <T>
                “<Var>{data.prompt}</Var>”
              </T>
            </span>
          ) : (
            <span />
          )}
          {metaParts.length > 0 ? (
            <span className="shrink-0 font-mono text-2xs">{metaParts.join(" · ")}</span>
          ) : null}
        </figcaption>
      ) : null}

      {lightbox && src ? (
        <Dialog open onOpenChange={setLightbox}>
          <DialogPopup className="sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>{data.title ?? gt`Generated image`}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <img
                src={resolvedSrc}
                alt={data.prompt ?? data.title ?? gt`Generated image`}
                className="max-h-[75vh] w-full rounded-lg object-contain"
              />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </figure>
  );
}

export function VideoGenerationCard({ data }: { readonly data: OpenBotInlineMediaCardData }) {
  const gt = useGT();
  const memoryKey = data.attachmentId ?? data.src;
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(data.durationSeconds ?? 0);
  const [speed, setSpeed] = useState<(typeof PLAYBACK_SPEEDS)[number]>(1);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [dimensions, setDimensions] = useState<{
    readonly width: number;
    readonly height: number;
  } | null>(() => rememberedMediaSize(memoryKey));

  const src = safeMediaUrl(data.src);
  const normalizedAspect = normalizeAspectRatio(data.aspectRatio);
  const isGenerating =
    data.status === "generating" || (data.status === "completed" && !src && !data.error);
  const isInterrupted = data.status === "interrupted";
  const playbackFailed = !isGenerating && Boolean(src) && failed;
  const hasError =
    data.status === "failed" || isInterrupted || playbackFailed || (!isGenerating && !src);
  const ready = !isGenerating && !hasError && Boolean(src);

  const lengthSeconds = duration || data.durationSeconds || 0;
  const lengthChip = lengthSeconds > 0 ? formatClock(lengthSeconds) : undefined;
  const sizeLabel = dimensions ? `${dimensions.width}×${dimensions.height}` : data.resolution;

  const statusLabel = isGenerating
    ? gt`Generating video`
    : isInterrupted
      ? gt`Video generation interrupted`
      : data.status === "failed"
        ? gt`Video generation failed`
        : hasError
          ? gt`Video unavailable`
          : gt`Generated video`;

  const failureMessage = playbackFailed
    ? gt`This video did not load.`
    : (data.error ??
      (isInterrupted
        ? gt`Video generation was interrupted.`
        : data.status === "failed"
          ? gt`Video generation did not complete.`
          : gt`The generated video is unavailable.`));

  const stageRatio =
    hasError && !playbackFailed
      ? FAILED_MEDIA_RATIO
      : dimensions
        ? `${dimensions.width} / ${dimensions.height}`
        : mediaRatioValue(normalizedAspect, "video");

  const resolvedSrc = attemptUrl(src, attempt);

  const togglePlay = () => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => undefined);
    else el.pause();
  };

  const cycleSpeed = () => {
    const next =
      PLAYBACK_SPEEDS[(PLAYBACK_SPEEDS.indexOf(speed) + 1) % PLAYBACK_SPEEDS.length] ?? 1;
    setSpeed(next);
    if (videoRef.current) {
      videoRef.current.playbackRate = next;
    }
  };

  return (
    <figure
      data-kind="video"
      data-status={isGenerating ? "generating" : (data.status ?? (ready ? "completed" : "failed"))}
      aria-label={gt`Video generation`}
      aria-live={isGenerating ? "polite" : undefined}
      aria-busy={isGenerating ? "true" : undefined}
      className="m-0 flex w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border/80 bg-card text-sm"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <FilmIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate text-xs font-medium text-foreground">
            {data.title ?? statusLabel}
          </span>
          {data.status ? (
            <Badge size="sm" variant={ready ? "success" : hasError ? "error" : "info"}>
              {statusLabel}
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {sizeLabel ? (
            <span className="font-mono text-2xs text-muted-foreground">{sizeLabel}</span>
          ) : null}
          {src && !hasError ? (
            <a
              href={src}
              download={data.title ?? true}
              aria-label={gt`Download video`}
              className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              <DownloadIcon className="size-3.5" aria-hidden />
            </a>
          ) : null}
        </div>
      </header>

      <div className="relative bg-black/90">
        {isGenerating ? (
          <div className="max-h-96 w-full bg-muted/20" style={{ aspectRatio: stageRatio }}>
            <MediaGenerationStageCanvas
              label={gt`Generating video…`}
              specs={[lengthChip, data.resolution]}
            />
          </div>
        ) : hasError ? (
          <div className="w-full bg-card" style={{ aspectRatio: FAILED_MEDIA_RATIO }}>
            <MediaGenerationStageFailure
              message={failureMessage}
              onRetry={
                playbackFailed
                  ? () => {
                      setFailed(false);
                      setAttempt((count) => count + 1);
                    }
                  : undefined
              }
            />
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              src={resolvedSrc}
              poster={safeMediaUrl(data.poster)}
              playsInline
              preload="metadata"
              muted={muted}
              className="max-h-96 w-full"
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onEnded={() => setPlaying(false)}
              onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
              onLoadedMetadata={(event) => {
                const el = event.currentTarget;
                if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
                if (el.videoWidth > 0 && el.videoHeight > 0) {
                  const next = { width: el.videoWidth, height: el.videoHeight };
                  setDimensions(next);
                  rememberMediaSize(memoryKey, next);
                }
              }}
              onError={() => setFailed(true)}
            />
            <div className="flex items-center gap-2 border-t border-border/60 bg-card px-2.5 py-1.5 text-xs">
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={playing ? gt`Pause video` : gt`Play video`}
                onClick={togglePlay}
              >
                {playing ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
              </Button>
              <input
                type="range"
                aria-label={gt`Seek video`}
                min={0}
                max={lengthSeconds || 1}
                step={0.1}
                value={time}
                onChange={(event) => {
                  const next = Number(event.target.value);
                  setTime(next);
                  if (videoRef.current) videoRef.current.currentTime = next;
                }}
                className="h-1 flex-1 accent-primary"
              />
              <span className="font-mono text-2xs tabular-nums text-muted-foreground">
                {formatClock(time)} / {formatClock(lengthSeconds)}
              </span>
              <Button type="button" size="xs" variant="ghost" onClick={cycleSpeed}>
                {speed}×
              </Button>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={muted ? gt`Unmute` : gt`Mute`}
                onClick={() => {
                  const next = !muted;
                  setMuted(next);
                  if (videoRef.current) videoRef.current.muted = next;
                }}
              >
                {muted ? <VolumeXIcon aria-hidden /> : <Volume2Icon aria-hidden />}
              </Button>
            </div>
          </>
        )}
      </div>

      {data.prompt ? (
        <figcaption className="border-t border-border/60 px-3 py-2 text-xs text-muted-foreground">
          <T>
            “<Var>{data.prompt}</Var>”
          </T>
        </figcaption>
      ) : null}
    </figure>
  );
}

function InlineAudioCard({ data }: { readonly data: OpenBotInlineMediaCardData }) {
  const gt = useGT();
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(data.durationSeconds ?? 0);
  const [speed, setSpeed] = useState<(typeof PLAYBACK_SPEEDS)[number]>(1);

  const src = safeMediaUrl(data.src);
  const peaks = data.peaks && data.peaks.length > 0 ? data.peaks : null;
  const progress = duration > 0 ? Math.min(1, Math.max(0, time / duration)) : 0;

  const togglePlay = () => {
    const el = audioRef.current;
    if (!el) return;
    if (el.paused) void el.play().catch(() => undefined);
    else el.pause();
  };

  const cycleSpeed = () => {
    const next =
      PLAYBACK_SPEEDS[(PLAYBACK_SPEEDS.indexOf(speed) + 1) % PLAYBACK_SPEEDS.length] ?? 1;
    setSpeed(next);
    if (audioRef.current) audioRef.current.playbackRate = next;
  };

  return (
    <div className="flex w-full max-w-md flex-col gap-2 rounded-xl border border-border/80 bg-card px-3 py-2.5 text-sm">
      {src ? (
        <audio
          ref={audioRef}
          src={src}
          preload="metadata"
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          onLoadedMetadata={(event) => {
            const dur = event.currentTarget.duration;
            if (Number.isFinite(dur) && dur > 0) setDuration(dur);
          }}
        />
      ) : null}

      <div className="flex items-center gap-2.5">
        <Button
          type="button"
          size="icon-xs"
          disabled={!src}
          aria-label={playing ? gt`Pause audio` : gt`Play audio`}
          onClick={togglePlay}
        >
          {playing ? <PauseIcon aria-hidden /> : <PlayIcon aria-hidden />}
        </Button>

        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {data.title ? (
            <span className="truncate text-xs font-medium text-foreground">{data.title}</span>
          ) : null}
          {peaks ? (
            <div
              className="flex h-7 items-center gap-0.5"
              role="slider"
              tabIndex={0}
              aria-label={gt`Audio playback position`}
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(time)}
              onClick={(event) => {
                if (!duration || !audioRef.current) return;
                const rect = event.currentTarget.getBoundingClientRect();
                const share = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
                audioRef.current.currentTime = share * duration;
                setTime(share * duration);
              }}
            >
              {peaks.map((peak, idx) => {
                const played = (idx + 0.5) / peaks.length <= progress;
                const heightPct = Math.max(18, Math.min(100, Math.round(peak * 100)));
                const barKey = `bar-${Math.round((idx / peaks.length) * 1000)}-${peak}`;
                return (
                  <span
                    key={barKey}
                    className={
                      played
                        ? "flex-1 rounded-full bg-primary transition-colors"
                        : "flex-1 rounded-full bg-muted-foreground/30 transition-colors"
                    }
                    style={{ height: `${heightPct}%` }}
                  />
                );
              })}
            </div>
          ) : (
            <input
              type="range"
              aria-label={gt`Audio playback position`}
              min={0}
              max={duration || 1}
              step={0.1}
              value={time}
              disabled={!src}
              onChange={(event) => {
                const next = Number(event.target.value);
                setTime(next);
                if (audioRef.current) audioRef.current.currentTime = next;
              }}
              className="h-1.5 w-full accent-primary"
            />
          )}
        </div>

        <span className="shrink-0 font-mono text-2xs tabular-nums text-muted-foreground">
          {formatClock(playing ? time : duration)}
        </span>

        <Button
          type="button"
          size="xs"
          variant="secondary"
          aria-label={gt`Playback speed`}
          onClick={cycleSpeed}
        >
          {speed}×
        </Button>

        {src ? (
          <a
            href={src}
            download={data.title ?? true}
            aria-label={gt`Download audio`}
            className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <DownloadIcon className="size-3.5" aria-hidden />
          </a>
        ) : null}
      </div>
    </div>
  );
}

export function InlineMediaCard({ data }: { readonly data: OpenBotInlineMediaCardData }) {
  switch (data.mediaKind) {
    case "image":
      return <ImageGenerationCard data={data} />;
    case "video":
      return <VideoGenerationCard data={data} />;
    case "audio":
      return <InlineAudioCard data={data} />;
  }
}

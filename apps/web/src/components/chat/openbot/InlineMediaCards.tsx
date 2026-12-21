import { T, useGT } from "gt-react";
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
}

const PLAYBACK_SPEEDS = [1, 1.5, 2, 0.5] as const;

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

function InlineImageCard({ data }: { readonly data: OpenBotInlineMediaCardData }) {
  const gt = useGT();
  const [lightbox, setLightbox] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [dimensions, setDimensions] = useState<{ width: number; height: number } | null>(null);

  const src = safeMediaUrl(data.src);
  const isGenerating = data.status === "generating";
  const isFailed =
    data.status === "failed" ||
    data.status === "interrupted" ||
    imgError ||
    (!isGenerating && !src);

  const metaParts = [
    dimensions ? `${dimensions.width}×${dimensions.height}` : data.resolution,
    data.aspectRatio,
  ].filter((part): part is string => Boolean(part));

  return (
    <figure className="m-0 flex w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border/80 bg-card text-sm">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {data.title ? (
            <span className="truncate text-xs font-medium text-foreground">{data.title}</span>
          ) : null}
          {data.status ? (
            <Badge
              size="sm"
              variant={
                data.status === "completed"
                  ? "success"
                  : data.status === "failed" || data.status === "interrupted"
                    ? "error"
                    : "info"
              }
            >
              {data.status}
            </Badge>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {src && !isFailed ? (
            <>
              <a
                href={src}
                download={data.title ?? true}
                aria-label={gt`Download image`}
                className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <DownloadIcon className="size-3.5" aria-hidden />
              </a>
              <Button
                type="button"
                size="icon-xs"
                variant="ghost"
                aria-label={gt`Expand image`}
                onClick={() => setLightbox(true)}
              >
                <Maximize2Icon aria-hidden />
              </Button>
            </>
          ) : null}
        </div>
      </header>

      <div className="relative bg-muted/20">
        {isGenerating ? (
          <div className="flex h-48 items-center justify-center gap-2 text-xs text-muted-foreground">
            <Spinner className="size-4" />
            <T>Generating image…</T>
          </div>
        ) : isFailed ? (
          <div className="flex items-center gap-2 p-4 text-xs text-destructive" role="alert">
            <AlertTriangleIcon className="size-4 shrink-0" aria-hidden />
            <span>{data.error ?? gt`Image preview unavailable.`}</span>
          </div>
        ) : (
          <button
            type="button"
            className="block w-full cursor-zoom-in"
            onClick={() => setLightbox(true)}
          >
            <img
              src={src}
              alt={data.prompt ?? data.title ?? ""}
              className="max-h-96 w-full object-contain"
              onLoad={(event) => {
                const img = event.currentTarget;
                if (img.naturalWidth > 0 && img.naturalHeight > 0) {
                  setDimensions({ width: img.naturalWidth, height: img.naturalHeight });
                }
              }}
              onError={() => setImgError(true)}
            />
          </button>
        )}
      </div>

      {data.prompt || metaParts.length > 0 ? (
        <figcaption className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 px-3 py-2 text-xs text-muted-foreground">
          {data.prompt ? <span className="line-clamp-2 flex-1">{data.prompt}</span> : <span />}
          {metaParts.length > 0 ? (
            <span className="shrink-0 font-mono text-2xs">{metaParts.join(" · ")}</span>
          ) : null}
        </figcaption>
      ) : null}

      {lightbox && src ? (
        <Dialog open onOpenChange={setLightbox}>
          <DialogPopup className="sm:max-w-5xl">
            <DialogHeader>
              <DialogTitle>{data.title ?? ""}</DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <img
                src={src}
                alt={data.prompt ?? data.title ?? ""}
                className="max-h-[75vh] w-full rounded-lg object-contain"
              />
            </DialogPanel>
          </DialogPopup>
        </Dialog>
      ) : null}
    </figure>
  );
}

function InlineVideoCard({ data }: { readonly data: OpenBotInlineMediaCardData }) {
  const gt = useGT();
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(data.durationSeconds ?? 0);
  const [speed, setSpeed] = useState<(typeof PLAYBACK_SPEEDS)[number]>(1);
  const [failed, setFailed] = useState(false);

  const src = safeMediaUrl(data.src);
  const isGenerating = data.status === "generating";
  const hasError =
    data.status === "failed" || data.status === "interrupted" || failed || (!isGenerating && !src);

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
    <figure className="m-0 flex w-full max-w-xl flex-col overflow-hidden rounded-xl border border-border/80 bg-card text-sm">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 bg-muted/30 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <FilmIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {data.title ? (
            <span className="truncate text-xs font-medium text-foreground">{data.title}</span>
          ) : null}
          {data.status ? (
            <Badge
              size="sm"
              variant={
                data.status === "completed"
                  ? "success"
                  : data.status === "failed" || data.status === "interrupted"
                    ? "error"
                    : "info"
              }
            >
              {data.status}
            </Badge>
          ) : null}
        </div>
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
      </header>

      <div className="relative bg-black/90">
        {isGenerating ? (
          <div className="flex h-48 items-center justify-center gap-2 bg-muted/20 text-xs text-muted-foreground">
            <Spinner className="size-4" />
            <T>Generating video…</T>
          </div>
        ) : hasError ? (
          <div
            className="flex items-center justify-between gap-2 bg-card p-4 text-xs text-destructive"
            role="alert"
          >
            <span className="inline-flex items-center gap-2">
              <AlertTriangleIcon className="size-4 shrink-0" aria-hidden />
              {data.error ?? gt`Video playback unavailable.`}
            </span>
            {src ? (
              <Button type="button" size="xs" variant="outline" onClick={() => setFailed(false)}>
                <RotateCcwIcon aria-hidden />
                <T>Retry</T>
              </Button>
            ) : null}
          </div>
        ) : (
          <>
            <video
              ref={videoRef}
              src={src}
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
                const dur = event.currentTarget.duration;
                if (Number.isFinite(dur) && dur > 0) setDuration(dur);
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
                max={duration || 1}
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
                {formatClock(time)} / {formatClock(duration)}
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
          {data.prompt}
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
      return <InlineImageCard data={data} />;
    case "video":
      return <InlineVideoCard data={data} />;
    case "audio":
      return <InlineAudioCard data={data} />;
  }
}

import { T, useGT } from "gt-react";
import { CheckIcon, CopyIcon, DownloadIcon, ImageIcon, Share2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { create } from "zustand";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";

export type OpenBotShareCardTarget =
  | {
      readonly kind: "bot";
      readonly name: string;
      readonly title: string;
      readonly avatarHue?: number | null | undefined;
      readonly modelLabel?: string | null | undefined;
    }
  | {
      readonly kind: "channel";
      readonly name: string;
      readonly title: string;
      readonly memberNames: readonly string[];
    }
  | {
      readonly kind: "dashboard";
      readonly label: string;
      readonly cardCount: number;
      readonly highlights: readonly string[];
    };

interface ShareCardStoreState {
  readonly target: OpenBotShareCardTarget | null;
  readonly session: number;
}

const useOpenBotShareCardStore = create<ShareCardStoreState>(() => ({
  target: null,
  session: 0,
}));

export function openOpenBotShareCard(target: OpenBotShareCardTarget): void {
  useOpenBotShareCardStore.setState((state) => ({
    target,
    session: state.session + 1,
  }));
}

function closeOpenBotShareCard(): void {
  useOpenBotShareCardStore.setState((state) => ({ ...state, target: null }));
}

const CARD_WIDTH = 1200;
const CARD_HEIGHT = 630;
// Centered left-half geometry: 510px body + 250px ground shadow centered at x=300.
const AVATAR_CENTER_X = 45 + 510 / 2;
const AVATAR_CENTER_Y = 278;
const SHADOW_CENTER_X = 175 + 250 / 2;
const SHADOW_CENTER_Y = 544;

function clampHue(hue: number | null | undefined, fallbackSeed: string): number {
  if (typeof hue === "number" && Number.isFinite(hue)) {
    return ((hue % 360) + 360) % 360;
  }
  let hash = 2166136261;
  for (let index = 0; index < fallbackSeed.length; index += 1) {
    hash ^= fallbackSeed.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return Math.abs(hash) % 360;
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  width: number,
  height: number,
  radius: number,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, width, height, radius);
  ctx.closePath();
}

function drawHexagon(
  ctx: CanvasRenderingContext2D,
  centerX: number,
  centerY: number,
  radius: number,
) {
  ctx.beginPath();
  for (let index = 0; index < 6; index += 1) {
    const angle = (Math.PI / 3) * index - Math.PI / 2;
    const x = centerX + radius * Math.cos(angle);
    const y = centerY + radius * Math.sin(angle);
    if (index === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
}

function drawWrappedText(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  startY: number,
  maxWidth: number,
  lineHeight: number,
  maxLines: number,
): number {
  const words = text.trim().split(/\s+/u).filter(Boolean);
  if (words.length === 0) return startY;
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      line = candidate;
    } else {
      if (line) lines.push(line);
      line = word;
      if (lines.length >= maxLines) break;
    }
  }
  if (line && lines.length < maxLines) lines.push(line);
  let y = startY;
  for (let index = 0; index < lines.length; index += 1) {
    const textLine =
      index === maxLines - 1 && words.length > lines.join(" ").split(/\s+/u).length
        ? `${lines[index]!.slice(0, Math.max(1, lines[index]!.length - 1))}…`
        : lines[index]!;
    ctx.fillText(textLine, x, y);
    y += lineHeight;
  }
  return y;
}

function renderShareCardCanvas(canvas: HTMLCanvasElement, target: OpenBotShareCardTarget): void {
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const hue =
    target.kind === "bot"
      ? clampHue(target.avatarHue, target.name)
      : target.kind === "channel"
        ? clampHue(null, target.name)
        : clampHue(220, target.label);

  // Soft warm/cool ambient canvas background
  const bg = ctx.createLinearGradient(0, 0, CARD_WIDTH, CARD_HEIGHT);
  bg.addColorStop(0, `hsl(${hue} 42% 96%)`);
  bg.addColorStop(1, `hsl(${(hue + 28) % 360} 36% 91%)`);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  // Subtle decorative left-half backdrop glow
  const glow = ctx.createRadialGradient(
    AVATAR_CENTER_X,
    AVATAR_CENTER_Y,
    24,
    AVATAR_CENTER_X,
    AVATAR_CENTER_Y,
    280,
  );
  glow.addColorStop(0, `hsla(${hue} 78% 62% / 0.28)`);
  glow.addColorStop(1, `hsla(${hue} 78% 62% / 0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 620, CARD_HEIGHT);

  // Centered ground shadow beneath the avatar emblem.
  ctx.save();
  ctx.fillStyle = `hsla(${hue} 42% 22% / 0.18)`;
  ctx.beginPath();
  ctx.ellipse(SHADOW_CENTER_X, SHADOW_CENTER_Y, 125, 22, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  // Centered hexagon avatar emblem.
  ctx.save();
  const hexGrad = ctx.createLinearGradient(
    AVATAR_CENTER_X - 180,
    AVATAR_CENTER_Y - 190,
    AVATAR_CENTER_X + 180,
    AVATAR_CENTER_Y + 190,
  );
  hexGrad.addColorStop(0, `hsl(${hue} 72% 58%)`);
  hexGrad.addColorStop(1, `hsl(${(hue + 22) % 360} 68% 44%)`);
  drawHexagon(ctx, AVATAR_CENTER_X, AVATAR_CENTER_Y, 195);
  ctx.fillStyle = hexGrad;
  ctx.fill();
  ctx.lineWidth = 6;
  ctx.strokeStyle = "rgba(255,255,255,0.45)";
  ctx.stroke();

  if (target.kind === "bot") {
    // Stylized Bloub face keeps public share cards free of private uploaded photos.
    ctx.fillStyle = "#141418";
    ctx.beginPath();
    ctx.arc(AVATAR_CENTER_X - 52, AVATAR_CENTER_Y - 12, 18, 0, Math.PI * 2);
    ctx.arc(AVATAR_CENTER_X + 52, AVATAR_CENTER_Y - 12, 18, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(255,255,255,0.85)";
    ctx.beginPath();
    ctx.arc(AVATAR_CENTER_X - 58, AVATAR_CENTER_Y - 18, 6, 0, Math.PI * 2);
    ctx.arc(AVATAR_CENTER_X + 46, AVATAR_CENTER_Y - 18, 6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "#141418";
    ctx.lineWidth = 10;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.arc(AVATAR_CENTER_X, AVATAR_CENTER_Y + 18, 34, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
  } else {
    const glyph = target.kind === "channel" ? "#" : "⊞";
    ctx.fillStyle = "rgba(255,255,255,0.95)";
    ctx.font = '700 148px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(glyph, AVATAR_CENTER_X, AVATAR_CENTER_Y + 6);
  }
  ctx.restore();

  // Right-half typography & metadata
  const textX = 600;
  const maxWidth = 540;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";

  const eyebrow =
    target.kind === "bot" ? "AGENT" : target.kind === "channel" ? "CHANNEL" : "DASHBOARD";
  ctx.fillStyle = `hsl(${hue} 58% 36%)`;
  ctx.font = '600 22px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
  ctx.fillText(eyebrow, textX, 176);

  const heading =
    target.kind === "bot"
      ? target.name
      : target.kind === "channel"
        ? `#${target.name}`
        : target.label;
  ctx.fillStyle = "#111827";
  ctx.font = '700 60px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
  let cursorY = drawWrappedText(ctx, heading, textX, 250, maxWidth, 68, 2);

  // Leave the role line blank when the title is missing so private instructions never leak.
  const subtitle =
    target.kind === "bot"
      ? target.title.trim()
      : target.kind === "channel"
        ? target.title.trim()
        : `${target.cardCount} dashboard cards`;
  if (subtitle.length > 0) {
    ctx.fillStyle = "#4b5563";
    ctx.font = '500 30px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    cursorY = drawWrappedText(ctx, subtitle, textX, cursorY + 18, maxWidth, 40, 2);
  }

  // Detail pills
  const pills: string[] =
    target.kind === "bot"
      ? target.modelLabel
        ? [target.modelLabel]
        : []
      : target.kind === "channel"
        ? target.memberNames.slice(0, 4)
        : target.highlights.slice(0, 3);

  if (pills.length > 0) {
    let pillX = textX;
    let pillY = Math.max(cursorY + 34, 386);
    ctx.font = '500 22px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
    for (const pill of pills) {
      const label = pill.length > 24 ? `${pill.slice(0, 23)}…` : pill;
      const width = ctx.measureText(label).width + 32;
      if (pillX + width > textX + maxWidth) {
        pillX = textX;
        pillY += 50;
      }
      if (pillY > 520) break;
      drawRoundedRect(ctx, pillX, pillY - 30, width, 40, 20);
      ctx.fillStyle = "rgba(255,255,255,0.75)";
      ctx.fill();
      ctx.strokeStyle = `hsla(${hue} 40% 45% / 0.25)`;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = "#1f2937";
      ctx.fillText(label, pillX + 16, pillY - 3);
      pillX += width + 12;
    }
  }

  // Footer brand mark
  ctx.fillStyle = "#6b7280";
  ctx.font = '600 22px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
  ctx.fillText("Bud Code · OpenBot", textX, 574);
}

function shareSummaryText(target: OpenBotShareCardTarget): string {
  if (target.kind === "bot") {
    return [target.name, target.title.trim(), target.modelLabel?.trim()].filter(Boolean).join(": ");
  }
  if (target.kind === "channel") {
    const members = target.memberNames.length > 0 ? ` (${target.memberNames.join(", ")})` : "";
    return `#${target.name}${target.title.trim() ? `: ${target.title.trim()}` : ""}${members}`;
  }
  const top = target.highlights.slice(0, 4).join(" · ");
  return `${target.label} (${target.cardCount})${top ? `: ${top}` : ""}`;
}

function shareFileSlug(target: OpenBotShareCardTarget): string {
  const raw =
    target.kind === "bot"
      ? target.name
      : target.kind === "channel"
        ? `channel-${target.name}`
        : `dashboard-${target.label}`;
  const slug = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
  return `${slug || "openbot"}-share-card.png`;
}

export function OpenBotShareCardHost() {
  const target = useOpenBotShareCardStore((state) => state.target);
  const session = useOpenBotShareCardStore((state) => state.session);
  if (!target) return null;
  return <OpenBotShareCardDialog key={session} target={target} onClose={closeOpenBotShareCard} />;
}

function OpenBotShareCardDialog({
  target,
  onClose,
}: {
  readonly target: OpenBotShareCardTarget;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [copyingImage, setCopyingImage] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Summary copied` }),
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Renders the share card bitmap onto the preview HTMLCanvasElement whenever target changes.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    renderShareCardCanvas(canvas, target);
  }, [target]);

  const toPngBlob = async (): Promise<Blob | null> => {
    const canvas = canvasRef.current;
    if (!canvas) return null;
    return await new Promise<Blob | null>((resolve) => {
      canvas.toBlob((blob) => resolve(blob), "image/png");
    });
  };

  const copyCardImage = async () => {
    setCopyingImage(true);
    const blob = await toPngBlob();
    if (!blob) {
      setCopyingImage(false);
      toastManager.add({ type: "error", title: gt`Could not render share card image` });
      return;
    }
    const desktopWrite = window.desktopBridge?.writeClipboardPng;
    if (desktopWrite) {
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const ok = await desktopWrite(bytes)
        .then(() => true)
        .catch(() => false);
      setCopyingImage(false);
      toastManager.add(
        ok
          ? { type: "success", title: gt`Share card image copied` }
          : { type: "error", title: gt`Could not copy share card image` },
      );
      return;
    }
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      const ok = await navigator.clipboard
        .write([new ClipboardItem({ "image/png": blob })])
        .then(() => true)
        .catch(() => false);
      setCopyingImage(false);
      toastManager.add(
        ok
          ? { type: "success", title: gt`Share card image copied` }
          : { type: "error", title: gt`Could not copy share card image` },
      );
      return;
    }
    setCopyingImage(false);
    toastManager.add({
      type: "error",
      title: gt`Image clipboard is not supported in this browser`,
    });
  };

  const downloadCardPng = async () => {
    const blob = await toPngBlob();
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = shareFileSlug(target);
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            <span className="flex items-center gap-2">
              <Share2Icon className="size-4" aria-hidden />
              <T>Share card</T>
            </span>
          </DialogTitle>
          <DialogDescription>
            <T>
              Export a clean summary card to share with your team without exposing private prompts
              or instructions.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="overflow-hidden rounded-xl border border-border/80 bg-muted/20 shadow-xs">
            <canvas
              ref={canvasRef}
              width={CARD_WIDTH}
              height={CARD_HEIGHT}
              className="block aspect-[1200/630] w-full"
              aria-label={gt`Share card preview`}
            />
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => copyToClipboard(shareSummaryText(target))}
          >
            {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
            <T>Copy summary</T>
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={copyingImage}
            onClick={() => void copyCardImage()}
          >
            <ImageIcon aria-hidden />
            <T>Copy image</T>
          </Button>
          <Button type="button" onClick={() => void downloadCardPng()}>
            <DownloadIcon aria-hidden />
            <T>Download PNG</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

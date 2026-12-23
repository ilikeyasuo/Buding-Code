import { formatCount, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { T, useGT } from "gt-react";
import { CopyIcon, DownloadIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { toastManager } from "../ui/toast";
import { heatLevel, heatmapWeeks, isKnownUsageProvider, type ProfileStats } from "./profileStats";
import { PROVIDER_PRESENTATION } from "./usageProviders";

const SHARE_WIDTH = 1200;
const SHARE_HEIGHT = 690;

const HEAT_FILL_COLORS: readonly string[] = [
  "rgba(148, 163, 184, 0.16)",
  "rgba(59, 130, 246, 0.35)",
  "rgba(59, 130, 246, 0.56)",
  "rgba(59, 130, 246, 0.78)",
  "rgba(59, 130, 246, 1)",
];

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("Failed to read image"));
    reader.readAsDataURL(blob);
  });
}

export interface ProfileShareLabels {
  readonly heading: string;
  readonly tokensLabel: string;
  readonly messagesLabel: string;
  readonly streakLabel: string;
  readonly activeDaysLabel: string;
  readonly topProviderLabel: string;
  readonly topModelLabel: string;
  readonly costLabel: string;
  readonly daysUnit: string;
}

export async function renderProfileActivityPng(
  stats: ProfileStats,
  locale: string,
  labels: ProfileShareLabels,
): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = SHARE_WIDTH;
  canvas.height = SHARE_HEIGHT;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Canvas rendering is unavailable");
  }

  // Dark neutral card surface for crisp sharing
  ctx.fillStyle = "#0f1115";
  ctx.fillRect(0, 0, SHARE_WIDTH, SHARE_HEIGHT);

  const grad = ctx.createRadialGradient(140, 80, 20, 140, 80, 560);
  grad.addColorStop(0, "rgba(59, 130, 246, 0.16)");
  grad.addColorStop(1, "rgba(15, 17, 21, 0)");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, SHARE_WIDTH, SHARE_HEIGHT);

  ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
  ctx.lineWidth = 2;
  ctx.strokeRect(24, 24, SHARE_WIDTH - 48, SHARE_HEIGHT - 48);

  // Title
  ctx.fillStyle = "#f8fafc";
  ctx.font = "600 34px system-ui, -apple-system, sans-serif";
  ctx.fillText(labels.heading, 64, 96);

  // 4 metric tiles
  const tiles = [
    { label: labels.tokensLabel, value: formatTokens(stats.tokens, locale) },
    { label: labels.messagesLabel, value: formatCount(stats.messages, locale) },
    {
      label: labels.streakLabel,
      value: `${formatCount(stats.longestStreak, locale)} ${labels.daysUnit}`,
    },
    {
      label: labels.activeDaysLabel,
      value: `${formatCount(stats.activeDays, locale)} ${labels.daysUnit}`,
    },
  ];
  const tileW = 252;
  const tileGap = 21;
  tiles.forEach((tile, index) => {
    const x = 64 + index * (tileW + tileGap);
    const y = 132;
    ctx.fillStyle = "rgba(255, 255, 255, 0.045)";
    ctx.fillRect(x, y, tileW, 114);
    ctx.strokeStyle = "rgba(255, 255, 255, 0.08)";
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, tileW, 114);

    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 18px system-ui, -apple-system, sans-serif";
    ctx.fillText(tile.label, x + 20, y + 36);

    ctx.fillStyle = "#f8fafc";
    ctx.font = "700 34px system-ui, -apple-system, sans-serif";
    ctx.fillText(tile.value, x + 20, y + 86);
  });

  // Heatmap
  const weeks = heatmapWeeks(stats.days);
  const maxTokens = Math.max(0, ...stats.days.map((day) => day.tokens));
  const maxMessages = Math.max(0, ...stats.days.map((day) => day.messages));
  const gridLeft = 64;
  const gridTop = 282;
  const availableW = SHARE_WIDTH - 128;
  const cols = Math.max(1, weeks.length);
  const gap = 4;
  const cell = Math.min(22, Math.max(6, Math.floor((availableW - (cols - 1) * gap) / cols)));

  weeks.forEach((week, colIndex) => {
    week.forEach((day, rowIndex) => {
      if (!day) return;
      const level = heatLevel(day, maxTokens, maxMessages);
      ctx.fillStyle = HEAT_FILL_COLORS[level] ?? HEAT_FILL_COLORS[0]!;
      const x = gridLeft + colIndex * (cell + gap);
      const y = gridTop + rowIndex * (cell + gap);
      ctx.fillRect(x, y, cell, cell);
    });
  });

  // Insights footer
  const footerY = 530;
  const topProvider = stats.providers[0];
  const topModel = stats.models[0];
  const insights = [
    topProvider
      ? {
          label: labels.topProviderLabel,
          value: isKnownUsageProvider(topProvider.provider)
            ? PROVIDER_PRESENTATION[topProvider.provider].label
            : topProvider.provider,
        }
      : null,
    topModel ? { label: labels.topModelLabel, value: topModel.model } : null,
    stats.cost !== null ? { label: labels.costLabel, value: formatUsd(stats.cost, locale) } : null,
  ].filter((item): item is { label: string; value: string } => item !== null);

  insights.forEach((item, index) => {
    const x = 64 + index * 365;
    ctx.fillStyle = "#94a3b8";
    ctx.font = "500 18px system-ui, -apple-system, sans-serif";
    ctx.fillText(item.label, x, footerY);

    ctx.fillStyle = "#f8fafc";
    ctx.font = "600 24px system-ui, -apple-system, sans-serif";
    const truncated = item.value.length > 26 ? `${item.value.slice(0, 25)}…` : item.value;
    ctx.fillText(truncated, x, footerY + 34);
  });

  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Could not encode PNG"));
    }, "image/png");
  });
}

async function copyImageBlob(blob: Blob): Promise<boolean> {
  try {
    if (typeof ClipboardItem === "undefined" || !navigator.clipboard?.write) return false;
    await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })]);
    return true;
  } catch {
    return false;
  }
}

export function ProfileShareDialog({
  open,
  onOpenChange,
  createImage,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly createImage: () => Promise<Blob>;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const stableCreateImage = useStableCallback(createImage);
  const [image, setImage] = useState<{ readonly blob: Blob; readonly url: string } | null>(null);
  const [failed, setFailed] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- generates the shareable PNG snapshot when the dialog opens
  useEffect(() => {
    if (!open) return;
    let disposed = false;
    void stableCreateImage()
      .then(async (blob) => {
        const url = await blobToDataUrl(blob);
        if (!disposed) {
          setImage({ blob, url });
          setFailed(false);
        }
      })
      .catch(() => {
        if (!disposed) {
          setImage(null);
          setFailed(true);
        }
      });
    return () => {
      disposed = true;
    };
  }, [open, stableCreateImage]);

  const handleCopy = async () => {
    if (!image) return;
    const copied = await copyImageBlob(image.blob);
    toastManager.add({
      type: copied ? "success" : "error",
      title: copied ? gt`Activity image copied` : gt`Could not copy activity image.`,
    });
  };

  const handleDownload = () => {
    if (!image) return;
    const url = URL.createObjectURL(image.blob);
    const link = ownerWindow.document.createElement("a");
    link.href = url;
    link.download = "t3-code-activity.png";
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            <T>Share activity</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          {image ? (
            <img
              src={image.url}
              alt={gt`Activity summary preview`}
              className="block w-full rounded-lg border border-border shadow-sm"
            />
          ) : (
            <div className="grid aspect-[1200/690] place-items-center rounded-lg border border-border bg-muted/30">
              {failed ? (
                <p role="alert" className="text-sm text-destructive">
                  <T>Could not generate activity image.</T>
                </p>
              ) : (
                <p role="status" className="text-sm text-muted-foreground">
                  <T>Generating preview…</T>
                </p>
              )}
            </div>
          )}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={!image} onClick={() => void handleCopy()}>
            <CopyIcon className="size-4" aria-hidden="true" />
            <T>Copy image</T>
          </Button>
          <Button disabled={!image} onClick={handleDownload}>
            <DownloadIcon className="size-4" aria-hidden="true" />
            <T>Download PNG</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

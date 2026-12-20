import { QrCode } from "@t3tools/shared/qrCode";
import { memo, useMemo } from "react";
import { Image, View } from "nitro-ui-renderer";

import { svgImageLoaderFor } from "../../ui/RemoteImage.tsx";

export type QrErrorCorrectionLevel = "L" | "M" | "Q" | "H";

const ERROR_CORRECTION_LEVELS = {
  L: QrCode.Ecc.LOW,
  M: QrCode.Ecc.MEDIUM,
  Q: QrCode.Ecc.QUARTILE,
  H: QrCode.Ecc.HIGH,
} as const;

export function buildQrSvgDataUri(
  value: string,
  size = 200,
  marginSize = 2,
  level: QrErrorCorrectionLevel = "L",
): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const qrCode = QrCode.encodeText(trimmed, ERROR_CORRECTION_LEVELS[level]);
    const commands: string[] = [];
    for (let y = 0; y < qrCode.size; y += 1) {
      let runStart = -1;
      for (let x = 0; x <= qrCode.size; x += 1) {
        const isDark = x < qrCode.size && qrCode.getModule(x, y);
        if (isDark) {
          if (runStart === -1) runStart = x;
          continue;
        }
        if (runStart === -1) continue;
        commands.push(
          `M${runStart + marginSize} ${y + marginSize}h${x - runStart}v1H${runStart + marginSize}z`,
        );
        runStart = -1;
      }
    }
    const viewBoxSize = qrCode.size + marginSize * 2;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewBoxSize} ${viewBoxSize}" width="${size}" height="${size}" shape-rendering="crispEdges"><rect width="${viewBoxSize}" height="${viewBoxSize}" fill="#ffffff"/><path d="${commands.join("")}" fill="#000000"/></svg>`;
    return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
  } catch {
    return null;
  }
}

export const OpenBotQrCode = memo(function OpenBotQrCode({
  value,
  size = 200,
  marginSize = 2,
  level = "L",
}: {
  readonly value: string;
  readonly size?: number;
  readonly marginSize?: number;
  readonly level?: QrErrorCorrectionLevel;
}) {
  const loader = useMemo(() => {
    const uri = buildQrSvgDataUri(value, size, marginSize, level);
    return uri ? svgImageLoaderFor(uri, Math.max(480, Math.round(size * 3))) : null;
  }, [value, size, marginSize, level]);

  if (!loader) return null;

  return (
    <View
      layout={{ alignSelf: "flex-start", padding: 10 }}
      style={{ background: "#ffffff", cornerRadius: 12 }}
    >
      <Image image={loader} resizeMode="contain" layout={{ width: size, height: size }} />
    </View>
  );
});

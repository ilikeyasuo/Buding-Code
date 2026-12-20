import { QrCode } from "@t3tools/shared/qrCode";
import { memo, useMemo } from "react";
import { View } from "react-native";
import Svg, { Path, Rect } from "react-native-svg";

export type QrErrorCorrectionLevel = "L" | "M" | "Q" | "H";

const ERROR_CORRECTION_LEVELS = {
  L: QrCode.Ecc.LOW,
  M: QrCode.Ecc.MEDIUM,
  Q: QrCode.Ecc.QUARTILE,
  H: QrCode.Ecc.HIGH,
} as const;

export function buildQrPathData(
  value: string,
  marginSize = 2,
  level: QrErrorCorrectionLevel = "L",
): { readonly viewBoxSize: number; readonly pathData: string } | null {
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
    return {
      viewBoxSize: qrCode.size + marginSize * 2,
      pathData: commands.join(""),
    };
  } catch {
    return null;
  }
}

export const OpenBotQrCode = memo(function OpenBotQrCode({
  value,
  size = 200,
  marginSize = 2,
  level = "L",
  accessibilityLabel,
}: {
  readonly value: string;
  readonly size?: number;
  readonly marginSize?: number;
  readonly level?: QrErrorCorrectionLevel;
  readonly accessibilityLabel?: string;
}) {
  const encoded = useMemo(
    () => buildQrPathData(value, marginSize, level),
    [value, marginSize, level],
  );
  if (!encoded) return null;
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={accessibilityLabel}
      className="self-start overflow-hidden rounded-xl bg-white p-2.5"
    >
      <Svg width={size} height={size} viewBox={`0 0 ${encoded.viewBoxSize} ${encoded.viewBoxSize}`}>
        <Rect width={encoded.viewBoxSize} height={encoded.viewBoxSize} fill="#ffffff" />
        <Path d={encoded.pathData} fill="#000000" />
      </Svg>
    </View>
  );
});

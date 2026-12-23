import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { msg, useMessages } from "gt-react-native";
import { Fragment, useRef, useState, type RefObject } from "react";
import { ScrollView, Share, View } from "react-native";
import Svg, {
  Circle,
  Defs,
  Ellipse,
  LinearGradient,
  Path,
  Polygon,
  Rect,
  Stop,
  Text as SvgText,
} from "react-native-svg";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { Sheet } from "../../components/ui/Sheet";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";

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

function escapeXml(raw: string): string {
  return raw
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function shareTargetMeta(target: OpenBotShareCardTarget) {
  const hue =
    target.kind === "bot"
      ? clampHue(target.avatarHue, target.name)
      : target.kind === "channel"
        ? clampHue(null, target.name)
        : clampHue(220, target.label);
  const eyebrow =
    target.kind === "bot" ? "AGENT" : target.kind === "channel" ? "CHANNEL" : "DASHBOARD";
  const heading =
    target.kind === "bot"
      ? target.name
      : target.kind === "channel"
        ? `#${target.name}`
        : target.label;
  const subtitle =
    target.kind === "bot"
      ? target.title.trim()
      : target.kind === "channel"
        ? target.title.trim()
        : `${target.cardCount} dashboard cards`;
  const pills: readonly string[] =
    target.kind === "bot"
      ? target.modelLabel
        ? [target.modelLabel]
        : []
      : target.kind === "channel"
        ? target.memberNames.slice(0, 4)
        : target.highlights.slice(0, 3);
  return { hue, eyebrow, heading, subtitle, pills };
}

export function openBotShareSummaryText(target: OpenBotShareCardTarget): string {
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

export function openBotShareFileSlug(target: OpenBotShareCardTarget, ext: "svg" | "png"): string {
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
  return `${slug || "openbot"}-share-card.${ext}`;
}

function hexagonPoints(cx: number, cy: number, radius: number): string {
  const pts: string[] = [];
  for (let i = 0; i < 6; i += 1) {
    const angle = (Math.PI / 3) * i - Math.PI / 2;
    pts.push(
      `${(cx + radius * Math.cos(angle)).toFixed(1)},${(cy + radius * Math.sin(angle)).toFixed(1)}`,
    );
  }
  return pts.join(" ");
}

export function buildOpenBotShareCardSvg(target: OpenBotShareCardTarget): string {
  const { hue, eyebrow, heading, subtitle, pills } = shareTargetMeta(target);
  const cx = 300;
  const cy = 278;
  const hex = hexagonPoints(cx, cy, 195);
  const hue2 = (hue + 26) % 360;
  const emblemInner =
    target.kind === "bot"
      ? `<circle cx="${cx - 52}" cy="${cy - 12}" r="18" fill="#141418"/>
         <circle cx="${cx + 52}" cy="${cy - 12}" r="18" fill="#141418"/>
         <circle cx="${cx - 58}" cy="${cy - 18}" r="6" fill="rgba(255,255,255,0.85)"/>
         <circle cx="${cx + 46}" cy="${cy - 18}" r="6" fill="rgba(255,255,255,0.85)"/>
         <path d="M ${cx - 30} ${cy + 28} Q ${cx} ${cy + 58} ${cx + 30} ${cy + 28}" fill="none" stroke="#141418" stroke-width="10" stroke-linecap="round"/>`
      : `<text x="${cx}" y="${cy + 52}" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="148" font-weight="700" fill="rgba(255,255,255,0.95)">${target.kind === "channel" ? "#" : "⊞"}</text>`;

  let pillX = 600;
  let pillY = 410;
  const pillEls: string[] = [];
  for (const pill of pills) {
    const label = pill.length > 22 ? `${pill.slice(0, 21)}…` : pill;
    const width = Math.max(96, label.length * 13 + 32);
    if (pillX + width > 1140) {
      pillX = 600;
      pillY += 50;
    }
    if (pillY > 520) break;
    pillEls.push(
      `<rect x="${pillX}" y="${pillY - 30}" width="${width}" height="40" rx="20" fill="rgba(255,255,255,0.78)" stroke="hsla(${hue},40%,45%,0.25)" stroke-width="1.5"/>` +
        `<text x="${pillX + 16}" y="${pillY - 3}" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="22" font-weight="500" fill="#1f2937">${escapeXml(label)}</text>`,
    );
    pillX += width + 12;
  }

  // oxlint-disable-next-line t3code/no-untranslated-copy -- SVG markup template for share card export
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="hsl(${hue},42%,96%)"/>
      <stop offset="100%" stop-color="hsl(${hue2},36%,91%)"/>
    </linearGradient>
    <linearGradient id="hex" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="hsl(${hue},72%,58%)"/>
      <stop offset="100%" stop-color="hsl(${(hue + 22) % 360},68%,44%)"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" rx="28" fill="url(#bg)"/>
  <ellipse cx="300" cy="544" rx="125" ry="22" fill="hsla(${hue},42%,22%,0.18)"/>
  <polygon points="${hex}" fill="url(#hex)" stroke="rgba(255,255,255,0.45)" stroke-width="6"/>
  ${emblemInner}
  <text x="600" y="176" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="22" font-weight="600" fill="hsl(${hue},58%,36%)">${escapeXml(eyebrow)}</text>
  <text x="600" y="254" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="56" font-weight="700" fill="#111827">${escapeXml(heading.slice(0, 26))}</text>
  ${subtitle ? `<text x="600" y="320" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="28" font-weight="500" fill="#4b5563">${escapeXml(subtitle.slice(0, 46))}</text>` : ""}
  ${pillEls.join("\n  ")}
  <text x="600" y="574" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="22" font-weight="600" fill="#6b7280">Bud Code · OpenBot</text>
</svg>`;
}

function ShareCardPreview({ target }: { readonly target: OpenBotShareCardTarget }) {
  const { hue, eyebrow, heading, subtitle, pills } = shareTargetMeta(target);
  const bgColor = `hsl(${hue}, 42%, 95%)`;
  const accentColor = `hsl(${hue}, 58%, 36%)`;
  const hex = hexagonPoints(64, 58, 46);

  return (
    <View
      className="overflow-hidden rounded-2xl border border-border-subtle p-4"
      style={{ backgroundColor: bgColor }}
    >
      <View className="flex-row items-center gap-4">
        <View className="items-center justify-center">
          <Svg width={128} height={132} viewBox="0 0 128 132">
            <Defs>
              <LinearGradient id="hexGrad" x1="0" y1="0" x2="1" y2="1">
                <Stop offset="0%" stopColor={`hsl(${hue}, 72%, 58%)`} />
                <Stop offset="100%" stopColor={`hsl(${(hue + 22) % 360}, 68%, 44%)`} />
              </LinearGradient>
            </Defs>
            <Ellipse cx={64} cy={120} rx={30} ry={6} fill={`hsla(${hue}, 42%, 22%, 0.18)`} />
            <Polygon
              points={hex}
              fill="url(#hexGrad)"
              stroke="rgba(255,255,255,0.45)"
              strokeWidth={2}
            />
            {target.kind === "bot" ? (
              <>
                <Circle cx={51} cy={55} r={4.5} fill="#141418" />
                <Circle cx={77} cy={55} r={4.5} fill="#141418" />
                <Circle cx={49.5} cy={53.5} r={1.5} fill="rgba(255,255,255,0.85)" />
                <Circle cx={75.5} cy={53.5} r={1.5} fill="rgba(255,255,255,0.85)" />
                <Path
                  d="M 55 66 Q 64 74 73 66"
                  fill="none"
                  stroke="#141418"
                  strokeWidth={2.5}
                  strokeLinecap="round"
                />
              </>
            ) : (
              <SvgText
                x={64}
                y={71}
                textAnchor="middle"
                fontSize={36}
                fontWeight="700"
                fill="rgba(255,255,255,0.95)"
              >
                {target.kind === "channel" ? "#" : "⊞"}
              </SvgText>
            )}
          </Svg>
        </View>
        <View className="min-w-0 flex-1 gap-1.5">
          <Text
            className="font-t3-semibold text-[11px] tracking-wider"
            style={{ color: accentColor }}
          >
            {eyebrow}
          </Text>
          <Text className="font-t3-bold text-lg text-[#111827]" numberOfLines={2}>
            {heading}
          </Text>
          {subtitle ? (
            <Text className="text-xs text-[#4b5563]" numberOfLines={2}>
              {subtitle}
            </Text>
          ) : null}
          {pills.length > 0 ? (
            <View className="mt-1 flex-row flex-wrap gap-1.5">
              {pills.map((pill) => (
                <View
                  key={pill}
                  className="rounded-full border border-black/10 bg-white/80 px-2.5 py-0.5"
                >
                  <Text className="text-[11px] text-[#1f2937]" numberOfLines={1}>
                    {pill}
                  </Text>
                </View>
              ))}
            </View>
          ) : null}
          <Text className="mt-2 font-t3-semibold text-[11px] text-[#6b7280]">
            {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product brand footer */}
            Bud Code · OpenBot
          </Text>
        </View>
      </View>
    </View>
  );
}

interface SvgExportHandle {
  toDataURL?: (
    callback: (base64: string) => void,
    options?: { readonly width?: number; readonly height?: number },
  ) => void;
}

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

export function decodeBase64ToBytes(raw: string): Uint8Array {
  const cleaned = raw.replace(/^data:[^;]+;base64,/iu, "").replace(/\s+/gu, "");
  const pad = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  const out = new Uint8Array(Math.max(0, Math.floor((cleaned.length * 3) / 4) - pad));
  let outIndex = 0;
  for (let i = 0; i < cleaned.length; i += 4) {
    const c0 = BASE64_ALPHABET.indexOf(cleaned[i] ?? "");
    const c1 = BASE64_ALPHABET.indexOf(cleaned[i + 1] ?? "");
    const c2 = cleaned[i + 2] === "=" ? 0 : BASE64_ALPHABET.indexOf(cleaned[i + 2] ?? "");
    const c3 = cleaned[i + 3] === "=" ? 0 : BASE64_ALPHABET.indexOf(cleaned[i + 3] ?? "");
    if (c0 < 0 || c1 < 0 || c2 < 0 || c3 < 0) continue;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (outIndex < out.length) out[outIndex++] = (triple >> 16) & 0xff;
    if (outIndex < out.length) out[outIndex++] = (triple >> 8) & 0xff;
    if (outIndex < out.length) out[outIndex++] = triple & 0xff;
  }
  return out;
}

function captureSvgAsPngBase64(handle: SvgExportHandle | null): Promise<string | null> {
  if (!handle || typeof handle.toDataURL !== "function") {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, 3_000);
    try {
      handle.toDataURL!(
        (base64) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve(typeof base64 === "string" && base64.trim().length > 0 ? base64.trim() : null);
        },
        { width: 1200, height: 630 },
      );
    } catch {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(null);
      }
    }
  });
}

function ShareCardExportSvg({
  target,
  svgRef,
}: {
  readonly target: OpenBotShareCardTarget;
  readonly svgRef: RefObject<Svg | null>;
}) {
  const { hue, eyebrow, heading, subtitle, pills } = shareTargetMeta(target);
  const cx = 300;
  const cy = 278;
  const hex = hexagonPoints(cx, cy, 195);
  const hue2 = (hue + 26) % 360;

  let pillX = 600;
  let pillY = 410;
  const laidOutPills: Array<{
    readonly key: string;
    readonly label: string;
    readonly x: number;
    readonly y: number;
    readonly width: number;
  }> = [];
  for (const pill of pills) {
    const label = pill.length > 22 ? `${pill.slice(0, 21)}…` : pill;
    const width = Math.max(96, label.length * 13 + 32);
    if (pillX + width > 1140) {
      pillX = 600;
      pillY += 50;
    }
    if (pillY > 520) break;
    laidOutPills.push({ key: `${pill}:${pillX}:${pillY}`, label, x: pillX, y: pillY, width });
    pillX += width + 12;
  }

  return (
    <View
      pointerEvents="none"
      style={{
        position: "absolute",
        width: 0,
        height: 0,
        overflow: "hidden",
        opacity: 0,
      }}
    >
      <Svg ref={svgRef} width={1200} height={630} viewBox="0 0 1200 630">
        <Defs>
          <LinearGradient id="exportBg" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0%" stopColor={`hsl(${hue}, 42%, 96%)`} />
            <Stop offset="100%" stopColor={`hsl(${hue2}, 36%, 91%)`} />
          </LinearGradient>
          <LinearGradient id="exportHex" x1="0" y1="0" x2="1" y2="1">
            <Stop offset="0%" stopColor={`hsl(${hue}, 72%, 58%)`} />
            <Stop offset="100%" stopColor={`hsl(${(hue + 22) % 360}, 68%, 44%)`} />
          </LinearGradient>
        </Defs>
        <Rect x={0} y={0} width={1200} height={630} rx={28} fill="url(#exportBg)" />
        <Ellipse cx={300} cy={544} rx={125} ry={22} fill={`hsla(${hue}, 42%, 22%, 0.18)`} />
        <Polygon
          points={hex}
          fill="url(#exportHex)"
          stroke="rgba(255,255,255,0.45)"
          strokeWidth={6}
        />
        {target.kind === "bot" ? (
          <>
            <Circle cx={cx - 52} cy={cy - 12} r={18} fill="#141418" />
            <Circle cx={cx + 52} cy={cy - 12} r={18} fill="#141418" />
            <Circle cx={cx - 58} cy={cy - 18} r={6} fill="rgba(255,255,255,0.85)" />
            <Circle cx={cx + 46} cy={cy - 18} r={6} fill="rgba(255,255,255,0.85)" />
            <Path
              d={`M ${cx - 30} ${cy + 28} Q ${cx} ${cy + 58} ${cx + 30} ${cy + 28}`}
              fill="none"
              stroke="#141418"
              strokeWidth={10}
              strokeLinecap="round"
            />
          </>
        ) : (
          <SvgText
            x={cx}
            y={cy + 52}
            textAnchor="middle"
            fontSize={148}
            fontWeight="700"
            fill="rgba(255,255,255,0.95)"
          >
            {target.kind === "channel" ? "#" : "⊞"}
          </SvgText>
        )}
        <SvgText x={600} y={176} fontSize={22} fontWeight="600" fill={`hsl(${hue}, 58%, 36%)`}>
          {eyebrow}
        </SvgText>
        <SvgText x={600} y={254} fontSize={56} fontWeight="700" fill="#111827">
          {heading.slice(0, 26)}
        </SvgText>
        {subtitle ? (
          <SvgText x={600} y={320} fontSize={28} fontWeight="500" fill="#4b5563">
            {subtitle.slice(0, 46)}
          </SvgText>
        ) : null}
        {laidOutPills.map((pill) => (
          <Fragment key={pill.key}>
            <Rect
              x={pill.x}
              y={pill.y - 30}
              width={pill.width}
              height={40}
              rx={20}
              fill="rgba(255,255,255,0.78)"
              stroke={`hsla(${hue}, 40%, 45%, 0.25)`}
              strokeWidth={1.5}
            />
            <SvgText x={pill.x + 16} y={pill.y - 3} fontSize={22} fontWeight="500" fill="#1f2937">
              {pill.label}
            </SvgText>
          </Fragment>
        ))}
        <SvgText x={600} y={574} fontSize={22} fontWeight="600" fill="#6b7280">
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product brand footer */}
          Bud Code · OpenBot
        </SvgText>
      </Svg>
    </View>
  );
}

export function OpenBotShareCardSheet({
  target,
  onClose,
}: {
  readonly target: OpenBotShareCardTarget;
  readonly onClose: () => void;
}) {
  const m = useMessages();
  const [exporting, setExporting] = useState(false);
  const [copied, setCopied] = useState(false);
  const exportSvgRef = useRef<Svg | null>(null);

  const exportCardFile = async () => {
    setExporting(true);
    try {
      const canShare = await Sharing.isAvailableAsync();
      if (!canShare) {
        await Share.share({
          title: m(msg("Share card")),
          message: openBotShareSummaryText(target),
        });
        setExporting(false);
        return;
      }

      const pngBase64 = await captureSvgAsPngBase64(
        exportSvgRef.current as unknown as SvgExportHandle | null,
      );
      if (pngBase64) {
        const pngBytes = decodeBase64ToBytes(pngBase64);
        if (pngBytes.byteLength > 0) {
          const pngFile = new File(Paths.cache, openBotShareFileSlug(target, "png"));
          pngFile.write(pngBytes);
          await Sharing.shareAsync(pngFile.uri, {
            mimeType: "image/png",
            dialogTitle: m(msg("Share card")),
            UTI: "public.png",
          });
          setExporting(false);
          return;
        }
      }

      const svg = buildOpenBotShareCardSvg(target);
      const fileName = openBotShareFileSlug(target, "svg");
      const file = new File(Paths.cache, fileName);
      file.write(svg);
      await Sharing.shareAsync(file.uri, {
        mimeType: "image/svg+xml",
        dialogTitle: m(msg("Share card")),
        UTI: "public.svg-image",
      });
    } catch {
      Dialog.alert(m(msg("Share card")), m(msg("Could not export share card.")));
    }
    setExporting(false);
  };

  const shareSummary = async () => {
    try {
      await Share.share({
        title: m(msg("Share card")),
        message: openBotShareSummaryText(target),
      });
    } catch {
      Dialog.alert(m(msg("Share card")), m(msg("Could not open share sheet.")));
    }
  };

  return (
    <Sheet title={m(msg("Share card"))} onClose={onClose}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{ padding: 20, gap: 16 }}
      >
        <Text className="text-xs text-foreground-muted">
          {m(
            msg(
              "Export a clean summary card to share with your team without exposing private prompts or instructions.",
            ),
          )}
        </Text>
        <ShareCardPreview target={target} />
        <ShareCardExportSvg target={target} svgRef={exportSvgRef} />
        <View className="flex-row flex-wrap justify-end gap-2">
          <Button
            size="compact"
            tone="secondary"
            label={copied ? m(msg("Summary copied")) : m(msg("Copy summary"))}
            onPress={() => {
              copyTextWithHaptic(openBotShareSummaryText(target));
              setCopied(true);
            }}
          />
          <Button
            size="compact"
            tone="secondary"
            label={m(msg("Share text"))}
            onPress={() => void shareSummary()}
          />
          <Button
            size="compact"
            tone="primary"
            disabled={exporting}
            label={exporting ? m(msg("Exporting…")) : m(msg("Export card"))}
            onPress={() => void exportCardFile()}
          />
        </View>
      </ScrollView>
    </Sheet>
  );
}

export function OpenBotShareCardButton({
  target,
  label,
}: {
  readonly target: OpenBotShareCardTarget;
  readonly label?: string | undefined;
}) {
  const m = useMessages();
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button
        size="compact"
        tone="secondary"
        label={label ?? m(msg("Share card"))}
        onPress={() => setOpen(true)}
      />
      {open ? <OpenBotShareCardSheet target={target} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

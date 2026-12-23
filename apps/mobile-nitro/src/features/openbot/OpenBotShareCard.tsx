import { msg } from "gt-i18n";
import { ScrollView, Text, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { PresentedGroup } from "../../navigation/createSheetStackNavigator.tsx";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, copyText, rasterizeSvg, shareFile } from "../../ui/uikit.ts";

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

function hslToHex(h: number, s: number, l: number): string {
  const sn = s / 100;
  const ln = l / 100;
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = ln - c / 2;
  let r = 0;
  let g = 0;
  let b = 0;
  if (h < 60) {
    r = c;
    g = x;
  } else if (h < 120) {
    r = x;
    g = c;
  } else if (h < 180) {
    g = c;
    b = x;
  } else if (h < 240) {
    g = x;
    b = c;
  } else if (h < 300) {
    r = x;
    b = c;
  } else {
    r = c;
    b = x;
  }
  const toHex = (v: number) =>
    Math.round((v + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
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

export function openBotShareFileSlug(
  target: OpenBotShareCardTarget,
  ext: "png" | "svg" | "txt",
): string {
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
  const bg1 = hslToHex(hue, 42, 96);
  const bg2 = hslToHex((hue + 26) % 360, 36, 91);
  const hex1 = hslToHex(hue, 72, 58);
  const hex2 = hslToHex((hue + 22) % 360, 68, 44);
  const eyebrowColor = hslToHex(hue, 58, 36);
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
      `<rect x="${pillX}" y="${pillY - 30}" width="${width}" height="40" rx="20" fill="rgba(255,255,255,0.78)" stroke="#cbd5e1" stroke-width="1.5"/>` +
        `<text x="${pillX + 16}" y="${pillY - 3}" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="22" font-weight="500" fill="#1f2937">${escapeXml(label)}</text>`,
    );
    pillX += width + 12;
  }

  // oxlint-disable-next-line t3code/no-untranslated-copy -- SVG markup template for share card export
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${bg1}"/>
      <stop offset="100%" stop-color="${bg2}"/>
    </linearGradient>
    <linearGradient id="hex" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${hex1}"/>
      <stop offset="100%" stop-color="${hex2}"/>
    </linearGradient>
  </defs>
  <rect width="1200" height="630" rx="28" fill="url(#bg)"/>
  <ellipse cx="300" cy="544" rx="125" ry="22" fill="rgba(30,41,59,0.16)"/>
  <polygon points="${hex}" fill="url(#hex)" stroke="rgba(255,255,255,0.45)" stroke-width="6"/>
  ${emblemInner}
  <text x="600" y="176" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="22" font-weight="600" fill="${eyebrowColor}">${escapeXml(eyebrow)}</text>
  <text x="600" y="254" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="56" font-weight="700" fill="#111827">${escapeXml(heading.slice(0, 26))}</text>
  ${subtitle ? `<text x="600" y="320" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="28" font-weight="500" fill="#4b5563">${escapeXml(subtitle.slice(0, 46))}</text>` : ""}
  ${pillEls.join("\n  ")}
  <text x="600" y="574" font-family="-apple-system, BlinkMacSystemFont, Inter, sans-serif" font-size="22" font-weight="600" fill="#6b7280">Bud Code · OpenBot</text>
</svg>`;
}

function ShareCardPreview({ target }: { readonly target: OpenBotShareCardTarget }) {
  const { hue, eyebrow, heading, subtitle, pills } = shareTargetMeta(target);
  const bgColor = hslToHex(hue, 42, 95);
  const emblemColor = hslToHex(hue, 70, 52);
  const eyebrowColor = hslToHex(hue, 58, 36);

  return (
    <View
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 16,
        padding: 16,
        borderWidth: 1,
      }}
      style={{ background: bgColor, borderColor: "#e2e8f0", cornerRadius: 16 }}
    >
      <View
        layout={{
          width: 84,
          height: 84,
          alignItems: "center",
          justifyContent: "center",
          borderWidth: 2,
        }}
        style={{ background: emblemColor, borderColor: "#ffffff80", cornerRadius: 22 }}
      >
        <Text fontSize={32} fontWeight="bold" color="#ffffff">
          {target.kind === "bot" ? "◉ ◉" : target.kind === "channel" ? "#" : "⊞"}
        </Text>
      </View>
      <View layout={{ flex: 1, minWidth: 0, gap: 4 }}>
        <Text fontSize={11} fontWeight="semibold" color={eyebrowColor}>
          {eyebrow}
        </Text>
        <Text fontSize={18} fontWeight="bold" color="#111827" numberOfLines={2}>
          {heading}
        </Text>
        {subtitle ? (
          <Text fontSize={13} color="#4b5563" numberOfLines={2}>
            {subtitle}
          </Text>
        ) : null}
        {pills.length > 0 ? (
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6, paddingTop: 4 }}>
            {pills.map((pill) => (
              <View
                key={pill}
                layout={{
                  paddingLeft: 8,
                  paddingRight: 8,
                  paddingTop: 2,
                  paddingBottom: 2,
                  borderWidth: 1,
                }}
                style={{ background: "#ffffffcc", borderColor: "#cbd5e1", cornerRadius: 999 }}
              >
                <Text fontSize={11} color="#1f2937" numberOfLines={1}>
                  {pill}
                </Text>
              </View>
            ))}
          </View>
        ) : null}
        <Text fontSize={11} fontWeight="semibold" color="#6b7280">
          {/* oxlint-disable-next-line t3code/no-untranslated-copy -- product brand footer */}
          Bud Code · OpenBot
        </Text>
      </View>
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
  const theme = useTheme();
  const [exporting, setExporting] = useState(false);
  const [copied, setCopied] = useState(false);

  const exportCardFile = async () => {
    setExporting(true);
    try {
      const svg = buildOpenBotShareCardSvg(target);
      try {
        const pngBuffer = await rasterizeSvg(svg, 1200);
        const pngBytes = new Uint8Array(pngBuffer);
        if (pngBytes.byteLength > 0) {
          await shareFile(pngBytes, openBotShareFileSlug(target, "png"));
          return;
        }
      } catch {
        // Fall through to sharing the raw SVG card when native rasterization fails.
      }
      const svgBytes = new TextEncoder().encode(svg);
      await shareFile(svgBytes, openBotShareFileSlug(target, "svg"));
    } catch {
      alert(m(msg("Share card")), m(msg("Could not export share card.")));
    } finally {
      setExporting(false);
    }
  };

  const shareSummaryFile = async () => {
    setExporting(true);
    try {
      const bytes = new TextEncoder().encode(openBotShareSummaryText(target));
      await shareFile(bytes, openBotShareFileSlug(target, "txt"));
    } catch {
      alert(m(msg("Share card")), m(msg("Could not open share sheet.")));
    } finally {
      setExporting(false);
    }
  };

  return (
    <PresentedGroup presentation="formSheet" detents={[0.65, 0.9]} dismissible onDismiss={onClose}>
      <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
        <View
          layout={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            paddingLeft: 16,
            paddingRight: 16,
            paddingTop: 14,
            paddingBottom: 10,
          }}
        >
          <Text fontSize={16} fontWeight="semibold" color={theme.foreground}>
            {m(msg("Share card"))}
          </Text>
          <Button compact tone="text" label={m(msg("Done"))} onPress={onClose} />
        </View>
        <View layout={{ height: 1 }} style={{ background: theme.border }} />
        <ScrollView layout={{ flex: 1 }}>
          <View layout={{ padding: 16, gap: 14 }}>
            <Text fontSize={13} color={theme.secondary} numberOfLines={0}>
              {m(
                msg(
                  "Export a clean summary card to share with your team without exposing private prompts or instructions.",
                ),
              )}
            </Text>
            <ShareCardPreview target={target} />
            <View
              layout={{
                flexDirection: "row",
                flexWrap: "wrap",
                justifyContent: "flex-end",
                gap: 8,
              }}
            >
              <Button
                compact
                tone="secondary"
                label={copied ? m(msg("Summary copied")) : m(msg("Copy summary"))}
                onPress={() => {
                  copyText(openBotShareSummaryText(target));
                  setCopied(true);
                }}
              />
              <Button
                compact
                tone="secondary"
                disabled={exporting}
                label={m(msg("Share text"))}
                onPress={() => void shareSummaryFile()}
              />
              <Button
                compact
                tone="primary"
                disabled={exporting}
                label={exporting ? m(msg("Exporting…")) : m(msg("Export card"))}
                onPress={() => void exportCardFile()}
              />
            </View>
          </View>
        </ScrollView>
      </View>
    </PresentedGroup>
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
        compact
        tone="secondary"
        label={label ?? m(msg("Share card"))}
        onPress={() => setOpen(true)}
      />
      {open ? <OpenBotShareCardSheet target={target} onClose={() => setOpen(false)} /> : null}
    </>
  );
}

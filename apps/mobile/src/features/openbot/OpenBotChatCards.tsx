import type { EnvironmentId } from "@t3tools/contracts";
import type {
  OpenBotBrowserSecretCardData,
  OpenBotChartCardData,
  OpenBotChatCardPayload,
  OpenBotChatVisualCardData,
  OpenBotDashboardPageCardData,
  OpenBotGoogleAppsStopCardData,
  OpenBotHealthRequestCardData,
  OpenBotInlineMediaCardData,
  OpenBotInstructionsChangeCardData,
  OpenBotMarketplaceSuggestionCardData,
  OpenBotMediaApprovalCardData,
  OpenBotMeetTranscriptCardData,
  OpenBotRoutineCardData,
  OpenBotRoutineWebhookCardData,
  OpenBotServerInstallCardData,
  OpenBotSettingLinkCardData,
  OpenBotSkillSuggestionCardData,
  OpenBotTraceWaterfallCardData,
  SunburstNode,
} from "@t3tools/shared/openbotChatCards";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { Image, Linking, Pressable, TextInput, View } from "react-native";
import { WebView } from "react-native-webview";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";

export interface OpenBotChatCardListProps {
  readonly environmentId: EnvironmentId;
  readonly cards: ReadonlyArray<OpenBotChatCardPayload>;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}

const TRACE_KIND_COLORS: Readonly<Record<string, string>> = {
  model: "#3987e5",
  tool: "#199e70",
  waiting: "#8b92a1",
  handoff: "#9085e9",
};

const VAULT_SKIP_NOTES: Readonly<Record<string, string>> = {
  "agent-script": "Skipped vault auto-fill because the page uses a custom sign-in script.",
  "field-kind": "Skipped vault auto-fill because the field type requires manual verification.",
  "login-choice": "Multiple vault entries matched this origin; enter the credential once.",
  "no-secret": "No saved credential found in the vault for this origin.",
  "vault-unreadable": "The credential vault is currently locked or unreadable.",
};

function openExternalUrl(url: string, onOpenLink?: (url: string) => void): void {
  const trimmed = url.trim();
  if (!trimmed) return;
  if (onOpenLink) {
    onOpenLink(trimmed);
    return;
  }
  void Linking.openURL(trimmed).catch(() => undefined);
}

function formatDurationMs(ms: number): string {
  const safe = Math.max(0, ms);
  if (safe < 1_000) return `${Math.round(safe)}ms`;
  const sec = safe / 1_000;
  if (sec < 60) return `${sec < 10 ? sec.toFixed(1) : Math.round(sec)}s`;
  const mins = Math.floor(sec / 60);
  const rem = Math.round(sec % 60);
  return `${mins}m ${rem}s`;
}

function formatCompactBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function flattenSunburst(
  node: SunburstNode,
  depth = 0,
): Array<{ readonly label: string; readonly value: number; readonly depth: number }> {
  const out: Array<{ readonly label: string; readonly value: number; readonly depth: number }> = [];
  if (node.value !== undefined) {
    out.push({ label: node.label, value: node.value, depth });
  } else if (!node.children || node.children.length === 0) {
    out.push({ label: node.label, value: 0, depth });
  }
  for (const child of node.children ?? []) {
    out.push(...flattenSunburst(child, depth + 1));
  }
  return out;
}

function previewDiffLines(
  before: string,
  after: string,
): ReadonlyArray<{ readonly id: string; readonly kind: "del" | "add"; readonly text: string }> {
  const beforeLines = before.split("\n");
  const afterLines = after.split("\n");
  const beforeSet = new Set(beforeLines);
  const afterSet = new Set(afterLines);
  const diff: Array<{ readonly id: string; readonly kind: "del" | "add"; readonly text: string }> =
    [];
  for (const line of beforeLines) {
    if (!afterSet.has(line))
      diff.push({ id: `del:${diff.length}:${line}`, kind: "del", text: line });
  }
  for (const line of afterLines) {
    if (!beforeSet.has(line))
      diff.push({ id: `add:${diff.length}:${line}`, kind: "add", text: line });
  }
  return diff.slice(0, 20);
}

function CardShell({
  eyebrow,
  title,
  badge,
  danger = false,
  children,
}: {
  readonly eyebrow: string;
  readonly title?: string | undefined;
  readonly badge?: string | undefined;
  readonly danger?: boolean;
  readonly children: React.ReactNode;
}) {
  return (
    <View
      className={`gap-2 rounded-2xl border p-3 ${
        danger ? "border-danger/60 bg-card" : "border-border-subtle bg-card"
      }`}
    >
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="font-t3-medium text-[11px] uppercase tracking-wider text-foreground-muted">
            {eyebrow}
          </Text>
          {title ? (
            <Text className="font-t3-semibold text-sm text-foreground" numberOfLines={2}>
              {title}
            </Text>
          ) : null}
        </View>
        {badge ? (
          <View className="rounded-full bg-subtle px-2 py-0.5">
            <Text className="font-t3-medium text-[11px] text-foreground-secondary">{badge}</Text>
          </View>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function SettingLinkCard({
  card,
  onOpenLink,
}: {
  readonly card: OpenBotSettingLinkCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  const targetUrl =
    card.route ??
    (card.agentId
      ? `openbot://bots/${encodeURIComponent(card.agentId)}`
      : `openbot://sections/${encodeURIComponent(card.settingId)}`);
  return (
    <CardShell
      eyebrow={m(msg("Setting"))}
      title={card.title ?? card.settingId}
      badge={card.agentName}
    >
      {card.path && card.path.length > 0 ? (
        <Text className="text-xs text-foreground-muted">{card.path.join(" › ")}</Text>
      ) : null}
      {card.note ? <Text className="text-xs text-foreground-secondary">{card.note}</Text> : null}
      <View className="flex-row justify-end">
        <Button
          size="compact"
          tone="secondary"
          label={m(msg("Open setting"))}
          onPress={() => openExternalUrl(targetUrl, onOpenLink)}
        />
      </View>
    </CardShell>
  );
}

function SkillSuggestionCard({
  card,
  onReply,
}: {
  readonly card: OpenBotSkillSuggestionCardData;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}) {
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const [settled, setSettled] = useState<"accepted" | "dismissed" | null>(null);
  const actionBadge =
    card.action === "update"
      ? m(msg("Update"))
      : card.action === "install"
        ? m(msg("Install"))
        : m(msg("New skill"));

  return (
    <CardShell eyebrow={m(msg("Skill suggestion"))} title={card.skillName} badge={actionBadge}>
      {card.question ? (
        <Text className="text-xs text-foreground-secondary">{card.question}</Text>
      ) : null}
      {card.description && card.description !== card.question ? (
        <Text className="text-xs text-foreground-muted">{card.description}</Text>
      ) : null}
      {card.instructions ? (
        <View className="gap-1">
          <Pressable
            accessibilityRole="button"
            onPress={() => setExpanded((prev) => !prev)}
            className="self-start py-0.5"
          >
            <Text className="font-t3-medium text-xs text-primary-text">
              {expanded ? m(msg("Hide instructions")) : m(msg("Preview instructions"))}
            </Text>
          </Pressable>
          {expanded ? (
            <View className="rounded-xl bg-subtle/60 p-2">
              <Text className="font-mono text-[11px] text-foreground">{card.instructions}</Text>
            </View>
          ) : null}
        </View>
      ) : null}
      {settled ? (
        <Text className="text-xs text-foreground-muted">
          {settled === "accepted" ? m(msg("Approved")) : m(msg("Dismissed"))}
        </Text>
      ) : (
        <View className="flex-row flex-wrap justify-end gap-2">
          <Button
            size="compact"
            tone="text"
            label={m(msg("Dismiss"))}
            onPress={() => {
              setSettled("dismissed");
              void onReply?.(`Dismiss skill suggestion: ${card.skillName}`);
            }}
          />
          <Button
            size="compact"
            tone="primary"
            label={m(msg("Approve skill"))}
            onPress={() => {
              setSettled("accepted");
              void onReply?.(`Approve skill suggestion: ${card.skillName}`);
            }}
          />
        </View>
      )}
    </CardShell>
  );
}

function GoogleAppsStopCard({
  card,
  onOpenLink,
}: {
  readonly card: OpenBotGoogleAppsStopCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  const title =
    card.stop === "credits"
      ? m(msg("Google Apps credits exhausted"))
      : m(msg("Google Apps limit reached"));
  const resetText = card.resetsAt ? new Date(card.resetsAt).toLocaleString() : null;

  return (
    <CardShell eyebrow={m(msg("Google Apps"))} title={title} badge={card.app.toUpperCase()} danger>
      {card.message ? (
        <Text className="text-xs text-foreground-secondary">{card.message}</Text>
      ) : null}
      {card.callsUsed !== undefined && card.allowance !== undefined ? (
        <Text className="text-xs text-foreground-muted">
          {m(msg`Usage: ${{ used: card.callsUsed }} / ${{ limit: card.allowance }}`)}
        </Text>
      ) : null}
      {resetText ? (
        <Text className="text-xs text-foreground-muted">
          {m(msg`Resets at ${{ time: resetText }}`)}
        </Text>
      ) : null}
      <View className="flex-row justify-end">
        <Button
          size="compact"
          tone="secondary"
          label={m(msg("Open integrations"))}
          onPress={() => openExternalUrl("openbot://sections/integrations", onOpenLink)}
        />
      </View>
    </CardShell>
  );
}

function BrowserSecretCard({
  card,
  onOpenLink,
  onReply,
}: {
  readonly card: OpenBotBrowserSecretCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}) {
  const m = useMessages();
  const [secretValue, setSecretValue] = useState("");
  const [settled, setSettled] = useState<"submit" | "cancel" | "takeover" | null>(null);
  const isPassword = card.method === "password";
  const title =
    card.method === "password"
      ? m(msg("Enter password"))
      : card.method === "authenticator"
        ? m(msg("Enter authenticator code"))
        : card.method === "code"
          ? m(msg("Enter verification code"))
          : card.method;
  const skipNote = card.vaultSkip ? (VAULT_SKIP_NOTES[card.vaultSkip] ?? card.vaultSkip) : null;

  return (
    <CardShell eyebrow={m(msg("Browser sign-in"))} title={title} badge={card.origin}>
      {skipNote ? <Text className="text-xs text-foreground-muted">{skipNote}</Text> : null}
      {settled ? (
        <Text className="text-xs text-foreground-secondary">
          {settled === "submit"
            ? m(msg("Submitted"))
            : settled === "takeover"
              ? m(msg("Switched to browser takeover"))
              : m(msg("Cancelled"))}
        </Text>
      ) : (
        <View className="gap-2">
          <TextInput
            accessibilityLabel={title}
            value={secretValue}
            onChangeText={setSecretValue}
            placeholder={
              isPassword
                ? m(msg("Password"))
                : card.digits
                  ? m(msg`${{ digits: card.digits }}-digit code`)
                  : m(msg("Code"))
            }
            secureTextEntry={isPassword}
            keyboardType={isPassword ? "default" : "number-pad"}
            autoCapitalize="none"
            autoCorrect={false}
            className="min-h-10 rounded-xl border border-border-subtle bg-surface px-3 py-2 text-sm text-foreground"
          />
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button
              size="compact"
              tone="text"
              label={m(msg("Cancel"))}
              onPress={() => {
                setSettled("cancel");
                void onReply?.(`Cancel browser secret request ${card.requestId}`);
              }}
            />
            {card.previewUrl ? (
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Take over"))}
                onPress={() => {
                  setSettled("takeover");
                  openExternalUrl(card.previewUrl!, onOpenLink);
                }}
              />
            ) : null}
            <Button
              size="compact"
              tone="primary"
              disabled={secretValue.trim().length === 0}
              label={m(msg("Submit"))}
              onPress={() => {
                setSettled("submit");
                void onReply?.(
                  `Submitted browser ${card.method} for ${card.origin ?? card.requestId}`,
                );
                setSecretValue("");
              }}
            />
          </View>
        </View>
      )}
    </CardShell>
  );
}

function DashboardPageCard({
  card,
  onOpenLink,
}: {
  readonly card: OpenBotDashboardPageCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  return (
    <CardShell
      eyebrow={m(msg("Dashboard page"))}
      title={card.title}
      badge={card.protected ? m(msg("Protected")) : card.action}
    >
      <View className="flex-row flex-wrap justify-end gap-2">
        {card.publicUrl ? (
          <Button
            size="compact"
            tone="secondary"
            label={m(msg("Copy link"))}
            onPress={() => copyTextWithHaptic(card.publicUrl!)}
          />
        ) : null}
        <Button
          size="compact"
          tone="primary"
          label={m(msg("Open page"))}
          onPress={() =>
            openExternalUrl(card.publicUrl ?? "openbot://sections/dashboard", onOpenLink)
          }
        />
      </View>
    </CardShell>
  );
}

function ChartCard({ card }: { readonly card: OpenBotChartCardData }) {
  const m = useMessages();
  const [showTable, setShowTable] = useState(false);
  const title =
    card.title ??
    (card.payload.kind === "spec" ? card.payload.spec.title : card.payload.title) ??
    "";
  const unit = (card.payload.kind === "spec" ? card.payload.spec.unit : card.payload.unit) ?? "";

  const bars: Array<{
    readonly id: string;
    readonly label: string;
    readonly value: number;
    readonly max?: number;
  }> = [];
  const pushBar = (label: string, value: number, max?: number) => {
    bars.push({
      id: `${bars.length}:${label}:${value}`,
      label,
      value,
      ...(max !== undefined ? { max } : {}),
    });
  };
  if (card.payload.kind === "spec") {
    const { spec } = card.payload;
    if (spec.type === "gauge" && spec.rows[0]) {
      const val = typeof spec.rows[0][0] === "number" ? spec.rows[0][0] : 0;
      const maxVal = typeof spec.rows[0][1] === "number" ? spec.rows[0][1] : 100;
      pushBar(spec.columns[0] || title || m(msg("Value")), val, maxVal);
    } else {
      for (const row of spec.rows.slice(0, 12)) {
        const label = String(row[0] ?? "");
        const numeric = row.slice(1).find((cell): cell is number => typeof cell === "number");
        if (numeric !== undefined) {
          pushBar(label, numeric);
        }
      }
    }
  } else if (card.payload.kind === "ring") {
    for (const entry of card.payload.entries) {
      pushBar(entry.label, entry.value, entry.max);
    }
  } else if (card.payload.kind === "sparkline") {
    card.payload.values.forEach((v, idx) => {
      if (v !== null) pushBar(`#${idx + 1}`, v);
    });
  } else if (card.payload.kind === "sunburst") {
    for (const node of flattenSunburst(card.payload.root).slice(0, 12)) {
      pushBar(`${"  ".repeat(node.depth)}${node.label}`, node.value);
    }
  } else {
    const firstKey = card.payload.series[0]?.key;
    for (const row of card.payload.data.slice(0, 12)) {
      const label = String(row[card.payload.xKey] ?? "");
      const raw = firstKey ? row[firstKey] : undefined;
      if (typeof raw === "number") pushBar(label, raw);
    }
  }

  const maxAbs = Math.max(1, ...bars.map((item) => Math.max(Math.abs(item.value), item.max ?? 0)));

  return (
    <CardShell eyebrow={m(msg("Chart"))} title={title || card.chartType} badge={card.chartType}>
      <View className="gap-2">
        {bars.slice(0, showTable ? 50 : 8).map((item) => {
          const denom = item.max && item.max > 0 ? item.max : maxAbs;
          const pct = Math.max(4, Math.min(100, Math.round((Math.abs(item.value) / denom) * 100)));
          return (
            <View key={item.id} className="gap-1">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="min-w-0 flex-1 text-xs text-foreground" numberOfLines={1}>
                  {item.label}
                </Text>
                <Text className="font-t3-medium text-xs tabular-nums text-foreground-secondary">
                  {item.value}
                  {item.max !== undefined ? ` / ${item.max}` : ""}
                  {unit ? ` ${unit}` : ""}
                </Text>
              </View>
              <View className="h-2 overflow-hidden rounded-full bg-subtle">
                <View className="h-2 rounded-full bg-primary" style={{ width: `${pct}%` }} />
              </View>
            </View>
          );
        })}
        {bars.length > 8 ? (
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowTable((prev) => !prev)}
            className="self-start py-0.5"
          >
            <Text className="font-t3-medium text-xs text-primary-text">
              {showTable ? m(msg("Show less")) : m(msg`Show all ${{ count: bars.length }} rows`)}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </CardShell>
  );
}

function ChatVisualCard({
  card,
  onOpenLink,
}: {
  readonly card: OpenBotChatVisualCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  const [expanded, setExpanded] = useState(false);
  const frameHeight = expanded
    ? Math.max(360, card.height ?? 360)
    : Math.min(280, Math.max(160, card.height ?? 220));

  return (
    <CardShell eyebrow={m(msg("Visual preview"))} title={card.title}>
      <View
        className="overflow-hidden rounded-xl border border-border-subtle bg-screen"
        style={{ height: frameHeight }}
      >
        <WebView
          originWhitelist={["*"]}
          source={card.html ? { html: card.html } : { uri: card.src ?? "about:blank" }}
          scrollEnabled
          javaScriptEnabled
        />
      </View>
      <View className="flex-row flex-wrap justify-end gap-2">
        <Button
          size="compact"
          tone="secondary"
          label={expanded ? m(msg("Compact")) : m(msg("Expand"))}
          onPress={() => setExpanded((prev) => !prev)}
        />
        {card.src ? (
          <Button
            size="compact"
            tone="primary"
            label={m(msg("Open"))}
            onPress={() => openExternalUrl(card.src!, onOpenLink)}
          />
        ) : null}
      </View>
    </CardShell>
  );
}

function MarketplaceSuggestionCard({
  card,
  onOpenLink,
}: {
  readonly card: OpenBotMarketplaceSuggestionCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  return (
    <CardShell eyebrow={m(msg("Marketplace"))} title={card.name} badge={card.itemKind}>
      {card.description ? (
        <Text className="text-xs text-foreground-secondary">{card.description}</Text>
      ) : null}
      <View className="flex-row justify-end">
        <Button
          size="compact"
          tone="primary"
          label={m(msg("Open listing"))}
          onPress={() =>
            openExternalUrl(
              card.shareUrl ?? `openbot://marketplace/${encodeURIComponent(card.appId)}`,
              onOpenLink,
            )
          }
        />
      </View>
    </CardShell>
  );
}

function RoutineCard({
  card,
  onOpenLink,
}: {
  readonly card: OpenBotRoutineCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  return (
    <CardShell
      eyebrow={m(msg("Routine"))}
      title={card.routineName}
      badge={card.active === false ? m(msg("Paused")) : (card.action ?? m(msg("Active")))}
    >
      {card.scheduleLabel || card.cron ? (
        <Text className="text-xs text-foreground-secondary">
          {[card.scheduleLabel ?? card.cron, card.timezone].filter(Boolean).join(" · ")}
        </Text>
      ) : null}
      {card.nextRunAt ? (
        <Text className="text-xs text-foreground-muted">
          {m(msg`Next run: ${{ time: card.nextRunAt }}`)}
        </Text>
      ) : null}
      <View className="flex-row justify-end">
        <Button
          size="compact"
          tone="secondary"
          label={m(msg("Open schedule"))}
          onPress={() => openExternalUrl("openbot://sections/schedule", onOpenLink)}
        />
      </View>
    </CardShell>
  );
}

function RoutineWebhookCard({ card }: { readonly card: OpenBotRoutineWebhookCardData }) {
  const m = useMessages();
  const badge =
    card.connected === true
      ? m(msg("Connected"))
      : card.connected === false
        ? m(msg("Disconnected"))
        : card.action;

  return (
    <CardShell eyebrow={m(msg("Routine webhook"))} title={card.routineName} badge={badge}>
      {card.eventType ? (
        <Text className="text-xs text-foreground-secondary">{card.eventType}</Text>
      ) : null}
      {card.url ? (
        <View className="rounded-xl bg-subtle/60 px-2.5 py-2">
          <Text className="font-mono text-[11px] text-foreground" numberOfLines={2}>
            {card.url}
          </Text>
        </View>
      ) : null}
      {card.filters && card.filters.length > 0 ? (
        <Text className="text-xs text-foreground-muted">{card.filters.join(" · ")}</Text>
      ) : null}
      {card.url ? (
        <View className="flex-row justify-end">
          <Button
            size="compact"
            tone="secondary"
            label={m(msg("Copy webhook URL"))}
            onPress={() => copyTextWithHaptic(card.url!)}
          />
        </View>
      ) : null}
    </CardShell>
  );
}

function MediaApprovalCard({
  card,
  onReply,
}: {
  readonly card: OpenBotMediaApprovalCardData;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}) {
  const m = useMessages();
  const [selectedModel, setSelectedModel] = useState(card.model ?? card.models?.[0]?.id ?? "");
  const [settled, setSettled] = useState<"approved" | "declined" | null>(null);
  const meta = [
    selectedModel || card.model,
    card.aspect,
    card.resolution,
    card.duration ? `${card.duration}s` : null,
    card.sizeBytes ? formatCompactBytes(card.sizeBytes) : null,
    card.costCredits !== undefined && card.costCredits !== null ? `${card.costCredits} cr` : null,
  ].filter(Boolean);

  return (
    <CardShell
      eyebrow={m(msg("Media approval"))}
      title={card.fileName ?? card.prompt}
      badge={card.mediaKind}
    >
      {card.prompt && card.fileName ? (
        <Text className="text-xs text-foreground-secondary">{card.prompt}</Text>
      ) : null}
      {card.reason ? <Text className="text-xs text-foreground-muted">{card.reason}</Text> : null}
      {meta.length > 0 ? (
        <Text className="text-xs text-foreground-muted">{meta.join(" · ")}</Text>
      ) : null}
      {card.models && card.models.length > 1 ? (
        <View className="flex-row flex-wrap gap-1.5">
          {card.models.map((option) => (
            <Button
              key={option.id}
              size="compact"
              tone={selectedModel === option.id ? "primary" : "secondary"}
              label={option.name}
              onPress={() => setSelectedModel(option.id)}
            />
          ))}
        </View>
      ) : null}
      {settled ? (
        <Text className="text-xs text-foreground-muted">
          {settled === "approved" ? m(msg("Approved")) : m(msg("Declined"))}
        </Text>
      ) : (
        <View className="flex-row justify-end gap-2">
          <Button
            size="compact"
            tone="text"
            label={m(msg("Decline"))}
            onPress={() => {
              setSettled("declined");
              void onReply?.(`Decline media request ${card.requestId ?? ""}`.trim());
            }}
          />
          <Button
            size="compact"
            tone="primary"
            label={m(msg("Approve"))}
            onPress={() => {
              setSettled("approved");
              void onReply?.(
                `Approve media request ${card.requestId ?? ""}${selectedModel ? ` using ${selectedModel}` : ""}`.trim(),
              );
            }}
          />
        </View>
      )}
    </CardShell>
  );
}

function MeetTranscriptCard({ card }: { readonly card: OpenBotMeetTranscriptCardData }) {
  const m = useMessages();
  const [expanded, setExpanded] = useState(card.phase === "live");
  const transcriptText = card.lines
    .map((line) => (line.speaker ? `${line.speaker}: ${line.text}` : line.text))
    .join("\n");

  return (
    <CardShell
      eyebrow={m(msg("Meeting transcript"))}
      title={card.title ?? card.guest ?? m(msg("Call transcript"))}
      badge={card.phase}
    >
      {card.progress || card.notice ? (
        <Text className="text-xs text-foreground-muted">{card.progress ?? card.notice}</Text>
      ) : null}
      {card.notes ? <Text className="text-xs text-foreground-secondary">{card.notes}</Text> : null}
      {card.lines.length > 0 ? (
        <View className="gap-1">
          <Pressable
            accessibilityRole="button"
            onPress={() => setExpanded((prev) => !prev)}
            className="self-start py-0.5"
          >
            <Text className="font-t3-medium text-xs text-primary-text">
              {expanded
                ? m(msg("Hide transcript"))
                : m(msg`Show ${{ count: card.lines.length }} lines`)}
            </Text>
          </Pressable>
          {expanded ? (
            <View className="gap-1 rounded-xl bg-subtle/50 p-2">
              {card.lines.slice(0, 30).map((line) => (
                <Text key={line.id} className="text-xs text-foreground">
                  {line.speaker ? `${line.speaker}: ` : ""}
                  {line.text}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
      {transcriptText ? (
        <View className="flex-row justify-end">
          <Button
            size="compact"
            tone="secondary"
            label={m(msg("Copy transcript"))}
            onPress={() => copyTextWithHaptic(transcriptText)}
          />
        </View>
      ) : null}
    </CardShell>
  );
}

function InstructionsChangeCard({
  card,
  onReply,
}: {
  readonly card: OpenBotInstructionsChangeCardData;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}) {
  const m = useMessages();
  const [status, setStatus] = useState(card.status ?? "proposed");
  const diff = previewDiffLines(card.before, card.after);

  return (
    <CardShell
      eyebrow={m(msg("Instructions change"))}
      title={card.filePath ?? card.summary ?? m(msg("Agent instructions"))}
      badge={status}
    >
      {card.summary && card.filePath ? (
        <Text className="text-xs text-foreground-secondary">{card.summary}</Text>
      ) : null}
      {diff.length > 0 ? (
        <View className="gap-0.5 rounded-xl bg-subtle/50 p-2">
          {diff.map((line) => (
            <Text
              key={line.id}
              className={`font-mono text-[11px] ${
                line.kind === "del" ? "text-danger-foreground" : "text-success"
              }`}
            >
              {line.kind === "del" ? `- ${line.text}` : `+ ${line.text}`}
            </Text>
          ))}
        </View>
      ) : null}
      {status === "proposed" ? (
        <View className="flex-row justify-end gap-2">
          <Button
            size="compact"
            tone="text"
            label={m(msg("Reject"))}
            onPress={() => {
              setStatus("rejected");
              void onReply?.(
                `Reject instructions change${card.filePath ? ` to ${card.filePath}` : ""}`,
              );
            }}
          />
          <Button
            size="compact"
            tone="primary"
            label={m(msg("Apply"))}
            onPress={() => {
              setStatus("applied");
              void onReply?.(
                `Apply instructions change${card.filePath ? ` to ${card.filePath}` : ""}`,
              );
            }}
          />
        </View>
      ) : null}
    </CardShell>
  );
}

function ServerInstallCard({
  card,
  onOpenLink,
}: {
  readonly card: OpenBotServerInstallCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  return (
    <CardShell
      eyebrow={m(msg("Server install"))}
      title={card.name ?? m(msg("Remote host"))}
      badge={card.step}
    >
      {card.command ? (
        <View className="rounded-xl bg-subtle/60 p-2.5">
          <Text className="font-mono text-[11px] text-foreground">{card.command}</Text>
        </View>
      ) : null}
      {card.safetyNotice ? (
        <Text className="text-xs text-foreground-muted">{card.safetyNotice}</Text>
      ) : null}
      <View className="flex-row flex-wrap justify-end gap-2">
        {card.command ? (
          <Button
            size="compact"
            tone="primary"
            label={m(msg("Copy command"))}
            onPress={() => copyTextWithHaptic(card.command!)}
          />
        ) : null}
        {card.url ? (
          <Button
            size="compact"
            tone="secondary"
            label={m(msg("Open link"))}
            onPress={() => openExternalUrl(card.url!, onOpenLink)}
          />
        ) : null}
      </View>
    </CardShell>
  );
}

function TraceWaterfallCard({ card }: { readonly card: OpenBotTraceWaterfallCardData }) {
  const m = useMessages();
  const minStart = Math.min(...card.spans.map((span) => span.start));
  const now = card.now ?? Math.max(...card.spans.map((span) => span.end ?? span.start));
  const totalMs = Math.max(1, now - minStart);
  const totalTokens = card.spans.reduce((acc, span) => acc + (span.tokens ?? 0), 0);
  const totalCost = card.spans.reduce((acc, span) => acc + (span.costUsd ?? 0), 0);
  const summaryParts = [
    formatDurationMs(totalMs),
    m(msg`${{ count: card.spans.length }} spans`),
    ...(totalTokens > 0 ? [`${totalTokens} tok`] : []),
    ...(totalCost > 0 ? [`$${totalCost.toFixed(totalCost < 0.01 ? 3 : 2)}`] : []),
  ];

  return (
    <CardShell
      eyebrow={m(msg("Trace"))}
      title={card.title ?? m(msg("Execution trace"))}
      badge={formatDurationMs(totalMs)}
    >
      <Text className="text-xs text-foreground-muted">{summaryParts.join(" · ")}</Text>
      <View className="gap-1.5">
        {card.spans.slice(0, 14).map((span) => {
          const end = span.end ?? now;
          const dur = Math.max(0, end - span.start);
          const leftPct = Math.max(0, Math.min(92, ((span.start - minStart) / totalMs) * 100));
          const widthPct = Math.max(4, Math.min(100 - leftPct, (dur / totalMs) * 100));
          const barColor = span.failed ? "#dc2626" : (TRACE_KIND_COLORS[span.kind] ?? "#3987e5");
          return (
            <View key={span.id} className="gap-0.5">
              <View className="flex-row items-center justify-between gap-2">
                <Text className="min-w-0 flex-1 text-xs text-foreground" numberOfLines={1}>
                  {span.parentId ? "  ↳ " : ""}
                  {span.name}
                </Text>
                <Text className="text-[11px] tabular-nums text-foreground-muted">
                  {formatDurationMs(dur)}
                </Text>
              </View>
              <View className="h-1.5 overflow-hidden rounded-full bg-subtle">
                <View
                  className="h-1.5 rounded-full"
                  style={{
                    marginLeft: `${leftPct}%`,
                    width: `${widthPct}%`,
                    backgroundColor: barColor,
                  }}
                />
              </View>
              {span.error ? (
                <Text className="text-[11px] text-danger-foreground">{span.error}</Text>
              ) : null}
            </View>
          );
        })}
      </View>
    </CardShell>
  );
}

function HealthRequestCard({ card }: { readonly card: OpenBotHealthRequestCardData }) {
  const m = useMessages();
  return (
    <CardShell
      eyebrow={m(msg("Health request"))}
      title={
        card.title ??
        (card.action === "write" ? m(msg("Write health data")) : m(msg("Read health data")))
      }
      badge={card.status}
    >
      <Text className="text-xs text-foreground-secondary">{card.types.join(", ")}</Text>
      {card.outcome ? <Text className="text-xs text-foreground-muted">{card.outcome}</Text> : null}
      {card.error ? <Text className="text-xs text-danger-foreground">{card.error}</Text> : null}
    </CardShell>
  );
}

function InlineMediaCard({
  card,
  onOpenLink,
}: {
  readonly card: OpenBotInlineMediaCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  return (
    <CardShell
      eyebrow={
        card.mediaKind === "video"
          ? m(msg("Video"))
          : card.mediaKind === "audio"
            ? m(msg("Audio"))
            : m(msg("Image"))
      }
      title={card.title}
      badge={card.status}
    >
      {card.mediaKind === "image" && card.src ? (
        <Image
          source={{ uri: card.src }}
          resizeMode="cover"
          className="h-48 w-full rounded-xl bg-subtle"
        />
      ) : null}
      {card.prompt ? (
        <Text className="text-xs text-foreground-secondary">{card.prompt}</Text>
      ) : null}
      {card.error ? <Text className="text-xs text-danger-foreground">{card.error}</Text> : null}
      {card.src ? (
        <View className="flex-row justify-end">
          <Button
            size="compact"
            tone="secondary"
            label={m(msg("Open media"))}
            onPress={() => openExternalUrl(card.src!, onOpenLink)}
          />
        </View>
      ) : null}
    </CardShell>
  );
}

export function OpenBotChatCardList({ cards, onOpenLink, onReply }: OpenBotChatCardListProps) {
  if (cards.length === 0) return null;

  return (
    <View className="mt-2 gap-2">
      {cards.map((card, index) => {
        const key = `${card.kind}-${index}`;
        switch (card.kind) {
          case "setting-link":
            return <SettingLinkCard key={key} card={card} onOpenLink={onOpenLink} />;
          case "skill-suggestion":
            return <SkillSuggestionCard key={key} card={card} onReply={onReply} />;
          case "google-apps-stop":
            return <GoogleAppsStopCard key={key} card={card} onOpenLink={onOpenLink} />;
          case "browser-secret":
            return (
              <BrowserSecretCard key={key} card={card} onOpenLink={onOpenLink} onReply={onReply} />
            );
          case "dashboard-page":
            return <DashboardPageCard key={key} card={card} onOpenLink={onOpenLink} />;
          case "chart":
            return <ChartCard key={key} card={card} />;
          case "chat-visual":
            return <ChatVisualCard key={key} card={card} onOpenLink={onOpenLink} />;
          case "marketplace-suggestion":
            return <MarketplaceSuggestionCard key={key} card={card} onOpenLink={onOpenLink} />;
          case "routine":
            return <RoutineCard key={key} card={card} onOpenLink={onOpenLink} />;
          case "routine-webhook":
            return <RoutineWebhookCard key={key} card={card} />;
          case "media-approval":
            return <MediaApprovalCard key={key} card={card} onReply={onReply} />;
          case "meet-transcript":
            return <MeetTranscriptCard key={key} card={card} />;
          case "instructions-change":
            return <InstructionsChangeCard key={key} card={card} onReply={onReply} />;
          case "server-install":
            return <ServerInstallCard key={key} card={card} onOpenLink={onOpenLink} />;
          case "trace-waterfall":
            return <TraceWaterfallCard key={key} card={card} />;
          case "health-request":
            return <HealthRequestCard key={key} card={card} />;
          case "inline-media":
            return <InlineMediaCard key={key} card={card} onOpenLink={onOpenLink} />;
        }
      })}
    </View>
  );
}

import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isOpenBotSettingLinkId,
  OPENBOT_SETTING_LINK_ROUTES,
} from "@t3tools/contracts/openbotSettingLinks";
import type {
  OpenBotBrowserSecretCardData,
  OpenBotChartCardData,
  OpenBotChatCardPayload,
  OpenBotChatVisualCardData,
  OpenBotCreditsHoldCardData,
  OpenBotDashboardPageCardData,
  OpenBotGoogleAppsStopCardData,
  OpenBotHealthRequestCardData,
  OpenBotInlineMediaCardData,
  OpenBotInstructionsChangeCardData,
  OpenBotMarketplaceSuggestionCardData,
  OpenBotMcpSignInCardData,
  OpenBotMediaApprovalCardData,
  OpenBotMeetTranscriptCardData,
  OpenBotNearPaymentRecordCardData,
  OpenBotRoutineCardData,
  OpenBotRoutineWebhookCardData,
  OpenBotServerInstallCardData,
  OpenBotSettingLinkCardData,
  OpenBotSkillSuggestionCardData,
  OpenBotTraceWaterfallCardData,
  SunburstNode,
} from "@t3tools/shared/openbotChatCards";
import { msg, type Msg } from "gt-i18n";
import { Image, Text, View } from "nitro-ui-renderer";
import { useState, type ReactNode } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { parseAppLink } from "../../navigation/appLinks.ts";
import { openAppLink } from "../../navigation/rootNavigation.ts";
import { copyText, openUrl } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { imageLoaderFor } from "../../ui/RemoteImage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { promptSecret } from "../../ui/uikit.ts";
import { WebView } from "../../ui/WebView.tsx";
import {
  describeNearPaymentRecord,
  displayMcpAddress,
  resolveCreditsHoldPrimaryAction,
  resolveMcpSignInTarget,
} from "./openbotChatCardsLogic.ts";

export interface OpenBotChatCardListProps {
  readonly environmentId: EnvironmentId;
  readonly cards: ReadonlyArray<OpenBotChatCardPayload>;
  readonly botId?: string | null | undefined;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}

const OPENBOT_HUB_SECTIONS = new Set([
  "search",
  "followUps",
  "tasks",
  "dashboard",
  "workflows",
  "schedule",
  "library",
  "crm",
  "remoteDesktop",
  "computerUse",
  "browserProfiles",
  "vault",
  "email",
  "extensions",
  "integrations",
  "marketplace",
  "notifications",
  "policies",
  "archivedThreads",
  "transfer",
  "wrapped",
]);

const MARKETPLACE_AGENT_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/u;
const MARKETPLACE_SKILL_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/u;

function resolveSettingTargetUrl(
  environmentId: EnvironmentId,
  card: OpenBotSettingLinkCardData,
): string {
  const env = encodeURIComponent(environmentId);
  if (card.agentId) {
    return `openbot://bots/${env}/${encodeURIComponent(card.agentId)}`;
  }
  const explicitRoute = card.route?.trim() ?? "";
  if (/^(?:openbot|https?):\/\//iu.test(explicitRoute)) {
    return explicitRoute;
  }
  const settingId = card.settingId.trim();
  if (OPENBOT_HUB_SECTIONS.has(settingId)) {
    return `openbot://sections/${env}/${encodeURIComponent(settingId)}`;
  }
  const lower = settingId.toLowerCase();
  const canonicalRoute = isOpenBotSettingLinkId(lower) ? OPENBOT_SETTING_LINK_ROUTES[lower] : "";
  const effectiveRoute = explicitRoute || canonicalRoute;
  const routePath = effectiveRoute.split("#")[0]?.toLowerCase() ?? "";

  if (lower === "appearance.language" || routePath === "/settings/language") {
    return "/settings/language";
  }
  if (
    lower.startsWith("notifications.") ||
    lower === "agent.notification-level" ||
    lower.includes("notification")
  ) {
    return `openbot://sections/${env}/notifications`;
  }
  if (lower === "proactivity.enabled") {
    return `openbot://sections/${env}/followUps`;
  }
  if (lower === "computer-use.permissions" || lower === "agent.computer-use") {
    return `openbot://sections/${env}/computerUse`;
  }
  if (lower === "app.fast-server-connection") {
    return `openbot://sections/${env}/remoteDesktop`;
  }
  if (lower === "credits.explainer" || routePath === "/settings/providers") {
    return "/settings/provider-accounts";
  }
  if (routePath === "/settings/browser" || lower.includes("browser")) {
    return `openbot://sections/${env}/browserProfiles`;
  }
  if (routePath === "/settings/remote-control" || lower.includes("computer-use")) {
    return `openbot://sections/${env}/computerUse`;
  }
  if (
    routePath === "/settings/scheduled-tasks" ||
    lower.includes("routine") ||
    lower.startsWith("proactivity.")
  ) {
    return `openbot://sections/${env}/schedule`;
  }
  if (routePath === "/settings/skills" || lower.includes("skill")) {
    return `openbot://sections/${env}/marketplace`;
  }
  if (routePath === "/settings/secrets" || lower.includes("vault")) {
    return `openbot://sections/${env}/vault`;
  }
  if (routePath === "/settings/tools" || lower.includes("plugin") || lower.includes("extension")) {
    return `openbot://sections/${env}/extensions`;
  }
  if (routePath === "/settings/integrations" || lower.includes("integration")) {
    return `openbot://sections/${env}/integrations`;
  }
  if (routePath === "/settings/dashboard" || lower.includes("dashboard")) {
    return `openbot://sections/${env}/dashboard`;
  }
  if (
    routePath === "/settings/appearance" ||
    lower.startsWith("appearance.") ||
    lower.startsWith("island.") ||
    lower.startsWith("dock.")
  ) {
    return "/settings/appearance";
  }
  if (routePath === "/settings/voice" || lower.startsWith("voice.")) {
    return "/settings/voice";
  }
  if (routePath === "/settings/chat") {
    return "/settings/follow-ups";
  }
  if (routePath === "/settings/general" || lower.startsWith("general.")) {
    return "/settings/organization";
  }
  if (routePath === "/settings/maintenance") {
    return "/settings/maintenance";
  }
  if (routePath === "/settings/about" || lower.startsWith("updates.")) {
    return "/settings/about";
  }
  if (routePath === "/settings/devices" || lower.startsWith("phones.")) {
    return "/settings/environments";
  }
  if (
    routePath === "/settings/bots" ||
    routePath === "/settings/channels" ||
    lower.startsWith("agent.")
  ) {
    return "/settings/bots";
  }
  if (routePath === "/settings/platform") {
    return `openbot://sections/${env}/policies`;
  }
  if (lower.includes("workflow")) {
    return `openbot://sections/${env}/workflows`;
  }
  if (lower.includes("email") || lower.includes("mail")) {
    return `openbot://sections/${env}/email`;
  }
  return `openbot://sections/${env}/policies`;
}

function resolveMarketplaceUrl(
  environmentId: EnvironmentId,
  card: OpenBotMarketplaceSuggestionCardData,
): string {
  const shareUrl = card.shareUrl?.trim();
  if (shareUrl) return shareUrl;
  const env = encodeURIComponent(environmentId);
  const id = card.appId.trim();
  if (card.itemKind === "agent" && MARKETPLACE_AGENT_SLUG_RE.test(id)) {
    return `openbot://marketplace/agents/${encodeURIComponent(id)}`;
  }
  if (card.itemKind === "skill" && MARKETPLACE_SKILL_SLUG_RE.test(id)) {
    return `openbot://marketplace/skills/${encodeURIComponent(id)}`;
  }
  if (card.itemKind === "plugin" && id.length > 0) {
    return `openbot://plugins/${encodeURIComponent(id)}?environmentId=${env}`;
  }
  return `openbot://sections/${env}/marketplace`;
}

async function sendReplyConfirmation(
  onReply: OpenBotChatCardListProps["onReply"],
  replyText: string,
): Promise<boolean> {
  if (!onReply) return false;
  try {
    const result = await Promise.resolve(onReply(replyText));
    return result !== false;
  } catch {
    return false;
  }
}

const TRACE_KIND_COLORS: Readonly<Record<string, string>> = {
  model: "#3987e5",
  tool: "#199e70",
  waiting: "#8b92a1",
  handoff: "#9085e9",
};

const VAULT_SKIP_NOTES: Readonly<Record<string, string | Msg>> = {
  "agent-script": msg("Skipped vault auto-fill because the page uses a custom sign-in script."),
  "field-kind": msg("Skipped vault auto-fill because the field type requires manual verification."),
  "login-choice": msg("Multiple vault entries matched this origin; enter the credential once."),
  "no-secret": msg("No saved credential found in the vault for this origin."),
  "vault-unreadable": msg("The credential vault is currently locked or unreadable."),
};

function openExternalUrl(url: string, onOpenLink?: (url: string) => void): void {
  const trimmed = url.trim();
  if (!trimmed) return;
  if (onOpenLink) {
    onOpenLink(trimmed);
    return;
  }
  const appLink = parseAppLink(trimmed);
  if (appLink !== null) {
    openAppLink(appLink);
    return;
  }
  openUrl(trimmed);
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
  readonly children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      layout={{ padding: 12, gap: 8, borderWidth: 1 }}
      style={{
        background: theme.card,
        borderColor: danger ? theme.danger : theme.border,
        cornerRadius: 12,
      }}
    >
      <View
        layout={{
          flexDirection: "row",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <View layout={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text fontSize={11} fontWeight="medium" color={theme.secondary}>
            {eyebrow.toUpperCase()}
          </Text>
          {title ? (
            <Text fontSize={14} fontWeight="semibold" color={theme.foreground} numberOfLines={2}>
              {title}
            </Text>
          ) : null}
        </View>
        {badge ? (
          <View
            layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
            style={{ background: theme.subtle, cornerRadius: 999 }}
          >
            <Text fontSize={11} fontWeight="medium" color={theme.secondary}>
              {badge}
            </Text>
          </View>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function SettingLinkCard({
  environmentId,
  card,
  onOpenLink,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: OpenBotSettingLinkCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const targetUrl = resolveSettingTargetUrl(environmentId, card);
  return (
    <CardShell
      eyebrow={m(msg("Setting"))}
      title={card.title ?? card.settingId}
      badge={card.agentName}
    >
      {card.path && card.path.length > 0 ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.path.join(" › ")}
        </Text>
      ) : null}
      {card.note ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.note}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Button
          compact
          tone="secondary"
          label={m(msg("Open setting"))}
          onPress={() => openExternalUrl(targetUrl, onOpenLink)}
        />
      </View>
    </CardShell>
  );
}

function SkillSuggestionCard({
  environmentId,
  card,
  botId,
  onReply,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: OpenBotSkillSuggestionCardData;
  readonly botId?: string | null | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [pending, setPending] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [settled, setSettled] = useState<"accepted" | "dismissed" | null>(null);
  const canChangeSkill = useAtomValue(
    serverEnvironment.changeOpenBotSkill.permissionAtom(environmentId),
  );
  const canUseMarketplace = useAtomValue(
    serverEnvironment.openBotMarketplace.permissionAtom(environmentId),
  );
  const targetBotId = card.botId ?? botId ?? null;
  const canDecide = Boolean(targetBotId && card.suggestionId && canChangeSkill);
  const canInstallMarketplace = Boolean(
    targetBotId && card.action === "install" && card.skillId && card.versionId && canUseMarketplace,
  );
  const canInstallVersion = Boolean(
    targetBotId && card.action === "install" && card.skillId && card.version && canChangeSkill,
  );
  const canEnableSkill = Boolean(
    targetBotId && card.action === "install" && card.skillId && canChangeSkill,
  );
  const canCreateSkill = Boolean(
    targetBotId && card.action === "create" && card.instructions && canChangeSkill,
  );
  const canApprove =
    canDecide ||
    canInstallMarketplace ||
    canInstallVersion ||
    canEnableSkill ||
    canCreateSkill ||
    Boolean(onReply);
  const canDismiss = canDecide || Boolean(onReply);
  const actionBadge =
    card.action === "update"
      ? m(msg("Update"))
      : card.action === "install"
        ? m(msg("Install"))
        : m(msg("New skill"));

  const handleApprove = async () => {
    if (pending || settled) return;
    setPending(true);
    setErrorText(null);
    if (canDecide && targetBotId && card.suggestionId) {
      const res = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.changeOpenBotSkill,
        {
          environmentId,
          input: {
            botId: targetBotId,
            change: { _tag: "decide", suggestionId: card.suggestionId, accept: true },
          },
        },
        { reportFailure: false },
      );
      setPending(false);
      if (res._tag === "Success") {
        setSettled("accepted");
      } else {
        setErrorText(m(msg("Could not apply the skill suggestion.")));
      }
      return;
    }
    if (canInstallMarketplace && targetBotId && card.skillId && card.versionId) {
      const res = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.openBotMarketplace,
        {
          environmentId,
          input: {
            _tag: "installSkill",
            botId: targetBotId,
            skillId: card.skillId,
            versionId: card.versionId,
          },
        },
        { reportFailure: false },
      );
      setPending(false);
      if (res._tag === "Success") {
        setSettled("accepted");
      } else {
        setErrorText(m(msg("Could not install the skill from marketplace.")));
      }
      return;
    }
    if (canInstallVersion && targetBotId && card.skillId && card.version) {
      const res = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.changeOpenBotSkill,
        {
          environmentId,
          input: {
            botId: targetBotId,
            change: { _tag: "install", skillId: card.skillId, version: card.version },
          },
        },
        { reportFailure: false },
      );
      setPending(false);
      if (res._tag === "Success") {
        setSettled("accepted");
      } else {
        setErrorText(m(msg("Could not install the skill.")));
      }
      return;
    }
    if (canEnableSkill && targetBotId && card.skillId) {
      const res = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.changeOpenBotSkill,
        {
          environmentId,
          input: {
            botId: targetBotId,
            change: { _tag: "enable", skillId: card.skillId, enabled: true },
          },
        },
        { reportFailure: false },
      );
      setPending(false);
      if (res._tag === "Success") {
        setSettled("accepted");
      } else {
        setErrorText(m(msg("Could not enable the skill.")));
      }
      return;
    }
    if (canCreateSkill && targetBotId && card.instructions) {
      const res = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.changeOpenBotSkill,
        {
          environmentId,
          input: {
            botId: targetBotId,
            change: {
              _tag: "create",
              name: card.skillName.slice(0, 80),
              description: (card.description ?? card.question).slice(0, 500),
              instructions: card.instructions.slice(0, 20_000),
            },
          },
        },
        { reportFailure: false },
      );
      setPending(false);
      if (res._tag === "Success") {
        setSettled("accepted");
      } else {
        setErrorText(m(msg("Could not save the skill.")));
      }
      return;
    }
    const ok = await sendReplyConfirmation(
      onReply,
      m(msg`Approve skill suggestion: ${{ name: card.skillName }}`),
    );
    setPending(false);
    if (ok) {
      setSettled("accepted");
    } else {
      setErrorText(m(msg("Could not apply the skill suggestion.")));
    }
  };

  const handleDismiss = async () => {
    if (pending || settled) return;
    setPending(true);
    setErrorText(null);
    if (canDecide && targetBotId && card.suggestionId) {
      const res = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.changeOpenBotSkill,
        {
          environmentId,
          input: {
            botId: targetBotId,
            change: { _tag: "decide", suggestionId: card.suggestionId, accept: false },
          },
        },
        { reportFailure: false },
      );
      setPending(false);
      if (res._tag === "Success") {
        setSettled("dismissed");
      } else {
        setErrorText(m(msg("Could not dismiss the skill suggestion.")));
      }
      return;
    }
    const ok = await sendReplyConfirmation(
      onReply,
      m(msg`Dismiss skill suggestion: ${{ name: card.skillName }}`),
    );
    setPending(false);
    if (ok) {
      setSettled("dismissed");
    } else {
      setErrorText(m(msg("Could not dismiss the skill suggestion.")));
    }
  };

  return (
    <CardShell eyebrow={m(msg("Skill suggestion"))} title={card.skillName} badge={actionBadge}>
      {card.question ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.question}
        </Text>
      ) : null}
      {card.description && card.description !== card.question ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.description}
        </Text>
      ) : null}
      {card.instructions ? (
        <View layout={{ gap: 6 }}>
          <Pressable onPress={() => setExpanded((prev) => !prev)}>
            <Text fontSize={12} fontWeight="medium" color={theme.primaryText}>
              {expanded ? m(msg("Hide instructions")) : m(msg("Preview instructions"))}
            </Text>
          </Pressable>
          {expanded ? (
            <View layout={{ padding: 8 }} style={{ background: theme.subtle, cornerRadius: 8 }}>
              <Text fontSize={11} color={theme.foreground} numberOfLines={0}>
                {card.instructions}
              </Text>
            </View>
          ) : null}
        </View>
      ) : null}
      {errorText ? (
        <Text fontSize={12} color={theme.danger} numberOfLines={0}>
          {errorText}
        </Text>
      ) : null}
      {settled ? (
        <Text fontSize={12} color={theme.secondary}>
          {settled === "accepted" ? m(msg("Approved")) : m(msg("Dismissed"))}
        </Text>
      ) : canApprove || canDismiss ? (
        <View
          layout={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}
        >
          {canDismiss ? (
            <Button
              compact
              tone="text"
              disabled={pending}
              label={m(msg("Dismiss"))}
              onPress={() => {
                void handleDismiss();
              }}
            />
          ) : null}
          {canApprove ? (
            <Button
              compact
              tone="primary"
              disabled={pending}
              label={m(msg("Approve skill"))}
              onPress={() => {
                void handleApprove();
              }}
            />
          ) : null}
        </View>
      ) : null}
    </CardShell>
  );
}

function GoogleAppsStopCard({
  environmentId,
  card,
  onOpenLink,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: OpenBotGoogleAppsStopCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const title =
    card.stop === "credits"
      ? m(msg("Google Apps credits exhausted"))
      : m(msg("Google Apps limit reached"));
  const resetText = card.resetsAt ? new Date(card.resetsAt).toLocaleString() : null;

  return (
    <CardShell eyebrow={m(msg("Google Apps"))} title={title} badge={card.app.toUpperCase()} danger>
      {card.message ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.message}
        </Text>
      ) : null}
      {card.callsUsed !== undefined && card.allowance !== undefined ? (
        <Text fontSize={12} color={theme.secondary}>
          {m(msg`Usage: ${{ used: card.callsUsed }} / ${{ limit: card.allowance }}`)}
        </Text>
      ) : null}
      {resetText ? (
        <Text fontSize={12} color={theme.secondary}>
          {m(msg`Resets at ${{ time: resetText }}`)}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Button
          compact
          tone="secondary"
          label={m(msg("Open integrations"))}
          onPress={() =>
            openExternalUrl(
              `openbot://sections/${encodeURIComponent(environmentId)}/integrations`,
              onOpenLink,
            )
          }
        />
      </View>
    </CardShell>
  );
}

function BrowserSecretCard({
  environmentId,
  card,
  onOpenLink,
  onReply,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: OpenBotBrowserSecretCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [saveToVault, setSaveToVault] = useState(false);
  const [pending, setPending] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [settled, setSettled] = useState<"submit" | "cancel" | "takeover" | null>(null);
  const canVault = useAtomValue(serverEnvironment.openbotVaultAction.permissionAtom(environmentId));
  const isPassword = card.method === "password";
  const canOfferVaultSave = Boolean(canVault && card.vault && isPassword && !card.vault.blocked);
  const canCancel = canVault || Boolean(onReply);
  const title =
    card.method === "password"
      ? m(msg("Enter password"))
      : card.method === "authenticator"
        ? m(msg("Enter authenticator code"))
        : card.method === "code"
          ? m(msg("Enter verification code"))
          : card.method;
  const skipNoteEntry = card.vaultSkip ? VAULT_SKIP_NOTES[card.vaultSkip] : undefined;
  const skipNote = skipNoteEntry ? m(skipNoteEntry) : (card.vaultSkip ?? null);

  const handleSubmitSecret = async () => {
    if (pending || settled) return;
    if (!canVault) {
      setErrorText(m(msg("Vault credential submission is unavailable on this connection.")));
      return;
    }
    const entered = await promptSecret({
      title,
      placeholder: card.digits ? m(msg`${{ digits: card.digits }}-digit code`) : title,
      confirmText: m(msg("Submit")),
    });
    const trimmed = entered?.trim() ?? "";
    if (!trimmed) return;
    setPending(true);
    setErrorText(null);
    const res = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotVaultAction,
      {
        environmentId,
        input: {
          _tag: "respondSecretRequest",
          requestId: card.requestId,
          approved: true,
          manualSecret: trimmed,
          ...(canOfferVaultSave && saveToVault ? { saveToVault: true } : {}),
        },
      },
      { reportFailure: false },
    );
    setPending(false);
    if (res._tag === "Success") {
      setSettled("submit");
    } else {
      setErrorText(m(msg("Failed to submit browser credential.")));
    }
  };

  const handleCancel = async () => {
    if (pending || settled) return;
    setPending(true);
    setErrorText(null);
    if (canVault) {
      const res = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.openbotVaultAction,
        {
          environmentId,
          input: {
            _tag: "respondSecretRequest",
            requestId: card.requestId,
            approved: false,
          },
        },
        { reportFailure: false },
      );
      if (res._tag === "Success") {
        setPending(false);
        setSettled("cancel");
        return;
      }
    }
    const ok = await sendReplyConfirmation(
      onReply,
      m(msg`Cancel browser secret request ${{ requestId: card.requestId }}`),
    );
    setPending(false);
    if (ok) {
      setSettled("cancel");
    } else {
      setErrorText(m(msg("Failed to cancel browser credential request.")));
    }
  };

  const handleTakeover = async () => {
    if (pending || settled || !card.previewUrl) return;
    setErrorText(null);
    if (canVault) {
      setPending(true);
      const res = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.openbotVaultAction,
        {
          environmentId,
          input: {
            _tag: "dismissSecretRequest",
            requestId: card.requestId,
          },
        },
        { reportFailure: false },
      );
      setPending(false);
      if (res._tag === "Success") {
        setSettled("takeover");
        openExternalUrl(card.previewUrl, onOpenLink);
      } else {
        setErrorText(m(msg("Failed to request browser takeover.")));
      }
      return;
    }
    openExternalUrl(card.previewUrl, onOpenLink);
  };

  return (
    <CardShell eyebrow={m(msg("Browser sign-in"))} title={title} badge={card.origin}>
      {skipNote ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {skipNote}
        </Text>
      ) : null}
      {errorText ? (
        <Text fontSize={12} color={theme.danger} numberOfLines={0}>
          {errorText}
        </Text>
      ) : null}
      {settled ? (
        <Text fontSize={12} color={theme.secondary}>
          {settled === "submit"
            ? m(msg("Submitted"))
            : settled === "takeover"
              ? m(msg("Switched to browser takeover"))
              : m(msg("Cancelled"))}
        </Text>
      ) : (
        <View layout={{ gap: 8 }}>
          {!canVault ? (
            <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
              {m(msg("Vault credential submission is unavailable on this connection."))}
            </Text>
          ) : canOfferVaultSave ? (
            <Pressable
              disabled={pending}
              onPress={() => setSaveToVault((prev) => !prev)}
              layout={{ alignSelf: "flex-start" }}
            >
              <Text fontSize={12} color={theme.secondary}>
                {saveToVault
                  ? m(msg("☑ Save password to vault"))
                  : m(msg("☐ Save password to vault"))}
              </Text>
            </Pressable>
          ) : null}
          <View
            layout={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}
          >
            {canCancel ? (
              <Button
                compact
                tone="text"
                disabled={pending}
                label={m(msg("Cancel"))}
                onPress={() => {
                  void handleCancel();
                }}
              />
            ) : null}
            {card.previewUrl ? (
              <Button
                compact
                tone="secondary"
                disabled={pending}
                label={m(msg("Take over"))}
                onPress={() => {
                  void handleTakeover();
                }}
              />
            ) : null}
            {canVault ? (
              <Button
                compact
                tone="primary"
                disabled={pending}
                label={m(msg("Enter securely"))}
                onPress={() => {
                  void handleSubmitSecret();
                }}
              />
            ) : null}
          </View>
        </View>
      )}
    </CardShell>
  );
}

function DashboardPageCard({
  environmentId,
  card,
  onOpenLink,
}: {
  readonly environmentId: EnvironmentId;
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
      <View layout={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
        {card.publicUrl ? (
          <Button
            compact
            tone="secondary"
            label={m(msg("Copy link"))}
            onPress={() => copyText(card.publicUrl!)}
          />
        ) : null}
        <Button
          compact
          tone="primary"
          label={m(msg("Open page"))}
          onPress={() =>
            openExternalUrl(
              card.publicUrl ?? `openbot://sections/${encodeURIComponent(environmentId)}/dashboard`,
              onOpenLink,
            )
          }
        />
      </View>
    </CardShell>
  );
}

function ChartCard({ card }: { readonly card: OpenBotChartCardData }) {
  const m = useMessages();
  const theme = useTheme();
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
        if (numeric !== undefined) pushBar(label, numeric);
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
      <View layout={{ gap: 8 }}>
        {bars.slice(0, showTable ? 50 : 8).map((item) => {
          const denom = item.max && item.max > 0 ? item.max : maxAbs;
          const pct = Math.max(4, Math.min(100, Math.round((Math.abs(item.value) / denom) * 100)));
          return (
            <View key={item.id} layout={{ gap: 3 }}>
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Text
                  fontSize={12}
                  color={theme.foreground}
                  numberOfLines={1}
                  layout={{ flex: 1, minWidth: 0 }}
                >
                  {item.label}
                </Text>
                <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
                  {`${item.value}${item.max !== undefined ? ` / ${item.max}` : ""}${unit ? ` ${unit}` : ""}`}
                </Text>
              </View>
              <View
                layout={{ height: 6, width: "100%", overflow: "hidden" }}
                style={{ background: theme.subtle, cornerRadius: 3 }}
              >
                <View
                  layout={{ height: 6, width: `${pct}%` }}
                  style={{ background: theme.primary, cornerRadius: 3 }}
                />
              </View>
            </View>
          );
        })}
        {bars.length > 8 ? (
          <Pressable onPress={() => setShowTable((prev) => !prev)}>
            <Text fontSize={12} fontWeight="medium" color={theme.primaryText}>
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
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const frameHeight = expanded
    ? Math.max(360, card.height ?? 360)
    : Math.min(280, Math.max(160, card.height ?? 220));

  return (
    <CardShell eyebrow={m(msg("Visual preview"))} title={card.title}>
      <View
        layout={{ height: frameHeight, overflow: "hidden", borderWidth: 1 }}
        style={{ background: theme.screen, borderColor: theme.border, cornerRadius: 10 }}
      >
        <WebView
          source={card.html ? { html: card.html } : { url: card.src ?? "about:blank" }}
          layout={{ flex: 1 }}
          nested
          opensLinksExternally
          scrollEnabled
          javaScriptEnabled
        />
      </View>
      <View layout={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
        <Button
          compact
          tone="secondary"
          label={expanded ? m(msg("Compact")) : m(msg("Expand"))}
          onPress={() => setExpanded((prev) => !prev)}
        />
        {card.src ? (
          <Button
            compact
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
  environmentId,
  card,
  onOpenLink,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: OpenBotMarketplaceSuggestionCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  return (
    <CardShell eyebrow={m(msg("Marketplace"))} title={card.name} badge={card.itemKind}>
      {card.description ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.description}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Button
          compact
          tone="primary"
          label={m(msg("Open listing"))}
          onPress={() => openExternalUrl(resolveMarketplaceUrl(environmentId, card), onOpenLink)}
        />
      </View>
    </CardShell>
  );
}

function RoutineCard({
  environmentId,
  card,
  onOpenLink,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: OpenBotRoutineCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  return (
    <CardShell
      eyebrow={m(msg("Routine"))}
      title={card.routineName}
      badge={card.active === false ? m(msg("Paused")) : (card.action ?? m(msg("Active")))}
    >
      {card.scheduleLabel || card.cron ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {[card.scheduleLabel ?? card.cron, card.timezone].filter(Boolean).join(" · ")}
        </Text>
      ) : null}
      {card.nextRunAt ? (
        <Text fontSize={12} color={theme.secondary}>
          {m(msg`Next run: ${{ time: card.nextRunAt }}`)}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
        <Button
          compact
          tone="secondary"
          label={m(msg("Open schedule"))}
          onPress={() =>
            openExternalUrl(
              `openbot://sections/${encodeURIComponent(environmentId)}/schedule`,
              onOpenLink,
            )
          }
        />
      </View>
    </CardShell>
  );
}

function RoutineWebhookCard({ card }: { readonly card: OpenBotRoutineWebhookCardData }) {
  const m = useMessages();
  const theme = useTheme();
  const badge =
    card.connected === true
      ? m(msg("Connected"))
      : card.connected === false
        ? m(msg("Disconnected"))
        : card.action;

  return (
    <CardShell eyebrow={m(msg("Routine webhook"))} title={card.routineName} badge={badge}>
      {card.eventType ? (
        <Text fontSize={12} color={theme.secondary}>
          {card.eventType}
        </Text>
      ) : null}
      {card.url ? (
        <View layout={{ padding: 8 }} style={{ background: theme.subtle, cornerRadius: 8 }}>
          <Text fontSize={11} color={theme.foreground} numberOfLines={2}>
            {card.url}
          </Text>
        </View>
      ) : null}
      {card.filters && card.filters.length > 0 ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.filters.join(" · ")}
        </Text>
      ) : null}
      {card.url ? (
        <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Button
            compact
            tone="secondary"
            label={m(msg("Copy webhook URL"))}
            onPress={() => copyText(card.url!)}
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
  const theme = useTheme();
  const [selectedModel, setSelectedModel] = useState(card.model ?? card.models?.[0]?.id ?? "");
  const [pending, setPending] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [settled, setSettled] = useState<"approved" | "declined" | null>(null);
  const meta = [
    selectedModel || card.model,
    card.aspect,
    card.resolution,
    card.duration ? `${card.duration}s` : null,
    card.sizeBytes ? formatCompactBytes(card.sizeBytes) : null,
    card.costCredits !== undefined && card.costCredits !== null ? `${card.costCredits} cr` : null,
  ].filter(Boolean);

  const handleDecision = async (decision: "approved" | "declined") => {
    if (pending || settled || !onReply) return;
    setPending(true);
    setErrorText(null);
    const requestId = card.requestId ?? "";
    const replyText =
      decision === "approved"
        ? selectedModel
          ? requestId
            ? m(msg`Approve media request ${{ requestId }} using ${{ model: selectedModel }}`)
            : m(msg`Approve media request using ${{ model: selectedModel }}`)
          : requestId
            ? m(msg`Approve media request ${{ requestId }}`)
            : m(msg("Approve media request"))
        : requestId
          ? m(msg`Decline media request ${{ requestId }}`)
          : m(msg("Decline media request"));
    const ok = await sendReplyConfirmation(onReply, replyText);
    setPending(false);
    if (ok) {
      setSettled(decision);
    } else {
      setErrorText(m(msg("Could not send media decision.")));
    }
  };

  return (
    <CardShell
      eyebrow={m(msg("Media approval"))}
      title={card.fileName ?? card.prompt}
      badge={card.mediaKind}
    >
      {card.prompt && card.fileName ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.prompt}
        </Text>
      ) : null}
      {card.reason ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.reason}
        </Text>
      ) : null}
      {meta.length > 0 ? (
        <Text fontSize={12} color={theme.secondary}>
          {meta.join(" · ")}
        </Text>
      ) : null}
      {onReply && card.models && card.models.length > 1 ? (
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {card.models.map((option) => (
            <Button
              key={option.id}
              compact
              tone={selectedModel === option.id ? "primary" : "secondary"}
              disabled={pending || settled !== null}
              label={option.name}
              onPress={() => setSelectedModel(option.id)}
            />
          ))}
        </View>
      ) : null}
      {errorText ? (
        <Text fontSize={12} color={theme.danger} numberOfLines={0}>
          {errorText}
        </Text>
      ) : null}
      {settled ? (
        <Text fontSize={12} color={theme.secondary}>
          {settled === "approved" ? m(msg("Approved")) : m(msg("Declined"))}
        </Text>
      ) : onReply ? (
        <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          <Button
            compact
            tone="text"
            disabled={pending}
            label={m(msg("Decline"))}
            onPress={() => {
              void handleDecision("declined");
            }}
          />
          <Button
            compact
            tone="primary"
            disabled={pending}
            label={m(msg("Approve"))}
            onPress={() => {
              void handleDecision("approved");
            }}
          />
        </View>
      ) : null}
    </CardShell>
  );
}

function MeetTranscriptCard({ card }: { readonly card: OpenBotMeetTranscriptCardData }) {
  const m = useMessages();
  const theme = useTheme();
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
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.progress ?? card.notice}
        </Text>
      ) : null}
      {card.notes ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.notes}
        </Text>
      ) : null}
      {card.lines.length > 0 ? (
        <View layout={{ gap: 6 }}>
          <Pressable onPress={() => setExpanded((prev) => !prev)}>
            <Text fontSize={12} fontWeight="medium" color={theme.primaryText}>
              {expanded
                ? m(msg("Hide transcript"))
                : m(msg`Show ${{ count: card.lines.length }} lines`)}
            </Text>
          </Pressable>
          {expanded ? (
            <View
              layout={{ gap: 4, padding: 8 }}
              style={{ background: theme.subtle, cornerRadius: 8 }}
            >
              {card.lines.slice(0, 30).map((line) => (
                <Text key={line.id} fontSize={12} color={theme.foreground} numberOfLines={0}>
                  {`${line.speaker ? `${line.speaker}: ` : ""}${line.text}`}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
      {transcriptText ? (
        <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Button
            compact
            tone="secondary"
            label={m(msg("Copy transcript"))}
            onPress={() => copyText(transcriptText)}
          />
        </View>
      ) : null}
    </CardShell>
  );
}

function InstructionsChangeCard({
  environmentId,
  card,
  botId,
  onReply,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: OpenBotInstructionsChangeCardData;
  readonly botId?: string | null | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [status, setStatus] = useState(card.status ?? "proposed");
  const [pending, setPending] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const canSaveInstructions = useAtomValue(
    serverEnvironment.saveOpenBotInstructions.permissionAtom(environmentId),
  );
  const targetBotId = card.agentId ?? botId ?? null;
  const canSaveDirect = Boolean(targetBotId && canSaveInstructions);
  const canApply = canSaveDirect || Boolean(onReply);
  const canReject = Boolean(onReply);
  const canUndo = canSaveDirect || Boolean(onReply);
  const diff = previewDiffLines(card.before, card.after);

  const handleApply = async () => {
    if (pending || status !== "proposed") return;
    setPending(true);
    setErrorText(null);
    if (canSaveDirect && targetBotId) {
      const res = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.saveOpenBotInstructions,
        {
          environmentId,
          input: {
            botId: targetBotId,
            text: card.after,
            expected: card.before,
          },
        },
        { reportFailure: false },
      );
      setPending(false);
      if (res._tag === "Success") {
        setStatus("applied");
      } else {
        setErrorText(m(msg("Failed to apply instructions edit.")));
      }
      return;
    }
    const ok = await sendReplyConfirmation(
      onReply,
      card.filePath
        ? m(msg`Apply instructions change to ${{ filePath: card.filePath }}`)
        : m(msg("Apply instructions change")),
    );
    setPending(false);
    if (ok) {
      setStatus("applied");
    } else {
      setErrorText(m(msg("Failed to apply instructions edit.")));
    }
  };

  const handleReject = async () => {
    if (pending || status !== "proposed" || !onReply) return;
    setPending(true);
    setErrorText(null);
    const ok = await sendReplyConfirmation(
      onReply,
      card.filePath
        ? m(msg`Reject instructions change to ${{ filePath: card.filePath }}`)
        : m(msg("Reject instructions change")),
    );
    setPending(false);
    if (ok) {
      setStatus("rejected");
    } else {
      setErrorText(m(msg("Failed to reject instructions edit.")));
    }
  };

  const handleUndo = async () => {
    if (pending || status !== "applied") return;
    setPending(true);
    setErrorText(null);
    if (canSaveDirect && targetBotId) {
      const res = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.saveOpenBotInstructions,
        {
          environmentId,
          input: {
            botId: targetBotId,
            text: card.before,
            expected: card.after,
          },
        },
        { reportFailure: false },
      );
      setPending(false);
      if (res._tag === "Success") {
        setStatus("undone");
      } else {
        setErrorText(m(msg("Failed to undo instructions edit.")));
      }
      return;
    }
    const ok = await sendReplyConfirmation(
      onReply,
      card.filePath
        ? m(msg`Reverted instructions update to ${{ filePath: card.filePath }}`)
        : m(msg("Reverted instructions update")),
    );
    setPending(false);
    if (ok) {
      setStatus("undone");
    } else {
      setErrorText(m(msg("Failed to undo instructions edit.")));
    }
  };

  return (
    <CardShell
      eyebrow={m(msg("Instructions change"))}
      title={card.filePath ?? card.summary ?? m(msg("Agent instructions"))}
      badge={status}
    >
      {card.summary && card.filePath ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.summary}
        </Text>
      ) : null}
      {diff.length > 0 ? (
        <View layout={{ gap: 2, padding: 8 }} style={{ background: theme.subtle, cornerRadius: 8 }}>
          {diff.map((line) => (
            <Text
              key={line.id}
              fontSize={11}
              color={line.kind === "del" ? theme.danger : theme.primary}
              numberOfLines={0}
            >
              {line.kind === "del" ? `- ${line.text}` : `+ ${line.text}`}
            </Text>
          ))}
        </View>
      ) : null}
      {errorText ? (
        <Text fontSize={12} color={theme.danger} numberOfLines={0}>
          {errorText}
        </Text>
      ) : null}
      {status === "proposed" && (canApply || canReject) ? (
        <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
          {canReject ? (
            <Button
              compact
              tone="text"
              disabled={pending}
              label={m(msg("Reject"))}
              onPress={() => {
                void handleReject();
              }}
            />
          ) : null}
          {canApply ? (
            <Button
              compact
              tone="primary"
              disabled={pending}
              label={m(msg("Apply"))}
              onPress={() => {
                void handleApply();
              }}
            />
          ) : null}
        </View>
      ) : status === "applied" && canUndo ? (
        <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Button
            compact
            tone="secondary"
            disabled={pending}
            label={m(msg("Undo"))}
            onPress={() => {
              void handleUndo();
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
  const theme = useTheme();
  return (
    <CardShell
      eyebrow={m(msg("Server install"))}
      title={card.name ?? m(msg("Remote host"))}
      badge={card.step}
    >
      {card.command ? (
        <View layout={{ padding: 8 }} style={{ background: theme.subtle, cornerRadius: 8 }}>
          <Text fontSize={11} color={theme.foreground} numberOfLines={0}>
            {card.command}
          </Text>
        </View>
      ) : null}
      {card.safetyNotice ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.safetyNotice}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
        {card.command ? (
          <Button
            compact
            tone="primary"
            label={m(msg("Copy command"))}
            onPress={() => copyText(card.command!)}
          />
        ) : null}
        {card.url ? (
          <Button
            compact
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
  const theme = useTheme();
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
      <Text fontSize={12} color={theme.secondary}>
        {summaryParts.join(" · ")}
      </Text>
      <View layout={{ gap: 6 }}>
        {card.spans.slice(0, 14).map((span) => {
          const end = span.end ?? now;
          const dur = Math.max(0, end - span.start);
          const leftPct = Math.max(0, Math.min(92, ((span.start - minStart) / totalMs) * 100));
          const widthPct = Math.max(4, Math.min(100 - leftPct, (dur / totalMs) * 100));
          const barColor = span.failed ? theme.danger : (TRACE_KIND_COLORS[span.kind] ?? "#3987e5");
          return (
            <View key={span.id} layout={{ gap: 2 }}>
              <View
                layout={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <Text
                  fontSize={12}
                  color={theme.foreground}
                  numberOfLines={1}
                  layout={{ flex: 1, minWidth: 0 }}
                >
                  {`${span.parentId ? "  ↳ " : ""}${span.name}`}
                </Text>
                <Text fontSize={11} color={theme.secondary}>
                  {formatDurationMs(dur)}
                </Text>
              </View>
              <View
                layout={{ height: 5, width: "100%", overflow: "hidden" }}
                style={{ background: theme.subtle, cornerRadius: 3 }}
              >
                <View
                  layout={{ height: 5, marginLeft: `${leftPct}%`, width: `${widthPct}%` }}
                  style={{ background: barColor, cornerRadius: 3 }}
                />
              </View>
              {span.error ? (
                <Text fontSize={11} color={theme.danger} numberOfLines={0}>
                  {span.error}
                </Text>
              ) : null}
            </View>
          );
        })}
      </View>
    </CardShell>
  );
}

function HealthRequestCard({
  environmentId,
  card,
  onReply,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: OpenBotHealthRequestCardData;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [declined, setDeclined] = useState(false);
  const [pending, setPending] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);
  const canMobileBridge = useAtomValue(
    serverEnvironment.openbotMobileBridgeAction.permissionAtom(environmentId),
  );
  const canDecline =
    !declined &&
    card.status === "pending" &&
    Boolean((card.requestId && canMobileBridge) || onReply);

  const handleDecline = async () => {
    if (pending || declined) return;
    setPending(true);
    setErrorText(null);
    if (card.requestId && canMobileBridge) {
      const res = await runAtomCommand(
        appAtomRegistry,
        serverEnvironment.openbotMobileBridgeAction,
        {
          environmentId,
          input: { _tag: "decline", requestId: card.requestId },
        },
        { reportFailure: false },
      );
      setPending(false);
      if (res._tag === "Success") {
        setDeclined(true);
      } else {
        setErrorText(m(msg("Failed to decline request.")));
      }
      return;
    }
    const ok = await sendReplyConfirmation(
      onReply,
      card.requestId
        ? m(msg`Declined health request (${{ requestId: card.requestId }}).`)
        : m(msg("Declined health request.")),
    );
    setPending(false);
    if (ok) {
      setDeclined(true);
    } else {
      setErrorText(m(msg("Failed to decline request.")));
    }
  };

  return (
    <CardShell
      eyebrow={m(msg("Health request"))}
      title={
        card.title ??
        (card.action === "write" ? m(msg("Write health data")) : m(msg("Read health data")))
      }
      badge={declined ? m(msg("Declined")) : card.status}
    >
      <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
        {card.types.join(", ")}
      </Text>
      {card.outcome ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.outcome}
        </Text>
      ) : null}
      {(errorText ?? card.error) ? (
        <Text fontSize={12} color={theme.danger} numberOfLines={0}>
          {errorText ?? card.error}
        </Text>
      ) : null}
      {canDecline ? (
        <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Button
            compact
            tone="text"
            disabled={pending}
            label={m(msg("Decline"))}
            onPress={() => {
              void handleDecline();
            }}
          />
        </View>
      ) : null}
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
  const theme = useTheme();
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
          image={imageLoaderFor(card.src)}
          resizeMode="cover"
          layout={{ width: "100%", height: 192 }}
          style={{ background: theme.subtle, cornerRadius: 12 }}
        />
      ) : null}
      {card.prompt ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.prompt}
        </Text>
      ) : null}
      {card.error ? (
        <Text fontSize={12} color={theme.danger} numberOfLines={0}>
          {card.error}
        </Text>
      ) : null}
      {card.src ? (
        <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
          <Button
            compact
            tone="secondary"
            label={m(msg("Open media"))}
            onPress={() => openExternalUrl(card.src!, onOpenLink)}
          />
        </View>
      ) : null}
    </CardShell>
  );
}

function CreditsHoldCard({
  environmentId,
  card,
  onOpenLink,
  onReply,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: OpenBotCreditsHoldCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resolvedText, setResolvedText] = useState<string | null>(null);

  if (dismissed) return null;

  const images = card.images ?? 0;
  const videos = card.videos ?? 0;
  const primaryAction = resolveCreditsHoldPrimaryAction(card);
  const hasOwnCredits = primaryAction === "use-own";

  const title =
    card.reason === "balance"
      ? m(msg("More credits needed"))
      : m(msg("Credits are turned off for bots"));

  const summary =
    card.message ??
    (card.reason === "balance"
      ? images > 0 && videos > 0
        ? m(
            msg`This media step costs ${{ cost: card.cost }} credits (balance: ${{ balance: card.balance ?? 0 }}).`,
          )
        : videos > 0
          ? m(
              msg`Generating ${{ count: videos }} video(s) costs ${{ cost: card.cost }} credits (balance: ${{ balance: card.balance ?? 0 }}).`,
            )
          : images > 0
            ? m(
                msg`Generating ${{ count: images }} image(s) costs ${{ cost: card.cost }} credits (balance: ${{ balance: card.balance ?? 0 }}).`,
              )
            : m(
                msg`This step costs ${{ cost: card.cost }} credits (balance: ${{ balance: card.balance ?? 0 }}).`,
              )
      : card.canEnable
        ? m(msg("Bot credit spending is currently disabled on this server."))
        : m(msg("Ask a server admin to enable bot credit spending.")));

  const handleUseOwnCredits = async () => {
    if (busy || resolvedText) return;
    if (!onReply) {
      setDismissed(true);
      return;
    }
    setBusy(true);
    const ok = await sendReplyConfirmation(
      onReply,
      m(msg("Use my personal credits for this step and continue.")),
    );
    setBusy(false);
    if (ok) {
      setResolvedText(m(msg("Continuing with personal credits")));
    }
  };

  return (
    <CardShell
      eyebrow={m(msg("Credits hold"))}
      title={title}
      badge={m(msg`${{ cost: card.cost }} credits`)}
    >
      {typeof card.balance === "number" ? (
        <Text fontSize={12} color={theme.secondary}>
          {m(msg`Balance: ${{ balance: card.balance }}`)}
        </Text>
      ) : null}
      <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
        {summary}
      </Text>
      {hasOwnCredits ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {m(
            msg`Your personal balance has ${{ own: card.own ?? 0 }} credits available for this step.`,
          )}
        </Text>
      ) : null}
      {resolvedText ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {resolvedText}
        </Text>
      ) : (
        <View
          layout={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}
        >
          <Button
            compact
            tone="text"
            disabled={busy}
            label={m(msg("Skip"))}
            onPress={() => setDismissed(true)}
          />
          {primaryAction === "buy-credits" ? (
            <Button
              compact
              tone="primary"
              disabled={busy}
              label={m(msg("Buy credits"))}
              onPress={() => openExternalUrl("/settings/provider-accounts", onOpenLink)}
            />
          ) : null}
          {primaryAction === "use-own" ? (
            <Button
              compact
              tone="primary"
              disabled={busy}
              label={m(msg("Use my credits"))}
              onPress={() => {
                void handleUseOwnCredits();
              }}
            />
          ) : null}
          {primaryAction === "turn-on" ? (
            <Button
              compact
              tone="primary"
              disabled={busy}
              label={m(msg("Turn on"))}
              onPress={() =>
                openExternalUrl(
                  `openbot://sections/${encodeURIComponent(environmentId)}/policies`,
                  onOpenLink,
                )
              }
            />
          ) : null}
        </View>
      )}
    </CardShell>
  );
}

function McpSignInCard({
  environmentId,
  card,
  onOpenLink,
  onReply,
}: {
  readonly environmentId: EnvironmentId;
  readonly card: OpenBotMcpSignInCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean | void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const [signedIn, setSignedIn] = useState(card.signedIn === true);
  const [sending, setSending] = useState(false);
  const [continued, setContinued] = useState(false);
  const address = displayMcpAddress(card.url);
  const targetUrl = resolveMcpSignInTarget(environmentId, card);

  const handleSignIn = () => {
    openExternalUrl(targetUrl, onOpenLink);
    setSignedIn(true);
  };

  const handleContinue = async () => {
    if (sending || continued || !onReply) return;
    setSending(true);
    const ok = await sendReplyConfirmation(
      onReply,
      m(msg`I signed in to ${{ name: card.name }}. Please continue.`),
    );
    setSending(false);
    if (ok) setContinued(true);
  };

  return (
    <CardShell
      eyebrow={m(msg("MCP sign-in"))}
      title={card.name}
      badge={signedIn ? m(msg("Signed in")) : m(msg("Sign-in required"))}
    >
      {address ? (
        <Text fontSize={11} color={theme.secondary} numberOfLines={2}>
          {address}
        </Text>
      ) : null}
      {card.note ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {card.note}
        </Text>
      ) : null}
      {continued ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {m(msg`Continued with ${{ name: card.name }}`)}
        </Text>
      ) : signedIn ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {m(msg("Signed in. Tap Continue to resume."))}
        </Text>
      ) : null}
      <View layout={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
        <Button
          compact
          tone={signedIn ? "secondary" : "primary"}
          disabled={sending}
          label={signedIn ? m(msg("Open MCP settings")) : m(msg("Sign in"))}
          onPress={handleSignIn}
        />
        {onReply ? (
          <Button
            compact
            tone={signedIn ? "primary" : "secondary"}
            disabled={sending || continued}
            label={continued ? m(msg("Continued")) : m(msg("Continue"))}
            onPress={() => {
              void handleContinue();
            }}
          />
        ) : null}
      </View>
    </CardShell>
  );
}

function NearPaymentRecordCard({
  card,
  onOpenLink,
}: {
  readonly card: OpenBotNearPaymentRecordCardData;
  readonly onOpenLink?: ((url: string) => void) | undefined;
}) {
  const m = useMessages();
  const theme = useTheme();
  const info = describeNearPaymentRecord(card);
  const title =
    card.state === "paid"
      ? m(msg`Paid ${{ amount: info.formattedAmount }}`)
      : card.state === "sending" || card.state === "uncertain"
        ? m(msg`Paying ${{ amount: info.formattedAmount }}`)
        : m(msg`Did not pay ${{ amount: info.formattedAmount }}`);
  const badge =
    card.state === "paid"
      ? card.automatic
        ? m(msg("Automatic"))
        : m(msg("Approved"))
      : card.state === "sending"
        ? m(msg("Sending"))
        : card.state === "rejected"
          ? m(msg("Rejected"))
          : card.state === "failed"
            ? m(msg("Payment failed"))
            : m(msg("Not confirmed"));

  return (
    <CardShell eyebrow={m(msg("NEAR payment"))} title={title} badge={badge} danger={info.danger}>
      {info.subtitle ? (
        <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
          {info.subtitle}
        </Text>
      ) : null}
      {card.state === "sending" ? (
        <Text fontSize={12} color={theme.secondary}>
          {m(msg("Sending payment…"))}
        </Text>
      ) : card.detail && card.state !== "paid" ? (
        <Text
          fontSize={12}
          color={card.state === "failed" ? theme.danger : theme.secondary}
          numberOfLines={0}
        >
          {card.detail}
        </Text>
      ) : null}
      {info.transactionUrl || card.transactionHash ? (
        <View
          layout={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}
        >
          {card.transactionHash ? (
            <Button
              compact
              tone="text"
              label={m(msg("Copy hash"))}
              onPress={() => copyText(card.transactionHash!)}
            />
          ) : null}
          {info.transactionUrl ? (
            <Button
              compact
              tone="secondary"
              label={m(msg("Transaction"))}
              onPress={() => openExternalUrl(info.transactionUrl!, onOpenLink)}
            />
          ) : null}
        </View>
      ) : null}
    </CardShell>
  );
}

export function OpenBotChatCardList({
  environmentId,
  cards,
  botId,
  onOpenLink,
  onReply,
}: OpenBotChatCardListProps) {
  if (cards.length === 0) return null;

  return (
    <View layout={{ gap: 8, marginTop: 8 }}>
      {cards.map((card, index) => {
        const key = `${card.kind}-${index}`;
        switch (card.kind) {
          case "setting-link":
            return (
              <SettingLinkCard
                key={key}
                environmentId={environmentId}
                card={card}
                onOpenLink={onOpenLink}
              />
            );
          case "skill-suggestion":
            return (
              <SkillSuggestionCard
                key={key}
                environmentId={environmentId}
                card={card}
                botId={botId}
                onReply={onReply}
              />
            );
          case "google-apps-stop":
            return (
              <GoogleAppsStopCard
                key={key}
                environmentId={environmentId}
                card={card}
                onOpenLink={onOpenLink}
              />
            );
          case "browser-secret":
            return (
              <BrowserSecretCard
                key={key}
                environmentId={environmentId}
                card={card}
                onOpenLink={onOpenLink}
                onReply={onReply}
              />
            );
          case "dashboard-page":
            return (
              <DashboardPageCard
                key={key}
                environmentId={environmentId}
                card={card}
                onOpenLink={onOpenLink}
              />
            );
          case "chart":
            return <ChartCard key={key} card={card} />;
          case "chat-visual":
            return <ChatVisualCard key={key} card={card} onOpenLink={onOpenLink} />;
          case "marketplace-suggestion":
            return (
              <MarketplaceSuggestionCard
                key={key}
                environmentId={environmentId}
                card={card}
                onOpenLink={onOpenLink}
              />
            );
          case "routine":
            return (
              <RoutineCard
                key={key}
                environmentId={environmentId}
                card={card}
                onOpenLink={onOpenLink}
              />
            );
          case "routine-webhook":
            return <RoutineWebhookCard key={key} card={card} />;
          case "media-approval":
            return <MediaApprovalCard key={key} card={card} onReply={onReply} />;
          case "meet-transcript":
            return <MeetTranscriptCard key={key} card={card} />;
          case "instructions-change":
            return (
              <InstructionsChangeCard
                key={key}
                environmentId={environmentId}
                card={card}
                botId={botId}
                onReply={onReply}
              />
            );
          case "server-install":
            return <ServerInstallCard key={key} card={card} onOpenLink={onOpenLink} />;
          case "trace-waterfall":
            return <TraceWaterfallCard key={key} card={card} />;
          case "health-request":
            return (
              <HealthRequestCard
                key={key}
                environmentId={environmentId}
                card={card}
                onReply={onReply}
              />
            );
          case "inline-media":
            return <InlineMediaCard key={key} card={card} onOpenLink={onOpenLink} />;
          case "credits-hold":
            return (
              <CreditsHoldCard
                key={key}
                environmentId={environmentId}
                card={card}
                onOpenLink={onOpenLink}
                onReply={onReply}
              />
            );
          case "mcp-sign-in":
            return (
              <McpSignInCard
                key={key}
                environmentId={environmentId}
                card={card}
                onOpenLink={onOpenLink}
                onReply={onReply}
              />
            );
          case "near-payment-record":
            return <NearPaymentRecordCard key={key} card={card} onOpenLink={onOpenLink} />;
        }
      })}
    </View>
  );
}

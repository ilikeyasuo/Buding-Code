import { useAtomValue } from "@effect/atom-react";
import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { PreviewStreamControl } from "@t3tools/client-runtime/preview/server-browser-stream";
import { deriveThreadQueueWorkflowState } from "@t3tools/client-runtime/state/thread-workflows";
import { AuthOrchestrationOperateScope, AuthPreviewOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { INCOGNITO_BROWSER_PROFILE_ID } from "@t3tools/contracts/browserProfile";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { DesktopBotDisplay, PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotChannelSummary } from "@t3tools/contracts/openbotChannels";
import {
  PreviewTeachResult,
  type PreviewSessionSnapshot,
  type PreviewTakeover,
  type PreviewTeachCommand,
  type PreviewTeachStep,
} from "@t3tools/contracts/preview";
import { resolveAddressBarInput, resolveSearchUrlTemplate } from "@t3tools/shared/preview";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { T, useGT, Var } from "gt-react";
import {
  AppWindowIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronUpIcon,
  CircleIcon,
  CircleStopIcon,
  CrosshairIcon,
  ExternalLinkIcon,
  EyeOffIcon,
  GlobeIcon,
  GraduationCapIcon,
  GripVerticalIcon,
  HandIcon,
  HelpCircleIcon,
  LinkIcon,
  LocateFixedIcon,
  LogInIcon,
  MailIcon,
  MessageSquareIcon,
  MonitorIcon,
  PauseIcon,
  PencilIcon,
  PictureInPicture2Icon,
  PlayIcon,
  PlusIcon,
  ShieldAlertIcon,
  SmartphoneIcon,
  SquareIcon,
  StickyNoteIcon,
  WalletIcon,
  XIcon,
} from "lucide-react";
import {
  lazy,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { previewRuntimeTabId } from "../../../browser/previewRuntimeTabId";
import { useComposerDraftStore } from "../../../composerDraftStore";
import { useLocalStorage } from "../../../hooks/useLocalStorage";
import { useNowSecond } from "../../../hooks/useNowSecond";
import { getClientSettings } from "../../../hooks/useSettings";
import { useStableCallback } from "../../../hooks/useStableCallback";
import {
  awaitAttachmentUploads,
  getUploadedAttachments,
  releaseAttachmentUpload,
  startAttachmentUpload,
} from "../../../lib/attachmentUploadQueue";
import { observeResize } from "../../../lib/observeResize";
import { OwnerWindowContext, useOwnerWindow } from "../../../lib/ownerWindow";
import { cn, newMessageId, newThreadId, randomUUID } from "../../../lib/utils";
import {
  useOpenBotBrowserWindowState,
  type OpenBotBrowserSessionDescriptor,
  type OpenBotBrowserWindowEvent,
} from "../../../openbotDesktopBridge";
import { usePreviewMiniPlayerStore } from "../../../previewMiniPlayerStore";
import {
  readThreadPreviewState,
  setActivePreviewTab,
  useActivePreviewSessions,
} from "../../../previewStateStore";
import { resolveProjectDefaultProviderModelSelection } from "../../../providerInstances";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../../rightPanelStore";
import { useEnvironmentSpeechInput } from "../../../speech/useEnvironmentSpeechInput";
import { useQuietThreadProjection, useServerConfigs } from "../../../state/entities";
import { previewEnvironment } from "../../../state/preview";
import { serverEnvironment } from "../../../state/server";
import { useEnvironmentScope } from "../../../state/session";
import { environmentThreadShells, threadEnvironment } from "../../../state/threads";
import { useAtomCommand } from "../../../state/use-atom-command";
import { useOrchestrationCommand } from "../../../state/use-orchestration-command";
import { preparePopoutDocument, revealThreadPopout } from "../../../threadPopoutStore";
import { MemberAvatar } from "../../channels/ChannelAvatar";
import { MemberRequest } from "../../channels/ChannelRequests";
import { BotAskUiCard } from "../../chat/BotAskUiCard";
import { BotEmailConfirmCard } from "../../chat/BotEmailConfirmCard";
import { BotMobileBridgeCard } from "../../chat/BotMobileBridgeCard";
import { BotNearSignCard } from "../../chat/BotNearSignCard";
import { BotVaultApprovalCard } from "../../chat/BotVaultApprovalCard";
import { ComposerSpeechControls } from "../../chat/ComposerSpeechButton";
import { closePreviewSession } from "../../preview/closePreviewSession";
import { openPreviewSession } from "../../preview/openPreviewSession";
import { previewBridge } from "../../preview/previewBridge";
import { OpenBotClientBrowserHubPanel } from "../../settings/OpenBotClientBrowserHubPanel";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { PortalContainerContext } from "../../ui/portal-container";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { SharedTooltipProvider } from "../../ui/shared-tooltip";
import { toastManager } from "../../ui/toast";
import type { BotActivity, DockSeat, PanelEnvironment } from "./activity";
import { BrowserHttpSignInPopover } from "./BrowserHttpSignInPopover";
import { BrowserLocalSignInDialog } from "./BrowserLocalSignInDialog";
import type { BrowserDockPosition, BrowserDockPreference } from "./preferences";

type BrowserDockExpandedCard =
  | "vault"
  | "email"
  | "askUi"
  | "near"
  | "mobileBridge"
  | "request"
  | null;

interface PreviewHttpSignInChallenge {
  readonly origin: string;
  readonly realm: string;
  readonly refused: boolean;
}

interface PreviewSignInBridgeExtension {
  readonly answerHttpSignIn?: (
    tabId: string,
    answer: { readonly username: string; readonly password: string } | null,
  ) => Promise<void>;
  readonly openLocalSignIn?: (
    target: { readonly serverId: string; readonly tabId: string },
    url: string,
  ) => Promise<void>;
  readonly finishLocalSignIn?: (send: boolean) => Promise<{ readonly signedIn: boolean } | null>;
}

interface LocalSignInSessionState {
  readonly tabId: string;
  readonly url: string;
  readonly site: string;
  readonly server: string;
  readonly windowOpen: boolean;
  readonly pending: boolean;
  readonly error?: string | undefined;
}

function readHttpSignInFromTabState(state: unknown): PreviewHttpSignInChallenge | null {
  if (typeof state !== "object" || state === null || !("httpSignIn" in state)) return null;
  const raw = (state as { readonly httpSignIn?: unknown }).httpSignIn;
  if (typeof raw !== "object" || raw === null) return null;
  const candidate = raw as {
    readonly origin?: unknown;
    readonly realm?: unknown;
    readonly refused?: unknown;
  };
  if (typeof candidate.origin !== "string") return null;
  return {
    origin: candidate.origin,
    realm: typeof candidate.realm === "string" ? candidate.realm : "",
    refused: candidate.refused === true,
  };
}

function formatSignInHost(rawUrlOrOrigin: string): string {
  if (URL.canParse(rawUrlOrOrigin)) {
    return new URL(rawUrlOrOrigin).host;
  }
  return rawUrlOrOrigin;
}

const PreviewViewLazy = lazy(async () => ({
  default: (await import("../../preview/PreviewView")).PreviewView,
}));
const isTeachResult = Schema.is(PreviewTeachResult);
const EMPTY_THREAD_SHELL_ATOM = Atom.make<BotActivity["thread"] | null>(null).pipe(
  Atom.withLabel("browser-dock-empty-thread-shell"),
);
const EMPTY_NULL_ATOM = Atom.make<null>(null).pipe(Atom.withLabel("browser-dock-empty-null"));
const REPLY_AUTO_DISMISS_MS = 6_000;

interface BrowserDockCompletionItem {
  readonly id: string;
  readonly kind: "agent" | "skill";
  readonly insertText: string;
  readonly label: string;
  readonly detail: string | null;
}

interface BrowserDockCompletionMatch {
  readonly kind: "agent" | "skill";
  readonly start: number;
  readonly end: number;
  readonly query: string;
}

function detectBrowserDockCompletion(
  text: string,
  caret: number,
): BrowserDockCompletionMatch | null {
  const safeCaret = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, safeCaret);
  const match = /(?:^|\s)([@/])([^\s@/]*)$/.exec(before);
  if (!match) return null;
  const trigger = match[1];
  const query = match[2] ?? "";
  const tokenLength = 1 + query.length;
  return {
    kind: trigger === "@" ? "agent" : "skill",
    start: safeCaret - tokenLength,
    end: safeCaret,
    query: query.toLowerCase(),
  };
}

const BrowserDockNoteSchema = Schema.Struct({
  id: Schema.String,
  urlKey: Schema.String,
  pageUrl: Schema.optionalKey(Schema.String),
  tabId: Schema.optionalKey(Schema.String),
  text: Schema.String,
  selector: Schema.optionalKey(Schema.String),
  anchorText: Schema.optionalKey(Schema.String),
  snippet: Schema.optionalKey(Schema.String),
  tagName: Schema.optionalKey(Schema.String),
  componentName: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(Schema.String),
  origin: Schema.optionalKey(Schema.Literals(["local", "preview-annotation"])),
  createdAt: Schema.String,
});
export type BrowserDockNote = typeof BrowserDockNoteSchema.Type;
const BrowserDockNotesSchema = Schema.Array(BrowserDockNoteSchema);

export interface BrowserDockWindowTabDescriptor {
  readonly tabId: string;
  readonly threadId: string;
  readonly environmentId: string;
  readonly url: string | null;
  readonly title: string | null;
  readonly botId: string | null;
  readonly botName: string | null;
  readonly profileId: string | null;
  readonly controller: "human" | "agent" | "none";
  readonly takeoverActive: boolean;
  readonly loading: boolean;
  readonly active: boolean;
}

export type BrowserDockWindowSessionDescriptor = OpenBotBrowserSessionDescriptor & {
  readonly activeTabId?: string | null;
  readonly tabs?: readonly BrowserDockWindowTabDescriptor[];
};

const EMPTY_PREVIEW_ANNOTATIONS: readonly PreviewAnnotationPayload[] = [];

function collapseNoteLine(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function inlineNoteCode(value: string): string {
  const runs = value.match(/`+/g) ?? [];
  const fence = "`".repeat(Math.max(0, ...runs.map((run) => run.length)) + 1);
  const padding = value.startsWith("`") || value.endsWith("`") ? " " : "";
  return `${fence}${padding}${value}${padding}${fence}`;
}

function extractAnchorTextFromHtml(html: string): string {
  const stripped = html
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped.slice(0, 120);
}

export function normalizeBrowserNoteUrlKey(rawUrl: string | null): string {
  if (!rawUrl) return "general";
  try {
    const parsed = new URL(rawUrl);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return rawUrl.slice(0, 200);
  }
}

export function previewAnnotationToBrowserDockNote(
  annotation: PreviewAnnotationPayload,
  tabId?: string | null,
): BrowserDockNote {
  const firstElement = annotation.elements[0]?.element ?? null;
  const selector = firstElement?.selector?.trim() || undefined;
  const componentName = firstElement?.componentName?.trim() || undefined;
  const tagName = firstElement?.tagName?.trim().toLowerCase() || undefined;
  const htmlSnippet = firstElement?.htmlPreview?.trim().slice(0, 400) || undefined;
  const htmlText = htmlSnippet ? extractAnchorTextFromHtml(htmlSnippet) : "";
  const anchorText =
    componentName ||
    htmlText ||
    (tagName ? `<${tagName}>` : undefined) ||
    (selector ? selector.slice(0, 80) : undefined);
  const sourceFrame = firstElement?.source;
  const source =
    sourceFrame?.fileName != null
      ? `${sourceFrame.fileName}${sourceFrame.lineNumber != null ? `:${sourceFrame.lineNumber}` : ""}`
      : undefined;
  const comment = annotation.comment.trim();
  const fallbackText = anchorText ? `Note on ${anchorText}` : "Pinned page element";

  return {
    id: annotation.id,
    urlKey: normalizeBrowserNoteUrlKey(annotation.pageUrl),
    pageUrl: annotation.pageUrl,
    ...(tabId ? { tabId } : {}),
    text: (comment || fallbackText).slice(0, 500),
    ...(selector ? { selector } : {}),
    ...(anchorText ? { anchorText } : {}),
    ...(htmlSnippet ? { snippet: htmlSnippet } : {}),
    ...(tagName ? { tagName } : {}),
    ...(componentName ? { componentName } : {}),
    ...(source ? { source } : {}),
    origin: "preview-annotation",
    createdAt: annotation.createdAt,
  };
}

export function mergeBrowserDockNotes(input: {
  readonly localNotes: readonly BrowserDockNote[];
  readonly liveAnnotations: readonly PreviewAnnotationPayload[];
  readonly urlKey: string;
  readonly tabId?: string | null;
}): readonly BrowserDockNote[] {
  const merged = new Map<string, BrowserDockNote>();
  for (const annotation of input.liveAnnotations) {
    const mapped = previewAnnotationToBrowserDockNote(annotation, input.tabId);
    if (mapped.urlKey === input.urlKey) {
      merged.set(mapped.id, mapped);
    }
  }
  for (const note of input.localNotes) {
    if (note.urlKey !== input.urlKey) continue;
    if (!merged.has(note.id)) {
      merged.set(note.id, note);
    }
  }
  return [...merged.values()].toSorted((left, right) =>
    left.createdAt.localeCompare(right.createdAt),
  );
}

export function formatBrowserNotesPrompt(
  prompt: string,
  notes: readonly BrowserDockNote[],
  url: string | null,
  title: string | null,
): string {
  if (notes.length === 0) return prompt;
  const pageHeader = url
    ? title
      ? `[Browser context: ${title} (${url})]`
      : `[Browser context: ${url}]`
    : "[Browser notes]";
  const noteLines = notes.flatMap((note, index) => {
    const marker = `${index + 1}. `;
    const indent = " ".repeat(marker.length);
    const lines = [`${marker}${collapseNoteLine(note.text)}`];
    if (note.anchorText) {
      lines.push(`${indent}- Element: ${collapseNoteLine(note.anchorText)}`);
    }
    if (note.pageUrl && note.pageUrl !== url) {
      lines.push(`${indent}- Page: ${note.pageUrl}`);
    }
    if (note.selector) {
      lines.push(`${indent}- Selector: ${inlineNoteCode(note.selector)}`);
    }
    if (note.snippet) {
      lines.push(`${indent}- Snippet: ${inlineNoteCode(collapseNoteLine(note.snippet))}`);
    }
    if (note.source) {
      lines.push(`${indent}- Source: ${inlineNoteCode(note.source)}`);
    }
    return lines;
  });
  const block = [pageHeader, ...noteLines].join("\n");
  return prompt ? `${block}\n\n${prompt}` : block;
}

function safeResolveUrl(rawInput: string): string | null {
  try {
    return resolveAddressBarInput(rawInput, resolveSearchUrlTemplate(getClientSettings()));
  } catch {
    return null;
  }
}

function formatDisplayUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const path = parsed.pathname == "/" ? "" : parsed.pathname;
    return `${parsed.host}${path}`;
  } catch {
    return rawUrl;
  }
}

function snapshotUrl(snapshot: PreviewSessionSnapshot | null): string | null {
  if (!snapshot || snapshot.navStatus._tag == "Idle") return null;
  return snapshot.navStatus.url;
}

function elapsed(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function RecordingTime({ start }: { readonly start: number }) {
  return (
    <span className="tabular-nums">
      {elapsed(Math.max(0, Math.floor((useNowSecond() - start) / 1000)))}
    </span>
  );
}

function teachTaskText(steps: readonly PreviewTeachStep[], gt: ReturnType<typeof useGT>) {
  const lines = steps.map((step, index) => {
    const number = index + 1;
    const page = `\`${step.host}${step.path}\``;
    if (step.kind == "page") {
      return step.title
        ? gt`${{ number }}. Open ${{ page }} (“${{ title: step.title }}”)`
        : gt`${{ number }}. Open ${{ page }}`;
    }
    const role = step.role;
    return step.name
      ? gt`${{ number }}. Press “${{ name: step.name }}” (${{ role }})`
      : gt`${{ number }}. Press a control (${{ role }}) on ${{ page }}`;
  });
  return [gt`The recording has no typed text. Ask me for each value that I typed.`, ...lines].join(
    "\n",
  );
}

export interface BrowserDockTeachSession {
  readonly bot: OpenBotBot | null;
  readonly thread: BotActivity["thread"];
  readonly tabId: string;
}

export interface ActiveBrowserTab {
  readonly key: string;
  readonly threadKey: string;
  readonly threadRef: ScopedThreadRef;
  readonly tabId: string;
  readonly serverEpoch: string | null;
  readonly runtime: PreviewSessionSnapshot["runtime"];
  readonly profileId: string | null;
  readonly url: string | null;
  readonly title: string | null;
  readonly loading: boolean;
  readonly controller: "human" | "agent" | "none";
  readonly updatedAt: string;
  readonly isThreadActive: boolean;
  readonly bot: OpenBotBot | null;
  readonly botThread: BotActivity["thread"] | null;
  readonly channel: OpenBotChannelSummary | null;
  readonly takeoverActivity: BotActivity | null;
  readonly takeover: PreviewTakeover | null;
  readonly workingActivity: BotActivity | null;
}

export interface ActiveBrowserContext {
  readonly hasActiveBrowser: boolean;
  readonly dismissKey: string | null;
  readonly activeTabKey: string | null;
  readonly tabs: readonly ActiveBrowserTab[];
  readonly threadRef: ScopedThreadRef | null;
  readonly tabId: string | null;
  readonly serverEpoch: string | null;
  readonly runtime: PreviewSessionSnapshot["runtime"] | null;
  readonly url: string | null;
  readonly title: string | null;
  readonly loading: boolean;
  readonly controller: "human" | "agent" | "none";
  readonly bot: OpenBotBot | null;
  readonly botThread: BotActivity["thread"] | null;
  readonly channel: OpenBotChannelSummary | null;
  readonly takeoverActivity: BotActivity | null;
  readonly takeover: PreviewTakeover | null;
  readonly workingActivity: BotActivity | null;
}

export function buildDetachedBrowserTabDescriptors(
  tabs: readonly ActiveBrowserTab[],
  activeTabKey: string | null,
): readonly BrowserDockWindowTabDescriptor[] {
  return tabs.map((tab) => ({
    tabId: tab.tabId,
    threadId: tab.threadRef.threadId,
    environmentId: tab.threadRef.environmentId,
    url: tab.url,
    title: tab.title,
    botId: tab.bot?.id ?? null,
    botName: tab.bot?.name ?? null,
    profileId: tab.profileId,
    controller: tab.controller,
    takeoverActive: tab.takeover != null,
    loading: tab.loading,
    active: tab.key === activeTabKey,
  }));
}

function findThreadBotMatch(
  environments: readonly PanelEnvironment[],
  threadRef: ScopedThreadRef,
): {
  readonly bot: OpenBotBot | null;
  readonly botThread: BotActivity["thread"] | null;
  readonly channel: OpenBotChannelSummary | null;
  readonly takeoverActivity: BotActivity | null;
  readonly workingActivity: BotActivity | null;
} {
  const env = environments.find((item) => item.environmentId == threadRef.environmentId);
  if (!env) {
    return {
      bot: null,
      botThread: null,
      channel: null,
      takeoverActivity: null,
      workingActivity: null,
    };
  }
  const matchingActivities = env.activities.filter((item) => item.thread.id == threadRef.threadId);
  const takeoverActivity = matchingActivities.find((item) => item.mode == "takeover") ?? null;
  const workingActivity = matchingActivities.find((item) => item.mode == "working") ?? null;
  const primaryActivity = takeoverActivity ?? workingActivity ?? matchingActivities[0] ?? null;
  if (primaryActivity) {
    return {
      bot: primaryActivity.bot,
      botThread: primaryActivity.thread,
      channel: primaryActivity.channel,
      takeoverActivity,
      workingActivity,
    };
  }
  for (const seat of env.seats) {
    if (seat.kind == "bot") {
      const dm = seat.threads.find((thread) => thread.id == threadRef.threadId);
      if (dm) {
        return {
          bot: seat.bot,
          botThread: dm,
          channel: null,
          takeoverActivity: null,
          workingActivity: null,
        };
      }
    }
  }
  return {
    bot: null,
    botThread: null,
    channel: null,
    takeoverActivity: null,
    workingActivity: null,
  };
}

function findFallbackBotThread(
  environments: readonly PanelEnvironment[],
  activeEnvironmentId: string | undefined,
  activeThreadId: string | undefined,
): {
  readonly threadRef: ScopedThreadRef | null;
  readonly bot: OpenBotBot | null;
  readonly botThread: BotActivity["thread"] | null;
} {
  if (activeEnvironmentId && activeThreadId) {
    const ref: ScopedThreadRef = {
      environmentId: activeEnvironmentId as EnvironmentId,
      threadId: activeThreadId as ThreadId,
    };
    const match = findThreadBotMatch(environments, ref);
    return { threadRef: ref, bot: match.bot, botThread: match.botThread };
  }
  for (const env of environments) {
    for (const seat of env.seats) {
      if (seat.kind == "bot" && seat.threads[0]) {
        const thread = seat.threads[0];
        return {
          threadRef: { environmentId: thread.environmentId, threadId: thread.id },
          bot: seat.bot,
          botThread: thread,
        };
      }
    }
  }
  return { threadRef: null, bot: null, botThread: null };
}

export function useActiveBrowserContext(
  environments: readonly PanelEnvironment[],
  activeEnvironmentId: string | undefined,
  activeThreadId: string | undefined,
): ActiveBrowserContext {
  const activePreviews = useActivePreviewSessions();
  const allTakeovers = environments.flatMap((env) =>
    env.activities.filter((activity) => activity.mode == "takeover" && activity.takeover != null),
  );

  const tabEntries: ActiveBrowserTab[] = [];
  const seenKeys = new Set<string>();

  for (const [threadKey, state] of Object.entries(activePreviews)) {
    const threadRef = parseScopedThreadKey(threadKey);
    if (!threadRef) continue;
    const match = findThreadBotMatch(environments, threadRef);
    const sessions = Object.values(state.sessions);
    for (const snapshot of sessions) {
      const key = `${threadKey}:${snapshot.tabId}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const overlay = state.desktopByTabId[snapshot.tabId] ?? null;
      const nav = overlay?.navStatus ?? snapshot.navStatus;
      const takeoverForTab =
        match.takeoverActivity?.takeover?.tabId === snapshot.tabId ? match.takeoverActivity : null;
      const url = nav._tag == "Idle" ? (takeoverForTab?.takeover?.origin ?? null) : nav.url;
      const title = nav._tag == "Idle" ? null : nav.title || null;
      const controller =
        overlay?.controller ??
        (snapshot.automationOwner || match.workingActivity ? "agent" : "human");
      tabEntries.push({
        key,
        threadKey,
        threadRef,
        tabId: snapshot.tabId,
        serverEpoch: state.serverEpoch,
        runtime: snapshot.runtime ?? "desktop",
        profileId: snapshot.profileId ?? null,
        url,
        title,
        loading: overlay?.loading ?? nav._tag == "Loading",
        controller,
        updatedAt: snapshot.updatedAt,
        isThreadActive: state.activeTabId === snapshot.tabId,
        bot: match.bot,
        botThread: match.botThread,
        channel: match.channel,
        takeoverActivity: takeoverForTab,
        takeover: takeoverForTab?.takeover ?? null,
        workingActivity: match.workingActivity,
      });
    }
  }

  for (const takeoverActivity of allTakeovers) {
    const takeover = takeoverActivity.takeover;
    if (!takeover) continue;
    const threadRef: ScopedThreadRef = {
      environmentId: takeoverActivity.thread.environmentId,
      threadId: takeoverActivity.thread.id,
    };
    const threadKey = scopedThreadKey(threadRef);
    const key = `${threadKey}:${takeover.tabId}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const state = activePreviews[threadKey];
    const snapshot = state?.sessions[takeover.tabId] ?? state?.snapshot ?? null;
    const overlay = state?.desktopByTabId[takeover.tabId] ?? state?.desktopOverlay ?? null;
    const url = snapshotUrl(snapshot) ?? takeover.origin ?? null;
    const title =
      snapshot && snapshot.navStatus._tag != "Idle" ? snapshot.navStatus.title || null : null;
    tabEntries.push({
      key,
      threadKey,
      threadRef,
      tabId: takeover.tabId,
      serverEpoch: state?.serverEpoch ?? null,
      runtime: snapshot?.runtime ?? "server",
      profileId: snapshot?.profileId ?? null,
      url,
      title,
      loading: overlay?.loading ?? snapshot?.navStatus._tag == "Loading",
      controller: overlay?.controller ?? "agent",
      updatedAt: snapshot?.updatedAt ?? takeoverActivity.thread.updatedAt,
      isThreadActive: true,
      bot: takeoverActivity.bot,
      botThread: takeoverActivity.thread,
      channel: takeoverActivity.channel,
      takeoverActivity,
      takeover,
      workingActivity: takeoverActivity,
    });
  }

  const rankedTabs = tabEntries.toSorted((a, b) => {
    const score = (entry: ActiveBrowserTab) =>
      (entry.takeoverActivity ? 100 : 0) +
      (entry.threadRef.environmentId == activeEnvironmentId &&
      entry.threadRef.threadId == activeThreadId
        ? 40
        : 0) +
      (entry.isThreadActive ? 25 : 0) +
      (entry.workingActivity ? 20 : 0) +
      (entry.runtime == "server" ? 10 : 0);
    const diff = score(b) - score(a);
    return diff != 0 ? diff : b.updatedAt.localeCompare(a.updatedAt);
  });

  const primary = rankedTabs[0] ?? null;
  if (primary) {
    return {
      hasActiveBrowser: true,
      dismissKey: primary.takeoverActivity
        ? `takeover:${primary.takeoverActivity.key}`
        : `tab:${primary.key}`,
      activeTabKey: primary.key,
      tabs: rankedTabs,
      threadRef: primary.threadRef,
      tabId: primary.tabId,
      serverEpoch: primary.serverEpoch,
      runtime: primary.runtime,
      url: primary.url,
      title: primary.title,
      loading: primary.loading,
      controller: primary.controller,
      bot: primary.bot,
      botThread: primary.botThread,
      channel: primary.channel,
      takeoverActivity: primary.takeoverActivity,
      takeover: primary.takeover,
      workingActivity: primary.workingActivity,
    };
  }

  const fallback = findFallbackBotThread(environments, activeEnvironmentId, activeThreadId);
  return {
    hasActiveBrowser: false,
    dismissKey: null,
    activeTabKey: null,
    tabs: [],
    threadRef: fallback.threadRef,
    tabId: null,
    serverEpoch: null,
    runtime: null,
    url: null,
    title: null,
    loading: false,
    controller: "none",
    bot: fallback.bot,
    botThread: fallback.botThread,
    channel: null,
    takeoverActivity: null,
    takeover: null,
    workingActivity: null,
  };
}

type DockWindowPanel = {
  readonly name: string;
  readonly child: Window;
  readonly chat: HTMLElement;
  readonly popups: HTMLElement;
};

function BrowserDockWindow({
  displayId,
  edge,
  offset = 0.5,
  keyboard,
  onBlur,
  onClose,
  children,
}: {
  readonly displayId: number;
  readonly edge: BrowserDockPosition;
  readonly offset?: number;
  readonly keyboard: boolean;
  readonly onBlur: () => void;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const [panel, setPanel] = useState<DockWindowPanel | null>(null);
  const blur = useStableCallback(onBlur);
  const close = useStableCallback(onClose);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The main page owns the floating browser dock window and its lifecycle.
  useEffect(() => {
    const bridge = window.desktopBridge?.botPanels;
    if (!bridge) return;
    const name = `t3-bot-panel:${randomUUID()}`;
    let disposed = false;
    let cleanup: (() => void) | undefined;
    const open = async () => {
      await bridge.command({ type: "prepare", name, surface: "browserDock", displayId });
      if (disposed) return await bridge.command({ type: "close", name });
      const child = window.open("about:blank", name, "popup");
      if (!child) {
        await bridge.command({ type: "close", name });
        return;
      }
      const { ready, chat, popups, stopMirroringStyles } = preparePopoutDocument(child, true);
      child.addEventListener("blur", blur);
      child.addEventListener("pagehide", close, { once: true });
      cleanup = () => {
        stopMirroringStyles();
        child.removeEventListener("blur", blur);
        child.removeEventListener("pagehide", close);
      };
      if ((await ready) == "closed" || disposed || child.closed) return;
      setPanel({ name, child, chat, popups });
    };
    void open();
    return () => {
      disposed = true;
      cleanup?.();
      void bridge.command({ type: "close", name });
    };
  }, [displayId, blur, close]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Native window bounds must match rendered content so adjacent apps remain interactive.
  useLayoutEffect(() => {
    if (!panel || panel.child.closed) return;
    const content = panel.chat.firstElementChild;
    if (!content) return;
    const x11 = window.desktopBridge?.getClientPlatform() == "linux";
    const position = () => {
      const rect = content.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const regions = x11
        ? [...content.querySelectorAll("[data-dock-region]")]
            .map((node) => {
              const area = node.getBoundingClientRect();
              return {
                x: Math.max(0, Math.floor(area.left - rect.left)),
                y: Math.max(0, Math.floor(area.top - rect.top)),
                width: Math.ceil(area.width),
                height: Math.ceil(area.height),
              };
            })
            .filter((area) => area.width > 0 && area.height > 0)
            .slice(0, 3)
        : [];
      void window.desktopBridge?.botPanels?.command({
        type: "layout",
        name: panel.name,
        edge,
        offset,
        keyboard,
        width: Math.min(1024, Math.ceil(rect.width)),
        height: Math.min(1200, Math.ceil(rect.height)),
        regions,
      });
    };
    position();
    return observeResize(
      x11 ? [content, ...content.querySelectorAll("[data-dock-region]")] : content,
      position,
    );
  }, [panel, edge, offset, keyboard]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Transparent padding around the pill should forward clicks to underlying windows.
  useEffect(() => {
    if (!panel || panel.child.closed || window.desktopBridge?.getClientPlatform() == "linux")
      return;
    let ignoring = false;
    const pointer = (through: boolean) => {
      if (ignoring == through) return;
      ignoring = through;
      void window.desktopBridge?.botPanels?.command({ type: "pointer", name: panel.name, through });
    };
    const move = (event: MouseEvent) => {
      if (event.buttons || !(event.target instanceof Element)) return;
      pointer(!event.target.closest("[data-dock-region]") && !panel.popups.contains(event.target));
    };
    const leave = () => pointer(false);
    const doc = panel.child.document;
    doc.addEventListener("mousemove", move, true);
    doc.addEventListener("mouseleave", leave);
    return () => {
      doc.removeEventListener("mousemove", move, true);
      doc.removeEventListener("mouseleave", leave);
    };
  }, [panel]);

  if (!panel || panel.child.closed) return null;
  return createPortal(
    <div className="flex w-max">
      <OwnerWindowContext value={panel.child}>
        <PortalContainerContext value={panel.popups}>
          <SharedTooltipProvider>{children}</SharedTooltipProvider>
        </PortalContainerContext>
      </OwnerWindowContext>
    </div>,
    panel.chat,
  );
}

export function BrowserDockTeachDialog({
  session,
  onClose,
}: {
  readonly session: BrowserDockTeachSession;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { bot, thread, tabId } = session;
  const targetName = bot?.name ?? gt`Code`;
  const threadRef: ScopedThreadRef = { environmentId: thread.environmentId, threadId: thread.id };
  const canSend = useEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope);
  const sendTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [control, setControl] = useState<PreviewStreamControl | null>(null);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [pending, setPending] = useState<"start" | "save" | "discard" | null>(null);
  const send = useRef<((command: PreviewTeachCommand) => boolean) | null>(null);

  const failed = () => {
    setPending(null);
    toastManager.add({
      type: "error",
      title:
        startedAt == null
          ? gt`Could not start the recording of the task.`
          : gt`Could not stop the recording of the task.`,
    });
  };

  const saveSteps = async (steps: readonly PreviewTeachStep[]) => {
    onClose();
    if (steps.length <= 1) {
      toastManager.add({ type: "info", title: gt`The recording has no steps.` });
      return;
    }
    if (!canSend) {
      toastManager.add({
        type: "error",
        title: gt`This connection cannot send messages to the bot.`,
      });
      return;
    }
    const text = gt`I showed you a task in the browser. Learn it from the recording and save it as a skill. Then tell me in a few plain words what you learned.`;
    const instructions = teachTaskText(steps, gt);
    const file = new File([instructions], "recorded-task.txt", { type: "text/plain" });
    const attachment = {
      type: "file" as const,
      id: randomUUID(),
      name: file.name,
      mimeType: file.type,
      sizeBytes: file.size,
      file,
    };
    startAttachmentUpload({ environmentId: thread.environmentId, image: attachment });
    await awaitAttachmentUploads([attachment.id]);
    const attachments = getUploadedAttachments({
      environmentId: thread.environmentId,
      images: [attachment],
    });
    if (!attachments) {
      releaseAttachmentUpload(attachment.id);
      toastManager.add({ type: "error", title: gt`Could not upload the recorded task.` });
      return;
    }
    const result = await sendTurn({
      environmentId: thread.environmentId,
      input: {
        threadId: thread.id,
        message: { messageId: newMessageId(), role: "user", text, attachments },
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: "default",
        dispatchMode: "queue",
      },
    });
    releaseAttachmentUpload(attachment.id);
    if (result._tag == "Failure") {
      toastManager.add({ type: "error", title: gt`Could not send the recorded task.` });
    }
  };

  const request = (action: "start" | "save" | "discard") => {
    if (pending) return;
    const command: PreviewTeachCommand =
      action == "start" ? { type: "teachStart" } : { type: "teachStop", save: action == "save" };
    if (send.current?.(command)) setPending(action);
    else failed();
  };

  const close = () => {
    if (startedAt == null) onClose();
    else request("discard");
  };

  const recording = startedAt != null;
  const closeLabel = recording ? gt`Discard the recording` : gt`Close`;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) close();
      }}
    >
      <DialogPopup
        showCloseButton={false}
        className="h-[90dvh] overflow-hidden sm:max-w-[95vw]"
        onSubmit={(event) => event.stopPropagation()}
      >
        <div className="flex items-center gap-2 border-b p-3 sm:px-5">
          <div className="min-w-0 flex-1">
            <DialogTitle>
              <T>Teach a task</T>
            </DialogTitle>
            <p role="status" className="text-sm text-muted-foreground">
              {recording
                ? gt`${{ name: targetName }} records your steps`
                : gt`Show ${{ name: targetName }} a task on this page. ${{ name: targetName }} learns the steps and can do the task again.`}
            </p>
          </div>
          {recording ? (
            <Button
              variant="destructive"
              size="sm"
              aria-label={gt`Stop and save the recording`}
              title={gt`Stop and save the recording`}
              disabled={pending != null}
              onClick={() => request("save")}
            >
              <SquareIcon fill="currentColor" aria-hidden />
              <RecordingTime start={startedAt} />
            </Button>
          ) : (
            <Button
              variant="destructive"
              size="sm"
              disabled={
                pending != null || !control?.canOperate || control.controller == "another-viewer"
              }
              onClick={() => request("start")}
            >
              <CircleIcon fill="currentColor" aria-hidden />
              <T>Start recording</T>
            </Button>
          )}
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={closeLabel}
            title={closeLabel}
            disabled={pending != null}
            onClick={close}
          >
            <XIcon aria-hidden />
          </Button>
        </div>
        <div className="relative flex min-h-0 flex-1 flex-col">
          <Suspense>
            <PreviewViewLazy
              threadRef={threadRef}
              tabId={tabId}
              visible
              teaching={{
                send,
                onControl: (next) => {
                  setControl(next);
                  if (startedAt != null && next?.controller != "you" && !pending) onClose();
                  if (!next && pending) onClose();
                },
                onResult: (result) => {
                  if (!isTeachResult(result) || result.status == "unavailable") {
                    failed();
                    return;
                  }
                  if (result.status == "recording") {
                    setPending(null);
                    setStartedAt(Date.now());
                  } else if (pending == "save") {
                    void saveSteps(result.steps);
                  } else {
                    onClose();
                  }
                },
              }}
            />
          </Suspense>
        </div>
      </DialogPopup>
    </Dialog>
  );
}

function BrowserDockNotes({
  notes,
  onInsert,
  onJumpToElement,
  onRemove,
}: {
  readonly notes: readonly BrowserDockNote[];
  readonly onInsert: (note: BrowserDockNote) => void;
  readonly onJumpToElement: (note: BrowserDockNote) => void;
  readonly onRemove: (note: BrowserDockNote) => void;
}) {
  const gt = useGT();
  if (notes.length === 0) return null;
  return (
    <ul
      aria-label={gt`Browser page notes`}
      className="flex flex-wrap items-center gap-1 border-b border-border/60 pb-1.5"
    >
      {notes.map((note, index) => {
        const anchorSummary = note.anchorText ?? note.selector ?? null;
        const canJump = Boolean(note.selector || note.anchorText || note.pageUrl);
        return (
          <li
            key={note.id}
            className="inline-flex max-w-full items-center gap-0.5 rounded-full border border-border/70 bg-muted/50 py-0.5 pr-1 pl-1.5 text-xs"
          >
            <button
              type="button"
              aria-label={gt`Insert note ${{ number: index + 1 }} into prompt`}
              onClick={() => onInsert(note)}
              className="flex min-w-0 cursor-pointer items-center gap-1 text-start hover:text-foreground"
            >
              <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-background text-2xs font-semibold text-muted-foreground tabular-nums">
                {index + 1}
              </span>
              {anchorSummary ? (
                <span className="inline-flex max-w-28 shrink-0 items-center gap-0.5 rounded bg-background/80 px-1 py-px font-mono text-2xs text-primary">
                  <CrosshairIcon className="size-2.5 shrink-0" aria-hidden />
                  <span className="truncate">{anchorSummary}</span>
                </span>
              ) : null}
              <span className="max-w-44 truncate">{note.text}</span>
            </button>
            {canJump ? (
              <Button
                type="button"
                size="icon-tiny"
                variant="ghost"
                aria-label={gt`Jump to anchored element for note ${{ number: index + 1 }}`}
                title={
                  note.selector
                    ? gt`Jump to ${{ target: note.selector }}`
                    : gt`Jump to anchored element`
                }
                onClick={() => onJumpToElement(note)}
              >
                <LocateFixedIcon aria-hidden />
              </Button>
            ) : null}
            <Button
              type="button"
              size="icon-tiny"
              variant="ghost"
              aria-label={gt`Remove note ${{ number: index + 1 }}`}
              title={gt`Remove note`}
              onClick={() => onRemove(note)}
            >
              <XIcon aria-hidden />
            </Button>
          </li>
        );
      })}
    </ul>
  );
}

function BrowserDockTabStrip({
  tabs,
  activeTabKey,
  pipActive,
  detachedWindowActive,
  canOperatePreview,
  busy,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onDockDetached,
}: {
  readonly tabs: readonly ActiveBrowserTab[];
  readonly activeTabKey: string | null;
  readonly pipActive: boolean;
  readonly detachedWindowActive: boolean;
  readonly canOperatePreview: boolean;
  readonly busy: boolean;
  readonly onSelectTab: (tab: ActiveBrowserTab) => void;
  readonly onCloseTab: (tab: ActiveBrowserTab) => void;
  readonly onNewTab: () => void;
  readonly onDockDetached: () => void;
}) {
  const gt = useGT();
  if (tabs.length === 0 || (tabs.length === 1 && !pipActive && !detachedWindowActive)) {
    return null;
  }
  const distinctBots = new Set(tabs.map((tab) => tab.bot?.id ?? "")).size;

  return (
    <div
      data-dock-region
      className="surface-glass flex w-[min(92vw,34rem)] items-center gap-1.5 rounded-2xl border border-border/70 bg-background/95 px-2 py-1 text-xs shadow-md"
    >
      {pipActive || detachedWindowActive ? (
        <div className="flex shrink-0 items-center gap-1 pr-1">
          <Badge variant="secondary" size="sm">
            {detachedWindowActive ? <T>Window</T> : <T>PiP</T>}
          </Badge>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label={gt`Return browser to dock`}
            title={gt`Return browser to dock`}
            onClick={onDockDetached}
          >
            <T>Dock</T>
          </Button>
        </div>
      ) : null}

      <div
        role="tablist"
        aria-label={gt`Open browser tabs`}
        className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
      >
        {tabs.map((tab) => {
          const isActive = tab.key === activeTabKey;
          const label = tab.title ? tab.title : tab.url ? formatDisplayUrl(tab.url) : gt`New tab`;
          const dotClass = tab.takeover
            ? "bg-warning"
            : tab.controller === "agent"
              ? "bg-info"
              : "bg-success";
          return (
            <div
              key={tab.key}
              className={cn(
                "inline-flex max-w-44 shrink-0 items-center gap-1 rounded-lg border px-2 py-0.5 transition-colors",
                isActive
                  ? "border-primary/40 bg-accent text-accent-foreground"
                  : "border-transparent bg-muted/40 text-muted-foreground hover:bg-muted/80 hover:text-foreground",
              )}
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                onClick={() => onSelectTab(tab)}
                className="flex min-w-0 cursor-pointer items-center gap-1.5 text-start"
              >
                <span className={cn("size-1.5 shrink-0 rounded-full", dotClass)} aria-hidden />
                <span className="truncate font-medium">{label}</span>
                {distinctBots > 1 && tab.bot ? (
                  <span className="shrink-0 text-2xs opacity-70">{tab.bot.name}</span>
                ) : null}
              </button>
              {canOperatePreview ? (
                <Button
                  type="button"
                  size="icon-tiny"
                  variant="ghost"
                  disabled={busy}
                  aria-label={gt`Close tab ${{ title: label }}`}
                  title={gt`Close tab`}
                  onClick={() => onCloseTab(tab)}
                >
                  <XIcon aria-hidden />
                </Button>
              ) : null}
            </div>
          );
        })}
      </div>

      {canOperatePreview ? (
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          disabled={busy}
          aria-label={gt`Open new browser tab`}
          title={gt`New tab`}
          onClick={onNewTab}
        >
          <PlusIcon aria-hidden />
        </Button>
      ) : null}
    </div>
  );
}

function BrowserDockQueuePreview({
  threadRef,
  bot,
  canOperate,
  activeRunId,
  onStopActive,
  busyStop,
}: {
  readonly threadRef: ScopedThreadRef | null;
  readonly bot: OpenBotBot | null;
  readonly canOperate: boolean;
  readonly activeRunId: RunId | null;
  readonly onStopActive: () => void;
  readonly busyStop: boolean;
}) {
  const gt = useGT();
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const promote = useAtomCommand(threadEnvironment.promoteQueuedRun, { reportFailure: false });
  const resume = useAtomCommand(threadEnvironment.resumeThreadQueue, { reportFailure: false });
  const cancel = useAtomCommand(threadEnvironment.cancelQueuedRun, { reportFailure: false });
  const reorder = useAtomCommand(threadEnvironment.reorderQueuedRun, { reportFailure: false });
  const editQueued = useAtomCommand(threadEnvironment.editQueuedRun, { reportFailure: false });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const [busyRunId, setBusyRunId] = useState<RunId | null>(null);
  const [editing, setEditing] = useState<{
    readonly runId: RunId;
    readonly text: string;
  } | null>(null);
  const [draggedRunId, setDraggedRunId] = useState<RunId | null>(null);

  const workflow = projection ? deriveThreadQueueWorkflowState(projection) : null;
  const queued = workflow?.queuedRuns ?? [];
  const activeRun = workflow?.activeRun ?? null;
  const isHeld = workflow?.isHeld === true;
  const effectiveActiveRunId = activeRun?.id ?? activeRunId;

  if (!effectiveActiveRunId && queued.length === 0) return null;

  const handleSteerQueued = async (queuedRunId: RunId) => {
    if (!threadRef || !canOperate || busyRunId) return;
    setBusyRunId(queuedRunId);
    const result = workflow?.canSendNow
      ? await resume({
          environmentId: threadRef.environmentId,
          input: { threadId: threadRef.threadId, runId: queuedRunId },
        })
      : effectiveActiveRunId
        ? await promote({
            environmentId: threadRef.environmentId,
            input: {
              threadId: threadRef.threadId,
              queuedRunId,
              targetRunId: effectiveActiveRunId,
            },
          })
        : null;
    setBusyRunId(null);
    if (result?._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not steer queued message` });
    }
  };

  const handleResumeHeld = async () => {
    const head = queued[0];
    if (!threadRef || !canOperate || !head || busyRunId) return;
    setBusyRunId(head.run.id);
    const result = await resume({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, runId: head.run.id },
    });
    setBusyRunId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not resume queue` });
    }
  };

  const handleSaveEdit = async () => {
    if (!threadRef || !canOperate || !editing || busyRunId) return;
    const entry = queued.find((row) => row.run.id === editing.runId);
    const trimmed = editing.text.trim();
    if (!entry || !trimmed) return;
    setBusyRunId(editing.runId);
    const result = await editQueued({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        runId: editing.runId,
        text: trimmed,
        edit: {
          messageId: entry.messageId,
          attachments: entry.attachments,
        },
      },
    });
    setBusyRunId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not update queued message` });
      return;
    }
    setEditing(null);
  };

  const handleReorderBefore = async (runId: RunId, beforeRunId: RunId | null) => {
    if (!threadRef || !canOperate || busyRunId || runId === beforeRunId) return;
    setBusyRunId(runId);
    const result = await reorder({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, runId, beforeRunId },
    });
    setBusyRunId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not reorder queued message` });
    }
  };

  const handleMoveStep = async (index: number, delta: -1 | 1) => {
    const entry = queued[index];
    const targetIndex = index + delta;
    if (!entry || targetIndex < 0 || targetIndex >= queued.length) return;
    const beforeRunId =
      delta < 0 ? (queued[targetIndex]?.run.id ?? null) : (queued[targetIndex + 1]?.run.id ?? null);
    await handleReorderBefore(entry.run.id, beforeRunId);
  };

  const handleRunAsTask = async (entry: (typeof queued)[number]) => {
    if (!threadRef || !bot || !canOperate || busyRunId) return;
    const text = entry.text.trim();
    if (!text) return;
    const selection = bot.modelSelection ?? projection?.thread.modelSelection ?? null;
    if (!selection) {
      toastManager.add({
        type: "error",
        title: gt`Choose a model for this bot in Settings first.`,
      });
      return;
    }
    setBusyRunId(entry.run.id);
    const taskThreadId = newThreadId();
    const spawned = await startTurn({
      environmentId: threadRef.environmentId,
      input: {
        threadId: taskThreadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text,
          attachments: entry.attachments,
        },
        modelSelection: selection,
        runtimeMode: bot.runtimeMode,
        interactionMode: "default",
        bootstrap: {
          createThread: {
            projectId: bot.projectId,
            title: text.slice(0, 100),
            modelSelection: selection,
            runtimeMode: bot.runtimeMode,
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdAt: new Date().toISOString(),
          },
        },
      },
    });
    if (spawned._tag === "Failure") {
      setBusyRunId(null);
      toastManager.add({ type: "error", title: gt`Could not run queued item as a separate task` });
      return;
    }
    await cancel({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, runId: entry.run.id },
    });
    setBusyRunId(null);
    toastManager.add({ type: "success", title: gt`Started queued message as an independent task` });
  };

  const handleCancelQueued = async (queuedRunId: RunId) => {
    if (!threadRef || !canOperate || busyRunId) return;
    setBusyRunId(queuedRunId);
    const result = await cancel({
      environmentId: threadRef.environmentId,
      input: { threadId: threadRef.threadId, runId: queuedRunId },
    });
    setBusyRunId(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not cancel queued message` });
    } else if (editing?.runId === queuedRunId) {
      setEditing(null);
    }
  };

  const visibleQueued = queued.slice(0, 5);
  const hiddenCount = queued.length - visibleQueued.length;

  return (
    <div
      data-dock-region
      className="surface-glass flex w-full flex-col gap-1 rounded-2xl border border-border/70 bg-background/95 px-2.5 py-2 text-xs shadow-md"
    >
      {effectiveActiveRunId ? (
        <div className="flex items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-1.5">
            <span className="size-2 shrink-0 rounded-full bg-info" aria-hidden />
            <span className="truncate font-medium">
              {bot ? gt`${{ name: bot.name }} is working` : gt`Working on browser task`}
            </span>
          </span>
          {canOperate ? (
            <Button
              type="button"
              size="xs"
              variant="ghost-destructive"
              disabled={busyStop}
              onClick={onStopActive}
            >
              <CircleStopIcon aria-hidden />
              <T>Stop</T>
            </Button>
          ) : null}
        </div>
      ) : null}

      {isHeld && queued.length > 0 ? (
        <div
          role="status"
          className={cn(
            "flex items-center justify-between gap-2 rounded-lg border border-warning/40 bg-warning/10 px-2 py-1",
            effectiveActiveRunId && "mt-0.5",
          )}
        >
          <span className="flex min-w-0 items-center gap-1.5 font-medium text-foreground">
            <PauseIcon className="size-3 shrink-0 text-warning" aria-hidden />
            <span className="truncate">
              <T>Queue is held until resumed</T>
            </span>
          </span>
          {canOperate ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busyRunId !== null}
              onClick={() => void handleResumeHeld()}
            >
              <PlayIcon aria-hidden />
              <T>Resume</T>
            </Button>
          ) : null}
        </div>
      ) : null}

      {visibleQueued.length > 0 ? (
        <ul
          aria-label={gt`Queued instructions`}
          className={cn(
            "flex flex-col gap-1",
            (effectiveActiveRunId || isHeld) && "border-t border-border/60 pt-1",
          )}
        >
          {visibleQueued.map((entry, index) => {
            const preview = entry.text.trim() || gt`Attachment`;
            const isBusy = busyRunId === entry.run.id;
            const isEditingRow = editing?.runId === entry.run.id;
            return (
              <li
                key={entry.run.id}
                draggable={canOperate && !isEditingRow && busyRunId === null && queued.length > 1}
                onDragStart={(event) => {
                  setDraggedRunId(entry.run.id);
                  event.dataTransfer.effectAllowed = "move";
                }}
                onDragEnd={() => setDraggedRunId(null)}
                onDragOver={(event) => {
                  if (draggedRunId && draggedRunId !== entry.run.id) {
                    event.preventDefault();
                  }
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const sourceId = draggedRunId;
                  setDraggedRunId(null);
                  if (sourceId && sourceId !== entry.run.id) {
                    void handleReorderBefore(sourceId, entry.run.id);
                  }
                }}
                className={cn(
                  "flex flex-col gap-1 rounded-lg bg-muted/50 px-2 py-1",
                  draggedRunId === entry.run.id && "opacity-60",
                )}
              >
                {isEditingRow ? (
                  <div className="flex items-center gap-1">
                    <div className="min-w-0 flex-1">
                      <Input
                        size="compact"
                        value={editing.text}
                        disabled={isBusy}
                        aria-label={gt`Edit queued instruction`}
                        onChange={(event) =>
                          setEditing((current) =>
                            current ? { ...current, text: event.target.value } : null,
                          )
                        }
                        onKeyDown={(event) => {
                          if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                            event.preventDefault();
                            void handleSaveEdit();
                          } else if (event.key === "Escape") {
                            event.preventDefault();
                            setEditing(null);
                          }
                        }}
                      />
                    </div>
                    <Button
                      type="button"
                      size="icon-micro"
                      variant="default"
                      disabled={isBusy || !editing.text.trim()}
                      aria-label={gt`Save queued edit`}
                      title={gt`Save`}
                      onClick={() => void handleSaveEdit()}
                    >
                      <CheckIcon aria-hidden />
                    </Button>
                    <Button
                      type="button"
                      size="icon-micro"
                      variant="ghost"
                      disabled={isBusy}
                      aria-label={gt`Cancel queued edit`}
                      title={gt`Cancel`}
                      onClick={() => setEditing(null)}
                    >
                      <XIcon aria-hidden />
                    </Button>
                  </div>
                ) : (
                  <div className="flex items-center gap-1.5">
                    {canOperate && queued.length > 1 ? (
                      <GripVerticalIcon
                        className="size-3 shrink-0 cursor-grab text-muted-foreground"
                        aria-hidden
                      />
                    ) : null}
                    <Badge variant="outline" size="sm">
                      <T>Queued</T>
                    </Badge>
                    <span className="min-w-0 flex-1 truncate text-foreground">{preview}</span>
                    {canOperate ? (
                      <div className="flex shrink-0 items-center gap-0.5">
                        {queued.length > 1 ? (
                          <>
                            <Button
                              type="button"
                              size="icon-micro"
                              variant="ghost"
                              disabled={isBusy || busyRunId !== null || index === 0}
                              aria-label={gt`Move queued item up`}
                              title={gt`Move up`}
                              onClick={() => void handleMoveStep(index, -1)}
                            >
                              <ChevronUpIcon aria-hidden />
                            </Button>
                            <Button
                              type="button"
                              size="icon-micro"
                              variant="ghost"
                              disabled={isBusy || busyRunId !== null || index >= queued.length - 1}
                              aria-label={gt`Move queued item down`}
                              title={gt`Move down`}
                              onClick={() => void handleMoveStep(index, 1)}
                            >
                              <ChevronDownIcon aria-hidden />
                            </Button>
                          </>
                        ) : null}
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost"
                          disabled={isBusy || busyRunId !== null}
                          aria-label={gt`Edit queued item`}
                          title={gt`Edit`}
                          onClick={() => setEditing({ runId: entry.run.id, text: entry.text })}
                        >
                          <PencilIcon aria-hidden />
                        </Button>
                        {bot ? (
                          <Button
                            type="button"
                            size="icon-micro"
                            variant="ghost"
                            disabled={isBusy || busyRunId !== null || !entry.text.trim()}
                            aria-label={gt`Run queued item as independent task`}
                            title={gt`Run as task`}
                            onClick={() => void handleRunAsTask(entry)}
                          >
                            <PlusIcon aria-hidden />
                          </Button>
                        ) : null}
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost"
                          disabled={isBusy || busyRunId !== null}
                          aria-label={gt`Steer now`}
                          title={gt`Steer now`}
                          onClick={() => void handleSteerQueued(entry.run.id)}
                        >
                          <ArrowUpIcon aria-hidden />
                        </Button>
                        <Button
                          type="button"
                          size="icon-micro"
                          variant="ghost"
                          disabled={isBusy || busyRunId !== null}
                          aria-label={gt`Remove queued item`}
                          title={gt`Remove`}
                          onClick={() => void handleCancelQueued(entry.run.id)}
                        >
                          <XIcon aria-hidden />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                )}
              </li>
            );
          })}
          {hiddenCount > 0 ? (
            <li className="px-1 text-2xs text-muted-foreground">
              <T>
                +<Var>{hiddenCount}</Var> more queued
              </T>
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}

function BrowserDockIslandStrip({
  environmentId,
  bot,
  threadRef,
  thread,
  takeover,
  busyHandback,
  expandedCard,
  onToggleCard,
  onTakeOver,
  onHandBack,
  onSignInLocally,
  onOpenChat,
}: {
  readonly environmentId: EnvironmentId | null;
  readonly bot: OpenBotBot | null;
  readonly threadRef: ScopedThreadRef | null;
  readonly thread: BotActivity["thread"] | null;
  readonly takeover: PreviewTakeover | null;
  readonly busyHandback: boolean;
  readonly expandedCard: BrowserDockExpandedCard;
  readonly onToggleCard: (card: BrowserDockExpandedCard) => void;
  readonly onTakeOver: () => void;
  readonly onHandBack: () => void;
  readonly onSignInLocally?: (() => void) | undefined;
  readonly onOpenChat: () => void;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const [dismissedReplyId, setDismissedReplyId] = useState<string | null>(null);
  const [replyHeld, setReplyHeld] = useState(false);
  const vaultResult = useAtomValue(
    environmentId ? serverEnvironment.openbotVault({ environmentId, input: {} }) : EMPTY_NULL_ATOM,
  );
  const emailResult = useAtomValue(
    environmentId ? serverEnvironment.openbotEmail({ environmentId, input: {} }) : EMPTY_NULL_ATOM,
  );
  const askUiResult = useAtomValue(
    environmentId ? serverEnvironment.openbotAskUi({ environmentId, input: {} }) : EMPTY_NULL_ATOM,
  );
  const extensionsResult = useAtomValue(
    environmentId
      ? serverEnvironment.openbotExtensions({ environmentId, input: {} })
      : EMPTY_NULL_ATOM,
  );
  const mobileBridgeResult = useAtomValue(
    environmentId
      ? serverEnvironment.openbotMobileBridge({ environmentId, input: {} })
      : EMPTY_NULL_ATOM,
  );

  const pendingVaultCount =
    vaultResult && AsyncResult.isSuccess(vaultResult)
      ? vaultResult.value.pendingSecretRequests.filter(
          (req) => req.status === "pending" && (!bot || req.agentId === bot.id),
        ).length
      : 0;
  const pendingEmailCount =
    emailResult && AsyncResult.isSuccess(emailResult)
      ? (emailResult.value.pendingConfirmations ?? []).filter(
          (item) => !bot || item.agentId === bot.id,
        ).length
      : 0;
  const pendingAskUiCount =
    askUiResult && AsyncResult.isSuccess(askUiResult)
      ? askUiResult.value.pendingRequests.filter((request) => {
          if (request.status !== "pending") return false;
          if (request.threadId != null) {
            return threadRef
              ? request.threadId === threadRef.threadId
              : !bot || request.agentId === bot.id;
          }
          return !bot || request.agentId === bot.id;
        }).length
      : 0;
  const nearWallet =
    extensionsResult && AsyncResult.isSuccess(extensionsResult)
      ? (extensionsResult.value.nearWallet ?? null)
      : null;
  const pendingNearCount = nearWallet
    ? nearWallet.pendingRequests.filter(
        (request) => request.status === "pending" && (!bot || request.botId === bot.id),
      ).length
    : 0;
  const pendingMobileBridgeCount =
    mobileBridgeResult && AsyncResult.isSuccess(mobileBridgeResult)
      ? (mobileBridgeResult.value.pendingRequests ?? []).filter(
          (request) => !bot || request.agentId === bot.id,
        ).length
      : 0;
  const hasRuntimeRequest = Boolean(
    thread && bot && threadRef && (thread.hasPendingApprovals || thread.hasPendingUserInput),
  );
  const latestMessage = thread?.source.latestVisibleMessage ?? null;
  const showReply =
    latestMessage != null &&
    latestMessage.role === "assistant" &&
    latestMessage.text.trim().length > 0 &&
    latestMessage.id !== dismissedReplyId &&
    !takeover &&
    pendingVaultCount === 0 &&
    pendingEmailCount === 0 &&
    pendingAskUiCount === 0 &&
    pendingNearCount === 0 &&
    pendingMobileBridgeCount === 0 &&
    !hasRuntimeRequest;

  const autoDismissMessageId = showReply && latestMessage && !replyHeld ? latestMessage.id : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Auto-dismiss Browser Dock reply preview after 6 seconds unless hovered or focused.
  useEffect(() => {
    if (!autoDismissMessageId) return;
    const timer = ownerWindow.setTimeout(() => {
      setDismissedReplyId(autoDismissMessageId);
    }, REPLY_AUTO_DISMISS_MS);
    return () => ownerWindow.clearTimeout(timer);
  }, [autoDismissMessageId, ownerWindow]);

  const activeExpanded =
    (expandedCard === "vault" && pendingVaultCount > 0 && environmentId) ||
    (expandedCard === "email" && pendingEmailCount > 0 && environmentId) ||
    (expandedCard === "askUi" && pendingAskUiCount > 0 && environmentId) ||
    (expandedCard === "near" && pendingNearCount > 0 && environmentId) ||
    (expandedCard === "mobileBridge" && pendingMobileBridgeCount > 0 && environmentId) ||
    (expandedCard === "request" && hasRuntimeRequest && threadRef && bot)
      ? expandedCard
      : null;

  if (
    !takeover &&
    pendingVaultCount === 0 &&
    pendingEmailCount === 0 &&
    pendingAskUiCount === 0 &&
    pendingNearCount === 0 &&
    pendingMobileBridgeCount === 0 &&
    !hasRuntimeRequest &&
    !showReply
  ) {
    return null;
  }

  return (
    <div
      data-dock-region
      className="surface-glass flex w-full flex-col gap-1.5 rounded-2xl border border-border/70 bg-background/95 p-2 text-xs shadow-md"
    >
      {takeover ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-2.5 py-1.5">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <HandIcon className="size-3.5 shrink-0 text-warning" aria-hidden />
              <span className="truncate">
                {takeover.reason === "sign-in-blocked" ? (
                  <T>Sign-in required in browser</T>
                ) : (
                  <T>Browser takeover requested</T>
                )}
              </span>
            </div>
            <p className="truncate text-2xs text-muted-foreground">{takeover.origin}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            {takeover.reason === "sign-in-blocked" && onSignInLocally ? (
              <Button type="button" size="xs" variant="outline" onClick={onSignInLocally}>
                <LogInIcon aria-hidden />
                <T>Sign in locally</T>
              </Button>
            ) : null}
            <Button type="button" size="xs" variant="warning-outline" onClick={onTakeOver}>
              <T>Take over</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="default"
              disabled={busyHandback}
              onClick={onHandBack}
            >
              <CheckIcon aria-hidden />
              <T>Done</T>
            </Button>
          </div>
        </div>
      ) : null}

      {pendingVaultCount > 0 && environmentId ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-2.5 py-1.5">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <ShieldAlertIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
              <span className="truncate">
                <T>Vault approval needed</T>
              </span>
              <Badge variant="outline" size="sm">
                {pendingVaultCount}
              </Badge>
            </span>
            <Button
              type="button"
              size="xs"
              variant={activeExpanded === "vault" ? "secondary" : "outline"}
              onClick={() => onToggleCard(activeExpanded === "vault" ? null : "vault")}
            >
              {activeExpanded === "vault" ? <T>Hide</T> : <T>Review</T>}
            </Button>
          </div>
          {activeExpanded === "vault" ? (
            <div className="max-h-60 overflow-y-auto">
              <BotVaultApprovalCard environmentId={environmentId} agentId={bot?.id ?? null} />
            </div>
          ) : null}
        </div>
      ) : null}

      {pendingAskUiCount > 0 && environmentId ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-2.5 py-1.5">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <HelpCircleIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
              <span className="truncate">
                <T>Interactive prompt</T>
              </span>
              <Badge variant="outline" size="sm">
                {pendingAskUiCount}
              </Badge>
            </span>
            <Button
              type="button"
              size="xs"
              variant={activeExpanded === "askUi" ? "secondary" : "outline"}
              onClick={() => onToggleCard(activeExpanded === "askUi" ? null : "askUi")}
            >
              {activeExpanded === "askUi" ? <T>Hide</T> : <T>Review</T>}
            </Button>
          </div>
          {activeExpanded === "askUi" ? (
            <div className="max-h-64 overflow-y-auto">
              <BotAskUiCard
                environmentId={environmentId}
                {...(threadRef ? { threadIds: [threadRef.threadId] } : {})}
                {...(bot ? { agentIds: [bot.id] } : {})}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      {pendingNearCount > 0 && environmentId ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-2.5 py-1.5">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <WalletIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
              <span className="truncate">
                <T>NEAR wallet approval</T>
              </span>
              <Badge variant="outline" size="sm">
                {pendingNearCount}
              </Badge>
            </span>
            <Button
              type="button"
              size="xs"
              variant={activeExpanded === "near" ? "secondary" : "outline"}
              onClick={() => onToggleCard(activeExpanded === "near" ? null : "near")}
            >
              {activeExpanded === "near" ? <T>Hide</T> : <T>Review</T>}
            </Button>
          </div>
          {activeExpanded === "near" ? (
            <div className="max-h-64 overflow-y-auto">
              <BotNearSignCard environmentId={environmentId} agentId={bot?.id ?? null} />
            </div>
          ) : null}
        </div>
      ) : null}

      {pendingMobileBridgeCount > 0 && environmentId ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-2.5 py-1.5">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <SmartphoneIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
              <span className="truncate">
                <T>Mobile device request</T>
              </span>
              <Badge variant="outline" size="sm">
                {pendingMobileBridgeCount}
              </Badge>
            </span>
            <Button
              type="button"
              size="xs"
              variant={activeExpanded === "mobileBridge" ? "secondary" : "outline"}
              onClick={() =>
                onToggleCard(activeExpanded === "mobileBridge" ? null : "mobileBridge")
              }
            >
              {activeExpanded === "mobileBridge" ? <T>Hide</T> : <T>Review</T>}
            </Button>
          </div>
          {activeExpanded === "mobileBridge" ? (
            <div className="max-h-64 overflow-y-auto">
              <BotMobileBridgeCard environmentId={environmentId} agentId={bot?.id ?? null} />
            </div>
          ) : null}
        </div>
      ) : null}

      {pendingEmailCount > 0 && environmentId ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-primary/30 bg-primary/5 px-2.5 py-1.5">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <MailIcon className="size-3.5 shrink-0 text-primary" aria-hidden />
              <span className="truncate">
                <T>Email send confirmation</T>
              </span>
              <Badge variant="outline" size="sm">
                {pendingEmailCount}
              </Badge>
            </span>
            <Button
              type="button"
              size="xs"
              variant={activeExpanded === "email" ? "secondary" : "outline"}
              onClick={() => onToggleCard(activeExpanded === "email" ? null : "email")}
            >
              {activeExpanded === "email" ? <T>Hide</T> : <T>Review</T>}
            </Button>
          </div>
          {activeExpanded === "email" ? (
            <div className="max-h-64 overflow-y-auto">
              <BotEmailConfirmCard environmentId={environmentId} agentId={bot?.id ?? null} />
            </div>
          ) : null}
        </div>
      ) : null}

      {hasRuntimeRequest && threadRef && bot ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex items-center justify-between gap-2 rounded-xl border border-warning/40 bg-warning/10 px-2.5 py-1.5">
            <span className="flex min-w-0 items-center gap-1.5 font-medium">
              <MessageSquareIcon className="size-3.5 shrink-0 text-warning" aria-hidden />
              <span className="truncate">
                {thread?.hasPendingUserInput
                  ? gt`${{ name: bot.name }} has a question`
                  : gt`${{ name: bot.name }} needs approval`}
              </span>
            </span>
            <Button
              type="button"
              size="xs"
              variant={activeExpanded === "request" ? "secondary" : "outline"}
              onClick={() => onToggleCard(activeExpanded === "request" ? null : "request")}
            >
              {activeExpanded === "request" ? <T>Hide</T> : <T>Answer</T>}
            </Button>
          </div>
          {activeExpanded === "request" ? (
            <div className="max-h-64 overflow-y-auto">
              <MemberRequest threadRef={threadRef} bot={bot} />
            </div>
          ) : null}
        </div>
      ) : null}

      {showReply && latestMessage ? (
        <div
          className="flex items-start gap-2 rounded-xl bg-muted/40 px-2.5 py-1.5"
          onPointerEnter={() => setReplyHeld(true)}
          onPointerLeave={() => setReplyHeld(false)}
          onFocus={() => setReplyHeld(true)}
          onBlur={() => setReplyHeld(false)}
        >
          <div className="min-w-0 flex-1 space-y-0.5">
            <div className="flex items-center gap-1.5">
              <span className="font-medium text-foreground">{bot?.name ?? gt`Bot`}</span>
              <span className="text-2xs text-muted-foreground">
                <T>replied</T>
              </span>
            </div>
            <p className="line-clamp-2 whitespace-pre-wrap break-words text-muted-foreground">
              {latestMessage.text}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            <Button type="button" size="xs" variant="ghost" onClick={onOpenChat}>
              <ExternalLinkIcon aria-hidden />
              <T>Chat</T>
            </Button>
            <Button
              type="button"
              size="icon-micro"
              variant="ghost"
              aria-label={gt`Dismiss reply`}
              onClick={() => setDismissedReplyId(latestMessage.id)}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

export function BrowserDock({
  display,
  aboveApps,
  preference,
  context,
  environments = [],
  teachingActive,
  onStartTeach,
  onStopTeach,
  onTakeOver,
  onHide,
}: {
  readonly display: DesktopBotDisplay | null;
  readonly aboveApps: boolean;
  readonly preference: BrowserDockPreference;
  readonly context: ActiveBrowserContext;
  readonly environments?: readonly PanelEnvironment[];
  readonly teachingActive: boolean;
  readonly onStartTeach: (session: BrowserDockTeachSession) => void;
  readonly onStopTeach: () => void;
  readonly onTakeOver: (activityKey: string) => void;
  readonly onHide: () => void;
}) {
  const gt = useGT();
  const ownerWindow = useOwnerWindow();
  const navigate = useNavigate();
  const serverConfigs = useServerConfigs();
  const [manualCollapsed, setManualCollapsed] = useState(false);
  const [takeoverOverrideKey, setTakeoverOverrideKey] = useState<string | null>(null);
  const [selectedTabKey, setSelectedTabKey] = useState<string | null>(null);
  const [urlOpen, setUrlOpen] = useState(false);
  const [urlDraft, setUrlDraft] = useState("");
  const [composerOpen, setComposerOpen] = useState(true);
  const [composerDraft, setComposerDraft] = useState("");
  const [composerCaret, setComposerCaret] = useState(0);
  const [completionIndex, setCompletionIndex] = useState(0);
  const [completionDismissedStart, setCompletionDismissedStart] = useState<number | null>(null);
  const [composerFocused, setComposerFocused] = useState(false);
  const [notesOpen, setNotesOpen] = useState(false);
  const [anchorFieldsOpen, setAnchorFieldsOpen] = useState(false);
  const [pickingElement, setPickingElement] = useState(false);
  const [clientBrowsersOpen, setClientBrowsersOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState("");
  const [noteSelectorDraft, setNoteSelectorDraft] = useState("");
  const [noteAnchorTextDraft, setNoteAnchorTextDraft] = useState("");
  const [noteSnippetDraft, setNoteSnippetDraft] = useState("");
  const [selectedBotKey, setSelectedBotKey] = useState<string | null>(null);
  const [expandedCard, setExpandedCard] = useState<BrowserDockExpandedCard>(null);
  const [httpSignInsByTab, setHttpSignInsByTab] = useState<
    Readonly<Record<string, PreviewHttpSignInChallenge>>
  >({});
  const [httpSignInUsername, setHttpSignInUsername] = useState<{
    readonly key: string;
    readonly value: string;
  }>({ key: "", value: "" });
  const [localSignIn, setLocalSignIn] = useState<LocalSignInSessionState | null>(null);
  const [busyAction, setBusyAction] = useState<
    "open" | "teach" | "handback" | "stop" | "send" | "tab" | null
  >(null);
  const urlInputRef = useRef<HTMLInputElement | null>(null);
  const composerInputRef = useRef<HTMLInputElement | null>(null);
  const noteInputRef = useRef<HTMLInputElement | null>(null);

  const [allNotes, setAllNotes] = useLocalStorage<
    readonly BrowserDockNote[],
    readonly BrowserDockNote[]
  >("t3code:openbot-browser-dock-notes:v1", [], BrowserDockNotesSchema);

  const selectedTab =
    (selectedTabKey ? context.tabs.find((tab) => tab.key === selectedTabKey) : null) ??
    context.tabs[0] ??
    null;

  const activeTabKey = selectedTab?.key ?? context.activeTabKey;
  const activeTabThreadRef = selectedTab?.threadRef ?? context.threadRef;
  const activeTabId = selectedTab?.tabId ?? context.tabId;
  const activeServerEpoch = selectedTab?.serverEpoch ?? context.serverEpoch;
  const activeRuntime = selectedTab?.runtime ?? context.runtime;
  const activeUrl = selectedTab?.url ?? context.url;
  const activeTitle = selectedTab?.title ?? context.title;
  const activeController = selectedTab?.controller ?? context.controller;
  const activeBot = selectedTab?.bot ?? context.bot;
  const activeBotThread = selectedTab?.botThread ?? context.botThread;
  const activeChannel = selectedTab?.channel ?? context.channel;
  const activeTakeoverActivity = selectedTab?.takeoverActivity ?? context.takeoverActivity;
  const activeTakeover = selectedTab?.takeover ?? context.takeover;
  const activeWorkingActivity = selectedTab?.workingActivity ?? context.workingActivity;
  const activeRuntimeTabId =
    activeTabThreadRef && activeServerEpoch && activeTabId
      ? previewRuntimeTabId(activeTabThreadRef, activeServerEpoch, activeTabId)
      : null;
  const signInBridge = previewBridge as PreviewSignInBridgeExtension | null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track live HTTP Basic/Digest auth challenges emitted on desktop preview tab state updates.
  useEffect(() => {
    if (!previewBridge) return;
    return previewBridge.onStateChange((tabId, state) => {
      const challenge = readHttpSignInFromTabState(state);
      setHttpSignInsByTab((current) => {
        if (!challenge) {
          if (!(tabId in current)) return current;
          const next = { ...current };
          delete next[tabId];
          return next;
        }
        const existing = current[tabId];
        if (
          existing &&
          existing.origin === challenge.origin &&
          existing.realm === challenge.realm &&
          existing.refused === challenge.refused
        ) {
          return current;
        }
        return { ...current, [tabId]: challenge };
      });
    });
  }, []);

  const activeHttpSignIn =
    activeRuntimeTabId && activeRuntimeTabId in httpSignInsByTab
      ? (httpSignInsByTab[activeRuntimeTabId] ?? null)
      : null;
  const activeHttpSignInKey =
    activeRuntimeTabId && activeHttpSignIn
      ? `${activeRuntimeTabId}\n${activeHttpSignIn.origin}`
      : null;

  const handleAnswerHttpSignIn = async (
    answer: { readonly username: string; readonly password: string } | null,
  ) => {
    if (!activeRuntimeTabId) return;
    if (signInBridge?.answerHttpSignIn) {
      await signInBridge.answerHttpSignIn(activeRuntimeTabId, answer);
    }
    setHttpSignInsByTab((current) => {
      if (!(activeRuntimeTabId in current)) return current;
      const next = { ...current };
      delete next[activeRuntimeTabId];
      return next;
    });
  };

  const openLocalSignInWindow = (tabId: string, url: string) => {
    const serverId = activeTabThreadRef?.environmentId ?? "";
    setLocalSignIn((current) =>
      current && current.tabId === tabId
        ? { ...current, windowOpen: true, error: undefined }
        : current,
    );
    if (!signInBridge?.openLocalSignIn) return;
    void signInBridge.openLocalSignIn({ serverId, tabId }, url).then(
      () => {
        setLocalSignIn((current) =>
          current && current.tabId === tabId ? { ...current, windowOpen: false } : current,
        );
      },
      (error: unknown) => {
        setLocalSignIn((current) =>
          current && current.tabId === tabId
            ? {
                ...current,
                windowOpen: false,
                error: error instanceof Error ? error.message : gt`Sign-in window failed to load.`,
              }
            : current,
        );
      },
    );
  };

  const handleStartLocalSignIn = () => {
    if (!activeTabId || !activeUrl || !signInBridge?.openLocalSignIn) return;
    const site = formatSignInHost(activeUrl);
    const serverLabel =
      environments.find((env) => env.environmentId === activeTabThreadRef?.environmentId)?.label ??
      gt`remote server`;
    setLocalSignIn({
      tabId: activeTabId,
      url: activeUrl,
      site,
      server: serverLabel,
      windowOpen: true,
      pending: false,
    });
    openLocalSignInWindow(activeTabId, activeUrl);
  };

  const handleFinishLocalSignIn = async () => {
    if (!localSignIn || localSignIn.pending) return;
    setLocalSignIn((current) => (current ? { ...current, pending: true, error: undefined } : null));
    try {
      const result = signInBridge?.finishLocalSignIn
        ? await signInBridge.finishLocalSignIn(true)
        : null;
      if (!result?.signedIn) {
        setLocalSignIn((current) =>
          current
            ? {
                ...current,
                pending: false,
                windowOpen: result !== null && current.windowOpen,
                error: gt`No sign-in session was found for ${{ site: current.site }}.`,
              }
            : null,
        );
        return;
      }
      setLocalSignIn(null);
      toastManager.add({
        type: "success",
        title: gt`Sent ${{ site: localSignIn.site }} session to ${{ server: localSignIn.server }}`,
      });
    } catch (error) {
      setLocalSignIn((current) =>
        current
          ? {
              ...current,
              pending: false,
              error: error instanceof Error ? error.message : gt`Could not send sign-in session.`,
            }
          : null,
      );
    }
  };

  const handleCancelLocalSignIn = () => {
    if (!localSignIn) return;
    setLocalSignIn(null);
    void signInBridge?.finishLocalSignIn?.(false).catch(() => undefined);
  };

  const activeEnvForBots =
    environments.find((env) => env.environmentId === activeTabThreadRef?.environmentId) ??
    environments[0];
  const availableBotSeats = (activeEnvForBots?.seats ?? []).filter(
    (seat): seat is Extract<DockSeat, { kind: "bot" }> => seat.kind === "bot",
  );
  const contextBotSeat = activeBot
    ? (availableBotSeats.find((seat) => seat.bot.id === activeBot.id) ?? null)
    : null;
  const selectedSeat =
    (selectedBotKey ? availableBotSeats.find((seat) => seat.key === selectedBotKey) : null) ??
    contextBotSeat ??
    availableBotSeats[0] ??
    null;

  const targetEnvId = selectedSeat?.environmentId ?? activeTabThreadRef?.environmentId ?? null;
  const clientBrowserResult = useAtomValue(
    targetEnvId
      ? serverEnvironment.openbotClientBrowser({ environmentId: targetEnvId, input: {} })
      : EMPTY_NULL_ATOM,
  );
  const clientBrowserSessions =
    clientBrowserResult !== null
      ? (AsyncResult.getOrElse(clientBrowserResult, () => null)?.sessions ?? [])
      : [];
  const targetBot = selectedSeat?.bot ?? activeBot;
  const isOverriddenBot = Boolean(
    selectedSeat && activeBot && selectedSeat.bot.id !== activeBot.id,
  );
  const targetThreadRef: ScopedThreadRef | null = isOverriddenBot
    ? selectedSeat?.threads[0]
      ? { environmentId: selectedSeat.environmentId, threadId: selectedSeat.threads[0].id }
      : null
    : (activeTabThreadRef ??
      (selectedSeat?.threads[0]
        ? { environmentId: selectedSeat.environmentId, threadId: selectedSeat.threads[0].id }
        : null));

  const envId = activeTabThreadRef?.environmentId ?? targetEnvId;
  const canOperatePreview = useEnvironmentScope(envId, AuthPreviewOperateScope);
  const canOperateOrchestration = useEnvironmentScope(targetEnvId, AuthOrchestrationOperateScope);
  const browserTeachSupported =
    envId != null && Boolean(serverConfigs.get(envId)?.environment.capabilities.browserTeach);
  const providers = useAtomValue(
    targetEnvId ? serverEnvironment.providersValueAtom(targetEnvId) : EMPTY_NULL_ATOM,
  );
  const settings = useAtomValue(
    targetEnvId ? serverEnvironment.settingsValueAtom(targetEnvId) : EMPTY_NULL_ATOM,
  );
  const serverConfig = useAtomValue(
    targetEnvId ? serverEnvironment.configValueAtom(targetEnvId) : EMPTY_NULL_ATOM,
  );
  const botSkillsResult = useAtomValue(
    targetEnvId && targetBot && !targetBot.id.startsWith("code:")
      ? serverEnvironment.openbotSkillsLive({
          environmentId: targetEnvId,
          input: { botId: targetBot.id },
        })
      : EMPTY_NULL_ATOM,
  );

  const openPreview = useAtomCommand(previewEnvironment.open, { reportFailure: false });
  const closePreview = useAtomCommand(previewEnvironment.close, { reportFailure: false });
  const respondToTakeover = useAtomCommand(previewEnvironment.respondToTakeover, {
    reportFailure: false,
  });
  const sendTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const interruptTurn = useOrchestrationCommand(threadEnvironment.interruptTurn, {
    reportFailure: false,
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the quick URL input once the floating window accepts keyboard focus.
  useEffect(() => {
    if (!urlOpen) return;
    const frame = ownerWindow.requestAnimationFrame(() => {
      urlInputRef.current?.focus();
      urlInputRef.current?.select();
    });
    return () => ownerWindow.cancelAnimationFrame(frame);
  }, [ownerWindow, urlOpen]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Focus the inline note input when opened.
  useEffect(() => {
    if (!notesOpen) return;
    const frame = ownerWindow.requestAnimationFrame(() => {
      noteInputRef.current?.focus();
    });
    return () => ownerWindow.cancelAnimationFrame(frame);
  }, [notesOpen, ownerWindow]);

  const vertical = preference.browserDockPosition != "bottom";
  const takeoverActive = activeTakeover != null;
  const userHoldsPage = takeoverActive || activeController === "human";
  const takeoverSessionKey = userHoldsPage
    ? (activeTakeover?.requestId ?? activeTabId ?? "human")
    : null;
  const autoTucked =
    takeoverSessionKey !== null &&
    takeoverOverrideKey !== takeoverSessionKey &&
    composerDraft.trim().length === 0 &&
    !composerFocused;
  const collapsed = manualCollapsed || autoTucked;
  const setCollapsed = (next: boolean) => {
    if (!next && takeoverSessionKey !== null) {
      setTakeoverOverrideKey(takeoverSessionKey);
    }
    setManualCollapsed(next);
  };
  const resolvedThread = useAtomValue(
    targetThreadRef
      ? environmentThreadShells.quietThreadShellAtom(targetThreadRef)
      : EMPTY_THREAD_SHELL_ATOM,
  );
  const targetThread =
    resolvedThread ??
    (isOverriddenBot ? (selectedSeat?.threads[0] ?? null) : (activeBotThread ?? null));
  const teachThread = activeBotThread ?? targetThread;
  const canTeach = Boolean(browserTeachSupported && canOperatePreview && teachThread);
  const activeRunId =
    targetThread?.source.activeRunId ??
    (!isOverriddenBot ? (activeWorkingActivity?.thread.source.activeRunId ?? null) : null);
  const isWorking = Boolean(activeRunId || (!isOverriddenBot && activeWorkingActivity));
  const canStopBot = Boolean(canOperateOrchestration && targetThreadRef && activeRunId);

  const noteUrlKey = normalizeBrowserNoteUrlKey(activeUrl);
  const liveAnnotationThreadRef = activeTabThreadRef ?? targetThreadRef;
  const liveAnnotationThreadKey = liveAnnotationThreadRef
    ? scopedThreadKey(liveAnnotationThreadRef)
    : null;
  const livePreviewAnnotations = useComposerDraftStore((store) =>
    liveAnnotationThreadKey
      ? (store.draftsByThreadKey[liveAnnotationThreadKey]?.previewAnnotations ??
        EMPTY_PREVIEW_ANNOTATIONS)
      : EMPTY_PREVIEW_ANNOTATIONS,
  );
  const currentPageNotes = mergeBrowserDockNotes({
    localNotes: allNotes,
    liveAnnotations: livePreviewAnnotations,
    urlKey: noteUrlKey,
    tabId: activeTabId,
  });
  const canPickElement = Boolean(
    previewBridge && activeTabId && activeTabThreadRef && activeRuntime !== "server",
  );

  const speech = useEnvironmentSpeechInput({
    environmentId: targetEnvId ?? ("" as EnvironmentId),
    ownerKey: `browser-dock:${targetEnvId ?? "none"}:${targetBot?.id ?? "none"}`,
    disabled: busyAction === "send" || !canOperateOrchestration || !targetEnvId,
    offerSetup: false,
    readsActivity: false,
    readDraft: () => ({
      text: composerDraft,
      selection: { start: composerDraft.length, end: composerDraft.length },
    }),
    commitDraft: (nextText) => {
      setComposerDraft(nextText);
    },
  });

  const revealTargetThread = (
    tabIdToOpen?: string | null,
    threadRefOverride?: ScopedThreadRef | null,
  ) => {
    const ref = threadRefOverride ?? activeTabThreadRef ?? targetThreadRef;
    if (!ref) {
      void window.desktopBridge?.revealWindow();
      return;
    }
    if (tabIdToOpen) {
      setActivePreviewTab(ref, tabIdToOpen);
      useRightPanelStore.getState().openBrowser(ref, tabIdToOpen);
    }
    if (!activeChannel && revealThreadPopout(ref)) return;
    void window.desktopBridge?.revealWindow();
    if (activeChannel && !isOverriddenBot && !threadRefOverride) {
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId: ref.environmentId, channelId: activeChannel.id },
      });
    } else {
      void navigate({
        to: "/$environmentId/$threadId",
        params: { environmentId: ref.environmentId, threadId: ref.threadId },
      });
    }
  };

  const handleOpenOrFocusBrowser = async () => {
    if (activeTabId) {
      revealTargetThread(activeTabId, activeTabThreadRef);
      return;
    }
    const ref = activeTabThreadRef ?? targetThreadRef;
    if (!ref || !canOperatePreview || busyAction) {
      void window.desktopBridge?.revealWindow();
      return;
    }
    setBusyAction("open");
    const result = await openPreviewSession({
      openPreview,
      threadRef: ref,
    });
    setBusyAction(null);
    if (result._tag == "Failure") {
      toastManager.add({ type: "error", title: gt`Unable to open browser` });
      return;
    }
    setSelectedTabKey(`${scopedThreadKey(ref)}:${result.value.tabId}`);
    revealTargetThread(result.value.tabId, ref);
  };

  const browserWindowDescriptorForTab = (
    tabOverride?: ActiveBrowserTab | null,
  ): BrowserDockWindowSessionDescriptor => {
    const tab = tabOverride ?? selectedTab;
    const ref = tab?.threadRef ?? targetThreadRef ?? activeTabThreadRef;
    const state = ref ? readThreadPreviewState(ref) : null;
    const snapshot = tab
      ? (state?.sessions[tab.tabId] ?? state?.snapshot ?? null)
      : (state?.snapshot ?? null);
    const rawProfileId = tab?.profileId ?? snapshot?.profileId ?? null;
    const tabBot = tab?.bot ?? targetBot;
    const profileId = rawProfileId ?? (tabBot?.id ? `bot-${tabBot.id}` : "shared");
    const profileName =
      rawProfileId === INCOGNITO_BROWSER_PROFILE_ID
        ? gt`Private`
        : (tabBot?.name ?? rawProfileId ?? gt`Shared`);
    const resolvedActiveKey = tab?.key ?? activeTabKey;
    const resolvedTabId = tab?.tabId ?? activeTabId;
    return {
      environmentId: ref?.environmentId ?? null,
      tabId: resolvedTabId,
      activeTabId: resolvedTabId,
      tabs: buildDetachedBrowserTabDescriptors(context.tabs, resolvedActiveKey),
      botId: tabBot?.id ?? null,
      botName: tabBot?.name ?? null,
      profileId,
      profileName,
      url: tab ? tab.url : activeUrl,
      title: tab ? tab.title : activeTitle,
      controller: tab ? tab.controller : activeController,
      takeoverActive: tab ? tab.takeover != null : activeTakeover != null,
    };
  };

  const handleTogglePip = async () => {
    if (desktopBrowserWindow.supported) {
      if (pipActive) {
        await desktopBrowserWindow.dockPip();
      } else {
        await desktopBrowserWindow.openPip(browserWindowDescriptorForTab());
      }
      return;
    }
    if (activeTabId && activeTabThreadRef && previewBridge) {
      const runtimeTabId = previewRuntimeTabId(activeTabThreadRef, activeServerEpoch, activeTabId);
      void previewBridge.pictureInPicture.open(runtimeTabId);
    }
  };

  const handleToggleDetachedWindow = async () => {
    if (!desktopBrowserWindow.supported) return;
    if (detachedWindowActive) {
      await desktopBrowserWindow.closeWindow();
    } else {
      await desktopBrowserWindow.openWindow(browserWindowDescriptorForTab());
    }
  };

  const handleSelectTab = (tab: ActiveBrowserTab) => {
    setSelectedTabKey(tab.key);
    setActivePreviewTab(tab.threadRef, tab.tabId);
    if (desktopBrowserWindow.supported && (pipActive || detachedWindowActive)) {
      void desktopBrowserWindow.updateSession(browserWindowDescriptorForTab(tab));
    }
  };

  const handleNewTab = async () => {
    const ref = activeTabThreadRef ?? targetThreadRef;
    if (!ref || !canOperatePreview || busyAction) return;
    setBusyAction("tab");
    const result = await openPreviewSession({
      openPreview,
      threadRef: ref,
      ...(activeRuntime ? { runtime: activeRuntime } : {}),
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Unable to open new tab` });
      return;
    }
    const nextKey = `${scopedThreadKey(ref)}:${result.value.tabId}`;
    setSelectedTabKey(nextKey);
    if (desktopBrowserWindow.supported && (pipActive || detachedWindowActive)) {
      const nextDescriptor: BrowserDockWindowSessionDescriptor = {
        ...browserWindowDescriptorForTab(),
        tabId: result.value.tabId,
        activeTabId: result.value.tabId,
        url: snapshotUrl(result.value),
        title: result.value.navStatus._tag === "Idle" ? null : result.value.navStatus.title || null,
      };
      void desktopBrowserWindow.updateSession(nextDescriptor);
    }
  };

  const handleCloseTab = async (tab: ActiveBrowserTab) => {
    if (!canOperatePreview || busyAction) return;
    const snapshot = readThreadPreviewState(tab.threadRef).sessions[tab.tabId] ?? null;
    setBusyAction("tab");
    const result = await closePreviewSession({
      closePreview,
      snapshot,
      tabId: tab.tabId,
      threadRef: tab.threadRef,
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not close browser tab` });
      return;
    }
    if (tab.key === activeTabKey) {
      const remaining = context.tabs.filter((entry) => entry.key !== tab.key);
      const next = remaining[0] ?? null;
      setSelectedTabKey(next?.key ?? null);
      if (next && desktopBrowserWindow.supported && (pipActive || detachedWindowActive)) {
        void desktopBrowserWindow.updateSession(browserWindowDescriptorForTab(next));
      }
    }
  };

  const handleDockDetached = async () => {
    if (!desktopBrowserWindow.supported) return;
    if (pipActive) {
      await desktopBrowserWindow.dockPip();
    } else if (detachedWindowActive) {
      await desktopBrowserWindow.closeWindow();
      revealTargetThread(activeTabId, activeTabThreadRef);
    }
  };

  const handleToggleTeach = async () => {
    if (teachingActive) {
      onStopTeach();
      return;
    }
    if (!canTeach || !teachThread || busyAction) return;
    const ref: ScopedThreadRef = {
      environmentId: teachThread.environmentId,
      threadId: teachThread.id,
    };
    let tab = readThreadPreviewState(ref).snapshot;
    if (tab?.runtime != "server" && tab?.profileId != INCOGNITO_BROWSER_PROFILE_ID) {
      setBusyAction("teach");
      const result = await openPreviewSession({
        openPreview,
        threadRef: ref,
        runtime: "server",
      });
      setBusyAction(null);
      if (result._tag == "Failure") {
        toastManager.add({ type: "error", title: gt`Unable to open browser` });
        return;
      }
      tab = result.value;
    }
    if (!tab) return;
    if (tab.profileId == INCOGNITO_BROWSER_PROFILE_ID) {
      toastManager.add({ type: "error", title: gt`Tasks cannot be recorded in a private tab.` });
      return;
    }
    const mini = usePreviewMiniPlayerStore.getState();
    const floating = mini.byThreadKey[scopedThreadKey(ref)]?.source;
    if (floating?.kind == "browser" && floating.tabId == tab.tabId) mini.close(ref);
    const panels = useRightPanelStore.getState();
    if (selectActiveRightPanelSurface(panels.byThreadKey, ref)?.kind == "preview") {
      panels.close(ref);
    }
    void window.desktopBridge?.revealWindow();
    onStartTeach({ bot: targetBot, thread: teachThread, tabId: tab.tabId });
  };

  const handleTakeoverOrHandback = async () => {
    if (activeTakeover && activeTakeoverActivity && activeTabThreadRef) {
      void window.desktopBridge?.revealWindow();
      onTakeOver(activeTakeoverActivity.key);
      return;
    }
    await handleOpenOrFocusBrowser();
  };

  const handleHandBackControl = async () => {
    if (!activeTakeover || !activeTabThreadRef || busyAction) return;
    setBusyAction("handback");
    const result = await respondToTakeover({
      environmentId: activeTabThreadRef.environmentId,
      input: {
        requestId: activeTakeover.requestId,
        threadId: activeTakeover.threadId,
        tabId: activeTakeover.tabId,
        decision: "complete",
      },
    });
    setBusyAction(null);
    if (result._tag == "Failure") {
      toastManager.add({ type: "error", title: gt`Could not hand control back to the bot` });
    }
  };

  const handleBrowserWindowEvent = useStableCallback((event: OpenBotBrowserWindowEvent) => {
    const matchedTab =
      "tabId" in event && event.tabId
        ? (context.tabs.find((tab) => tab.tabId === event.tabId) ?? null)
        : null;
    if (matchedTab && matchedTab.key !== activeTabKey) {
      setSelectedTabKey(matchedTab.key);
      setActivePreviewTab(matchedTab.threadRef, matchedTab.tabId);
    }
    if (event.type === "dock") {
      setCollapsed(false);
      revealTargetThread(
        matchedTab?.tabId ?? event.tabId ?? activeTabId,
        matchedTab?.threadRef ?? activeTabThreadRef,
      );
      return;
    }
    if (event.type === "takeover") {
      void handleTakeoverOrHandback();
      return;
    }
    if (event.type === "handback") {
      void handleHandBackControl();
      return;
    }
    if (event.type === "navigate") {
      const targetTabId = matchedTab?.tabId ?? activeTabId;
      const targetRef = matchedTab?.threadRef ?? activeTabThreadRef;
      const targetEpoch = matchedTab?.serverEpoch ?? activeServerEpoch;
      if (targetTabId && targetRef && previewBridge) {
        const runtimeTabId = previewRuntimeTabId(targetRef, targetEpoch, targetTabId);
        void previewBridge.navigate(runtimeTabId, event.url);
      }
    }
  });
  const desktopBrowserWindow = useOpenBotBrowserWindowState(handleBrowserWindowEvent);
  const browserWindowSupported = desktopBrowserWindow.supported;
  const updateBrowserWindowSession = desktopBrowserWindow.updateSession;
  const pipActive = desktopBrowserWindow.state?.pipOpen === true;
  const detachedWindowActive = desktopBrowserWindow.state?.windowOpen === true;
  const targetBotId = targetBot?.id ?? null;
  const targetBotName = targetBot?.name ?? null;
  const hasTakeover = activeTakeover != null;

  const activeRef = activeTabThreadRef ?? targetThreadRef;
  const activeEnvironmentId = activeRef?.environmentId ?? null;
  const activeSnapshot = activeRef
    ? ((activeTabId
        ? readThreadPreviewState(activeRef).sessions[activeTabId]
        : readThreadPreviewState(activeRef).snapshot) ?? null)
    : null;
  const activeRawProfileId = selectedTab?.profileId ?? activeSnapshot?.profileId ?? null;
  const activeProfileId = activeRawProfileId ?? (targetBotId ? `bot-${targetBotId}` : "shared");
  const activeProfileName =
    activeRawProfileId === INCOGNITO_BROWSER_PROFILE_ID
      ? gt`Private`
      : (targetBotName ?? activeRawProfileId ?? gt`Shared`);
  const detachedTabsPayload = buildDetachedBrowserTabDescriptors(context.tabs, activeTabKey);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keep Electron OpenBot PiP and detached browser windows synchronized with active browser session and multi-tab state.
  useEffect(() => {
    if (!browserWindowSupported || (!pipActive && !detachedWindowActive)) return;
    const descriptor: BrowserDockWindowSessionDescriptor = {
      environmentId: activeEnvironmentId,
      tabId: activeTabId,
      activeTabId,
      tabs: detachedTabsPayload,
      botId: targetBotId,
      botName: targetBotName,
      profileId: activeProfileId,
      profileName: activeProfileName,
      url: activeUrl,
      title: activeTitle,
      controller: activeController,
      takeoverActive: hasTakeover,
    };
    void updateBrowserWindowSession(descriptor);
  }, [
    browserWindowSupported,
    updateBrowserWindowSession,
    pipActive,
    detachedWindowActive,
    activeEnvironmentId,
    activeTabId,
    activeUrl,
    activeTitle,
    activeController,
    hasTakeover,
    targetBotId,
    targetBotName,
    activeProfileId,
    activeProfileName,
    detachedTabsPayload,
  ]);

  const handleUrlJump = async () => {
    const resolved = safeResolveUrl(urlDraft);
    if (!resolved) {
      toastManager.add({ type: "error", title: gt`Enter a valid web address` });
      return;
    }
    setUrlOpen(false);
    const ref = activeTabThreadRef ?? targetThreadRef;
    if (!ref || !canOperatePreview) {
      void window.desktopBridge?.revealWindow();
      return;
    }
    if (activeTabId && activeRuntime != "server" && previewBridge) {
      const runtimeTabId = previewRuntimeTabId(ref, activeServerEpoch, activeTabId);
      void previewBridge.navigate(runtimeTabId, resolved);
      revealTargetThread(activeTabId, ref);
      return;
    }
    setBusyAction("open");
    const result = await openPreviewSession({
      openPreview,
      threadRef: ref,
      url: resolved,
      ...(activeRuntime ? { runtime: activeRuntime } : {}),
    });
    setBusyAction(null);
    if (result._tag == "Failure") {
      toastManager.add({ type: "error", title: gt`Unable to open address` });
      return;
    }
    setSelectedTabKey(`${scopedThreadKey(ref)}:${result.value.tabId}`);
    revealTargetThread(result.value.tabId, ref);
  };

  const handleStopBot = async () => {
    if (!canStopBot || !targetThreadRef || !activeRunId || busyAction) return;
    setBusyAction("stop");
    const result = await interruptTurn({
      environmentId: targetThreadRef.environmentId,
      input: { threadId: targetThreadRef.threadId, runId: activeRunId },
    });
    setBusyAction(null);
    if (result._tag == "Failure") {
      toastManager.add({ type: "error", title: gt`Could not stop the bot` });
    }
  };

  const handleAddNote = () => {
    const trimmed = noteDraft.trim();
    if (!trimmed) return;
    const selector = noteSelectorDraft.trim().slice(0, 500);
    const anchorText = noteAnchorTextDraft.trim().slice(0, 120);
    const snippet = noteSnippetDraft.trim().slice(0, 400);
    const nextNote: BrowserDockNote = {
      id: randomUUID(),
      urlKey: noteUrlKey,
      ...(activeUrl ? { pageUrl: activeUrl } : {}),
      ...(activeTabId ? { tabId: activeTabId } : {}),
      text: trimmed.slice(0, 500),
      ...(selector ? { selector } : {}),
      ...(anchorText ? { anchorText } : {}),
      ...(snippet ? { snippet } : {}),
      origin: "local",
      createdAt: new Date().toISOString(),
    };
    setAllNotes((current) => [...current.slice(-39), nextNote]);
    setNoteDraft("");
    setNoteSelectorDraft("");
    setNoteAnchorTextDraft("");
    setNoteSnippetDraft("");
    setAnchorFieldsOpen(false);
    setNotesOpen(false);
  };

  const handlePickElementForNote = async () => {
    if (!previewBridge || !activeTabId || !activeTabThreadRef || activeRuntime === "server") {
      setAnchorFieldsOpen(true);
      toastManager.add({
        type: "info",
        title: gt`Live element picker unavailable; enter a selector or anchor text instead.`,
      });
      return;
    }
    const runtimeTabId = previewRuntimeTabId(activeTabThreadRef, activeServerEpoch, activeTabId);
    if (pickingElement) {
      setPickingElement(false);
      await previewBridge.cancelPickElement(runtimeTabId).catch(() => undefined);
      return;
    }
    setPickingElement(true);
    revealTargetThread(activeTabId, activeTabThreadRef);
    const picked = await previewBridge.pickElement(runtimeTabId).catch(() => null);
    setPickingElement(false);
    if (!picked) return;
    const mapped = previewAnnotationToBrowserDockNote(picked.annotation, activeTabId);
    if (picked.annotation.comment.trim().length > 0) {
      if (liveAnnotationThreadRef) {
        useComposerDraftStore.getState().addPreviewAnnotation(liveAnnotationThreadRef, {
          ...picked.annotation,
          screenshot: null,
        });
      } else {
        setAllNotes((current) => [...current.slice(-39), { ...mapped, origin: "local" }]);
      }
      setNotesOpen(false);
      toastManager.add({ type: "success", title: gt`Pinned element note` });
      return;
    }
    setNoteSelectorDraft(mapped.selector ?? "");
    setNoteAnchorTextDraft(mapped.anchorText ?? "");
    setNoteSnippetDraft(mapped.snippet ?? "");
    setAnchorFieldsOpen(true);
    setNotesOpen(true);
    ownerWindow.requestAnimationFrame(() => noteInputRef.current?.focus());
  };

  const handleJumpToNoteElement = (note: BrowserDockNote) => {
    const matchedTab = note.tabId
      ? (context.tabs.find((tab) => tab.tabId === note.tabId) ?? null)
      : null;
    if (matchedTab) {
      handleSelectTab(matchedTab);
    }
    const targetRef = matchedTab?.threadRef ?? activeTabThreadRef ?? targetThreadRef;
    const targetTabId = matchedTab?.tabId ?? activeTabId;
    const targetEpoch = matchedTab?.serverEpoch ?? activeServerEpoch;
    const targetRuntime = matchedTab?.runtime ?? activeRuntime;
    revealTargetThread(targetTabId, targetRef);

    const searchQuery =
      note.anchorText?.replace(/^<|>$/g, "").trim() ||
      (note.snippet ? extractAnchorTextFromHtml(note.snippet) : "") ||
      note.selector?.trim() ||
      "";
    if (
      previewBridge &&
      targetRef &&
      targetTabId &&
      targetRuntime !== "server" &&
      searchQuery.length > 0
    ) {
      const runtimeTabId = previewRuntimeTabId(targetRef, targetEpoch, targetTabId);
      void previewBridge
        .findInPage(runtimeTabId, searchQuery, { forward: true, newSession: true })
        .catch(() => undefined);
      return;
    }
    if (note.selector || note.anchorText) {
      toastManager.add({
        type: "info",
        title: gt`Focused page for ${{ target: note.anchorText ?? note.selector ?? "" }}`,
      });
    }
  };

  const handleRemoveNote = (note: BrowserDockNote) => {
    setAllNotes((current) => current.filter((entry) => entry.id !== note.id));
    if (note.origin === "preview-annotation" && liveAnnotationThreadRef) {
      useComposerDraftStore.getState().removePreviewAnnotation(liveAnnotationThreadRef, note.id);
    }
  };

  const handleInsertNote = (note: BrowserDockNote) => {
    setComposerOpen(true);
    const insertion = note.selector
      ? `${note.text} (${note.selector})`
      : note.anchorText
        ? `${note.text} [${note.anchorText}]`
        : note.text;
    setComposerDraft((current) => {
      const trimmed = current.trim();
      return trimmed.length > 0 ? `${trimmed}\n${insertion}` : insertion;
    });
    ownerWindow.requestAnimationFrame(() => composerInputRef.current?.focus());
  };

  const handleSendInstruction = async (modeOverride?: "steer" | "queue") => {
    const rawPrompt = composerDraft.trim();
    const notesToInclude = currentPageNotes;
    if (
      (!rawPrompt && notesToInclude.length === 0) ||
      busyAction ||
      !targetEnvId ||
      !canOperateOrchestration
    ) {
      return;
    }
    const finalText = formatBrowserNotesPrompt(rawPrompt, notesToInclude, activeUrl, activeTitle);
    const existingRef = targetThreadRef;
    const existingThread = targetThread;
    const modelSelection =
      existingThread?.modelSelection ??
      (targetBot?.modelSelection == null && targetBot && providers && settings
        ? resolveProjectDefaultProviderModelSelection(providers, settings, targetBot.projectId)
        : targetBot?.modelSelection) ??
      null;
    if (!modelSelection) {
      toastManager.add({
        type: "error",
        title: gt`Choose a model for this bot in Settings first.`,
      });
      return;
    }

    const threadId = existingRef?.threadId ?? newThreadId();
    const dispatchMode =
      modeOverride ?? (isWorking && targetBot?.busyMessageMode === "steer" ? "steer" : "queue");

    setBusyAction("send");
    const result = await sendTurn({
      environmentId: targetEnvId,
      input: {
        threadId,
        message: {
          messageId: newMessageId(),
          role: "user",
          text: finalText,
          attachments: [],
        },
        modelSelection,
        runtimeMode: existingThread?.runtimeMode ?? targetBot?.runtimeMode ?? "full-access",
        interactionMode: existingThread?.interactionMode ?? "default",
        ...(existingRef
          ? { dispatchMode }
          : targetBot
            ? {
                bootstrap: {
                  createThread: {
                    projectId: targetBot.projectId,
                    title: finalText.slice(0, 100),
                    modelSelection,
                    runtimeMode: targetBot.runtimeMode,
                    interactionMode: "default",
                    branch: null,
                    worktreePath: null,
                    createdAt: new Date().toISOString(),
                  },
                },
              }
            : { dispatchMode }),
      },
    });
    setBusyAction(null);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not send instruction to the bot` });
      return;
    }
    setComposerDraft("");
    if (notesToInclude.length > 0) {
      const sentIds = new Set(notesToInclude.map((note) => note.id));
      setAllNotes((current) => current.filter((note) => !sentIds.has(note.id)));
      if (liveAnnotationThreadRef) {
        const draftStore = useComposerDraftStore.getState();
        for (const note of notesToInclude) {
          if (note.origin === "preview-annotation") {
            draftStore.removePreviewAnnotation(liveAnnotationThreadRef, note.id);
          }
        }
      }
    }
  };

  const openUrlPrompt = () => {
    setCollapsed(false);
    setUrlDraft(activeUrl ?? "");
    setUrlOpen((open) => !open);
  };

  const statusTone = teachingActive
    ? "bg-destructive"
    : takeoverActive
      ? "bg-warning"
      : isWorking || activeController == "agent"
        ? "bg-info"
        : context.hasActiveBrowser
          ? "bg-success"
          : "bg-muted-foreground/50";

  const statusHighlight = teachingActive
    ? "border-destructive/60 ring-1 ring-destructive/25"
    : takeoverActive
      ? "border-warning/60 ring-1 ring-warning/25"
      : "border-border/70";

  const displayAddress = activeUrl
    ? formatDisplayUrl(activeUrl)
    : activeTitle
      ? activeTitle
      : gt`Browser ready`;

  const expandIcon =
    preference.browserDockPosition == "left" ? (
      <ChevronRightIcon className="size-3.5" aria-hidden />
    ) : preference.browserDockPosition == "right" ? (
      <ChevronLeftIcon className="size-3.5" aria-hidden />
    ) : (
      <ChevronUpIcon className="size-3.5" aria-hidden />
    );

  const collapseIcon =
    preference.browserDockPosition == "left" ? (
      <ChevronLeftIcon aria-hidden />
    ) : preference.browserDockPosition == "right" ? (
      <ChevronRightIcon aria-hidden />
    ) : (
      <ChevronDownIcon aria-hidden />
    );

  const botSkills =
    botSkillsResult && AsyncResult.isSuccess(botSkillsResult) ? botSkillsResult.value : null;
  const skillCompletions: BrowserDockCompletionItem[] = [];
  const seenSkills = new Set<string>();
  if (botSkills) {
    for (const skill of botSkills.skills) {
      if (skill.installed && !skill.installed.enabled) continue;
      const name = skill.name.trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seenSkills.has(key)) continue;
      seenSkills.add(key);
      skillCompletions.push({
        id: `skill:${skill.id}`,
        kind: "skill",
        insertText: `/${name} `,
        label: `/${name}`,
        detail: skill.description.trim() || null,
      });
    }
  }
  if (serverConfig) {
    for (const provider of serverConfig.providers) {
      for (const skill of provider.skills) {
        if (!skill.enabled || skill.userInvocable === false) continue;
        const name = skill.name.trim();
        if (!name) continue;
        const key = name.toLowerCase();
        if (seenSkills.has(key)) continue;
        seenSkills.add(key);
        skillCompletions.push({
          id: `provider-skill:${name}`,
          kind: "skill",
          insertText: `/${name} `,
          label: `/${name}`,
          detail: skill.description?.trim() || null,
        });
      }
    }
  }
  const agentCompletions: BrowserDockCompletionItem[] = availableBotSeats.map((seat) => ({
    id: `agent:${seat.bot.id}`,
    kind: "agent",
    insertText: `@${seat.bot.name} `,
    label: `@${seat.bot.name}`,
    detail: seat.bot.title.trim() || null,
  }));

  const completionMatch = detectBrowserDockCompletion(composerDraft, composerCaret);
  const completionVisible =
    completionMatch !== null && completionMatch.start !== completionDismissedStart;
  const completionItems: readonly BrowserDockCompletionItem[] = completionVisible
    ? (completionMatch.kind === "agent" ? agentCompletions : skillCompletions)
        .filter(
          (item) =>
            completionMatch.query.length === 0 ||
            item.label.toLowerCase().includes(completionMatch.query) ||
            (item.detail?.toLowerCase().includes(completionMatch.query) ?? false),
        )
        .slice(0, 6)
    : [];
  const activeCompletionIndex =
    completionItems.length > 0 ? Math.min(completionIndex, completionItems.length - 1) : 0;

  const applyCompletion = (item: BrowserDockCompletionItem) => {
    if (!completionMatch) return;
    const before = composerDraft.slice(0, completionMatch.start);
    const after = composerDraft.slice(completionMatch.end);
    const nextDraft = `${before}${item.insertText}${after}`;
    const nextCaret = before.length + item.insertText.length;
    setComposerDraft(nextDraft);
    setComposerCaret(nextCaret);
    setCompletionIndex(0);
    setCompletionDismissedStart(null);
    ownerWindow.requestAnimationFrame(() => {
      const input = composerInputRef.current;
      if (!input) return;
      input.focus();
      input.setSelectionRange(nextCaret, nextCaret);
    });
  };

  const canPip = desktopBrowserWindow.supported;
  const canDetachWindow = desktopBrowserWindow.supported;

  const canSendNow = Boolean(
    canOperateOrchestration &&
    targetEnvId &&
    (composerDraft.trim().length > 0 || currentPageNotes.length > 0),
  );
  const showStopInComposer = isWorking && !canSendNow && canStopBot;

  const urlForm = urlOpen ? (
    <form
      data-dock-region
      className={cn(
        "flex items-center gap-1.5",
        vertical &&
          "surface-glass rounded-2xl border border-border/70 bg-background/95 p-2 shadow-lg",
      )}
      onSubmit={(event) => {
        event.preventDefault();
        void handleUrlJump();
      }}
    >
      <div className="w-48 sm:w-56">
        <Input
          ref={urlInputRef}
          size="compact"
          value={urlDraft}
          aria-label={gt`Go to URL`}
          placeholder={gt`Enter URL or search…`}
          onChange={(event) => setUrlDraft(event.target.value)}
        />
      </div>
      <Button
        size="icon-xs"
        variant="default"
        type="submit"
        disabled={!urlDraft.trim() || busyAction != null}
        aria-label={gt`Go`}
        title={gt`Go`}
      >
        <ArrowRightIcon aria-hidden />
      </Button>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={gt`Cancel URL`}
        title={gt`Cancel`}
        onClick={() => setUrlOpen(false)}
      >
        <XIcon aria-hidden />
      </Button>
    </form>
  ) : null;

  const noteForm = notesOpen ? (
    <form
      data-dock-region
      className="surface-glass flex w-full flex-col gap-1.5 rounded-2xl border border-border/70 bg-background/95 px-2.5 py-2 shadow-md"
      onSubmit={(event) => {
        event.preventDefault();
        handleAddNote();
      }}
    >
      <div className="flex items-center gap-1.5">
        <StickyNoteIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <Input
            ref={noteInputRef}
            size="compact"
            value={noteDraft}
            aria-label={gt`Add browser note`}
            placeholder={gt`Jot a page note or describe an element change…`}
            onChange={(event) => setNoteDraft(event.target.value)}
          />
        </div>
        {canPickElement ? (
          <Button
            type="button"
            size="xs"
            variant={pickingElement ? "secondary" : "outline"}
            aria-pressed={pickingElement}
            aria-label={pickingElement ? gt`Cancel picking page element` : gt`Pick page element`}
            title={gt`Pick a DOM element on this page`}
            onClick={() => void handlePickElementForNote()}
          >
            <CrosshairIcon aria-hidden />
            {pickingElement ? <T>Picking…</T> : <T>Pick</T>}
          </Button>
        ) : null}
        <Button
          type="button"
          size="icon-xs"
          variant={
            anchorFieldsOpen || noteSelectorDraft.trim() || noteAnchorTextDraft.trim()
              ? "secondary"
              : "ghost"
          }
          aria-label={gt`Toggle DOM anchor details`}
          title={gt`Anchor to CSS selector or element text`}
          aria-pressed={anchorFieldsOpen}
          onClick={() => setAnchorFieldsOpen((value) => !value)}
        >
          <LocateFixedIcon aria-hidden />
        </Button>
        <Button type="submit" size="xs" disabled={!noteDraft.trim()}>
          <PlusIcon aria-hidden />
          <T>Pin</T>
        </Button>
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Close notes`}
          onClick={() => setNotesOpen(false)}
        >
          <XIcon aria-hidden />
        </Button>
      </div>
      {anchorFieldsOpen ||
      noteSelectorDraft.trim().length > 0 ||
      noteAnchorTextDraft.trim().length > 0 ? (
        <div className="grid grid-cols-2 gap-1.5">
          <Input
            size="compact"
            value={noteSelectorDraft}
            aria-label={gt`CSS selector`}
            placeholder={gt`CSS selector (e.g. #submit-btn)`}
            onChange={(event) => setNoteSelectorDraft(event.target.value)}
          />
          <Input
            size="compact"
            value={noteAnchorTextDraft}
            aria-label={gt`Element text or label`}
            placeholder={gt`Anchor text or component label`}
            onChange={(event) => setNoteAnchorTextDraft(event.target.value)}
          />
        </div>
      ) : null}
    </form>
  ) : null;

  const detachedTabStrip = !collapsed ? (
    <BrowserDockTabStrip
      tabs={context.tabs}
      activeTabKey={activeTabKey}
      pipActive={pipActive}
      detachedWindowActive={detachedWindowActive}
      canOperatePreview={canOperatePreview}
      busy={busyAction != null}
      onSelectTab={handleSelectTab}
      onCloseTab={(tab) => void handleCloseTab(tab)}
      onNewTab={() => void handleNewTab()}
      onDockDetached={() => void handleDockDetached()}
    />
  ) : null;

  const composerStack =
    !collapsed && composerOpen && targetBot && targetEnvId ? (
      <div className="flex w-[min(92vw,34rem)] flex-col gap-1.5">
        <BrowserDockIslandStrip
          environmentId={targetEnvId}
          bot={targetBot}
          threadRef={targetThreadRef}
          thread={targetThread}
          takeover={activeTakeover}
          busyHandback={busyAction === "handback"}
          expandedCard={expandedCard}
          onToggleCard={setExpandedCard}
          onTakeOver={() => void handleTakeoverOrHandback()}
          onHandBack={() => void handleHandBackControl()}
          onSignInLocally={
            signInBridge?.openLocalSignIn && activeUrl && activeTabId
              ? handleStartLocalSignIn
              : undefined
          }
          onOpenChat={() => revealTargetThread(null)}
        />
        <BrowserDockQueuePreview
          threadRef={targetThreadRef}
          bot={targetBot}
          canOperate={canOperateOrchestration}
          activeRunId={activeRunId}
          busyStop={busyAction === "stop"}
          onStopActive={() => void handleStopBot()}
        />
        {noteForm}
        {completionItems.length > 0 ? (
          <div
            data-dock-region
            role="listbox"
            aria-label={
              completionMatch?.kind === "agent" ? gt`Mention an agent` : gt`Insert a skill`
            }
            className="surface-glass flex w-full flex-col gap-0.5 rounded-xl border border-border/70 bg-background/95 p-1 text-xs shadow-lg"
          >
            {completionItems.map((item, index) => (
              <button
                key={item.id}
                type="button"
                role="option"
                aria-selected={index === activeCompletionIndex}
                onMouseDown={(event) => {
                  event.preventDefault();
                  applyCompletion(item);
                }}
                className={cn(
                  "flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2 py-1 text-start",
                  index === activeCompletionIndex
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-muted/70",
                )}
              >
                <span className="shrink-0 font-medium">{item.label}</span>
                {item.detail ? (
                  <span className="min-w-0 truncate text-muted-foreground">{item.detail}</span>
                ) : null}
              </button>
            ))}
          </div>
        ) : null}
        <form
          data-dock-region
          className={cn(
            "surface-glass flex flex-col gap-1.5 rounded-2xl border bg-background/95 px-2.5 py-2 shadow-lg",
            statusHighlight,
          )}
          onSubmit={(event) => {
            event.preventDefault();
            if (showStopInComposer) {
              void handleStopBot();
            } else {
              speech.submitAfterDictation(() => void handleSendInstruction());
            }
          }}
        >
          <BrowserDockNotes
            notes={currentPageNotes}
            onInsert={handleInsertNote}
            onJumpToElement={handleJumpToNoteElement}
            onRemove={handleRemoveNote}
          />
          <div className="flex items-center gap-1.5">
            {availableBotSeats.length > 1 ? (
              <div className="w-32 shrink-0">
                <Select
                  value={selectedSeat?.key ?? ""}
                  onValueChange={(key) => {
                    if (key) setSelectedBotKey(key);
                  }}
                >
                  <SelectTrigger size="xs" aria-label={gt`Switch bot`}>
                    <SelectValue>
                      <span className="flex items-center gap-1.5 truncate">
                        <MemberAvatar
                          id={targetBot.id}
                          name={targetBot.name}
                          environmentId={targetEnvId}
                          avatarHue={targetBot.avatarHue}
                          avatarSeed={targetBot.avatarSeed}
                          avatarUrl={targetBot.avatarUrl}
                          className="size-4"
                        />
                        <span className="truncate">{targetBot.name}</span>
                      </span>
                    </SelectValue>
                  </SelectTrigger>
                  <SelectPopup>
                    {availableBotSeats.map((seat) => (
                      <SelectItem key={seat.key} value={seat.key}>
                        <span className="flex items-center gap-1.5">
                          <MemberAvatar
                            id={seat.bot.id}
                            name={seat.bot.name}
                            environmentId={seat.environmentId}
                            avatarHue={seat.bot.avatarHue}
                            avatarSeed={seat.bot.avatarSeed}
                            avatarUrl={seat.bot.avatarUrl}
                            className="size-4"
                          />
                          <span className="truncate">{seat.bot.name}</span>
                        </span>
                      </SelectItem>
                    ))}
                  </SelectPopup>
                </Select>
              </div>
            ) : (
              <MemberAvatar
                id={targetBot.id}
                name={targetBot.name}
                environmentId={targetEnvId}
                avatarHue={targetBot.avatarHue}
                avatarSeed={targetBot.avatarSeed}
                avatarUrl={targetBot.avatarUrl}
                className="size-5 shrink-0"
              />
            )}

            <div className="min-w-0 flex-1">
              <Input
                ref={composerInputRef}
                size="compact"
                disabled={!canOperateOrchestration || busyAction === "send"}
                aria-label={gt`Message ${{ name: targetBot.name }}`}
                placeholder={
                  isWorking
                    ? gt`Steer or queue for ${{ name: targetBot.name }}…`
                    : gt`Ask ${{ name: targetBot.name }} about this page (@agent, /skill)…`
                }
                value={composerDraft}
                onFocus={() => setComposerFocused(true)}
                onBlur={() => setComposerFocused(false)}
                onChange={(event) => {
                  const nextValue = event.target.value;
                  const nextCaret = event.target.selectionStart ?? nextValue.length;
                  setComposerDraft(nextValue);
                  setComposerCaret(nextCaret);
                  setCompletionIndex(0);
                  setCompletionDismissedStart(null);
                }}
                onClick={(event) => {
                  setComposerCaret(event.currentTarget.selectionStart ?? composerDraft.length);
                }}
                onKeyUp={(event) => {
                  setComposerCaret(event.currentTarget.selectionStart ?? composerDraft.length);
                }}
                onKeyDown={(event) => {
                  if (completionItems.length === 0) return;
                  if (event.key === "ArrowDown") {
                    event.preventDefault();
                    setCompletionIndex((current) => (current + 1) % completionItems.length);
                  } else if (event.key === "ArrowUp") {
                    event.preventDefault();
                    setCompletionIndex(
                      (current) => (current - 1 + completionItems.length) % completionItems.length,
                    );
                  } else if (
                    (event.key === "Enter" || event.key === "Tab") &&
                    !event.nativeEvent.isComposing
                  ) {
                    const picked = completionItems[activeCompletionIndex];
                    if (picked) {
                      event.preventDefault();
                      applyCompletion(picked);
                    }
                  } else if (event.key === "Escape" && completionMatch) {
                    event.preventDefault();
                    setCompletionDismissedStart(completionMatch.start);
                  }
                }}
              />
            </div>

            <Button
              type="button"
              size="icon-xs"
              variant={notesOpen || currentPageNotes.length > 0 ? "secondary" : "ghost"}
              aria-label={gt`Page notes`}
              title={gt`Pin a page note`}
              aria-pressed={notesOpen}
              onClick={() => setNotesOpen((value) => !value)}
            >
              <StickyNoteIcon aria-hidden />
            </Button>

            {speech.available ? (
              <ComposerSpeechControls
                size="compact"
                floatingStatus
                state={speech.state}
                rawAudio={speech.rawAudio}
                disabled={!canOperateOrchestration || busyAction === "send"}
                download={speech.download}
                onStart={() => void speech.start()}
                onStop={() => void speech.stop()}
                onCancel={speech.cancel}
                onPrewarm={speech.prewarm}
                onSkipPostProcessing={speech.skipPostProcessing}
              />
            ) : null}

            {isWorking && canSendNow ? (
              <Button
                type="button"
                size="xs"
                variant="secondary"
                disabled={busyAction != null}
                title={gt`Steer active run now`}
                onClick={() => void handleSendInstruction("steer")}
              >
                <T>Steer</T>
              </Button>
            ) : null}

            {showStopInComposer ? (
              <Button
                type="button"
                size="icon-xs"
                variant="destructive"
                disabled={busyAction != null}
                aria-label={gt`Stop active bot`}
                title={gt`Stop active bot`}
                onClick={() => void handleStopBot()}
              >
                <CircleStopIcon aria-hidden />
              </Button>
            ) : (
              <Button
                type="submit"
                size="icon-xs"
                variant="default"
                disabled={!canSendNow || busyAction != null}
                aria-label={gt`Send`}
                title={gt`Send`}
              >
                <ArrowUpIcon aria-hidden />
              </Button>
            )}
          </div>
        </form>
      </div>
    ) : null;

  const content = (
    <div
      className={cn(
        "flex w-max items-center gap-2 text-foreground",
        preference.browserDockPosition == "bottom" && "flex-col px-2 pb-3",
        preference.browserDockPosition == "left" && "flex-row-reverse items-center py-2 pl-2",
        preference.browserDockPosition == "right" && "items-center py-2 pr-2",
        !display && "fixed z-40",
        !display &&
          preference.browserDockPosition == "bottom" &&
          "bottom-0 left-1/2 -translate-x-1/2",
        !display && preference.browserDockPosition == "left" && "top-1/2 left-0 -translate-y-1/2",
        !display && preference.browserDockPosition == "right" && "top-1/2 right-0 -translate-y-1/2",
      )}
      onKeyDown={(event) => {
        if (event.key == "Escape") {
          if (urlOpen) {
            event.preventDefault();
            setUrlOpen(false);
          } else if (clientBrowsersOpen) {
            event.preventDefault();
            setClientBrowsersOpen(false);
          } else if (notesOpen) {
            event.preventDefault();
            setNotesOpen(false);
          } else if (expandedCard) {
            event.preventDefault();
            setExpandedCard(null);
          }
        }
      }}
      onContextMenu={async (event) => {
        if (
          event.target instanceof HTMLElement &&
          event.target.closest("input,textarea,[contenteditable]")
        )
          return;
        event.preventDefault();
        const selected = await window.desktopBridge?.showContextMenu([
          ...(desktopBrowserWindow.supported
            ? [
                {
                  id: "pip",
                  label: pipActive
                    ? gt`Return Picture-in-Picture to Dock`
                    : gt`Open in Picture-in-Picture`,
                },
                {
                  id: "window",
                  label: detachedWindowActive
                    ? gt`Close independent browser window`
                    : gt`Open independent browser window`,
                },
              ]
            : []),
          {
            id: "composer",
            label: composerOpen ? gt`Hide inline composer` : gt`Show inline composer`,
          },
          {
            id: "collapse",
            label: collapsed ? gt`Expand Browser Dock` : gt`Collapse Browser Dock`,
          },
          { id: "hide", label: gt`Hide Browser Dock` },
        ]);
        if (selected == "pip") void handleTogglePip();
        if (selected == "window") void handleToggleDetachedWindow();
        if (selected == "composer") setComposerOpen((value) => !value);
        if (selected == "collapse") setCollapsed(!collapsed);
        if (selected == "hide") onHide();
      }}
    >
      {composerStack}
      {detachedTabStrip}
      {!collapsed && clientBrowsersOpen && targetEnvId ? (
        <div
          data-dock-region
          className="surface-glass w-[min(24rem,92vw)] rounded-2xl border bg-background/95 p-3 shadow-lg"
        >
          <div className="mb-2 flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-foreground">
              <T>Client browser hub</T>
            </span>
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              aria-label={gt`Close client browser hub`}
              onClick={() => setClientBrowsersOpen(false)}
            >
              <XIcon aria-hidden />
            </Button>
          </div>
          <OpenBotClientBrowserHubPanel
            environmentId={targetEnvId}
            agentId={targetBot?.id ?? "user"}
            agentName={targetBot?.name ?? gt`Operator`}
            compact
          />
        </div>
      ) : null}
      {vertical && urlForm}
      {collapsed ? (
        <div
          data-dock-region
          className={cn(
            "surface-glass flex items-center gap-1 rounded-full border bg-background/95 p-1 text-xs font-medium shadow-md",
            vertical && "flex-col",
            statusHighlight,
          )}
        >
          <button
            type="button"
            aria-label={gt`Expand Browser Dock`}
            onClick={() => {
              setCollapsed(false);
            }}
            className={cn(
              "flex cursor-pointer items-center gap-1.5 rounded-full px-1.5 py-0.5 transition-colors hover:bg-muted/70",
              vertical && "flex-col px-0.5 py-1.5",
            )}
          >
            <span className={cn("size-2 shrink-0 rounded-full", statusTone)} aria-hidden />
            {targetBot && targetEnvId ? (
              <MemberAvatar
                id={targetBot.id}
                name={targetBot.name}
                environmentId={targetEnvId}
                avatarHue={targetBot.avatarHue}
                avatarSeed={targetBot.avatarSeed}
                avatarUrl={targetBot.avatarUrl}
                className="size-4"
              />
            ) : (
              <GlobeIcon className="size-3.5 text-muted-foreground" aria-hidden />
            )}
            {!vertical && (teachingActive || takeoverActive) && (
              <Badge variant={teachingActive ? "destructive" : "warning"} size="sm">
                {teachingActive ? <T>Teaching</T> : <T>Takeover</T>}
              </Badge>
            )}
            {!vertical && currentPageNotes.length > 0 && (
              <Badge variant="secondary" size="sm">
                {currentPageNotes.length}
              </Badge>
            )}
            {expandIcon}
          </button>
          {takeoverActive ? (
            <Button
              type="button"
              size={vertical ? "icon-xs" : "xs"}
              variant="default"
              disabled={busyAction != null}
              aria-label={gt`Done taking over browser`}
              title={gt`Hand control back to bot`}
              onClick={() => void handleHandBackControl()}
            >
              <CheckIcon aria-hidden />
              {!vertical ? <T>Done</T> : null}
            </Button>
          ) : null}
        </div>
      ) : (
        <div
          data-dock-region
          role="toolbar"
          aria-label={gt`Browser Dock`}
          aria-orientation={vertical ? "vertical" : "horizontal"}
          className={cn(
            "surface-glass flex items-center gap-1.5 border bg-background/95 shadow-lg",
            vertical ? "flex-col rounded-2xl p-1.5" : "rounded-full px-2.5 py-1.5",
            statusHighlight,
          )}
        >
          <button
            type="button"
            aria-label={gt`Open or focus browser`}
            onClick={() => void handleOpenOrFocusBrowser()}
            className={cn(
              "flex cursor-pointer items-center gap-1.5 rounded-full px-1 py-0.5 text-start transition-colors hover:bg-muted/70",
              vertical ? "flex-col px-0.5 py-1" : "max-w-52",
            )}
          >
            <span className="relative flex shrink-0 items-center justify-center">
              {targetBot && targetEnvId ? (
                <MemberAvatar
                  id={targetBot.id}
                  name={targetBot.name}
                  environmentId={targetEnvId}
                  avatarHue={targetBot.avatarHue}
                  avatarSeed={targetBot.avatarSeed}
                  avatarUrl={targetBot.avatarUrl}
                  className="size-5"
                />
              ) : (
                <GlobeIcon className="size-4 text-muted-foreground" aria-hidden />
              )}
              <span
                className={cn(
                  "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-background",
                  statusTone,
                )}
                aria-hidden
              />
            </span>
            {!vertical && (
              <span className="flex min-w-0 flex-col leading-tight">
                <span className="truncate text-xs font-medium">
                  {targetBot ? targetBot.name : gt`Browser`}
                </span>
                <span className="truncate text-xs text-muted-foreground">{displayAddress}</span>
              </span>
            )}
          </button>

          {!vertical && teachingActive && (
            <Badge variant="destructive" size="sm">
              <T>Teaching</T>
            </Badge>
          )}
          {!vertical && !teachingActive && takeoverActive && (
            <Badge variant="warning" size="sm">
              <T>Takeover</T>
            </Badge>
          )}

          {!vertical && urlForm}

          {!urlOpen && (
            <div className={cn("flex items-center gap-1", vertical && "flex-col")}>
              {targetBot ? (
                <Button
                  size="icon-xs"
                  variant={composerOpen ? "secondary" : "ghost"}
                  aria-label={composerOpen ? gt`Hide inline composer` : gt`Show inline composer`}
                  title={composerOpen ? gt`Hide inline composer` : gt`Show inline composer`}
                  aria-pressed={composerOpen}
                  onClick={() => setComposerOpen((value) => !value)}
                >
                  <MessageSquareIcon aria-hidden />
                </Button>
              ) : null}

              <Button
                size="icon-xs"
                variant="ghost"
                disabled={busyAction != null}
                aria-label={gt`Open or focus browser`}
                title={gt`Open or focus browser`}
                onClick={() => void handleOpenOrFocusBrowser()}
              >
                <ExternalLinkIcon aria-hidden />
              </Button>

              {canPip ? (
                <Button
                  size="icon-xs"
                  variant={pipActive ? "secondary" : "ghost"}
                  disabled={busyAction != null || (!pipActive && !context.hasActiveBrowser)}
                  aria-label={
                    pipActive
                      ? gt`Return Picture-in-Picture to Dock`
                      : gt`Pop out Picture-in-Picture`
                  }
                  title={
                    pipActive
                      ? gt`Return Picture-in-Picture to Dock`
                      : gt`Pop out Picture-in-Picture`
                  }
                  aria-pressed={pipActive}
                  onClick={() => void handleTogglePip()}
                >
                  <PictureInPicture2Icon aria-hidden />
                </Button>
              ) : null}
              {canDetachWindow ? (
                <Button
                  size="icon-xs"
                  variant={detachedWindowActive ? "secondary" : "ghost"}
                  disabled={busyAction != null}
                  aria-label={
                    detachedWindowActive
                      ? gt`Close independent browser window`
                      : gt`Open independent browser window`
                  }
                  title={
                    detachedWindowActive
                      ? gt`Close independent browser window`
                      : gt`Open independent browser window`
                  }
                  aria-pressed={detachedWindowActive}
                  onClick={() => void handleToggleDetachedWindow()}
                >
                  <AppWindowIcon aria-hidden />
                </Button>
              ) : null}

              <Button
                size="icon-xs"
                variant={urlOpen ? "secondary" : "ghost"}
                disabled={!canOperatePreview || busyAction != null}
                aria-label={gt`Quick URL jump`}
                title={gt`Quick URL jump`}
                onClick={openUrlPrompt}
              >
                <LinkIcon aria-hidden />
              </Button>

              {targetEnvId ? (
                <Button
                  size={clientBrowserSessions.length > 0 && !vertical ? "xs" : "icon-xs"}
                  variant={clientBrowsersOpen ? "secondary" : "ghost"}
                  aria-label={gt`Client browsers`}
                  title={gt`Client browsers`}
                  aria-pressed={clientBrowsersOpen}
                  onClick={() => setClientBrowsersOpen((value) => !value)}
                >
                  <MonitorIcon aria-hidden />
                  {!vertical && clientBrowserSessions.length > 0 ? (
                    <span className="tabular-nums">{clientBrowserSessions.length}</span>
                  ) : null}
                </Button>
              ) : null}

              <Button
                size={vertical ? "icon-xs" : teachingActive ? "xs" : "icon-xs"}
                variant={teachingActive ? "destructive" : "ghost"}
                disabled={!teachingActive && (!canTeach || busyAction != null)}
                aria-label={teachingActive ? gt`Stop browser teaching` : gt`Teach browser task`}
                title={teachingActive ? gt`Stop browser teaching` : gt`Teach browser task`}
                onClick={() => void handleToggleTeach()}
              >
                <GraduationCapIcon aria-hidden />
                {!vertical && teachingActive && <T>Stop</T>}
              </Button>

              {takeoverActive ? (
                <>
                  <Button
                    size={vertical ? "icon-xs" : "xs"}
                    variant="warning-outline"
                    disabled={busyAction != null}
                    aria-label={gt`Take over browser`}
                    title={gt`Take over browser`}
                    onClick={() => void handleTakeoverOrHandback()}
                  >
                    <HandIcon aria-hidden />
                    {!vertical && <T>Take over</T>}
                  </Button>
                  <Button
                    size={vertical ? "icon-xs" : "xs"}
                    variant="default"
                    disabled={busyAction != null}
                    aria-label={gt`Hand back control`}
                    title={gt`Hand back control`}
                    onClick={() => void handleHandBackControl()}
                  >
                    <CheckIcon aria-hidden />
                    {!vertical && <T>Hand back</T>}
                  </Button>
                </>
              ) : (
                context.hasActiveBrowser && (
                  <Button
                    size="icon-xs"
                    variant="ghost"
                    disabled={busyAction != null}
                    aria-label={gt`Take over browser`}
                    title={gt`Take over browser`}
                    onClick={() => void handleTakeoverOrHandback()}
                  >
                    <HandIcon aria-hidden />
                  </Button>
                )
              )}

              {canStopBot && (
                <Button
                  size="icon-xs"
                  variant="ghost-destructive"
                  disabled={busyAction != null}
                  aria-label={gt`Stop active bot`}
                  title={gt`Stop active bot`}
                  onClick={() => void handleStopBot()}
                >
                  <CircleStopIcon aria-hidden />
                </Button>
              )}
            </div>
          )}

          <div
            className={cn(
              "flex items-center gap-0.5",
              vertical ? "flex-col border-t pt-1" : "border-l pl-1",
            )}
          >
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Collapse Browser Dock`}
              title={gt`Collapse Browser Dock`}
              onClick={() => {
                setUrlOpen(false);
                setClientBrowsersOpen(false);
                setNotesOpen(false);
                setExpandedCard(null);
                setCollapsed(true);
              }}
            >
              {collapseIcon}
            </Button>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={gt`Hide Browser Dock`}
              title={gt`Hide Browser Dock`}
              onClick={onHide}
            >
              <EyeOffIcon aria-hidden />
            </Button>
          </div>
        </div>
      )}
    </div>
  );

  const httpSignInPopover =
    !collapsed && activeHttpSignIn && activeHttpSignInKey ? (
      <div data-dock-region>
        <BrowserHttpSignInPopover
          key={activeHttpSignInKey}
          site={formatSignInHost(activeHttpSignIn.origin)}
          refused={activeHttpSignIn.refused}
          username={httpSignInUsername.key === activeHttpSignInKey ? httpSignInUsername.value : ""}
          onUsernameChange={(value) => setHttpSignInUsername({ key: activeHttpSignInKey, value })}
          onSubmit={(username, password) => handleAnswerHttpSignIn({ username, password })}
          onCancel={() => handleAnswerHttpSignIn(null)}
        />
      </div>
    ) : null;

  const localSignInDialog = localSignIn ? (
    <BrowserLocalSignInDialog
      open
      site={localSignIn.site}
      server={localSignIn.server}
      windowOpen={localSignIn.windowOpen}
      pending={localSignIn.pending}
      error={localSignIn.error}
      onReopen={() => openLocalSignInWindow(localSignIn.tabId, localSignIn.url)}
      onCancel={handleCancelLocalSignIn}
      onDone={handleFinishLocalSignIn}
    />
  ) : null;

  const needsKeyboard =
    urlOpen ||
    clientBrowsersOpen ||
    notesOpen ||
    composerFocused ||
    expandedCard != null ||
    activeHttpSignIn != null ||
    (!collapsed && composerOpen);

  const dockContent = httpSignInPopover ? (
    <div className="flex flex-col items-center gap-1.5">
      {httpSignInPopover}
      {content}
    </div>
  ) : (
    content
  );

  if (aboveApps && display) {
    return (
      <>
        <BrowserDockWindow
          displayId={display.id}
          edge={preference.browserDockPosition}
          offset={0.5}
          keyboard={needsKeyboard}
          onBlur={() => {
            setUrlOpen(false);
            setComposerFocused(false);
          }}
          onClose={onHide}
        >
          {dockContent}
        </BrowserDockWindow>
        {localSignInDialog}
      </>
    );
  }
  return (
    <>
      {createPortal(dockContent, ownerWindow.document.body)}
      {localSignInDialog}
    </>
  );
}

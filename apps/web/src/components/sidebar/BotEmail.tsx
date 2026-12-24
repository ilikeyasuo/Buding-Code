import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotEmailAccount,
  OpenBotEmailAttachmentUpload,
  OpenBotEmailFolder,
  OpenBotEmailMessage,
  OpenBotEmailMessageRef,
  OpenBotEmailPictureType,
  OpenBotEmailRewrite,
  OpenBotEmailSecurity,
  OpenBotEmailSignatureCard,
  OpenBotEmailSuggestedReply,
  OpenBotEmailTag,
  OpenBotEmailTemplate,
  OpenBotEmailTemplatePicture,
  OpenBotEmailTemplateStyle,
  OpenBotEmailThreadSummary,
} from "@t3tools/contracts/openbotEmail";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import {
  AppWindowIcon,
  ArchiveIcon,
  ArrowDownIcon,
  ArrowUpIcon,
  AtSignIcon,
  BotIcon,
  CheckIcon,
  CodeIcon,
  EyeIcon,
  FilePenIcon,
  FileTextIcon,
  FolderDownIcon,
  FolderInputIcon,
  FolderPlusIcon,
  ImageIcon,
  InboxIcon,
  Link2Icon,
  MailIcon,
  MailOpenIcon,
  PaperclipIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  ReplyAllIcon,
  ReplyIcon,
  SearchIcon,
  SendIcon,
  SettingsIcon,
  SmileIcon,
  StarIcon,
  TagIcon,
  Trash2Icon,
  Undo2Icon,
  Wand2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { subscribeOpenBotDeepLink } from "../../openBotDeepLinkStore";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { WorkspaceQueryFailure } from "./WorkspaceReadOnlyBanner";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  TextFieldDictationCover,
  TextFieldSpeechControls,
  useTextFieldSpeech,
} from "../../speech/useTextFieldSpeech";
import { Badge } from "../ui/badge";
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
import { BotGoogleAppsPanel } from "./BotGoogleAppsPanel";
import { BotOutlookPanel } from "./BotOutlookPanel";
import { Input } from "../ui/input";
import { Kbd } from "../ui/kbd";
import {
  Menu,
  MenuCheckboxItem,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import {
  createRecipientValue,
  EmailRecipientField,
  type EmailRecipientValue,
  hasInvalidRecipientChips,
  recipientsOf,
  recipientsValid,
} from "./EmailRecipientField";

const ALL_INBOXES_ACCOUNT_ID = "__all_inboxes__";

const SECURITY_OPTIONS = [
  { value: "tls", label: msg("TLS") },
  { value: "starttls", label: msg("STARTTLS") },
] as const;

const TEMPLATE_DESIGNS = [
  { value: "banner", label: msg("Banner") },
  { value: "card", label: msg("Card") },
  { value: "letter", label: msg("Letter") },
  { value: "editorial", label: msg("Editorial") },
] as const;

const REWRITE_STYLES = [
  { id: "improve", label: msg("Improve") },
  { id: "shorter", label: msg("Shorter") },
  { id: "friendlier", label: msg("Friendlier") },
  { id: "formal", label: msg("Formal") },
] as const;

const EMAIL_TAG_COLORS = [
  { hue: 0, label: msg("Red") },
  { hue: 28, label: msg("Orange") },
  { hue: 48, label: msg("Amber") },
  { hue: 140, label: msg("Green") },
  { hue: 185, label: msg("Teal") },
  { hue: 215, label: msg("Blue") },
  { hue: 265, label: msg("Purple") },
  { hue: 325, label: msg("Pink") },
] as const;

const SYSTEM_FOLDER_ROLES = new Set(["inbox", "sent", "drafts", "archive", "trash", "junk", "all"]);

interface NestedFolderEntry {
  readonly folder: OpenBotEmailFolder;
  readonly depth: number;
}

function buildNestedFolderTree(
  folders: readonly OpenBotEmailFolder[],
): readonly NestedFolderEntry[] {
  const byPath = new Map(folders.map((folder) => [folder.path, folder]));
  const childrenByParent = new Map<string | null, OpenBotEmailFolder[]>();
  for (const folder of folders) {
    const parent =
      folder.parentPath && byPath.has(folder.parentPath) && folder.parentPath !== folder.path
        ? folder.parentPath
        : null;
    const list = childrenByParent.get(parent) ?? [];
    list.push(folder);
    childrenByParent.set(parent, list);
  }
  const result: NestedFolderEntry[] = [];
  const visited = new Set<string>();
  const visit = (parent: string | null, depth: number) => {
    const children = childrenByParent.get(parent) ?? [];
    for (const folder of children) {
      if (visited.has(folder.path)) continue;
      visited.add(folder.path);
      result.push({ folder, depth });
      visit(folder.path, depth + 1);
    }
  };
  visit(null, 0);
  for (const folder of folders) {
    if (!visited.has(folder.path)) {
      result.push({ folder, depth: 0 });
    }
  }
  return result;
}

function sortTagsByOrder(
  tags: readonly OpenBotEmailTag[],
  orderIds: readonly string[] | undefined,
): readonly OpenBotEmailTag[] {
  if (!orderIds || orderIds.length === 0) return tags;
  const rank = new Map(orderIds.map((id, idx) => [id, idx]));
  return [...tags].toSorted((left, right) => {
    const rl = rank.get(left.id);
    const rr = rank.get(right.id);
    if (rl !== undefined && rr !== undefined) return rl - rr;
    if (rl !== undefined) return -1;
    if (rr !== undefined) return 1;
    return left.name.localeCompare(right.name);
  });
}

function isPdfAttachment(name: string, type: string): boolean {
  return type.toLowerCase().includes("pdf") || name.toLowerCase().endsWith(".pdf");
}

let nextLocalId = 0;
function nextClientId(): string {
  nextLocalId += 1;
  return `email-local-${nextLocalId}`;
}

const FOLDER_ICON_PRESETS = ["📁", "💼", "🧾", "📬", "⭐", "🚀", "🔔", "📌"] as const;

const MAX_SEND_FILES = 10;
const MAX_SEND_RECIPIENTS = 50;
const MAX_SEND_BYTES = 25 * 1024 * 1024;
const MAX_PICTURE_BYTES = 700_000;
const ADDRESS_PATTERN = /^[^\s@<>()",;:\\[\]]+@[^\s@<>()",;:\\[\]]+\.[^\s@<>()",;:\\[\]]+$/u;
const URL_SCHEME = /^(?:(?:mailto|tel):|[a-z][a-z0-9+.-]*:\/\/)/iu;
const SIMPLE_EMAIL = /^[^\s@]+@[^\s@]+$/u;
const SIMPLE_PHONE = /^\+?\(?[0-9][0-9 ().-]*$/u;

function sameAddress(left: string, right: string): boolean {
  return left.trim().toLowerCase() === right.trim().toLowerCase();
}

function hasAddress(list: readonly string[], address: string): boolean {
  return list.some((entry) => sameAddress(entry, address));
}

function computeReplyAllCcAddresses(
  account: OpenBotEmailAccount,
  messages: readonly OpenBotEmailMessage[],
  skip: readonly string[],
): string[] {
  const ownAddresses = new Set(
    [account.address, ...account.aliases].map((addr) => addr.trim().toLowerCase()),
  );
  const source = [...messages].reverse().find((entry) => !entry.outgoing) ?? messages.at(-1);
  if (!source) return [];
  const seen = new Set(skip.map((addr) => addr.trim().toLowerCase()));
  const addresses: string[] = [];
  for (const person of [...source.to, ...source.cc]) {
    const trimmed = person.address.trim();
    const key = trimmed.toLowerCase();
    if (seen.has(key) || !ADDRESS_PATTERN.test(key) || ownAddresses.has(key)) continue;
    seen.add(key);
    addresses.push(trimmed);
  }
  return addresses.slice(0, MAX_SEND_RECIPIENTS);
}

// Sanitized HTML email pipeline ported 1:1 from OpenBot's email-html.ts
const DROPPED_ELEMENTS = [
  "script",
  "noscript",
  "template",
  "iframe",
  "frame",
  "frameset",
  "object",
  "embed",
  "applet",
  "portal",
  "form",
  "input",
  "button",
  "textarea",
  "select",
  "link",
  "meta",
  "base",
  "title",
  "svg",
  "math",
  "video",
  "audio",
  "source",
  "track",
  "dialog",
].join(",");

const DROPPED_ATTRIBUTES = new Set([
  "srcdoc",
  "srcset",
  "ping",
  "action",
  "formaction",
  "target",
  "download",
  "xmlns:xlink",
  "xlink:href",
  "http-equiv",
  "autofocus",
  "tabindex",
  "contenteditable",
  "popover",
  "popovertarget",
]);

const REMOTE_URL = /^\s*(?:https?:)?\/\//iu;
const CSS_REMOTE_URL = /(?:url\(|@import)\s*['"]?\s*(?:https?:)?\/\//iu;
const SAFE_LINK = /^\s*(?:https?|mailto):/iu;
const DATA_PICTURE = /^\s*data:image\/(?:png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/iu;
const CID_URL = /^\s*cid:/iu;

const BASE_HTML_STYLE = [
  ":root{color-scheme:light only}",
  "html{overflow:auto hidden}",
  "body{display:flow-root;margin:0;padding:12px 14px;background:#ffffff;color:#1f2328;font:13px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;overflow-wrap:break-word}",
  ":root:root,:root:root>body{height:auto!important;min-height:0!important;max-height:none!important}",
  "img{max-width:100%;height:auto}",
  "a{color:#2563eb;word-break:break-word}",
].join("");

function emailContentIdKey(value: string): string {
  let decoded = value;
  try {
    decoded = decodeURIComponent(value);
  } catch {
    decoded = value;
  }
  return decoded.trim().replace(/^<|>$/gu, "").trim().toLowerCase();
}

function remoteSource(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith("//") ? `https:${trimmed}` : trimmed.replace(/^http:/iu, "https:");
}

function cleanEmailHtml(
  source: string,
  showRemote: boolean,
  cidDataUrls: ReadonlyMap<string, string>,
): { readonly html: string; readonly remote: boolean } {
  const parsed = new DOMParser().parseFromString(source, "text/html");
  for (const node of parsed.querySelectorAll(DROPPED_ELEMENTS)) {
    node.remove();
  }
  let remote = false;
  for (const element of parsed.querySelectorAll("*")) {
    const tag = element.tagName.toLowerCase();
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on") || DROPPED_ATTRIBUTES.has(name)) {
        element.removeAttribute(attribute.name);
      } else if (name === "style" && CSS_REMOTE_URL.test(attribute.value)) {
        remote = true;
      } else if (name === "background" && REMOTE_URL.test(attribute.value)) {
        remote = true;
      } else if (
        (name === "href" || (name === "src" && tag !== "img")) &&
        !SAFE_LINK.test(attribute.value)
      ) {
        element.removeAttribute(attribute.name);
      }
    }
    if (tag === "img") {
      const imgSource = element.getAttribute("src") ?? "";
      element.removeAttribute("src");
      if (CID_URL.test(imgSource)) {
        const key = emailContentIdKey(imgSource.replace(CID_URL, ""));
        const resolved = cidDataUrls.get(key);
        if (resolved && DATA_PICTURE.test(resolved)) {
          element.setAttribute("src", resolved);
        }
      } else if (DATA_PICTURE.test(imgSource)) {
        element.setAttribute("src", imgSource.trim());
      } else if (REMOTE_URL.test(imgSource)) {
        if (showRemote) element.setAttribute("src", remoteSource(imgSource));
        remote = true;
      }
    }
    if (tag === "style" && CSS_REMOTE_URL.test(element.textContent ?? "")) {
      remote = true;
    }
  }
  const styles = [...parsed.head.querySelectorAll("style")]
    .map((style) => style.outerHTML)
    .join("");
  return { html: styles + parsed.body.innerHTML, remote };
}

function emailHtmlDocument(html: string, showRemote: boolean): string {
  const policy = [
    "default-src 'none'",
    `img-src data:${showRemote ? " https:" : ""}`,
    "style-src 'unsafe-inline'",
    "font-src data:",
    "form-action 'none'",
    "base-uri 'none'",
    ...(showRemote ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
  return [
    "<!doctype html><html><head>",
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${policy}">`,
    '<meta name="referrer" content="no-referrer">',
    `<style>${BASE_HTML_STYLE}</style>`,
    "</head><body>",
    html,
    "</body></html>",
  ].join("");
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function emailDomainOf(address: string): string {
  const at = address.lastIndexOf("@");
  return at >= 0 ? address.slice(at + 1).toLowerCase() : "";
}

function normalizeSignatureLinkUrl(raw: string): string {
  const value = raw.trim();
  if (value === "" || URL_SCHEME.test(value)) return value;
  if (SIMPLE_EMAIL.test(value)) return `mailto:${value}`;
  if (SIMPLE_PHONE.test(value)) return `tel:${value}`;
  return `https://${value}`;
}

function readFileAsBase64(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        resolve(null);
        return;
      }
      const comma = reader.result.indexOf(",");
      resolve(comma >= 0 ? reader.result.slice(comma + 1) : reader.result);
    };
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

function acceptedPictureType(mime: string): OpenBotEmailPictureType | null {
  if (mime === "image/png" || mime === "image/jpeg" || mime === "image/gif") return mime;
  return null;
}

function sortFoldersForAccount(
  folders: readonly OpenBotEmailFolder[],
  accountId: string,
  order: readonly { readonly accountId: string; readonly path: string }[] | undefined,
): OpenBotEmailFolder[] {
  const own = folders.filter((f) => f.accountId === accountId && f.selectable);
  if (!order || order.length === 0) return own;
  const rank = new Map<string, number>();
  let idx = 0;
  for (const place of order) {
    if (place.accountId === accountId) {
      rank.set(place.path, idx);
      idx += 1;
    }
  }
  return [...own].sort((a, b) => {
    const ra = rank.get(a.path);
    const rb = rank.get(b.path);
    if (ra !== undefined && rb !== undefined) return ra - rb;
    if (ra !== undefined) return -1;
    if (rb !== undefined) return 1;
    return a.name.localeCompare(b.name);
  });
}

interface ComposeAttachmentItem extends OpenBotEmailAttachmentUpload {
  readonly id: string;
  readonly size: number;
}

interface EmailDraftSlotRecord {
  readonly id: string;
  readonly accountId: string;
  readonly from: string;
  readonly to: EmailRecipientValue;
  readonly cc: EmailRecipientValue;
  readonly bcc: EmailRecipientValue;
  readonly subject: string;
  readonly text: string;
  readonly replyTo: OpenBotEmailMessageRef | null;
  readonly replyRefs: readonly OpenBotEmailMessageRef[];
  readonly replyAllCandidates: readonly string[];
  readonly draftRef: OpenBotEmailMessageRef | null;
  readonly signature: string;
  readonly template: OpenBotEmailTemplateStyle | undefined;
  readonly attachments: readonly ComposeAttachmentItem[];
}

interface EditableSignatureLink {
  readonly id: string;
  readonly label: string;
  readonly url: string;
}

function messageKey(ref: OpenBotEmailMessageRef): string {
  return `${ref.folderPath}:${ref.uid}`;
}

function isEditableElement(node: EventTarget | Element | null): boolean {
  if (!(node instanceof HTMLElement)) return false;
  if (node.tagName === "INPUT" || node.tagName === "TEXTAREA" || node.tagName === "SELECT") {
    return true;
  }
  return (
    node.isContentEditable ||
    node.closest('[contenteditable="true"], [contenteditable=""]') !== null
  );
}

function EmailHtmlBodyView({
  html,
  cidDataUrls,
}: {
  readonly html: string;
  readonly cidDataUrls: ReadonlyMap<string, string>;
}) {
  const gt = useGT();
  const [showRemote, setShowRemote] = useState(false);
  const cleaned = cleanEmailHtml(html, showRemote, cidDataUrls);
  const srcDoc = emailHtmlDocument(cleaned.html, showRemote);

  return (
    <div className="space-y-1.5">
      {cleaned.remote && !showRemote ? (
        <div className="flex items-center justify-between gap-2 rounded border border-border/60 bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
          <span>
            <T>Remote images are hidden for privacy.</T>
          </span>
          <Button size="xs" variant="outline" onClick={() => setShowRemote(true)}>
            <ImageIcon className="size-3" />
            <T>Show remote images</T>
          </Button>
        </div>
      ) : null}
      <iframe
        title={gt`Email message content`}
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        className="h-72 w-full rounded border border-border/60 bg-white"
      />
    </div>
  );
}

export default function BotEmail({
  environments,
  close,
}: {
  readonly environments: readonly OpenBotEnvironment[];
  readonly close: () => void;
}) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogPopup className="sm:max-w-5xl">
        <DialogHeader>
          <DialogTitle>
            <T>Email Center</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Connect IMAP/SMTP mailboxes, organize folders, tags, and rules, and manage templates
              and signatures.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-6">
            {environments.map((env) => (
              <BotEmailPanel
                key={env.environmentId}
                environmentId={env.environmentId}
                label={environments.length > 1 ? env.label : null}
              />
            ))}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" onClick={close}>
            <T>Close</T>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function BotEmailPanel({
  environmentId,
  label = null,
}: {
  readonly environmentId: EnvironmentId;
  readonly label?: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const ownerWindow = useOwnerWindow();
  const emailResult = useAtomValue(serverEnvironment.openbotEmail({ environmentId, input: {} }));
  const botsResult = useAtomValue(serverEnvironment.openbotBotsLive({ environmentId, input: {} }));
  const bots = AsyncResult.getOrElse(botsResult, () => null)?.bots ?? [];
  const canManage = useAtomValue(
    serverEnvironment.openbotEmailAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotEmailAction);

  const [tab, setTab] = useState<"mail" | "rules" | "templates" | "settings">("mail");
  const [selectedAccountId, setSelectedAccountId] = useState<string>("");
  const [selectedFolder, setSelectedFolder] = useState<string>("INBOX");
  const [filterFlag, setFilterFlag] = useState<"starred" | "unread" | undefined>(undefined);
  const [filterTagId, setFilterTagId] = useState<string | undefined>(undefined);
  const [searchQuery, setSearchQuery] = useState("");
  const [threads, setThreads] = useState<readonly OpenBotEmailThreadSummary[]>([]);
  const [nextCursor, setNextCursor] = useState<number | null>(null);
  const [selectedThread, setSelectedThread] = useState<OpenBotEmailThreadSummary | null>(null);
  const [threadMessages, setThreadMessages] = useState<readonly OpenBotEmailMessage[]>([]);
  const [inlineDataUrls, setInlineDataUrls] = useState<
    Readonly<Record<string, Readonly<Record<string, string>>>>
  >({});
  const [plainModeKeys, setPlainModeKeys] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);

  // Smart reply suggestions state (reading view)
  const [suggestions, setSuggestions] = useState<readonly OpenBotEmailSuggestedReply[]>([]);
  const [suggestInstruction, setSuggestInstruction] = useState("");
  const [suggesting, setSuggesting] = useState(false);

  // Email deep link & save-attachment state
  const [deepLinkModalOpen, setDeepLinkModalOpen] = useState(false);
  const [deepLinkUrl, setDeepLinkUrl] = useState("");
  const [saveTargetBotId, setSaveTargetBotId] = useState("");

  // Add account modal state
  const [addingAccount, setAddingAccount] = useState(false);
  const [accountConnectMode, setAccountConnectMode] = useState<"imap" | "gmail" | "outlook">(
    "imap",
  );
  const [detectedOAuthProvider, setDetectedOAuthProvider] = useState<
    "gmail" | "outlook" | "any" | null
  >(null);
  const [accAddress, setAccAddress] = useState("");
  const [accName, setAccName] = useState("");
  const [accUsername, setAccUsername] = useState("");
  const [accPassword, setAccPassword] = useState("");
  const [imapHost, setImapHost] = useState("");
  const [imapPort, setImapPort] = useState("993");
  const [imapSec, setImapSec] = useState<OpenBotEmailSecurity>("tls");
  const [smtpHost, setSmtpHost] = useState("");
  const [smtpPort, setSmtpPort] = useState("465");
  const [smtpSec, setSmtpSec] = useState<OpenBotEmailSecurity>("tls");
  const [detectHint, setDetectHint] = useState<string | null>(null);

  // Rename account modal state
  const [renamingAccount, setRenamingAccount] = useState<OpenBotEmailAccount | null>(null);
  const [renameAccountValue, setRenameAccountValue] = useState("");

  // Aliases & catch-all modal state
  const [aliasesAccount, setAliasesAccount] = useState<OpenBotEmailAccount | null>(null);
  const [aliasesList, setAliasesList] = useState<readonly string[]>([]);
  const [aliasDraft, setAliasDraft] = useState("");
  const [aliasesCatchAll, setAliasesCatchAll] = useState(false);

  // Folder management dialog state
  const [editingFolder, setEditingFolder] = useState<OpenBotEmailFolder | null>(null);
  const [folderRenameValue, setFolderRenameValue] = useState("");
  const [folderIconValue, setFolderIconValue] = useState("");

  // Compose modal state & multi-draft slots
  const [composing, setComposing] = useState(false);
  const [draftSlots, setDraftSlots] = useState<readonly EmailDraftSlotRecord[]>([]);
  const [activeDraftSlotId, setActiveDraftSlotId] = useState<string | null>(null);
  const [draggingThread, setDraggingThread] = useState<OpenBotEmailThreadSummary | null>(null);
  const [dropFolderPath, setDropFolderPath] = useState<string | null>(null);
  const [composeAccountId, setComposeAccountId] = useState<string>("");
  const [composeFrom, setComposeFrom] = useState("");
  const [composeTo, setComposeTo] = useState<EmailRecipientValue>(() => createRecipientValue());
  const [composeCc, setComposeCc] = useState<EmailRecipientValue>(() => createRecipientValue());
  const [composeBcc, setComposeBcc] = useState<EmailRecipientValue>(() => createRecipientValue());
  const [composeSubject, setComposeSubject] = useState("");
  const [composeText, setComposeText] = useState("");
  const [composeUndoText, setComposeUndoText] = useState<string | null>(null);
  const [composeReplyTo, setComposeReplyTo] = useState<OpenBotEmailMessageRef | null>(null);
  const [composeReplyRefs, setComposeReplyRefs] = useState<readonly OpenBotEmailMessageRef[]>([]);
  const [composeReplyAllCandidates, setComposeReplyAllCandidates] = useState<readonly string[]>([]);
  const [composeDraftRef, setComposeDraftRef] = useState<OpenBotEmailMessageRef | null>(null);
  const [composeSignature, setComposeSignature] = useState("");
  const [composeTemplate, setComposeTemplate] = useState<OpenBotEmailTemplateStyle | undefined>(
    undefined,
  );
  const [composeAttachments, setComposeAttachments] = useState<readonly ComposeAttachmentItem[]>(
    [],
  );
  const [composeCustomRewrite, setComposeCustomRewrite] = useState("");
  const [aiPolishing, setAiPolishing] = useState(false);
  const [moveAllFromSender, setMoveAllFromSender] = useState(false);
  const [pdfPreview, setPdfPreview] = useState<{
    readonly key: string;
    readonly name: string;
    readonly dataUrl: string;
  } | null>(null);
  const [editingTagId, setEditingTagId] = useState<string | null>(null);
  const [editingTagName, setEditingTagName] = useState("");
  const [newTagHue, setNewTagHue] = useState<number>(215);
  const autoLoadedAccountRef = useRef<string | null>(null);
  const composeTextRef = useRef<HTMLTextAreaElement | null>(null);
  const composeSpeech = useTextFieldSpeech({
    environmentId,
    ownerKey: `openbot-email-compose:${environmentId}`,
    label: gt`Email draft`,
    text: composeText,
    textareaRef: composeTextRef,
    onTextChange: setComposeText,
    disabled: !composing || aiPolishing,
  });
  const composeFileInputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Rules & Tags form state
  const [newTagName, setNewTagName] = useState("");
  const [newRuleAddress, setNewRuleAddress] = useState("");
  const [newRuleFolder, setNewRuleFolder] = useState("");
  const [newFolderName, setNewFolderName] = useState("");

  // Templates & Picture previews state
  const [editingTemplateId, setEditingTemplateId] = useState<string | null>(null);
  const [tplName, setTplName] = useState("");
  const [tplSubject, setTplSubject] = useState("");
  const [tplText, setTplText] = useState("");
  const [tplDesign, setTplDesign] = useState<"banner" | "card" | "letter" | "editorial">("letter");
  const [tplColor, setTplColor] = useState("#7c5cbf");
  const [tplLogo, setTplLogo] = useState<OpenBotEmailTemplatePicture | null>(null);
  const [tplPicture, setTplPicture] = useState<OpenBotEmailTemplatePicture | null>(null);
  const [pictureDataUrls, setPictureDataUrls] = useState<Readonly<Record<string, string>>>({});
  const tplLogoInputRef = useRef<HTMLInputElement | null>(null);
  const tplPictureInputRef = useRef<HTMLInputElement | null>(null);

  // Plain signature & signature card form state
  const [sigMode, setSigMode] = useState<"plain" | "card">("plain");
  const [editingSigId, setEditingSigId] = useState<string | null>(null);
  const [sigName, setSigName] = useState("");
  const [sigText, setSigText] = useState("");
  const [cardFullName, setCardFullName] = useState("");
  const [cardJobTitle, setCardJobTitle] = useState("");
  const [cardLinesText, setCardLinesText] = useState("");
  const [cardColor, setCardColor] = useState("#7c5cbf");
  const [cardLogo, setCardLogo] = useState<OpenBotEmailTemplatePicture | null>(null);
  const [cardLinks, setCardLinks] = useState<readonly EditableSignatureLink[]>([]);
  const cardLogoInputRef = useRef<HTMLInputElement | null>(null);

  const snapshot = AsyncResult.getOrElse(emailResult, () => null);
  const accounts = snapshot?.overview.accounts ?? [];
  const accountsById = new Map(accounts.map((account) => [account.id, account]));
  const isAllInboxes = selectedAccountId === ALL_INBOXES_ACCOUNT_ID && accounts.length > 1;
  const defaultAccount: OpenBotEmailAccount | null =
    accounts.find((a) => a.id === snapshot?.overview.defaultAccountId) ?? accounts[0] ?? null;
  const activeAccount: OpenBotEmailAccount | null = isAllInboxes
    ? defaultAccount
    : (accounts.find((a) => a.id === selectedAccountId) ?? defaultAccount);
  const composeAccount: OpenBotEmailAccount | null =
    accounts.find((a) => a.id === composeAccountId) ?? activeAccount;

  const accountFolders =
    activeAccount && !isAllInboxes
      ? sortFoldersForAccount(
          snapshot?.overview.folders ?? [],
          activeAccount.id,
          snapshot?.overview.order?.folders,
        )
      : [];

  const customAccountFolders = accountFolders.filter(
    (folder) =>
      folder.path !== "INBOX" && (folder.role === null || !SYSTEM_FOLDER_ROLES.has(folder.role)),
  );
  const nestedCustomFolders = buildNestedFolderTree(customAccountFolders);
  const orderedTags = sortTagsByOrder(
    snapshot?.overview.tags ?? [],
    snapshot?.overview.order?.tags,
  );
  const tagsById = new Map(orderedTags.map((tag) => [tag.id, tag]));
  const draftsFolder = accountFolders.find((folder) => folder.role === "drafts") ?? null;
  const sentFolder = accountFolders.find((folder) => folder.role === "sent") ?? null;
  const archiveFolder = accountFolders.find((folder) => folder.role === "archive") ?? null;

  const signatureCardsById = new Map(
    (snapshot?.signatureCards ?? []).map((entry) => [entry.signatureId, entry.card]),
  );

  const ensurePicturePreview = async (pictureId: string) => {
    if (pictureDataUrls[pictureId]) return;
    const res = await runAction({
      environmentId,
      input: { _tag: "picture", id: pictureId },
    });
    if (
      res._tag === "Success" &&
      res.value._tag === "pictureData" &&
      res.value.ok &&
      res.value.type &&
      res.value.dataBase64
    ) {
      const dataUrl = `data:${res.value.type};base64,${res.value.dataBase64}`;
      setPictureDataUrls((prev) => ({ ...prev, [pictureId]: dataUrl }));
    }
  };

  const uploadPictureFile = async (file: File): Promise<OpenBotEmailTemplatePicture | null> => {
    const mime = acceptedPictureType(file.type);
    if (!mime) {
      toastManager.add({
        type: "error",
        title: gt`Only PNG, JPEG, and GIF images are supported.`,
      });
      return null;
    }
    if (file.size > MAX_PICTURE_BYTES) {
      toastManager.add({
        type: "error",
        title: gt`Image must be smaller than 700 KB.`,
      });
      return null;
    }
    const data = await readFileAsBase64(file);
    if (!data) return null;
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "addPicture", type: mime, data },
    });
    setBusy(false);
    if (
      res._tag === "Success" &&
      res.value._tag === "picture" &&
      res.value.ok &&
      res.value.picture
    ) {
      const pic = res.value.picture;
      setPictureDataUrls((prev) => ({ ...prev, [pic.id]: `data:${mime};base64,${data}` }));
      return pic;
    }
    toastManager.add({ type: "error", title: gt`Could not upload picture.` });
    return null;
  };

  const loadFolder = async (
    accountId: string,
    folderPath: string,
    opts?: {
      query?: string | undefined;
      before?: number | undefined;
      flag?: "starred" | "unread" | undefined;
      tagId?: string | undefined;
    },
  ) => {
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "list",
        accountId,
        folderPath,
        ...(opts?.query ? { query: opts.query } : {}),
        ...(opts?.before !== undefined ? { before: opts.before } : {}),
        ...(opts?.flag ? { flag: opts.flag } : {}),
        ...(opts?.tagId ? { tagId: opts.tagId } : {}),
      },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "listed") {
      const incoming = res.value.threads;
      setThreads((prev) => (opts?.before !== undefined ? [...prev, ...incoming] : incoming));
      setNextCursor(res.value.next);
    }
  };

  const loadAllInboxes = async (opts?: {
    query?: string | undefined;
    flag?: "starred" | "unread" | undefined;
    tagId?: string | undefined;
  }) => {
    if (accounts.length === 0) return;
    setBusy(true);
    const results = await Promise.all(
      accounts.map((account) =>
        runAction({
          environmentId,
          input: {
            _tag: "list",
            accountId: account.id,
            folderPath: "INBOX",
            ...(opts?.query ? { query: opts.query } : {}),
            ...(opts?.flag ? { flag: opts.flag } : {}),
            ...(opts?.tagId ? { tagId: opts.tagId } : {}),
          },
        }),
      ),
    );
    setBusy(false);
    const merged: OpenBotEmailThreadSummary[] = [];
    const seen = new Set<string>();
    for (const res of results) {
      if (res._tag !== "Success" || res.value._tag !== "listed") continue;
      for (const thread of res.value.threads) {
        const key = `${thread.accountId}:${thread.id}`;
        if (seen.has(key)) continue;
        seen.add(key);
        merged.push(thread);
      }
    }
    merged.sort((left, right) => {
      const rightTs = Date.parse(right.at);
      const leftTs = Date.parse(left.at);
      return (Number.isFinite(rightTs) ? rightTs : 0) - (Number.isFinite(leftTs) ? leftTs : 0);
    });
    setThreads(merged);
    setNextCursor(null);
  };

  const loadCurrentMailbox = (
    folderPath: string,
    opts?: {
      query?: string | undefined;
      before?: number | undefined;
      flag?: "starred" | "unread" | undefined;
      tagId?: string | undefined;
    },
  ) => {
    if (isAllInboxes) {
      return loadAllInboxes({
        query: opts?.query,
        flag: opts?.flag,
        tagId: opts?.tagId,
      });
    }
    if (!activeAccount) return Promise.resolve();
    return loadFolder(activeAccount.id, folderPath, opts);
  };

  const fetchInlineImages = async (accountId: string, loaded: readonly OpenBotEmailMessage[]) => {
    for (const entry of loaded) {
      const parts = entry.inline ?? [];
      if (parts.length === 0) continue;
      const key = messageKey(entry.ref);
      const resolved: Record<string, string> = {};
      for (const inlinePart of parts) {
        const res = await runAction({
          environmentId,
          input: {
            _tag: "attachment",
            accountId,
            ref: entry.ref,
            part: inlinePart.part,
          },
        });
        if (res._tag === "Success" && res.value._tag === "attachment") {
          const cidKey = emailContentIdKey(inlinePart.contentId);
          resolved[cidKey] = `data:${res.value.type};base64,${res.value.dataBase64}`;
        }
      }
      if (Object.keys(resolved).length > 0) {
        setInlineDataUrls((prev) => ({ ...prev, [key]: resolved }));
      }
    }
  };

  const openThread = async (thread: OpenBotEmailThreadSummary) => {
    setSelectedThread(thread);
    setSuggestions([]);
    setSuggestInstruction("");
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "thread",
        accountId: thread.accountId,
        refs: [...thread.refs],
        drafts: true,
      },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "thread") {
      setThreadMessages(res.value.messages);
      void fetchInlineImages(thread.accountId, res.value.messages);
      if (thread.unread) {
        setSelectedThread((prev) => (prev?.id === thread.id ? { ...prev, unread: false } : prev));
        setThreads((prev) =>
          prev.map((entry) => (entry.id === thread.id ? { ...entry, unread: false } : entry)),
        );
        await runAction({
          environmentId,
          input: {
            _tag: "apply",
            change: {
              kind: "flags",
              accountId: thread.accountId,
              refs: [...thread.refs],
              seen: true,
            },
          },
        });
      }
    }
  };

  const effectiveSaveBotId = saveTargetBotId || bots[0]?.id || "";

  const copyMessageLink = async (
    accountId: string,
    ref: OpenBotEmailMessageRef,
    kind: "web" | "app" = "app",
  ) => {
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "messageLink",
        accountId,
        ref,
        webOrigin: window.location.origin,
      },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "messageLink" && res.value.ok) {
      const targetUrl =
        kind === "web"
          ? (res.value.webUrl ?? res.value.openbotUrl ?? "")
          : (res.value.openbotUrl ?? res.value.webUrl ?? "");
      if (targetUrl) {
        void navigator.clipboard.writeText(targetUrl);
        toastManager.add({
          type: "success",
          title: kind === "web" ? gt`Web link copied` : gt`App link copied`,
          description: targetUrl,
        });
        return;
      }
    }
    toastManager.add({
      type: "error",
      title: gt`Could not generate email link`,
    });
  };

  const resolveAndOpenDeepLink = async (rawUrl: string) => {
    const trimmed = rawUrl.trim();
    if (!trimmed) return;
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "resolveDeepLink", url: trimmed },
    });
    setBusy(false);
    if (
      res._tag === "Success" &&
      res.value._tag === "deepLink" &&
      res.value.ok &&
      res.value.accountId &&
      res.value.ref
    ) {
      const accountId = res.value.accountId;
      const refs =
        res.value.threadRefs && res.value.threadRefs.length > 0
          ? res.value.threadRefs
          : [res.value.ref];
      setTab("mail");
      setSelectedAccountId(accountId);
      setSelectedFolder(res.value.ref.folderPath);
      setDeepLinkModalOpen(false);
      setDeepLinkUrl("");
      setBusy(true);
      const loaded = await runAction({
        environmentId,
        input: { _tag: "thread", accountId, refs: [...refs], drafts: true },
      });
      setBusy(false);
      if (loaded._tag === "Success" && loaded.value._tag === "thread") {
        const first = loaded.value.messages[0];
        const last = loaded.value.messages.at(-1);
        setSelectedThread({
          id: `deep:${res.value.ref.folderPath}:${res.value.ref.uid}`,
          accountId,
          folderPath: res.value.ref.folderPath,
          subject: first?.subject ?? "",
          from: first?.from ?? { name: "", address: "" },
          preview: last?.text.slice(0, 120) ?? "",
          at: last?.at ?? "",
          unread: false,
          starred: Boolean(first?.starred),
          attachments: loaded.value.messages.some((m) => m.attachments.length > 0),
          noReply: false,
          tagIds: [],
          count: loaded.value.messages.length,
          refs: [...refs],
        });
        setThreadMessages(loaded.value.messages);
        void fetchInlineImages(accountId, loaded.value.messages);
        toastManager.add({ type: "success", title: gt`Opened email deep link` });
        return;
      }
    }
    toastManager.add({
      type: "error",
      title: gt`Could not resolve email deep link`,
    });
  };

  const handleIncomingEmailDeepLink = useEffectEvent((url: string) => {
    void resolveAndOpenDeepLink(url);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribe to openbot://email deep links delivered through the external deep-link store.
  useEffect(() => {
    return subscribeOpenBotDeepLink("email", (entry) => {
      handleIncomingEmailDeepLink(entry.url);
    });
  }, []);

  const autoLoadInboxForAccount = useEffectEvent((targetKey: string) => {
    if (autoLoadedAccountRef.current === targetKey) return;
    autoLoadedAccountRef.current = targetKey;
    setFilterFlag(undefined);
    setFilterTagId(undefined);
    setSelectedFolder("INBOX");
    void loadCurrentMailbox("INBOX");
  });

  const activeMailboxKey = isAllInboxes ? ALL_INBOXES_ACCOUNT_ID : (activeAccount?.id ?? "");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Automatically load the Inbox when Email Center mounts or switches accounts.
  useEffect(() => {
    if (!activeMailboxKey || tab !== "mail") return;
    autoLoadInboxForAccount(activeMailboxKey);
  }, [activeMailboxKey, tab]);

  const saveAttachmentToWorkspace = async (
    accountId: string,
    ref: OpenBotEmailMessageRef,
    part: string,
  ) => {
    if (!effectiveSaveBotId) {
      toastManager.add({
        type: "error",
        title: gt`Create a bot first to save attachments to a workspace`,
      });
      return;
    }
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "saveAttachmentToWorkspace",
        agentId: effectiveSaveBotId,
        accountId,
        ref,
        part,
      },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "savedAttachments" && res.value.ok) {
      const savedList = res.value.saved;
      toastManager.add({
        type: "success",
        title:
          savedList.length > 0 ? gt`Saved attachment to workspace` : gt`Attachment already saved`,
        description: savedList.join(", ") || undefined,
      });
      return;
    }
    toastManager.add({
      type: "error",
      title: gt`Could not save attachment to workspace`,
    });
  };

  const replyToSelectedThread = (replyAll = false) => {
    if (!selectedThread) return;
    const nonDrafts = threadMessages.filter((entry) => !entry.draft);
    const last = nonDrafts[nonDrafts.length - 1] ?? threadMessages[threadMessages.length - 1];
    if (!last) return;
    openComposer({
      replyTo: last,
      ...(replyAll ? { replyAll: true } : {}),
      threadRefs: selectedThread.refs,
      messages: nonDrafts,
    });
  };

  const toggleSelectedThreadStar = async () => {
    if (!selectedThread) return;
    const target = selectedThread;
    const nextStarred = !target.starred;
    setSelectedThread((prev) =>
      prev?.id === target.id ? { ...prev, starred: nextStarred } : prev,
    );
    setThreads((prev) =>
      prev.map((entry) => (entry.id === target.id ? { ...entry, starred: nextStarred } : entry)),
    );
    await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "flags",
          accountId: target.accountId,
          refs: [...target.refs],
          flagged: nextStarred,
        },
      },
    });
  };

  const toggleSelectedThreadUnread = async () => {
    if (!selectedThread) return;
    const target = selectedThread;
    const nextUnread = !target.unread;
    setSelectedThread((prev) => (prev?.id === target.id ? { ...prev, unread: nextUnread } : prev));
    setThreads((prev) =>
      prev.map((entry) => (entry.id === target.id ? { ...entry, unread: nextUnread } : entry)),
    );
    await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "flags",
          accountId: target.accountId,
          refs: [...target.refs],
          seen: !nextUnread,
        },
      },
    });
  };

  const moveThreadToFolder = async (
    thread: OpenBotEmailThreadSummary,
    targetFolderPath: string,
  ) => {
    if (!canManage || thread.refs.length === 0) return;
    if (selectedFolder === targetFolderPath && !filterFlag && !filterTagId) return;
    setThreads((prev) =>
      prev.filter((entry) => !(entry.id === thread.id && entry.accountId === thread.accountId)),
    );
    if (selectedThread?.id === thread.id && selectedThread?.accountId === thread.accountId) {
      setSelectedThread(null);
      setThreadMessages([]);
      setSuggestions([]);
    }
    const res = await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "move",
          accountId: thread.accountId,
          refs: [...thread.refs],
          to: targetFolderPath,
        },
      },
    });
    if (res._tag === "Success" && res.value._tag === "applied" && res.value.ok) {
      const folderName =
        accountFolders.find((folder) => folder.path === targetFolderPath)?.name ?? targetFolderPath;
      toastManager.add({
        type: "success",
        title: gt`Moved thread to ${{ folder: folderName }}`,
      });
      return;
    }
    toastManager.add({ type: "error", title: gt`Could not move thread to folder.` });
    void loadCurrentMailbox(selectedFolder, {
      query: searchQuery.trim() || undefined,
      flag: filterFlag,
      tagId: filterTagId,
    });
  };

  const snapshotCurrentDraftSlot = (): EmailDraftSlotRecord | null => {
    if (!activeDraftSlotId) return null;
    return {
      id: activeDraftSlotId,
      accountId: composeAccountId,
      from: composeFrom,
      to: composeTo,
      cc: composeCc,
      bcc: composeBcc,
      subject: composeSubject,
      text: composeText,
      replyTo: composeReplyTo,
      replyRefs: composeReplyRefs,
      replyAllCandidates: composeReplyAllCandidates,
      draftRef: composeDraftRef,
      signature: composeSignature,
      template: composeTemplate,
      attachments: composeAttachments,
    };
  };

  const applyDraftSlot = (slot: EmailDraftSlotRecord) => {
    setActiveDraftSlotId(slot.id);
    setComposeAccountId(slot.accountId);
    setComposeFrom(slot.from);
    setComposeTo(slot.to);
    setComposeCc(slot.cc);
    setComposeBcc(slot.bcc);
    setComposeSubject(slot.subject);
    setComposeText(slot.text);
    setComposeReplyTo(slot.replyTo);
    setComposeReplyRefs(slot.replyRefs);
    setComposeReplyAllCandidates(slot.replyAllCandidates);
    setComposeDraftRef(slot.draftRef);
    setComposeSignature(slot.signature);
    setComposeTemplate(slot.template);
    setComposeAttachments(slot.attachments);
    setComposeUndoText(null);
  };

  const switchDraftSlot = (targetSlotId: string) => {
    if (targetSlotId === activeDraftSlotId) return;
    const currentSnapshot = snapshotCurrentDraftSlot();
    const updatedSlots = currentSnapshot
      ? draftSlots.map((slot) => (slot.id === currentSnapshot.id ? currentSnapshot : slot))
      : draftSlots;
    const nextSlot = updatedSlots.find((slot) => slot.id === targetSlotId);
    if (!nextSlot) return;
    setDraftSlots(updatedSlots);
    applyDraftSlot(nextSlot);
  };

  const createNewDraftSlot = () => {
    if (!activeAccount) return;
    const currentSnapshot = snapshotCurrentDraftSlot();
    const defSigId =
      snapshot?.templates.defaults.find((d) => d.accountId === activeAccount.id)?.signatureId ?? "";
    const fresh: EmailDraftSlotRecord = {
      id: nextClientId(),
      accountId: activeAccount.id,
      from: activeAccount.address,
      to: createRecipientValue(),
      cc: createRecipientValue(),
      bcc: createRecipientValue(),
      subject: "",
      text: "",
      replyTo: null,
      replyRefs: [],
      replyAllCandidates: [],
      draftRef: null,
      signature: defSigId,
      template: undefined,
      attachments: [],
    };
    setDraftSlots((prev) => [
      ...(currentSnapshot
        ? prev.map((slot) => (slot.id === currentSnapshot.id ? currentSnapshot : slot))
        : prev),
      fresh,
    ]);
    applyDraftSlot(fresh);
    setComposing(true);
  };

  const closeDraftSlot = (slotId: string) => {
    const currentSnapshot = snapshotCurrentDraftSlot();
    const synced = currentSnapshot
      ? draftSlots.map((slot) => (slot.id === currentSnapshot.id ? currentSnapshot : slot))
      : draftSlots;
    const remaining = synced.filter((slot) => slot.id !== slotId);
    setDraftSlots(remaining);
    if (remaining.length === 0) {
      setActiveDraftSlotId(null);
      setComposing(false);
      return;
    }
    if (activeDraftSlotId === slotId) {
      applyDraftSlot(remaining[0]!);
    }
  };

  const archiveSelectedThread = async () => {
    if (!selectedThread) return;
    const target = selectedThread;
    const currentIndex = threads.findIndex((entry) => entry.id === target.id);
    const remaining = threads.filter((entry) => entry.id !== target.id);
    setThreads(remaining);
    const nextThread =
      remaining.length === 0
        ? null
        : (remaining[Math.min(Math.max(currentIndex, 0), remaining.length - 1)] ?? null);
    if (nextThread) {
      void openThread(nextThread);
    } else {
      setSelectedThread(null);
      setThreadMessages([]);
      setSuggestions([]);
    }
    await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "archive",
          accountId: target.accountId,
          refs: [...target.refs],
        },
      },
    });
  };

  const trashSelectedThread = async () => {
    if (!selectedThread) return;
    const target = selectedThread;
    const currentIndex = threads.findIndex(
      (entry) => entry.id === target.id && entry.accountId === target.accountId,
    );
    const remaining = threads.filter(
      (entry) => !(entry.id === target.id && entry.accountId === target.accountId),
    );
    setThreads(remaining);
    const nextThread =
      remaining.length === 0
        ? null
        : (remaining[Math.min(Math.max(currentIndex, 0), remaining.length - 1)] ?? null);
    if (nextThread) {
      void openThread(nextThread);
    } else {
      setSelectedThread(null);
      setThreadMessages([]);
      setSuggestions([]);
    }
    const res = await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "trash",
          accountId: target.accountId,
          refs: [...target.refs],
        },
      },
    });
    if (res._tag === "Success" && res.value._tag === "applied" && res.value.ok) {
      toastManager.add({ type: "info", title: gt`Moved thread to Trash` });
      return;
    }
    toastManager.add({ type: "error", title: gt`Could not move thread to Trash.` });
    void loadCurrentMailbox(selectedFolder, {
      query: searchQuery.trim() || undefined,
      flag: filterFlag,
      tagId: filterTagId,
    });
  };

  const toggleThreadTag = async (thread: OpenBotEmailThreadSummary, tagId: string) => {
    if (!canManage || thread.refs.length === 0) return;
    const hasTag = thread.tagIds.includes(tagId);
    const nextTagIds = hasTag
      ? thread.tagIds.filter((id) => id !== tagId)
      : [...thread.tagIds, tagId];
    setThreads((prev) =>
      prev.map((entry) =>
        entry.id === thread.id && entry.accountId === thread.accountId
          ? { ...entry, tagIds: nextTagIds }
          : entry,
      ),
    );
    setSelectedThread((prev) =>
      prev && prev.id === thread.id && prev.accountId === thread.accountId
        ? { ...prev, tagIds: nextTagIds }
        : prev,
    );
    await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: {
          kind: "tags",
          accountId: thread.accountId,
          refs: [...thread.refs],
          add: hasTag ? [] : [tagId],
          remove: hasTag ? [tagId] : [],
        },
      },
    });
  };

  const moveOrRuleThreadToFolder = async (
    thread: OpenBotEmailThreadSummary,
    targetFolderPath: string,
    createSenderRule: boolean,
  ) => {
    if (createSenderRule && thread.from.address) {
      const ruleTarget = targetFolderPath === "INBOX" ? null : targetFolderPath;
      await runAction({
        environmentId,
        input: {
          _tag: "apply",
          change: {
            kind: "rule-set",
            accountId: thread.accountId,
            address: thread.from.address.toLowerCase(),
            folderPath: ruleTarget,
          },
        },
      });
    }
    await moveThreadToFolder(thread, targetFolderPath);
  };

  const reorderTag = async (tagId: string, direction: -1 | 1) => {
    const ids = orderedTags.map((tag) => tag.id);
    const idx = ids.indexOf(tagId);
    const swap = idx + direction;
    if (idx < 0 || swap < 0 || swap >= ids.length) return;
    const next = [...ids];
    const currentId = next[idx]!;
    next[idx] = next[swap]!;
    next[swap] = currentId;
    await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: { kind: "tag-order", tagIds: next },
      },
    });
  };

  const previewPdfAttachment = async (
    accountId: string,
    ref: OpenBotEmailMessageRef,
    part: string,
    name: string,
  ) => {
    const key = `${accountId}:${ref.folderPath}:${ref.uid}:${part}`;
    if (pdfPreview?.key === key) {
      setPdfPreview(null);
      return;
    }
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "attachment", accountId, ref, part },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "attachment") {
      setPdfPreview({
        key,
        name: res.value.name || name,
        dataUrl: `data:${res.value.type || "application/pdf"};base64,${res.value.dataBase64}`,
      });
    } else {
      toastManager.add({ type: "error", title: gt`Could not preview PDF attachment.` });
    }
  };

  const loadReplySuggestions = async (instruction = "") => {
    if (!selectedThread) return;
    const threadAccount =
      accounts.find((account) => account.id === selectedThread.accountId) ?? activeAccount;
    if (!threadAccount) return;
    setSuggesting(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "suggest",
        accountId: selectedThread.accountId,
        refs: [...selectedThread.refs],
        from: threadAccount.address,
        instruction: instruction.trim(),
        draft: "",
        rewrite: null,
      },
    });
    setSuggesting(false);
    if (res._tag === "Success" && res.value._tag === "suggested") {
      setSuggestions(res.value.replies);
    } else if (res._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not generate reply suggestions.` });
    }
  };

  const openConnectMailbox = (mode: "imap" | "gmail" | "outlook" = "imap") => {
    setAccountConnectMode(mode);
    setDetectedOAuthProvider(null);
    setAddingAccount(true);
  };

  const detectSettings = async () => {
    if (!accAddress.trim()) return;
    setBusy(true);
    setDetectHint(null);
    setDetectedOAuthProvider(null);
    const res = await runAction({
      environmentId,
      input: { _tag: "detect", address: accAddress.trim() },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "detected") {
      const detected = res.value;
      if (!accUsername.trim()) setAccUsername(accAddress.trim());
      if (detected.imap) {
        setImapHost(detected.imap.host);
        setImapPort(String(detected.imap.port));
        setImapSec(detected.imap.security);
      }
      if (detected.smtp) {
        setSmtpHost(detected.smtp.host);
        setSmtpPort(String(detected.smtp.port));
        setSmtpSec(detected.smtp.security);
      }
      if (detected.auth === "oauth-only") {
        const lowerAddress = accAddress.trim().toLowerCase();
        const providerHint = detected.providerId ?? "";
        if (providerHint === "gmail" || /@(gmail|googlemail)\./u.test(lowerAddress)) {
          setDetectedOAuthProvider("gmail");
        } else if (
          providerHint === "outlook" ||
          /@(outlook|hotmail|live|msn|office365)\./u.test(lowerAddress)
        ) {
          setDetectedOAuthProvider("outlook");
        } else {
          setDetectedOAuthProvider("any");
        }
        setDetectHint(gt`This provider requires OAuth and does not accept password sign-in.`);
      } else if (detected.auth === "app-password") {
        setDetectHint(
          detected.helpUrl
            ? gt`App password required: ${detected.helpUrl}`
            : gt`This provider requires an app-specific password.`,
        );
      } else if (detected.imap) {
        setDetectHint(gt`Server settings detected automatically.`);
      } else {
        setDetectHint(
          gt`Could not detect settings automatically. Enter IMAP and SMTP hosts below.`,
        );
      }
    }
  };

  const saveAccount = async () => {
    if (!accAddress.trim() || !accPassword || !imapHost.trim() || !smtpHost.trim()) return;
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "addAccount",
        address: accAddress.trim(),
        name: accName.trim(),
        username: accUsername.trim() || accAddress.trim(),
        password: accPassword,
        imap: { host: imapHost.trim(), port: Number(imapPort) || 993, security: imapSec },
        smtp: { host: smtpHost.trim(), port: Number(smtpPort) || 465, security: smtpSec },
      },
    });
    setBusy(false);
    if (res._tag === "Success" && res.value._tag === "account") {
      if (res.value.ok && res.value.account) {
        setAddingAccount(false);
        setSelectedAccountId(res.value.account.id);
        setAccAddress("");
        setAccName("");
        setAccUsername("");
        setAccPassword("");
        setImapHost("");
        setSmtpHost("");
        setDetectHint(null);
        toastManager.add({ type: "success", title: gt`Mailbox connected` });
      } else {
        toastManager.add({
          type: "error",
          title: gt`Connection failed (${res.value.error ?? "server"})`,
        });
      }
    }
  };

  const removeAccount = async (account: OpenBotEmailAccount) => {
    const confirmed = await Promise.resolve(
      requestConfirmDialog(
        gt`Disconnect "${account.address}"? Your emails stay on the mail server.`,
      ),
    );
    if (!confirmed) return;
    await runAction({
      environmentId,
      input: { _tag: "removeAccount", accountId: account.id },
    });
    setThreads([]);
    setSelectedThread(null);
    setThreadMessages([]);
  };

  const openComposer = (opts?: {
    readonly replyTo?: OpenBotEmailMessage;
    readonly replyAll?: boolean;
    readonly draft?: OpenBotEmailMessage;
    readonly prefillText?: string;
    readonly threadRefs?: readonly OpenBotEmailMessageRef[];
    readonly messages?: readonly OpenBotEmailMessage[];
  }) => {
    const targetAccount =
      ((opts?.replyTo || opts?.draft) && selectedThread
        ? accounts.find((a) => a.id === selectedThread.accountId)
        : undefined) ?? activeAccount;
    if (!targetAccount) return;
    setComposeAccountId(targetAccount.id);
    const draft = opts?.draft;
    const replyTo = opts?.replyTo;
    if (draft) {
      setComposeFrom(draft.from.address || targetAccount.address);
      setComposeTo(createRecipientValue(draft.to.map((p) => p.address)));
      const draftCc = draft.cc.map((p) => p.address);
      const draftBcc = (draft.bcc ?? []).map((p) => p.address);
      setComposeCc(createRecipientValue(draftCc));
      setComposeBcc(createRecipientValue(draftBcc));
      setComposeSubject(draft.subject);
      setComposeText(draft.text);
      setComposeReplyTo(null);
      setComposeReplyRefs([]);
      setComposeReplyAllCandidates([]);
      setComposeDraftRef(draft.ref);
    } else if (replyTo) {
      const fromAddr = targetAccount.address;
      setComposeFrom(fromAddr);
      const sourceMessages = opts?.messages && opts.messages.length > 0 ? opts.messages : [replyTo];
      const incoming = [...sourceMessages].reverse().find((entry) => !entry.outgoing);
      const primaryTo = incoming
        ? incoming.from.address
        : (replyTo.to[0]?.address ?? replyTo.from.address);
      const candidates = computeReplyAllCcAddresses(targetAccount, sourceMessages, [
        primaryTo,
        fromAddr,
      ]);
      setComposeTo(createRecipientValue(primaryTo ? [primaryTo] : []));
      setComposeReplyAllCandidates(candidates);
      setComposeCc(createRecipientValue(opts?.replyAll ? candidates : []));
      setComposeBcc(createRecipientValue());
      setComposeSubject(
        replyTo.subject.toLowerCase().startsWith("re:")
          ? replyTo.subject
          : `Re: ${replyTo.subject}`,
      );
      setComposeText(opts?.prefillText ?? "");
      setComposeReplyTo(replyTo.ref);
      setComposeReplyRefs(opts?.threadRefs ? [...opts.threadRefs] : [replyTo.ref]);
      setComposeDraftRef(null);
    } else {
      setComposeFrom(targetAccount.address);
      setComposeTo(createRecipientValue());
      setComposeCc(createRecipientValue());
      setComposeBcc(createRecipientValue());
      setComposeSubject("");
      setComposeText(opts?.prefillText ?? "");
      setComposeReplyTo(null);
      setComposeReplyRefs([]);
      setComposeReplyAllCandidates([]);
      setComposeDraftRef(null);
    }
    setComposeUndoText(null);
    setComposeTemplate(undefined);
    setComposeAttachments([]);
    const defSigId = snapshot?.templates.defaults.find(
      (d) => d.accountId === targetAccount.id,
    )?.signatureId;
    const nextSignature = draft ? "" : (defSigId ?? "");
    setComposeSignature(nextSignature);
    const currentSnapshot = snapshotCurrentDraftSlot();
    const newSlotId = nextClientId();
    const replySourceMessages =
      replyTo && opts?.messages && opts.messages.length > 0
        ? opts.messages
        : replyTo
          ? [replyTo]
          : [];
    const replyIncoming = [...replySourceMessages].reverse().find((entry) => !entry.outgoing);
    const replyPrimaryTo = replyTo
      ? replyIncoming
        ? replyIncoming.from.address
        : (replyTo.to[0]?.address ?? replyTo.from.address)
      : "";
    const replyCandidates = replyTo
      ? computeReplyAllCcAddresses(targetAccount, replySourceMessages, [
          replyPrimaryTo,
          targetAccount.address,
        ])
      : [];
    const nextSlot: EmailDraftSlotRecord = {
      id: newSlotId,
      accountId: targetAccount.id,
      from: draft?.from.address || targetAccount.address,
      to: draft
        ? createRecipientValue(draft.to.map((p) => p.address))
        : replyTo
          ? createRecipientValue(replyPrimaryTo ? [replyPrimaryTo] : [])
          : createRecipientValue(),
      cc: draft
        ? createRecipientValue(draft.cc.map((p) => p.address))
        : createRecipientValue(replyTo && opts?.replyAll ? replyCandidates : []),
      bcc: draft
        ? createRecipientValue((draft.bcc ?? []).map((p) => p.address))
        : createRecipientValue(),
      subject: draft
        ? draft.subject
        : replyTo
          ? replyTo.subject.toLowerCase().startsWith("re:")
            ? replyTo.subject
            : `Re: ${replyTo.subject}`
          : "",
      text: draft ? draft.text : (opts?.prefillText ?? ""),
      replyTo: draft ? null : (replyTo?.ref ?? null),
      replyRefs: draft
        ? []
        : replyTo
          ? opts?.threadRefs
            ? [...opts.threadRefs]
            : [replyTo.ref]
          : [],
      replyAllCandidates: draft || !replyTo ? [] : replyCandidates,
      draftRef: draft ? draft.ref : null,
      signature: nextSignature,
      template: undefined,
      attachments: [],
    };
    setDraftSlots((prev) => [
      ...(currentSnapshot
        ? prev.map((slot) => (slot.id === currentSnapshot.id ? currentSnapshot : slot))
        : prev),
      nextSlot,
    ]);
    setActiveDraftSlotId(newSlotId);
    setComposing(true);
  };

  const currentComposeToList = recipientsOf(composeTo);
  const currentComposeCcList = recipientsOf(composeCc);
  const currentComposeBccList = recipientsOf(composeBcc);
  const replyAllAdded =
    composeReplyAllCandidates.length > 0 &&
    composeReplyAllCandidates.every((address) => hasAddress(currentComposeCcList, address));

  const toggleComposeReplyAll = () => {
    if (composeReplyAllCandidates.length === 0) return;
    if (replyAllAdded) {
      const kept = currentComposeCcList.filter(
        (address) => !hasAddress(composeReplyAllCandidates, address),
      );
      setComposeCc(createRecipientValue(kept));
    } else {
      const added = [
        ...currentComposeCcList,
        ...composeReplyAllCandidates.filter(
          (address) => !hasAddress(currentComposeCcList, address),
        ),
      ];
      setComposeCc(createRecipientValue(added));
    }
  };

  const composeRecipientCount =
    currentComposeToList.length + currentComposeCcList.length + currentComposeBccList.length;
  const tooManyComposeRecipients = composeRecipientCount > MAX_SEND_RECIPIENTS;
  const hasInvalidComposeRecipients =
    hasInvalidRecipientChips(composeTo) ||
    hasInvalidRecipientChips(composeCc) ||
    hasInvalidRecipientChips(composeBcc);
  const allComposeRecipientsValid =
    recipientsValid(composeTo) && recipientsValid(composeCc) && recipientsValid(composeBcc);

  const attachComposeFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const incoming = [...files];
    const currentBytes = composeAttachments.reduce((sum, item) => sum + item.size, 0);
    const addedBytes = incoming.reduce((sum, file) => sum + file.size, 0);
    if (
      composeAttachments.length + incoming.length > MAX_SEND_FILES ||
      currentBytes + addedBytes > MAX_SEND_BYTES
    ) {
      toastManager.add({
        type: "error",
        title: gt`Attachments exceed the limit (max 10 files, 25 MB total).`,
      });
      return;
    }
    const next: ComposeAttachmentItem[] = [];
    for (const file of incoming) {
      const dataBase64 = await readFileAsBase64(file);
      if (!dataBase64) continue;
      next.push({
        id: nextClientId(),
        name: file.name,
        type: file.type || "application/octet-stream",
        size: file.size,
        dataBase64,
      });
    }
    if (next.length > 0) {
      setComposeAttachments((prev) => [...prev, ...next]);
    }
  };

  const polishComposeWithAi = async () => {
    if (!composeText.trim()) return;
    setAiPolishing(true);
    const res = await runAction({
      environmentId,
      input: { _tag: "enhance", text: composeText },
    });
    setAiPolishing(false);
    if (res._tag === "Success" && res.value._tag === "enhanced") {
      setComposeUndoText(composeText);
      setComposeText(res.value.text);
      toastManager.add({ type: "success", title: gt`Draft polished with AI` });
    } else if (res._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not polish draft with AI.` });
    }
  };

  const rewriteComposeWithAi = async (style: OpenBotEmailRewrite, customInstruction = "") => {
    const targetAccount = composeAccount;
    if (!targetAccount || !composeText.trim()) return;
    if (style === "custom" && !customInstruction.trim()) return;
    if (composeReplyRefs.length === 0 && style !== "custom") return;
    setAiPolishing(true);
    const res = await runAction({
      environmentId,
      input: {
        _tag: "suggest",
        accountId: targetAccount.id,
        refs: [...composeReplyRefs],
        from: composeFrom || targetAccount.address,
        instruction: style === "custom" ? customInstruction.trim() : "",
        draft: composeText,
        rewrite: style,
      },
    });
    setAiPolishing(false);
    if (res._tag === "Success" && res.value._tag === "suggested" && res.value.replies[0]) {
      setComposeUndoText(composeText);
      setComposeText(res.value.replies[0].text);
      if (style === "custom") setComposeCustomRewrite("");
    } else if (res._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not rewrite draft with AI.` });
    }
  };

  const sendOrDraft = async (asDraft: boolean) => {
    const targetAccount = composeAccount;
    if (!targetAccount) return;
    const to = recipientsOf(composeTo);
    const cc = recipientsOf(composeCc);
    const bcc = recipientsOf(composeBcc);
    setBusy(true);
    const res = await runAction({
      environmentId,
      input: asDraft
        ? {
            _tag: "saveDraft",
            accountId: targetAccount.id,
            from: composeFrom || targetAccount.address,
            to,
            cc,
            ...(bcc.length > 0 ? { bcc } : {}),
            subject: composeSubject,
            text: composeText,
            replyTo: composeReplyTo,
            replaces: composeDraftRef,
          }
        : {
            _tag: "send",
            accountId: targetAccount.id,
            from: composeFrom || targetAccount.address,
            to,
            cc,
            ...(bcc.length > 0 ? { bcc } : {}),
            subject: composeSubject,
            text: composeText,
            replyTo: composeReplyTo,
            ...(composeTemplate ? { template: composeTemplate } : {}),
            ...(composeSignature ? { signature: composeSignature } : {}),
            ...(composeAttachments.length > 0
              ? {
                  attachments: composeAttachments.map((att) => ({
                    name: att.name,
                    type: att.type,
                    dataBase64: att.dataBase64,
                  })),
                }
              : {}),
            ...(composeDraftRef ? { draft: composeDraftRef } : {}),
          },
    });
    setBusy(false);
    if (res._tag === "Success") {
      if ((res.value._tag === "sent" || res.value._tag === "draft") && res.value.ok) {
        let switchedToRemainingSlot = false;
        if (!asDraft && activeDraftSlotId) {
          const remaining = draftSlots.filter((slot) => slot.id !== activeDraftSlotId);
          setDraftSlots(remaining);
          if (remaining.length > 0) {
            applyDraftSlot(remaining[0]!);
            switchedToRemainingSlot = true;
          } else {
            setActiveDraftSlotId(null);
          }
        }
        if (asDraft && res.value._tag === "draft" && res.value.ref) {
          setComposeDraftRef(res.value.ref);
        }
        setComposing(false);
        if (!asDraft && !switchedToRemainingSlot) {
          setComposeDraftRef(null);
          setComposeAttachments([]);
          setComposeTemplate(undefined);
        }
        toastManager.add({
          type: "success",
          title: asDraft ? gt`Draft saved` : gt`Email sent`,
        });
      } else if ("error" in res.value && res.value.error) {
        toastManager.add({
          type: "error",
          title: gt`Email error (${res.value.error})`,
        });
      }
    }
  };

  const downloadAttachment = async (
    accountId: string,
    ref: OpenBotEmailMessageRef,
    part: string,
    fallbackName?: string,
  ) => {
    const res = await runAction({
      environmentId,
      input: { _tag: "attachment", accountId, ref, part },
    });
    if (res._tag === "Success" && res.value._tag === "attachment") {
      const binary = atob(res.value.dataBase64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      const blob = new Blob([bytes], { type: res.value.type });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = res.value.name || fallbackName || "attachment";
      anchor.click();
      URL.revokeObjectURL(url);
    }
  };

  const reorderFolder = async (folderPath: string, direction: -1 | 1) => {
    if (!activeAccount) return;
    const paths = accountFolders.map((f) => f.path);
    const index = paths.indexOf(folderPath);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= paths.length) return;
    const next = [...paths];
    const moved = next[index];
    const swapped = next[target];
    if (!moved || !swapped) return;
    next[index] = swapped;
    next[target] = moved;
    await runAction({
      environmentId,
      input: {
        _tag: "apply",
        change: { kind: "folder-order", accountId: activeAccount.id, paths: next },
      },
    });
  };

  const resetTemplateForm = () => {
    setEditingTemplateId(null);
    setTplName("");
    setTplSubject("");
    setTplText("");
    setTplDesign("letter");
    setTplColor("#7c5cbf");
    setTplLogo(null);
    setTplPicture(null);
  };

  const startEditTemplate = (tpl: OpenBotEmailTemplate) => {
    setEditingTemplateId(tpl.id);
    setTplName(tpl.name);
    setTplSubject(tpl.subject);
    setTplText(tpl.text);
    setTplDesign(tpl.design);
    setTplColor(tpl.color);
    setTplLogo(tpl.logo);
    setTplPicture(tpl.picture);
    if (tpl.logo) void ensurePicturePreview(tpl.logo.id);
    if (tpl.picture) void ensurePicturePreview(tpl.picture.id);
  };

  const resetSignatureForm = () => {
    setEditingSigId(null);
    setSigName("");
    setSigText("");
    setCardFullName("");
    setCardJobTitle("");
    setCardLinesText("");
    setCardColor("#7c5cbf");
    setCardLogo(null);
    setCardLinks([]);
  };

  const startEditSignature = (sigId: string, name: string, text: string) => {
    const existingCard = signatureCardsById.get(sigId);
    setEditingSigId(sigId);
    setSigName(name);
    if (existingCard) {
      setSigMode("card");
      setCardFullName(existingCard.fullName);
      setCardJobTitle(existingCard.jobTitle);
      setCardLinesText(existingCard.lines.join("\n"));
      setCardColor(existingCard.color);
      setCardLogo(existingCard.logo);
      setCardLinks(
        existingCard.links.map((link) => ({
          id: nextClientId(),
          label: link.label,
          url: link.url,
        })),
      );
      if (existingCard.logo) void ensurePicturePreview(existingCard.logo.id);
    } else {
      setSigMode("plain");
      setSigText(text);
    }
  };

  const saveCurrentSignature = async () => {
    if (!sigName.trim()) return;
    if (sigMode === "card") {
      if (!cardFullName.trim()) return;
      const card: OpenBotEmailSignatureCard = {
        color: cardColor.trim() || "#7c5cbf",
        logo: cardLogo,
        fullName: cardFullName.trim(),
        jobTitle: cardJobTitle.trim(),
        lines: cardLinesText
          .split("\n")
          .map((line) => line.trim())
          .filter(Boolean)
          .slice(0, 6),
        links: cardLinks
          .filter((link) => link.label.trim() && link.url.trim())
          .map((link) => ({
            label: link.label.trim(),
            url: normalizeSignatureLinkUrl(link.url),
          }))
          .slice(0, 4),
      };
      await runAction({
        environmentId,
        input: {
          _tag: "saveSignatureCard",
          id: editingSigId,
          name: sigName.trim(),
          card,
        },
      });
      resetSignatureForm();
      return;
    }
    await runAction({
      environmentId,
      input: {
        _tag: "saveSignature",
        id: editingSigId,
        name: sigName.trim(),
        text: sigText,
      },
    });
    resetSignatureForm();
  };

  const handleMailKeyDown = useStableCallback((event: KeyboardEvent) => {
    if (!snapshot?.enabled || tab !== "mail" || !activeAccount) return;
    if (composing || addingAccount || renamingAccount || aliasesAccount || editingFolder) return;
    if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;

    const panel = panelRef.current;
    if (!panel) return;
    const doc = panel.ownerDocument;
    const active = doc.activeElement;
    if (isEditableElement(event.target) || isEditableElement(active)) return;

    if (active instanceof HTMLElement) {
      const activePanel = active.closest("[data-bot-email-panel]");
      if (activePanel && activePanel !== panel) return;
      if (!activePanel) {
        const dialog = panel.closest('[role="dialog"]');
        if (!dialog || !dialog.contains(active)) return;
        if (dialog.querySelector("[data-bot-email-panel]") !== panel) return;
      }
    } else {
      return;
    }

    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (key === "j" || key === "ArrowDown") {
      if (threads.length === 0) return;
      event.preventDefault();
      const currentIndex = selectedThread
        ? threads.findIndex((entry) => entry.id === selectedThread.id)
        : -1;
      const next = threads[Math.min(threads.length - 1, currentIndex + 1)];
      if (next) void openThread(next);
      return;
    }
    if (key === "k" || key === "ArrowUp") {
      if (threads.length === 0) return;
      event.preventDefault();
      const currentIndex = selectedThread
        ? threads.findIndex((entry) => entry.id === selectedThread.id)
        : threads.length;
      const prev = threads[Math.max(0, currentIndex - 1)];
      if (prev) void openThread(prev);
      return;
    }
    if (key === "/") {
      event.preventDefault();
      searchInputRef.current?.focus();
      searchInputRef.current?.select();
      return;
    }
    if (key === "c") {
      if (!canManage) return;
      event.preventDefault();
      openComposer();
      return;
    }
    if (key === "r") {
      if (!canManage || !selectedThread) return;
      event.preventDefault();
      replyToSelectedThread(false);
      return;
    }
    if (key === "s") {
      if (!canManage || !selectedThread) return;
      event.preventDefault();
      void toggleSelectedThreadStar();
      return;
    }
    if (key === "u") {
      if (!canManage || !selectedThread) return;
      event.preventDefault();
      void toggleSelectedThreadUnread();
      return;
    }
    if (key === "e") {
      if (!canManage || !selectedThread) return;
      event.preventDefault();
      void archiveSelectedThread();
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes window keydown listener for email keyboard shortcuts
  useEffect(() => {
    ownerWindow.addEventListener("keydown", handleMailKeyDown);
    return () => {
      ownerWindow.removeEventListener("keydown", handleMailKeyDown);
    };
  }, [ownerWindow, handleMailKeyDown]);

  if (AsyncResult.isFailure(emailResult)) {
    return (
      <WorkspaceQueryFailure
        cause={emailResult.cause}
        fallback={gt`Could not load Email Center.`}
      />
    );
  }

  if (!snapshot) {
    return (
      <p className="text-sm text-muted-foreground">
        <T>Loading Email Center…</T>
      </p>
    );
  }

  const defaultAccountId = snapshot.overview.defaultAccountId ?? null;
  const activeFolderRole =
    accountFolders.find((folder) => folder.path === selectedFolder)?.role ?? null;
  const agentSendModes = snapshot.agentSendModes ?? {};
  const activeAccountDefaultSigId = activeAccount
    ? (snapshot.templates.defaults.find((d) => d.accountId === activeAccount.id)?.signatureId ??
      null)
    : null;
  const previewCardLines = cardLinesText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, 6);

  return (
    <div ref={panelRef} data-bot-email-panel="" tabIndex={-1} className="space-y-4 outline-none">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MailIcon className="size-4 text-muted-foreground" />
          <span className="text-sm font-medium">{label ?? gt`Email Center`}</span>
          <Badge variant={snapshot.enabled ? "secondary" : "outline"}>
            {snapshot.enabled ? <T>Enabled</T> : <T>Disabled</T>}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          <Switch
            checked={snapshot.enabled}
            disabled={!canManage}
            onCheckedChange={(checked) => {
              void runAction({
                environmentId,
                input: { _tag: "setSettings", enabled: checked },
              });
            }}
          />
          {snapshot.enabled && canManage ? (
            <Button size="xs" onClick={() => openConnectMailbox("imap")}>
              <PlusIcon className="size-3.5" />
              <T>Add mailbox</T>
            </Button>
          ) : null}
        </div>
      </div>

      {!snapshot.enabled ? (
        <p className="rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
          <T>
            Turn on Email Center to connect IMAP/SMTP mailboxes, sync folders, organize with tags
            and sender rules, and let bots read or draft email.
          </T>
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="xs"
                variant={tab === "mail" ? "secondary" : "ghost"}
                onClick={() => setTab("mail")}
              >
                <MailIcon className="size-3.5" />
                <T>Inbox</T>
              </Button>
              <Button
                size="xs"
                variant={tab === "rules" ? "secondary" : "ghost"}
                onClick={() => setTab("rules")}
              >
                <TagIcon className="size-3.5" />
                <T>Tags & Rules</T>
              </Button>
              <Button
                size="xs"
                variant={tab === "templates" ? "secondary" : "ghost"}
                onClick={() => setTab("templates")}
              >
                <FileTextIcon className="size-3.5" />
                <T>Templates & Signatures</T>
              </Button>
              <Button
                size="xs"
                variant={tab === "settings" ? "secondary" : "ghost"}
                onClick={() => setTab("settings")}
              >
                <SettingsIcon className="size-3.5" />
                <T>Settings</T>
              </Button>
            </div>
            {accounts.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {accounts.length > 1 ? (
                  <Button
                    size="xs"
                    variant={isAllInboxes ? "secondary" : "outline"}
                    onClick={() => {
                      setSelectedAccountId(ALL_INBOXES_ACCOUNT_ID);
                      setSelectedFolder("INBOX");
                      setFilterFlag(undefined);
                      setFilterTagId(undefined);
                      setThreads([]);
                      setSelectedThread(null);
                      setThreadMessages([]);
                      setSuggestions([]);
                      void loadAllInboxes();
                    }}
                  >
                    <MailIcon className="size-3.5" aria-hidden />
                    <T>All Inboxes</T>
                  </Button>
                ) : null}
                {accounts.map((acc) => (
                  <Button
                    key={acc.id}
                    size="xs"
                    variant={
                      !isAllInboxes && activeAccount?.id === acc.id ? "secondary" : "outline"
                    }
                    onClick={() => {
                      setSelectedAccountId(acc.id);
                      setThreads([]);
                      setSelectedThread(null);
                      setThreadMessages([]);
                      setSuggestions([]);
                    }}
                  >
                    <span>{acc.name ? `${acc.name} (${acc.address})` : acc.address}</span>
                    {defaultAccountId === acc.id ? (
                      <Badge variant="outline">
                        <T>Default</T>
                      </Badge>
                    ) : null}
                  </Button>
                ))}
                {activeAccount && canManage ? (
                  <>
                    <Button size="xs" onClick={() => openComposer()}>
                      <SendIcon className="size-3.5" />
                      <T>Compose</T>
                    </Button>
                    <Button size="xs" variant="outline" onClick={() => setDeepLinkModalOpen(true)}>
                      <Link2Icon className="size-3.5" />
                      <T>Open link</T>
                    </Button>
                    {!isAllInboxes && defaultAccountId !== activeAccount.id ? (
                      <Button
                        size="xs"
                        variant="outline"
                        onClick={() =>
                          void runAction({
                            environmentId,
                            input: {
                              _tag: "apply",
                              change: { kind: "default-account", accountId: activeAccount.id },
                            },
                          })
                        }
                      >
                        <CheckIcon className="size-3.5" />
                        <T>Set default</T>
                      </Button>
                    ) : null}
                    {!isAllInboxes ? (
                      <>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Rename mailbox`}
                          onClick={() => {
                            setRenamingAccount(activeAccount);
                            setRenameAccountValue(activeAccount.name);
                          }}
                        >
                          <PencilIcon className="size-3.5" />
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Manage aliases`}
                          onClick={() => {
                            setAliasesAccount(activeAccount);
                            setAliasesList([...activeAccount.aliases]);
                            setAliasDraft("");
                            setAliasesCatchAll(activeAccount.catchAll);
                          }}
                        >
                          <AtSignIcon className="size-3.5" />
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Disconnect mailbox`}
                          onClick={() => void removeAccount(activeAccount)}
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </>
                    ) : null}
                  </>
                ) : null}
              </div>
            ) : null}
          </div>

          {tab === "mail" ? (
            !activeAccount ? (
              <div className="space-y-3 rounded-lg border border-dashed border-border p-4 text-xs text-muted-foreground">
                <p>
                  <T>
                    No mailboxes connected yet. Connect via IMAP/SMTP, or sign in with Gmail or
                    Outlook OAuth to begin syncing.
                  </T>
                </p>
                {canManage ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button size="xs" onClick={() => openConnectMailbox("imap")}>
                      <PlusIcon className="size-3.5" aria-hidden />
                      <T>Connect IMAP / SMTP</T>
                    </Button>
                    <Button size="xs" variant="outline" onClick={() => openConnectMailbox("gmail")}>
                      <MailIcon className="size-3.5" aria-hidden />
                      <T>Connect Gmail (OAuth)</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => openConnectMailbox("outlook")}
                    >
                      <MailIcon className="size-3.5" aria-hidden />
                      <T>Connect Outlook (OAuth)</T>
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="space-y-2">
                <div className="grid gap-3 md:grid-cols-[200px_250px_1fr]">
                  {/* Folders & Tags */}
                  <div className="space-y-2 rounded-lg border border-border p-2">
                    <div className="space-y-0.5">
                      <div
                        className={`rounded-md ${
                          dropFolderPath === "INBOX" ? "bg-primary/15 ring-2 ring-primary" : ""
                        }`}
                        onDragOver={(event) => {
                          if (!draggingThread || isAllInboxes) return;
                          event.preventDefault();
                          setDropFolderPath("INBOX");
                        }}
                        onDragLeave={() => {
                          if (dropFolderPath === "INBOX") setDropFolderPath(null);
                        }}
                        onDrop={(event) => {
                          if (!draggingThread || isAllInboxes) return;
                          event.preventDefault();
                          const moved = draggingThread;
                          setDraggingThread(null);
                          setDropFolderPath(null);
                          void moveThreadToFolder(moved, "INBOX");
                        }}
                      >
                        <Button
                          size="xs"
                          variant={
                            !filterFlag && !filterTagId && selectedFolder === "INBOX"
                              ? "secondary"
                              : "ghost"
                          }
                          className="w-full justify-start"
                          onClick={() => {
                            setFilterFlag(undefined);
                            setFilterTagId(undefined);
                            setSelectedFolder("INBOX");
                            void loadCurrentMailbox("INBOX");
                          }}
                        >
                          {isAllInboxes ? <T>All Inboxes</T> : <T>Inbox</T>}
                        </Button>
                      </div>
                      <Button
                        size="xs"
                        variant={filterFlag === "unread" ? "secondary" : "ghost"}
                        className="w-full justify-start"
                        onClick={() => {
                          setFilterFlag("unread");
                          setFilterTagId(undefined);
                          void loadCurrentMailbox("INBOX", { flag: "unread" });
                        }}
                      >
                        <T>Unread</T>
                      </Button>
                      <Button
                        size="xs"
                        variant={filterFlag === "starred" ? "secondary" : "ghost"}
                        className="w-full justify-start"
                        onClick={() => {
                          setFilterFlag("starred");
                          setFilterTagId(undefined);
                          void loadCurrentMailbox("INBOX", { flag: "starred" });
                        }}
                      >
                        <StarIcon className="size-3" aria-hidden />
                        <T>Starred</T>
                      </Button>
                      {!isAllInboxes && activeAccount ? (
                        <>
                          {draftsFolder ? (
                            <Button
                              size="xs"
                              variant={
                                !filterFlag && !filterTagId && selectedFolder === draftsFolder.path
                                  ? "secondary"
                                  : "ghost"
                              }
                              className="w-full justify-between"
                              onClick={() => {
                                setFilterFlag(undefined);
                                setFilterTagId(undefined);
                                setSelectedFolder(draftsFolder.path);
                                void loadFolder(activeAccount.id, draftsFolder.path);
                              }}
                            >
                              <span className="inline-flex items-center gap-1.5 truncate">
                                <FilePenIcon className="size-3" aria-hidden />
                                <T>Drafts</T>
                              </span>
                              {draftsFolder.total > 0 ? (
                                <span className="text-3xs text-muted-foreground">
                                  {draftsFolder.total}
                                </span>
                              ) : null}
                            </Button>
                          ) : null}
                          {sentFolder ? (
                            <Button
                              size="xs"
                              variant={
                                !filterFlag && !filterTagId && selectedFolder === sentFolder.path
                                  ? "secondary"
                                  : "ghost"
                              }
                              className="w-full justify-start"
                              onClick={() => {
                                setFilterFlag(undefined);
                                setFilterTagId(undefined);
                                setSelectedFolder(sentFolder.path);
                                void loadFolder(activeAccount.id, sentFolder.path);
                              }}
                            >
                              <SendIcon className="size-3" aria-hidden />
                              <T>Sent</T>
                            </Button>
                          ) : null}
                          {archiveFolder ? (
                            <Button
                              size="xs"
                              variant={
                                !filterFlag && !filterTagId && selectedFolder === archiveFolder.path
                                  ? "secondary"
                                  : "ghost"
                              }
                              className="w-full justify-start"
                              onClick={() => {
                                setFilterFlag(undefined);
                                setFilterTagId(undefined);
                                setSelectedFolder(archiveFolder.path);
                                void loadFolder(activeAccount.id, archiveFolder.path);
                              }}
                            >
                              <ArchiveIcon className="size-3" aria-hidden />
                              <T>Archive</T>
                            </Button>
                          ) : null}
                        </>
                      ) : null}
                      {nestedCustomFolders.map(({ folder, depth }) => (
                        <div
                          key={folder.path}
                          style={
                            depth > 0 ? { paddingLeft: `${Math.min(depth, 4) * 10}px` } : undefined
                          }
                          className={`group flex items-center gap-0.5 rounded-md ${
                            dropFolderPath === folder.path
                              ? "bg-primary/15 ring-2 ring-primary"
                              : ""
                          }`}
                          onDragOver={(event) => {
                            if (!draggingThread || isAllInboxes) return;
                            event.preventDefault();
                            setDropFolderPath(folder.path);
                          }}
                          onDragLeave={() => {
                            if (dropFolderPath === folder.path) setDropFolderPath(null);
                          }}
                          onDrop={(event) => {
                            if (!draggingThread || isAllInboxes) return;
                            event.preventDefault();
                            const moved = draggingThread;
                            setDraggingThread(null);
                            setDropFolderPath(null);
                            void moveThreadToFolder(moved, folder.path);
                          }}
                        >
                          <Button
                            size="xs"
                            variant={
                              !filterFlag && !filterTagId && selectedFolder === folder.path
                                ? "secondary"
                                : "ghost"
                            }
                            className="min-w-0 flex-1 justify-between"
                            onClick={() => {
                              setFilterFlag(undefined);
                              setFilterTagId(undefined);
                              setSelectedFolder(folder.path);
                              void loadFolder(activeAccount.id, folder.path);
                            }}
                          >
                            <span className="truncate">
                              {folder.icon ? `${folder.icon} ${folder.name}` : folder.name}
                            </span>
                            {folder.unread > 0 ? (
                              <span className="text-3xs text-muted-foreground">
                                {folder.unread}
                              </span>
                            ) : null}
                          </Button>
                          {canManage ? (
                            <div className="flex shrink-0 items-center">
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Move folder up`}
                                onClick={() => void reorderFolder(folder.path, -1)}
                              >
                                <ArrowUpIcon className="size-3" />
                              </Button>
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Move folder down`}
                                onClick={() => void reorderFolder(folder.path, 1)}
                              >
                                <ArrowDownIcon className="size-3" />
                              </Button>
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Edit folder`}
                                onClick={() => {
                                  setEditingFolder(folder);
                                  setFolderRenameValue(folder.name);
                                  setFolderIconValue(folder.icon ?? "");
                                }}
                              >
                                <SmileIcon className="size-3" />
                              </Button>
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                    {orderedTags.length > 0 ? (
                      <div className="space-y-0.5 border-t border-border pt-2">
                        {orderedTags.map((tag) => (
                          <Button
                            key={tag.id}
                            size="xs"
                            variant={filterTagId === tag.id ? "secondary" : "ghost"}
                            className="w-full justify-start"
                            onClick={() => {
                              setFilterFlag(undefined);
                              setFilterTagId(tag.id);
                              void loadCurrentMailbox("INBOX", { tagId: tag.id });
                            }}
                          >
                            <span
                              className="inline-block size-2 shrink-0 rounded-full"
                              style={{ backgroundColor: `hsl(${tag.hue} 70% 50%)` }}
                              aria-hidden
                            />
                            <span className="truncate">{tag.name}</span>
                          </Button>
                        ))}
                      </div>
                    ) : null}
                    {canManage && !isAllInboxes ? (
                      <div className="flex gap-1 border-t border-border pt-2">
                        <Input
                          value={newFolderName}
                          onChange={(e) => setNewFolderName(e.target.value)}
                          placeholder={gt`New folder`}
                          className="h-7"
                        />
                        <Button
                          size="icon-xs"
                          variant="outline"
                          aria-label={gt`Create folder`}
                          disabled={!newFolderName.trim()}
                          onClick={async () => {
                            await runAction({
                              environmentId,
                              input: {
                                _tag: "apply",
                                change: {
                                  kind: "folder-create",
                                  accountId: activeAccount.id,
                                  parentPath: null,
                                  name: newFolderName.trim(),
                                },
                              },
                            });
                            setNewFolderName("");
                          }}
                        >
                          <FolderPlusIcon className="size-3.5" />
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {/* Thread list */}
                  <div className="space-y-2 rounded-lg border border-border p-2">
                    <div className="flex gap-1">
                      <Input
                        ref={searchInputRef}
                        value={searchQuery}
                        onChange={(e) => setSearchQuery(e.target.value)}
                        placeholder={gt`Search mail…`}
                        className="h-7"
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            void loadCurrentMailbox(selectedFolder, {
                              query: searchQuery.trim() || undefined,
                              flag: filterFlag,
                              tagId: filterTagId,
                            });
                          }
                        }}
                      />
                      <Button
                        size="icon-xs"
                        variant="outline"
                        aria-label={gt`Refresh mail`}
                        disabled={busy}
                        onClick={() =>
                          void loadCurrentMailbox(selectedFolder, {
                            query: searchQuery.trim() || undefined,
                            flag: filterFlag,
                            tagId: filterTagId,
                          })
                        }
                      >
                        {searchQuery.trim() ? (
                          <SearchIcon className="size-3.5" />
                        ) : (
                          <RefreshCwIcon className="size-3.5" />
                        )}
                      </Button>
                    </div>
                    <div className="max-h-96 space-y-1 overflow-y-auto">
                      {threads.length === 0 ? (
                        <p className="p-2 text-xs text-muted-foreground">
                          <T>Select a folder or click refresh to load messages.</T>
                        </p>
                      ) : (
                        threads.map((thread) => {
                          const threadAccount = isAllInboxes
                            ? accountsById.get(thread.accountId)
                            : undefined;
                          return (
                            <button
                              key={`${thread.accountId}:${thread.id}`}
                              type="button"
                              draggable={canManage && !isAllInboxes}
                              onDragStart={(event) => {
                                event.dataTransfer.setData("text/plain", thread.id);
                                event.dataTransfer.effectAllowed = "move";
                                setDraggingThread(thread);
                              }}
                              onDragEnd={() => {
                                setDraggingThread(null);
                                setDropFolderPath(null);
                              }}
                              onClick={() => void openThread(thread)}
                              className={`w-full rounded-md border p-2 text-left text-xs transition ${
                                selectedThread?.id === thread.id &&
                                selectedThread?.accountId === thread.accountId
                                  ? "border-primary bg-accent/60"
                                  : "border-transparent hover:bg-accent/30"
                              }`}
                            >
                              <div className="flex items-center justify-between gap-1">
                                <span
                                  className={`truncate ${thread.unread ? "font-semibold" : ""}`}
                                >
                                  {thread.from.name || thread.from.address}
                                </span>
                                <div className="flex shrink-0 items-center gap-1">
                                  {threadAccount ? (
                                    <span className="max-w-24 truncate text-3xs text-muted-foreground">
                                      {threadAccount.name || threadAccount.address}
                                    </span>
                                  ) : null}
                                  {thread.attachments ? <PaperclipIcon className="size-3" /> : null}
                                  {thread.starred ? <StarIcon className="size-3" /> : null}
                                </div>
                              </div>
                              <div className={`truncate ${thread.unread ? "font-medium" : ""}`}>
                                {thread.subject || gt`(No subject)`}
                              </div>
                              <div className="truncate text-2xs text-muted-foreground">
                                {thread.preview}
                              </div>
                            </button>
                          );
                        })
                      )}
                      {nextCursor !== null ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          className="w-full"
                          disabled={busy}
                          onClick={() =>
                            void loadFolder(activeAccount.id, selectedFolder, {
                              before: nextCursor,
                              query: searchQuery.trim() || undefined,
                              flag: filterFlag,
                              tagId: filterTagId,
                            })
                          }
                        >
                          <T>Load more</T>
                        </Button>
                      ) : null}
                    </div>
                  </div>

                  {/* Thread reader */}
                  <div className="space-y-3 rounded-lg border border-border p-3">
                    {!selectedThread ? (
                      <p className="text-xs text-muted-foreground">
                        <T>Select a thread to read messages.</T>
                      </p>
                    ) : (
                      <>
                        <div className="flex flex-wrap items-start justify-between gap-2 border-b border-border pb-2">
                          <div className="min-w-0 space-y-1">
                            <h4 className="text-sm font-semibold">
                              {selectedThread.subject || gt`(No subject)`}
                            </h4>
                            {selectedThread.tagIds.length > 0 ? (
                              <div className="flex flex-wrap items-center gap-1">
                                {selectedThread.tagIds.map((tagId) => {
                                  const tag = tagsById.get(tagId);
                                  if (!tag) return null;
                                  return (
                                    <Button
                                      key={tag.id}
                                      size="xs"
                                      variant="outline"
                                      onClick={() => {
                                        setFilterFlag(undefined);
                                        setFilterTagId(tag.id);
                                        void loadCurrentMailbox("INBOX", { tagId: tag.id });
                                      }}
                                    >
                                      <span
                                        className="inline-block size-2 rounded-full"
                                        style={{ backgroundColor: `hsl(${tag.hue} 70% 50%)` }}
                                        aria-hidden
                                      />
                                      <span>{tag.name}</span>
                                    </Button>
                                  );
                                })}
                              </div>
                            ) : null}
                          </div>
                          {canManage ? (
                            <div className="flex flex-wrap items-center gap-1">
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => replyToSelectedThread(false)}
                              >
                                <ReplyIcon className="size-3.5" />
                                <T>Reply</T>
                              </Button>
                              <Button
                                size="xs"
                                variant="outline"
                                onClick={() => replyToSelectedThread(true)}
                              >
                                <ReplyAllIcon className="size-3.5" />
                                <T>Reply all</T>
                              </Button>
                              {/* TagMenu */}
                              <Menu>
                                <MenuTrigger
                                  render={
                                    <Button
                                      size="icon-xs"
                                      variant="ghost"
                                      aria-label={gt`Tags`}
                                      title={gt`Tags`}
                                    />
                                  }
                                >
                                  <TagIcon className="size-3.5" />
                                </MenuTrigger>
                                <MenuPopup align="end">
                                  {orderedTags.map((tag) => (
                                    <MenuCheckboxItem
                                      key={tag.id}
                                      checked={selectedThread.tagIds.includes(tag.id)}
                                      onCheckedChange={() =>
                                        void toggleThreadTag(selectedThread, tag.id)
                                      }
                                    >
                                      <span
                                        className="inline-block size-2 shrink-0 rounded-full"
                                        style={{ backgroundColor: `hsl(${tag.hue} 70% 50%)` }}
                                        aria-hidden
                                      />
                                      <span>{tag.name}</span>
                                    </MenuCheckboxItem>
                                  ))}
                                  {orderedTags.length > 0 ? <MenuSeparator /> : null}
                                  <MenuItem onClick={() => setTab("rules")}>
                                    <PlusIcon className="size-3.5" />
                                    <T>Manage tags…</T>
                                  </MenuItem>
                                </MenuPopup>
                              </Menu>
                              {/* MoveMenu */}
                              {(() => {
                                const threadFolders = buildNestedFolderTree(
                                  sortFoldersForAccount(
                                    snapshot.overview.folders,
                                    selectedThread.accountId,
                                    snapshot.overview.order?.folders,
                                  ).filter((folder) => folder.role === null),
                                );
                                const senderAddr = selectedThread.from.address.toLowerCase();
                                const hasSenderRule = snapshot.overview.rules.some(
                                  (rule) =>
                                    rule.accountId === selectedThread.accountId &&
                                    rule.address.toLowerCase() === senderAddr,
                                );
                                const senderLabel =
                                  selectedThread.from.name || selectedThread.from.address;
                                return (
                                  <Menu
                                    onOpenChange={(open) => {
                                      if (open) setMoveAllFromSender(hasSenderRule);
                                    }}
                                  >
                                    <MenuTrigger
                                      render={
                                        <Button
                                          size="icon-xs"
                                          variant="ghost"
                                          aria-label={gt`Move to folder`}
                                          title={gt`Move to folder`}
                                        />
                                      }
                                    >
                                      <FolderInputIcon className="size-3.5" />
                                    </MenuTrigger>
                                    <MenuPopup align="end">
                                      {selectedThread.from.address ? (
                                        <>
                                          <MenuCheckboxItem
                                            checked={moveAllFromSender}
                                            onCheckedChange={(checked) =>
                                              setMoveAllFromSender(checked === true)
                                            }
                                          >
                                            <T>
                                              All from <Var>{senderLabel}</Var>
                                            </T>
                                          </MenuCheckboxItem>
                                          <MenuSeparator />
                                        </>
                                      ) : null}
                                      <MenuItem
                                        disabled={
                                          !moveAllFromSender &&
                                          selectedThread.folderPath === "INBOX"
                                        }
                                        onClick={() =>
                                          void moveOrRuleThreadToFolder(
                                            selectedThread,
                                            "INBOX",
                                            moveAllFromSender,
                                          )
                                        }
                                      >
                                        <InboxIcon className="size-3.5" />
                                        <T>Inbox</T>
                                      </MenuItem>
                                      {threadFolders.length > 0 ? <MenuSeparator /> : null}
                                      {threadFolders.map(({ folder, depth }) => (
                                        <MenuItem
                                          key={folder.path}
                                          disabled={
                                            !moveAllFromSender &&
                                            selectedThread.folderPath === folder.path
                                          }
                                          onClick={() =>
                                            void moveOrRuleThreadToFolder(
                                              selectedThread,
                                              folder.path,
                                              moveAllFromSender,
                                            )
                                          }
                                        >
                                          <span
                                            style={
                                              depth > 0
                                                ? { paddingLeft: `${Math.min(depth, 4) * 12}px` }
                                                : undefined
                                            }
                                          >
                                            {folder.icon
                                              ? `${folder.icon} ${folder.name}`
                                              : folder.name}
                                          </span>
                                        </MenuItem>
                                      ))}
                                    </MenuPopup>
                                  </Menu>
                                );
                              })()}
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={selectedThread.unread ? gt`Mark read` : gt`Mark unread`}
                                onClick={() => void toggleSelectedThreadUnread()}
                              >
                                <MailOpenIcon className="size-3.5" />
                              </Button>
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Toggle star`}
                                onClick={() => void toggleSelectedThreadStar()}
                              >
                                <StarIcon className="size-3.5" />
                              </Button>
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Archive`}
                                onClick={() => void archiveSelectedThread()}
                              >
                                <ArchiveIcon className="size-3.5" />
                              </Button>
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Move to trash`}
                                onClick={() => void trashSelectedThread()}
                              >
                                <Trash2Icon className="size-3.5" />
                              </Button>
                            </div>
                          ) : null}
                        </div>

                        {/* Smart Reply Suggestions */}
                        {canManage && threadMessages.length > 0 ? (
                          <div className="space-y-1.5 rounded-md border border-border/60 bg-muted/20 p-2">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={suggesting}
                                onClick={() => void loadReplySuggestions(suggestInstruction)}
                              >
                                <BotIcon className="size-3.5" />
                                {suggesting ? <T>Generating…</T> : <T>Smart replies</T>}
                              </Button>
                              <div className="min-w-0 flex-1">
                                <Input
                                  value={suggestInstruction}
                                  onChange={(e) => setSuggestInstruction(e.target.value)}
                                  placeholder={gt`Optional instruction (e.g. politely decline)…`}
                                  className="h-7"
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter") {
                                      void loadReplySuggestions(suggestInstruction);
                                    }
                                  }}
                                />
                              </div>
                            </div>
                            {suggestions.length > 0 ? (
                              <div className="flex flex-wrap gap-1.5">
                                {suggestions.map((reply) => (
                                  <Button
                                    key={`${reply.label}:${reply.text}`}
                                    size="xs"
                                    variant="secondary"
                                    onClick={() => {
                                      const nonDrafts = threadMessages.filter(
                                        (entry) => !entry.draft,
                                      );
                                      const last =
                                        nonDrafts[nonDrafts.length - 1] ??
                                        threadMessages[threadMessages.length - 1];
                                      if (last) {
                                        openComposer({
                                          replyTo: last,
                                          prefillText: reply.text,
                                          threadRefs: selectedThread.refs,
                                          messages: nonDrafts,
                                        });
                                      }
                                    }}
                                  >
                                    {reply.label || gt`Suggested reply`}
                                  </Button>
                                ))}
                              </div>
                            ) : null}
                          </div>
                        ) : null}

                        <div className="max-h-96 space-y-3 overflow-y-auto">
                          {threadMessages.map((entry) => {
                            const key = messageKey(entry.ref);
                            const showPlain = plainModeKeys.includes(key) || !entry.html;
                            const cidMap = new Map(Object.entries(inlineDataUrls[key] ?? {}));
                            return (
                              <div
                                key={key}
                                className="space-y-2 rounded-md border border-border/60 p-2.5 text-xs"
                              >
                                <div className="flex flex-wrap items-center justify-between gap-1 text-muted-foreground">
                                  <div className="min-w-0">
                                    <div className="font-medium text-foreground">
                                      {entry.from.name
                                        ? `${entry.from.name} <${entry.from.address}>`
                                        : entry.from.address}
                                    </div>
                                    {entry.to.length > 0 ? (
                                      <div className="truncate text-2xs">
                                        <T>
                                          To: <Var>{entry.to.map((p) => p.address).join(", ")}</Var>
                                        </T>
                                      </div>
                                    ) : null}
                                    {entry.cc.length > 0 ? (
                                      <div className="truncate text-2xs">
                                        <T>
                                          Cc: <Var>{entry.cc.map((p) => p.address).join(", ")}</Var>
                                        </T>
                                      </div>
                                    ) : null}
                                    {(entry.bcc?.length ?? 0) > 0 ? (
                                      <div className="truncate text-2xs">
                                        <T>
                                          Bcc:{" "}
                                          <Var>
                                            {(entry.bcc ?? []).map((p) => p.address).join(", ")}
                                          </Var>
                                        </T>
                                      </div>
                                    ) : null}
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    {entry.draft || activeFolderRole === "drafts" ? (
                                      <Badge variant="outline">
                                        <T>Draft</T>
                                      </Badge>
                                    ) : null}
                                    <span>{entry.at}</span>
                                    {canManage && (entry.draft || activeFolderRole === "drafts") ? (
                                      <>
                                        <Button
                                          size="xs"
                                          variant="outline"
                                          onClick={() => openComposer({ draft: entry })}
                                        >
                                          <PencilIcon className="size-3" />
                                          <T>Edit draft</T>
                                        </Button>
                                        <Button
                                          size="icon-xs"
                                          variant="ghost"
                                          aria-label={gt`Delete draft`}
                                          onClick={async () => {
                                            await runAction({
                                              environmentId,
                                              input: {
                                                _tag: "deleteDraft",
                                                accountId: selectedThread.accountId,
                                                ref: entry.ref,
                                              },
                                            });
                                            setThreadMessages((prev) =>
                                              prev.filter((item) => messageKey(item.ref) !== key),
                                            );
                                          }}
                                        >
                                          <Trash2Icon className="size-3" />
                                        </Button>
                                      </>
                                    ) : null}
                                    {entry.html ? (
                                      <Button
                                        size="xs"
                                        variant="ghost"
                                        onClick={() =>
                                          setPlainModeKeys((prev) =>
                                            prev.includes(key)
                                              ? prev.filter((item) => item !== key)
                                              : [...prev, key],
                                          )
                                        }
                                      >
                                        <CodeIcon className="size-3" />
                                        {showPlain ? <T>HTML</T> : <T>Plain text</T>}
                                      </Button>
                                    ) : null}
                                    <Button
                                      size="icon-xs"
                                      variant="ghost"
                                      aria-label={gt`Copy web link`}
                                      title={gt`Copy web link`}
                                      disabled={busy}
                                      onClick={() =>
                                        void copyMessageLink(
                                          selectedThread.accountId,
                                          entry.ref,
                                          "web",
                                        )
                                      }
                                    >
                                      <Link2Icon className="size-3" />
                                    </Button>
                                    <Button
                                      size="icon-xs"
                                      variant="ghost"
                                      aria-label={gt`Copy openbot:// app link`}
                                      title={gt`Copy openbot:// app link`}
                                      disabled={busy}
                                      onClick={() =>
                                        void copyMessageLink(
                                          selectedThread.accountId,
                                          entry.ref,
                                          "app",
                                        )
                                      }
                                    >
                                      <AppWindowIcon className="size-3" />
                                    </Button>
                                  </div>
                                </div>

                                {showPlain || !entry.html ? (
                                  <pre className="whitespace-pre-wrap font-sans text-xs leading-relaxed">
                                    {entry.text}
                                  </pre>
                                ) : (
                                  <EmailHtmlBodyView html={entry.html} cidDataUrls={cidMap} />
                                )}

                                {entry.attachments.length > 0 || (entry.inline?.length ?? 0) > 0 ? (
                                  <div className="space-y-1.5 pt-1">
                                    {canManage &&
                                    bots.length > 1 &&
                                    entry.attachments.length > 0 ? (
                                      <div className="flex items-center gap-1.5 text-2xs text-muted-foreground">
                                        <span>
                                          <T>Save attachments to bot:</T>
                                        </span>
                                        <div className="w-36">
                                          <Select
                                            value={effectiveSaveBotId}
                                            onValueChange={(value) => {
                                              if (typeof value === "string") {
                                                setSaveTargetBotId(value);
                                              }
                                            }}
                                          >
                                            <SelectTrigger
                                              size="xs"
                                              aria-label={gt`Target bot workspace for attachments`}
                                            >
                                              <SelectValue>
                                                {(value: string) =>
                                                  bots.find((b) => b.id === value)?.name ?? value
                                                }
                                              </SelectValue>
                                            </SelectTrigger>
                                            <SelectPopup>
                                              {bots.map((bot) => (
                                                <SelectItem key={bot.id} value={bot.id}>
                                                  {bot.name}
                                                </SelectItem>
                                              ))}
                                            </SelectPopup>
                                          </Select>
                                        </div>
                                      </div>
                                    ) : null}
                                    <div className="flex flex-wrap gap-1">
                                      {entry.attachments.map((att) => (
                                        <div
                                          key={`${att.part ?? att.name}-${att.size}`}
                                          className="flex items-center gap-0.5"
                                        >
                                          <Button
                                            size="xs"
                                            variant="outline"
                                            disabled={!att.part}
                                            onClick={() => {
                                              if (att.part) {
                                                void downloadAttachment(
                                                  selectedThread.accountId,
                                                  entry.ref,
                                                  att.part,
                                                  att.name,
                                                );
                                              }
                                            }}
                                          >
                                            <PaperclipIcon className="size-3" />
                                            <span>
                                              {att.name} ({formatBytes(att.size)})
                                            </span>
                                          </Button>
                                          {att.part && isPdfAttachment(att.name, att.type) ? (
                                            <Button
                                              size="xs"
                                              variant="ghost"
                                              disabled={busy}
                                              aria-label={gt`Preview PDF ${{ name: att.name }}`}
                                              onClick={() => {
                                                if (att.part) {
                                                  void previewPdfAttachment(
                                                    selectedThread.accountId,
                                                    entry.ref,
                                                    att.part,
                                                    att.name,
                                                  );
                                                }
                                              }}
                                            >
                                              <EyeIcon className="size-3" />
                                              <T>Preview PDF</T>
                                            </Button>
                                          ) : null}
                                          {canManage && att.part && bots.length > 0 ? (
                                            <Button
                                              size="xs"
                                              variant="ghost"
                                              disabled={busy}
                                              aria-label={gt`Save ${{ name: att.name }} to bot workspace`}
                                              onClick={() => {
                                                if (att.part) {
                                                  void saveAttachmentToWorkspace(
                                                    selectedThread.accountId,
                                                    entry.ref,
                                                    att.part,
                                                  );
                                                }
                                              }}
                                            >
                                              <FolderDownIcon className="size-3" />
                                              <T>Save to workspace</T>
                                            </Button>
                                          ) : null}
                                        </div>
                                      ))}
                                      {(entry.inline ?? []).map((inlineItem) => (
                                        <Button
                                          key={`${inlineItem.part}:${inlineItem.contentId}`}
                                          size="xs"
                                          variant="ghost"
                                          onClick={() =>
                                            void downloadAttachment(
                                              selectedThread.accountId,
                                              entry.ref,
                                              inlineItem.part,
                                              inlineItem.contentId,
                                            )
                                          }
                                        >
                                          <ImageIcon className="size-3" />
                                          <span>
                                            {inlineItem.contentId} ({formatBytes(inlineItem.size)})
                                          </span>
                                        </Button>
                                      ))}
                                    </div>
                                    {pdfPreview &&
                                    pdfPreview.key.startsWith(
                                      `${selectedThread.accountId}:${entry.ref.folderPath}:${entry.ref.uid}:`,
                                    ) ? (
                                      <div className="space-y-1.5 rounded-md border border-border bg-muted/20 p-2">
                                        <div className="flex items-center justify-between gap-2">
                                          <span className="truncate font-medium text-foreground">
                                            {pdfPreview.name}
                                          </span>
                                          <Button
                                            size="icon-xs"
                                            variant="ghost"
                                            aria-label={gt`Close PDF preview`}
                                            onClick={() => setPdfPreview(null)}
                                          >
                                            <XIcon className="size-3" />
                                          </Button>
                                        </div>
                                        <object
                                          aria-label={pdfPreview.name}
                                          data={pdfPreview.dataUrl}
                                          type="application/pdf"
                                          className="h-96 w-full rounded border border-border bg-white"
                                        >
                                          <p className="p-3 text-xs text-muted-foreground">
                                            <T>PDF preview unavailable in this browser.</T>
                                          </p>
                                        </object>
                                      </div>
                                    ) : null}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      </>
                    )}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Kbd>j</Kbd>
                    <Kbd>k</Kbd>
                    <T>Navigate</T>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Kbd>/</Kbd>
                    <T>Search</T>
                  </span>
                  {canManage ? (
                    <>
                      <span className="inline-flex items-center gap-1">
                        <Kbd>c</Kbd>
                        <T>Compose</T>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Kbd>r</Kbd>
                        <T>Reply</T>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Kbd>s</Kbd>
                        <T>Star</T>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Kbd>u</Kbd>
                        <T>Unread</T>
                      </span>
                      <span className="inline-flex items-center gap-1">
                        <Kbd>e</Kbd>
                        <T>Archive</T>
                      </span>
                    </>
                  ) : null}
                </div>
              </div>
            )
          ) : tab === "rules" ? (
            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-2 rounded-lg border border-border p-3">
                <h4 className="text-xs font-medium uppercase text-muted-foreground">
                  <T>Tags</T>
                </h4>
                {canManage ? (
                  <div className="space-y-1.5">
                    <div className="flex gap-1.5">
                      <Input
                        value={newTagName}
                        onChange={(e) => setNewTagName(e.target.value)}
                        placeholder={gt`New tag name`}
                      />
                      <Button
                        size="xs"
                        disabled={!newTagName.trim()}
                        onClick={async () => {
                          await runAction({
                            environmentId,
                            input: {
                              _tag: "apply",
                              change: {
                                kind: "tag-create",
                                name: newTagName.trim(),
                                hue: newTagHue,
                              },
                            },
                          });
                          setNewTagName("");
                        }}
                      >
                        <T>Add</T>
                      </Button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1">
                      {EMAIL_TAG_COLORS.map((color) => (
                        <Button
                          key={color.hue}
                          size="xs"
                          variant={newTagHue === color.hue ? "secondary" : "ghost"}
                          aria-label={messages(color.label)}
                          onClick={() => setNewTagHue(color.hue)}
                        >
                          <span
                            className="inline-block size-2.5 rounded-full"
                            style={{ backgroundColor: `hsl(${color.hue} 70% 50%)` }}
                            aria-hidden
                          />
                        </Button>
                      ))}
                    </div>
                  </div>
                ) : null}
                {orderedTags.map((tag, index) => (
                  <div
                    key={tag.id}
                    className="space-y-1.5 rounded border border-border/60 px-2.5 py-1.5 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      {editingTagId === tag.id ? (
                        <div className="flex min-w-0 flex-1 items-center gap-1.5">
                          <Input
                            size="sm"
                            value={editingTagName}
                            onChange={(e) => setEditingTagName(e.target.value)}
                            placeholder={gt`Tag name`}
                          />
                          <Button
                            size="xs"
                            disabled={!editingTagName.trim()}
                            onClick={async () => {
                              await runAction({
                                environmentId,
                                input: {
                                  _tag: "apply",
                                  change: {
                                    kind: "tag-update",
                                    tagId: tag.id,
                                    name: editingTagName.trim(),
                                  },
                                },
                              });
                              setEditingTagId(null);
                            }}
                          >
                            <T>Save</T>
                          </Button>
                          <Button size="xs" variant="ghost" onClick={() => setEditingTagId(null)}>
                            <T>Cancel</T>
                          </Button>
                        </div>
                      ) : (
                        <span className="flex items-center gap-1.5 font-medium">
                          <span
                            className="inline-block size-2.5 rounded-full"
                            style={{ backgroundColor: `hsl(${tag.hue} 70% 50%)` }}
                            aria-hidden
                          />
                          <span>{tag.name}</span>
                        </span>
                      )}
                      {canManage ? (
                        <div className="flex items-center gap-0.5">
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={index === 0}
                            aria-label={gt`Move tag up`}
                            onClick={() => void reorderTag(tag.id, -1)}
                          >
                            <ArrowUpIcon className="size-3" />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            disabled={index === orderedTags.length - 1}
                            aria-label={gt`Move tag down`}
                            onClick={() => void reorderTag(tag.id, 1)}
                          >
                            <ArrowDownIcon className="size-3" />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Rename tag`}
                            onClick={() => {
                              setEditingTagId(tag.id);
                              setEditingTagName(tag.name);
                            }}
                          >
                            <PencilIcon className="size-3" />
                          </Button>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Delete tag`}
                            onClick={() =>
                              void runAction({
                                environmentId,
                                input: {
                                  _tag: "apply",
                                  change: { kind: "tag-delete", tagId: tag.id },
                                },
                              })
                            }
                          >
                            <Trash2Icon className="size-3.5" />
                          </Button>
                        </div>
                      ) : null}
                    </div>
                    {canManage ? (
                      <div className="flex flex-wrap items-center gap-1">
                        {EMAIL_TAG_COLORS.map((color) => (
                          <Button
                            key={color.hue}
                            size="icon-xs"
                            variant={tag.hue === color.hue ? "secondary" : "ghost"}
                            aria-label={gt`Set color to ${{ color: messages(color.label) }}`}
                            onClick={() =>
                              void runAction({
                                environmentId,
                                input: {
                                  _tag: "apply",
                                  change: {
                                    kind: "tag-update",
                                    tagId: tag.id,
                                    hue: color.hue,
                                  },
                                },
                              })
                            }
                          >
                            <span
                              className="inline-block size-2 rounded-full"
                              style={{ backgroundColor: `hsl(${color.hue} 70% 50%)` }}
                              aria-hidden
                            />
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>
              <div className="space-y-2 rounded-lg border border-border p-3">
                <h4 className="text-xs font-medium uppercase text-muted-foreground">
                  <T>Sender & Domain Rules</T>
                </h4>
                {activeAccount && canManage ? (
                  <div className="space-y-1.5">
                    <Input
                      value={newRuleAddress}
                      onChange={(e) => setNewRuleAddress(e.target.value)}
                      placeholder={gt`Sender email or @domain.com`}
                    />
                    <div className="flex flex-wrap items-center gap-1.5">
                      <div className="min-w-40 flex-1">
                        {accountFolders.length > 0 ? (
                          <Select
                            value={newRuleFolder}
                            onValueChange={(value) => {
                              if (typeof value === "string") setNewRuleFolder(value);
                            }}
                          >
                            <SelectTrigger size="xs" aria-label={gt`Target folder`}>
                              <SelectValue>
                                {(value: string) => {
                                  if (!value) return gt`Select target folder…`;
                                  const match = accountFolders.find((f) => f.path === value);
                                  return match
                                    ? match.icon
                                      ? `${match.icon} ${match.name}`
                                      : match.name
                                    : value;
                                }}
                              </SelectValue>
                            </SelectTrigger>
                            <SelectPopup>
                              {buildNestedFolderTree(accountFolders).map(({ folder, depth }) => (
                                <SelectItem key={folder.path} value={folder.path}>
                                  {`${"  ".repeat(Math.min(depth, 4))}${folder.icon ? `${folder.icon} ` : ""}${folder.name}`}
                                </SelectItem>
                              ))}
                            </SelectPopup>
                          </Select>
                        ) : (
                          <Input
                            value={newRuleFolder}
                            onChange={(e) => setNewRuleFolder(e.target.value)}
                            placeholder={gt`Target folder path`}
                          />
                        )}
                      </div>
                      <Button
                        size="xs"
                        disabled={!newRuleAddress.trim() || !newRuleFolder.trim()}
                        onClick={async () => {
                          const raw = newRuleAddress.trim().toLowerCase();
                          const change = raw.startsWith("@")
                            ? {
                                kind: "domain-rule-set",
                                accountId: activeAccount.id,
                                domain: raw.slice(1),
                                folderPath: newRuleFolder.trim(),
                              }
                            : {
                                kind: "rule-set",
                                accountId: activeAccount.id,
                                address: raw,
                                folderPath: newRuleFolder.trim(),
                              };
                          await runAction({
                            environmentId,
                            input: { _tag: "apply", change },
                          });
                          setNewRuleAddress("");
                          setNewRuleFolder("");
                        }}
                      >
                        <T>Save rule</T>
                      </Button>
                    </div>
                  </div>
                ) : null}
                {snapshot.overview.rules.map((rule) => (
                  <div
                    key={`${rule.accountId}:${rule.address}`}
                    className="flex items-center justify-between rounded border border-border/60 px-2.5 py-1.5 text-xs"
                  >
                    <span>
                      {rule.address} → {rule.folderPath}
                    </span>
                    {canManage ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Delete rule`}
                        onClick={() =>
                          void runAction({
                            environmentId,
                            input: {
                              _tag: "apply",
                              change: {
                                kind: "rule-set",
                                accountId: rule.accountId,
                                address: rule.address,
                                folderPath: null,
                              },
                            },
                          })
                        }
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                ))}
                {(snapshot.overview.domainRules ?? []).map((rule) => (
                  <div
                    key={`${rule.accountId}:@${rule.domain}`}
                    className="flex items-center justify-between rounded border border-border/60 px-2.5 py-1.5 text-xs"
                  >
                    <span>
                      @{rule.domain} → {rule.folderPath}
                    </span>
                    {canManage ? (
                      <Button
                        size="icon-xs"
                        variant="ghost"
                        aria-label={gt`Delete domain rule`}
                        onClick={() =>
                          void runAction({
                            environmentId,
                            input: {
                              _tag: "apply",
                              change: {
                                kind: "domain-rule-set",
                                accountId: rule.accountId,
                                domain: rule.domain,
                                folderPath: null,
                              },
                            },
                          })
                        }
                      >
                        <Trash2Icon className="size-3.5" />
                      </Button>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          ) : tab === "templates" ? (
            <div className="grid gap-4 md:grid-cols-2">
              {/* Templates */}
              <div className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-medium uppercase text-muted-foreground">
                    <T>Templates</T>
                  </h4>
                  {editingTemplateId ? (
                    <Button size="xs" variant="ghost" onClick={resetTemplateForm}>
                      <T>New template</T>
                    </Button>
                  ) : null}
                </div>
                {canManage ? (
                  <div className="space-y-1.5">
                    <Input
                      value={tplName}
                      onChange={(e) => setTplName(e.target.value)}
                      placeholder={gt`Template name`}
                    />
                    <Input
                      value={tplSubject}
                      onChange={(e) => setTplSubject(e.target.value)}
                      placeholder={gt`Default subject`}
                    />
                    <Textarea
                      value={tplText}
                      onChange={(e) => setTplText(e.target.value)}
                      placeholder={gt`Template body`}
                      rows={3}
                    />
                    <div className="flex flex-wrap items-center gap-1">
                      {TEMPLATE_DESIGNS.map((entry) => (
                        <Button
                          key={entry.value}
                          size="xs"
                          variant={tplDesign === entry.value ? "secondary" : "outline"}
                          onClick={() => setTplDesign(entry.value)}
                        >
                          {messages(entry.label)}
                        </Button>
                      ))}
                      <Input
                        value={tplColor}
                        onChange={(e) => setTplColor(e.target.value)}
                        className="h-7 w-24"
                      />
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <input
                        ref={tplLogoInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/gif"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (!file) return;
                          const uploaded = await uploadPictureFile(file);
                          if (uploaded) setTplLogo(uploaded);
                        }}
                      />
                      <input
                        ref={tplPictureInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/gif"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          e.target.value = "";
                          if (!file) return;
                          const uploaded = await uploadPictureFile(file);
                          if (uploaded) setTplPicture(uploaded);
                        }}
                      />
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => tplLogoInputRef.current?.click()}
                      >
                        <ImageIcon className="size-3.5" />
                        {tplLogo ? <T>Change logo</T> : <T>Add logo</T>}
                      </Button>
                      {tplLogo ? (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Remove logo`}
                          onClick={() => setTplLogo(null)}
                        >
                          <XIcon className="size-3" />
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => tplPictureInputRef.current?.click()}
                      >
                        <ImageIcon className="size-3.5" />
                        {tplPicture ? <T>Change picture</T> : <T>Add picture</T>}
                      </Button>
                      {tplPicture ? (
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Remove picture`}
                          onClick={() => setTplPicture(null)}
                        >
                          <XIcon className="size-3" />
                        </Button>
                      ) : null}
                    </div>
                    {tplLogo || tplPicture ? (
                      <div className="flex flex-wrap items-center gap-2 rounded border border-border/60 p-2">
                        {tplLogo && pictureDataUrls[tplLogo.id] ? (
                          <img
                            src={pictureDataUrls[tplLogo.id]}
                            alt={gt`Template logo`}
                            className="h-8 w-auto rounded object-contain"
                          />
                        ) : null}
                        {tplPicture && pictureDataUrls[tplPicture.id] ? (
                          <img
                            src={pictureDataUrls[tplPicture.id]}
                            alt={gt`Template picture`}
                            className="h-12 w-auto rounded object-cover"
                          />
                        ) : null}
                      </div>
                    ) : null}
                    <Button
                      size="xs"
                      disabled={!tplName.trim() || busy}
                      onClick={async () => {
                        await runAction({
                          environmentId,
                          input: {
                            _tag: "saveTemplate",
                            id: editingTemplateId,
                            name: tplName.trim(),
                            subject: tplSubject,
                            text: tplText,
                            design: tplDesign,
                            color: tplColor.trim() || "#7c5cbf",
                            logo: tplLogo,
                            picture: tplPicture,
                          },
                        });
                        resetTemplateForm();
                      }}
                    >
                      {editingTemplateId ? <T>Update template</T> : <T>Save template</T>}
                    </Button>
                  </div>
                ) : null}
                {snapshot.templates.templates.map((tpl) => (
                  <div
                    key={tpl.id}
                    className="flex items-center justify-between rounded border border-border/60 px-2.5 py-1.5 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 font-medium">
                        <span className="truncate">{tpl.name}</span>
                        <Badge variant="outline">{tpl.design}</Badge>
                        {tpl.picture || tpl.logo ? <ImageIcon className="size-3" /> : null}
                      </div>
                      <div className="truncate text-muted-foreground">{tpl.subject}</div>
                    </div>
                    {canManage ? (
                      <div className="flex items-center gap-1">
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Edit template`}
                          onClick={() => startEditTemplate(tpl)}
                        >
                          <PencilIcon className="size-3.5" />
                        </Button>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Delete template`}
                          onClick={() =>
                            void runAction({
                              environmentId,
                              input: { _tag: "removeTemplate", id: tpl.id },
                            })
                          }
                        >
                          <Trash2Icon className="size-3.5" />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                ))}
              </div>

              {/* Signatures & Signature Cards */}
              <div className="space-y-2 rounded-lg border border-border p-3">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="text-xs font-medium uppercase text-muted-foreground">
                    <T>Signatures & Cards</T>
                  </h4>
                  {canManage ? (
                    <div className="flex items-center gap-1">
                      <Button
                        size="xs"
                        variant={sigMode === "plain" ? "secondary" : "outline"}
                        onClick={() => setSigMode("plain")}
                      >
                        <T>Plain</T>
                      </Button>
                      <Button
                        size="xs"
                        variant={sigMode === "card" ? "secondary" : "outline"}
                        onClick={() => setSigMode("card")}
                      >
                        <T>Card</T>
                      </Button>
                      {editingSigId ? (
                        <Button size="xs" variant="ghost" onClick={resetSignatureForm}>
                          <T>Cancel</T>
                        </Button>
                      ) : null}
                    </div>
                  ) : null}
                </div>
                {canManage ? (
                  <div className="space-y-1.5">
                    <Input
                      value={sigName}
                      onChange={(e) => setSigName(e.target.value)}
                      placeholder={gt`Signature name`}
                    />
                    {sigMode === "plain" ? (
                      <Textarea
                        value={sigText}
                        onChange={(e) => setSigText(e.target.value)}
                        placeholder={gt`Signature text`}
                        rows={3}
                      />
                    ) : (
                      <div className="space-y-1.5">
                        <div className="grid grid-cols-2 gap-1.5">
                          <Input
                            value={cardFullName}
                            onChange={(e) => setCardFullName(e.target.value)}
                            placeholder={gt`Full name`}
                          />
                          <Input
                            value={cardJobTitle}
                            onChange={(e) => setCardJobTitle(e.target.value)}
                            placeholder={gt`Role / job title`}
                          />
                        </div>
                        <Textarea
                          value={cardLinesText}
                          onChange={(e) => setCardLinesText(e.target.value)}
                          placeholder={gt`Company, phone, email, address (one per line)`}
                          rows={3}
                        />
                        <div className="flex flex-wrap items-center gap-1.5">
                          <Input
                            value={cardColor}
                            onChange={(e) => setCardColor(e.target.value)}
                            placeholder={gt`Accent color`}
                            className="h-7 w-24"
                          />
                          <input
                            ref={cardLogoInputRef}
                            type="file"
                            accept="image/png,image/jpeg,image/gif"
                            className="hidden"
                            onChange={async (e) => {
                              const file = e.target.files?.[0];
                              e.target.value = "";
                              if (!file) return;
                              const uploaded = await uploadPictureFile(file);
                              if (uploaded) setCardLogo(uploaded);
                            }}
                          />
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={busy}
                            onClick={() => cardLogoInputRef.current?.click()}
                          >
                            <ImageIcon className="size-3.5" />
                            {cardLogo ? <T>Change logo</T> : <T>Card logo</T>}
                          </Button>
                          {cardLogo ? (
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt`Remove card logo`}
                              onClick={() => setCardLogo(null)}
                            >
                              <XIcon className="size-3" />
                            </Button>
                          ) : null}
                        </div>
                        <div className="space-y-1">
                          {cardLinks.map((link) => (
                            <div key={link.id} className="flex items-center gap-1">
                              <Input
                                value={link.label}
                                onChange={(e) =>
                                  setCardLinks((prev) =>
                                    prev.map((item) =>
                                      item.id === link.id
                                        ? { ...item, label: e.target.value }
                                        : item,
                                    ),
                                  )
                                }
                                placeholder={gt`Label (e.g. Website)`}
                              />
                              <Input
                                value={link.url}
                                onChange={(e) =>
                                  setCardLinks((prev) =>
                                    prev.map((item) =>
                                      item.id === link.id ? { ...item, url: e.target.value } : item,
                                    ),
                                  )
                                }
                                placeholder={gt`URL, email, or phone`}
                              />
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Remove link`}
                                onClick={() =>
                                  setCardLinks((prev) => prev.filter((item) => item.id !== link.id))
                                }
                              >
                                <XIcon className="size-3" />
                              </Button>
                            </div>
                          ))}
                          <Button
                            size="xs"
                            variant="outline"
                            disabled={cardLinks.length >= 4}
                            onClick={() =>
                              setCardLinks((prev) => [
                                ...prev,
                                { id: nextClientId(), label: "", url: "" },
                              ])
                            }
                          >
                            <PlusIcon className="size-3" />
                            <T>Add link</T>
                          </Button>
                        </div>
                        {cardFullName.trim() ? (
                          <div
                            className="space-y-1 rounded border border-border/60 bg-background p-2.5 text-xs"
                            style={{ borderLeftWidth: 3, borderLeftColor: cardColor || "#7c5cbf" }}
                          >
                            {cardLogo && pictureDataUrls[cardLogo.id] ? (
                              <img
                                src={pictureDataUrls[cardLogo.id]}
                                alt={gt`Signature card logo`}
                                className="mb-1 h-7 w-auto object-contain"
                              />
                            ) : null}
                            <div className="font-semibold">{cardFullName.trim()}</div>
                            {cardJobTitle.trim() ? (
                              <div className="text-muted-foreground">{cardJobTitle.trim()}</div>
                            ) : null}
                            {previewCardLines.map((line) => (
                              <div key={line} className="text-muted-foreground">
                                {line}
                              </div>
                            ))}
                            {cardLinks.some((l) => l.label.trim() && l.url.trim()) ? (
                              <div className="flex flex-wrap gap-2 pt-0.5">
                                {cardLinks
                                  .filter((l) => l.label.trim() && l.url.trim())
                                  .map((link) => (
                                    <span
                                      key={link.id}
                                      className="underline"
                                      style={{ color: cardColor || "#7c5cbf" }}
                                    >
                                      {link.label.trim()}
                                    </span>
                                  ))}
                              </div>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    )}
                    <Button
                      size="xs"
                      disabled={
                        busy || !sigName.trim() || (sigMode === "card" && !cardFullName.trim())
                      }
                      onClick={() => void saveCurrentSignature()}
                    >
                      {editingSigId ? (
                        <T>Update signature</T>
                      ) : sigMode === "card" ? (
                        <T>Save signature card</T>
                      ) : (
                        <T>Save signature</T>
                      )}
                    </Button>
                  </div>
                ) : null}
                {snapshot.templates.signatures.map((sig) => {
                  const isCard = signatureCardsById.has(sig.id);
                  const isDefault = activeAccountDefaultSigId === sig.id;
                  return (
                    <div
                      key={sig.id}
                      className="flex items-center justify-between rounded border border-border/60 px-2.5 py-1.5 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 font-medium">
                          <span className="truncate">{sig.name}</span>
                          {isCard ? (
                            <Badge variant="outline">
                              <T>Card</T>
                            </Badge>
                          ) : null}
                          {isDefault ? (
                            <Badge variant="secondary">
                              <T>Default</T>
                            </Badge>
                          ) : null}
                        </div>
                        <div className="truncate text-muted-foreground">{sig.text}</div>
                      </div>
                      <div className="flex items-center gap-1">
                        {activeAccount && canManage ? (
                          <Button
                            size="xs"
                            variant={isDefault ? "secondary" : "outline"}
                            onClick={() =>
                              void runAction({
                                environmentId,
                                input: {
                                  _tag: "setDefaultSignature",
                                  accountId: activeAccount.id,
                                  signatureId: isDefault ? null : sig.id,
                                },
                              })
                            }
                          >
                            {isDefault ? <T>Clear default</T> : <T>Default</T>}
                          </Button>
                        ) : null}
                        {canManage ? (
                          <>
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt`Edit signature`}
                              onClick={() => startEditSignature(sig.id, sig.name, sig.text)}
                            >
                              <PencilIcon className="size-3.5" />
                            </Button>
                            <Button
                              size="icon-xs"
                              variant="ghost"
                              aria-label={gt`Delete signature`}
                              onClick={() =>
                                void runAction({
                                  environmentId,
                                  input: { _tag: "removeSignature", id: sig.id },
                                })
                              }
                            >
                              <Trash2Icon className="size-3.5" />
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div className="space-y-3">
              {canManage ? (
                <div className="space-y-2.5 rounded-lg border border-border p-3">
                  <div className="space-y-1">
                    <h4 className="text-xs font-medium uppercase text-muted-foreground">
                      <T>OAuth mailbox connections</T>
                    </h4>
                    <p className="text-xs text-muted-foreground">
                      <T>
                        Connect Gmail or Microsoft Outlook using OAuth instead of an app password.
                      </T>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button size="xs" variant="outline" onClick={() => openConnectMailbox("gmail")}>
                      <MailIcon className="size-3.5" aria-hidden />
                      <T>Configure Gmail OAuth</T>
                    </Button>
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => openConnectMailbox("outlook")}
                    >
                      <MailIcon className="size-3.5" aria-hidden />
                      <T>Configure Outlook OAuth</T>
                    </Button>
                  </div>
                </div>
              ) : null}
              <div className="space-y-3 rounded-lg border border-border p-3">
                <div className="space-y-1">
                  <h4 className="text-xs font-medium uppercase text-muted-foreground">
                    <T>Send email without asking</T>
                  </h4>
                  <p className="text-xs text-muted-foreground">
                    <T>
                      The agent sends email from your accounts without a confirmation card. You see
                      each sent email in the chat.
                    </T>
                  </p>
                </div>
                <div className="space-y-1.5">
                  {[
                    ...(bots.some((bot) => bot.id === "code")
                      ? []
                      : [
                          {
                            id: "code",
                            name: gt`Code`,
                            title: gt`Default coding workspace`,
                          },
                        ]),
                    ...bots.map((bot) => ({ id: bot.id, name: bot.name, title: bot.title })),
                  ].map((agent) => {
                    const isAuto = (agentSendModes[agent.id] ?? "ask") === "auto";
                    return (
                      <div
                        key={agent.id}
                        className="flex items-center justify-between gap-3 rounded border border-border/60 px-3 py-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 font-medium">
                            <BotIcon className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="truncate">{agent.name}</span>
                            <Badge variant={isAuto ? "secondary" : "outline"}>
                              {isAuto ? <T>Auto-send</T> : <T>Ask first</T>}
                            </Badge>
                          </div>
                          {agent.title ? (
                            <div className="truncate text-2xs text-muted-foreground">
                              {agent.title}
                            </div>
                          ) : null}
                        </div>
                        <Switch
                          checked={isAuto}
                          disabled={!canManage || busy}
                          aria-label={gt`Send email without asking for ${agent.name}`}
                          onCheckedChange={async (checked) => {
                            setBusy(true);
                            const res = await runAction({
                              environmentId,
                              input: {
                                _tag: "setAgentSendMode",
                                agentId: agent.id,
                                mode: checked ? "auto" : "ask",
                              },
                            });
                            setBusy(false);
                            if (res._tag === "Failure") {
                              toastManager.add({
                                type: "error",
                                title: gt`Could not change the email setting. Try again.`,
                              });
                            }
                          }}
                        />
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
        </>
      )}

      {/* Add mailbox dialog */}
      {addingAccount ? (
        <Dialog open onOpenChange={(open) => !open && setAddingAccount(false)}>
          <DialogPopup className={accountConnectMode === "imap" ? "sm:max-w-lg" : "sm:max-w-3xl"}>
            <DialogHeader>
              <DialogTitle>
                <T>Connect email mailbox</T>
              </DialogTitle>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3">
                <div
                  className="flex flex-wrap items-center gap-1.5 border-b border-border pb-2"
                  role="tablist"
                  aria-label={gt`Mailbox connection method`}
                >
                  <Button
                    type="button"
                    size="xs"
                    role="tab"
                    aria-selected={accountConnectMode === "imap"}
                    variant={accountConnectMode === "imap" ? "secondary" : "outline"}
                    onClick={() => setAccountConnectMode("imap")}
                  >
                    <T>IMAP / SMTP</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    role="tab"
                    aria-selected={accountConnectMode === "gmail"}
                    variant={accountConnectMode === "gmail" ? "secondary" : "outline"}
                    onClick={() => setAccountConnectMode("gmail")}
                  >
                    <T>Gmail (OAuth)</T>
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    role="tab"
                    aria-selected={accountConnectMode === "outlook"}
                    variant={accountConnectMode === "outlook" ? "secondary" : "outline"}
                    onClick={() => setAccountConnectMode("outlook")}
                  >
                    <T>Outlook (OAuth)</T>
                  </Button>
                </div>

                {accountConnectMode === "gmail" ? (
                  <BotGoogleAppsPanel environmentId={environmentId} />
                ) : accountConnectMode === "outlook" ? (
                  <BotOutlookPanel environmentId={environmentId} />
                ) : (
                  <div className="space-y-2.5">
                    <div className="flex gap-1.5">
                      <Input
                        value={accAddress}
                        onChange={(e) => setAccAddress(e.target.value)}
                        placeholder={gt`Email address`}
                      />
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void detectSettings()}
                      >
                        <T>Detect</T>
                      </Button>
                    </div>
                    {detectHint ? (
                      <div className="space-y-1.5">
                        <p className="text-xs text-muted-foreground">{detectHint}</p>
                        {detectedOAuthProvider ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            {detectedOAuthProvider === "gmail" ||
                            detectedOAuthProvider === "any" ? (
                              <Button
                                type="button"
                                size="xs"
                                variant="secondary"
                                onClick={() => setAccountConnectMode("gmail")}
                              >
                                <T>Continue with Gmail OAuth</T>
                              </Button>
                            ) : null}
                            {detectedOAuthProvider === "outlook" ||
                            detectedOAuthProvider === "any" ? (
                              <Button
                                type="button"
                                size="xs"
                                variant="secondary"
                                onClick={() => setAccountConnectMode("outlook")}
                              >
                                <T>Continue with Outlook OAuth</T>
                              </Button>
                            ) : null}
                          </div>
                        ) : null}
                      </div>
                    ) : null}
                    <Input
                      value={accName}
                      onChange={(e) => setAccName(e.target.value)}
                      placeholder={gt`Display name (optional)`}
                    />
                    <Input
                      value={accUsername}
                      onChange={(e) => setAccUsername(e.target.value)}
                      placeholder={gt`Username (defaults to email address)`}
                    />
                    <Input
                      type="password"
                      value={accPassword}
                      onChange={(e) => setAccPassword(e.target.value)}
                      placeholder={gt`Password or app password`}
                    />
                    <div className="grid grid-cols-3 gap-1.5">
                      <Input
                        value={imapHost}
                        onChange={(e) => setImapHost(e.target.value)}
                        placeholder={gt`IMAP host`}
                        className="col-span-2"
                      />
                      <Input
                        value={imapPort}
                        onChange={(e) => setImapPort(e.target.value)}
                        placeholder={gt`Port`}
                      />
                    </div>
                    <div className="flex gap-1">
                      {SECURITY_OPTIONS.map((opt) => (
                        <Button
                          key={`imap-${opt.value}`}
                          size="xs"
                          variant={imapSec === opt.value ? "secondary" : "outline"}
                          onClick={() => setImapSec(opt.value)}
                        >
                          <T>
                            IMAP <Var>{messages(opt.label)}</Var>
                          </T>
                        </Button>
                      ))}
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <Input
                        value={smtpHost}
                        onChange={(e) => setSmtpHost(e.target.value)}
                        placeholder={gt`SMTP host`}
                        className="col-span-2"
                      />
                      <Input
                        value={smtpPort}
                        onChange={(e) => setSmtpPort(e.target.value)}
                        placeholder={gt`Port`}
                      />
                    </div>
                    <div className="flex gap-1">
                      {SECURITY_OPTIONS.map((opt) => (
                        <Button
                          key={`smtp-${opt.value}`}
                          size="xs"
                          variant={smtpSec === opt.value ? "secondary" : "outline"}
                          onClick={() => setSmtpSec(opt.value)}
                        >
                          <T>
                            SMTP <Var>{messages(opt.label)}</Var>
                          </T>
                        </Button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </DialogPanel>
            <DialogFooter>
              {accountConnectMode === "imap" ? (
                <>
                  <Button variant="outline" onClick={() => setAddingAccount(false)}>
                    <T>Cancel</T>
                  </Button>
                  <Button
                    disabled={
                      busy ||
                      !accAddress.trim() ||
                      !accPassword ||
                      !imapHost.trim() ||
                      !smtpHost.trim()
                    }
                    onClick={() => void saveAccount()}
                  >
                    <T>Connect</T>
                  </Button>
                </>
              ) : (
                <Button variant="outline" onClick={() => setAddingAccount(false)}>
                  <T>Done</T>
                </Button>
              )}
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {/* Rename account dialog */}
      {renamingAccount ? (
        <Dialog open onOpenChange={(open) => !open && setRenamingAccount(null)}>
          <DialogPopup className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                <T>Rename mailbox</T>
              </DialogTitle>
              <DialogDescription>{renamingAccount.address}</DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <Input
                value={renameAccountValue}
                onChange={(e) => setRenameAccountValue(e.target.value)}
                placeholder={gt`Display name`}
              />
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={() => setRenamingAccount(null)}>
                <T>Cancel</T>
              </Button>
              <Button
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  const res = await runAction({
                    environmentId,
                    input: {
                      _tag: "updateAccount",
                      accountId: renamingAccount.id,
                      name: renameAccountValue.trim(),
                    },
                  });
                  setBusy(false);
                  if (res._tag === "Success" && res.value._tag === "account" && res.value.ok) {
                    setRenamingAccount(null);
                    toastManager.add({ type: "success", title: gt`Mailbox renamed` });
                  }
                }}
              >
                <T>Save</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {/* Aliases & Catch-all dialog */}
      {aliasesAccount ? (
        <Dialog open onOpenChange={(open) => !open && setAliasesAccount(null)}>
          <DialogPopup className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                <T>Aliases & Catch-all</T>
              </DialogTitle>
              <DialogDescription>{aliasesAccount.address}</DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3">
                {aliasesList.length > 0 ? (
                  <div className="space-y-1">
                    {aliasesList.map((alias) => (
                      <div
                        key={alias}
                        className="flex items-center justify-between rounded border border-border/60 px-2.5 py-1.5 text-xs"
                      >
                        <span>{alias}</span>
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={gt`Remove alias`}
                          onClick={() =>
                            setAliasesList((prev) => prev.filter((item) => item !== alias))
                          }
                        >
                          <XIcon className="size-3.5" />
                        </Button>
                      </div>
                    ))}
                  </div>
                ) : null}
                <div className="flex gap-1.5">
                  <Input
                    value={aliasDraft}
                    onChange={(e) => setAliasDraft(e.target.value)}
                    placeholder={gt`alias@example.com`}
                  />
                  <Button
                    size="xs"
                    variant="secondary"
                    disabled={
                      !ADDRESS_PATTERN.test(aliasDraft.trim()) ||
                      [aliasesAccount.address, ...aliasesList].some(
                        (item) => item.toLowerCase() === aliasDraft.trim().toLowerCase(),
                      )
                    }
                    onClick={() => {
                      const next = aliasDraft.trim();
                      if (!ADDRESS_PATTERN.test(next)) return;
                      setAliasesList((prev) => [...prev, next]);
                      setAliasDraft("");
                    }}
                  >
                    <T>Add</T>
                  </Button>
                </div>
                <div className="flex items-center justify-between gap-2 rounded border border-border/60 px-3 py-2 text-xs">
                  <span>
                    <T>
                      Allow sending from any address @
                      <Var>{emailDomainOf(aliasesAccount.address)}</Var> (catch-all)
                    </T>
                  </span>
                  <Switch checked={aliasesCatchAll} onCheckedChange={setAliasesCatchAll} />
                </div>
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={() => setAliasesAccount(null)}>
                <T>Cancel</T>
              </Button>
              <Button
                disabled={busy}
                onClick={async () => {
                  const pending = aliasDraft.trim();
                  const finalAliases =
                    ADDRESS_PATTERN.test(pending) &&
                    ![aliasesAccount.address, ...aliasesList].some(
                      (item) => item.toLowerCase() === pending.toLowerCase(),
                    )
                      ? [...aliasesList, pending]
                      : [...aliasesList];
                  setBusy(true);
                  const res = await runAction({
                    environmentId,
                    input: {
                      _tag: "updateAccount",
                      accountId: aliasesAccount.id,
                      aliases: finalAliases,
                      catchAll: aliasesCatchAll,
                    },
                  });
                  setBusy(false);
                  if (res._tag === "Success" && res.value._tag === "account" && res.value.ok) {
                    setAliasesAccount(null);
                    toastManager.add({ type: "success", title: gt`Aliases updated` });
                  }
                }}
              >
                <T>Save</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {/* Edit folder dialog (rename / icon / mark read / delete) */}
      {editingFolder && activeAccount ? (
        <Dialog open onOpenChange={(open) => !open && setEditingFolder(null)}>
          <DialogPopup className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                <T>Edit folder</T>
              </DialogTitle>
              <DialogDescription>{editingFolder.path}</DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-3">
                {editingFolder.role === null ? (
                  <div className="space-y-1">
                    <span className="text-xs font-medium text-muted-foreground">
                      <T>Folder name</T>
                    </span>
                    <Input
                      value={folderRenameValue}
                      onChange={(e) => setFolderRenameValue(e.target.value)}
                      placeholder={gt`Folder name`}
                    />
                  </div>
                ) : null}
                <div className="space-y-1.5">
                  <span className="text-xs font-medium text-muted-foreground">
                    <T>Folder icon (emoji)</T>
                  </span>
                  <div className="flex flex-wrap gap-1">
                    {FOLDER_ICON_PRESETS.map((emoji) => (
                      <Button
                        key={emoji}
                        size="xs"
                        variant={folderIconValue === emoji ? "secondary" : "outline"}
                        onClick={() => setFolderIconValue(emoji)}
                      >
                        {emoji}
                      </Button>
                    ))}
                    <Button size="xs" variant="ghost" onClick={() => setFolderIconValue("")}>
                      <T>Clear</T>
                    </Button>
                  </div>
                  <Input
                    value={folderIconValue}
                    onChange={(e) => setFolderIconValue(e.target.value)}
                    placeholder={gt`Emoji icon (optional)`}
                  />
                </div>
                <div className="flex flex-wrap gap-1.5 border-t border-border pt-2">
                  <Button
                    size="xs"
                    variant="outline"
                    onClick={async () => {
                      await runAction({
                        environmentId,
                        input: {
                          _tag: "apply",
                          change: {
                            kind: "folder-read",
                            accountId: activeAccount.id,
                            path: editingFolder.path,
                          },
                        },
                      });
                      setEditingFolder(null);
                    }}
                  >
                    <T>Mark all read</T>
                  </Button>
                  {editingFolder.role === null ? (
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={async () => {
                        const confirmed = await Promise.resolve(
                          requestConfirmDialog(
                            gt`Delete folder "${editingFolder.name}" and its contents?`,
                          ),
                        );
                        if (!confirmed) return;
                        await runAction({
                          environmentId,
                          input: {
                            _tag: "apply",
                            change: {
                              kind: "folder-delete",
                              accountId: activeAccount.id,
                              path: editingFolder.path,
                            },
                          },
                        });
                        setEditingFolder(null);
                      }}
                    >
                      <Trash2Icon className="size-3.5" />
                      <T>Delete folder</T>
                    </Button>
                  ) : null}
                </div>
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={() => setEditingFolder(null)}>
                <T>Cancel</T>
              </Button>
              <Button
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  const targetPath = editingFolder.path;
                  if (
                    editingFolder.role === null &&
                    folderRenameValue.trim() &&
                    folderRenameValue.trim() !== editingFolder.name
                  ) {
                    await runAction({
                      environmentId,
                      input: {
                        _tag: "apply",
                        change: {
                          kind: "folder-rename",
                          accountId: activeAccount.id,
                          path: targetPath,
                          name: folderRenameValue.trim(),
                        },
                      },
                    });
                  }
                  const nextIcon = folderIconValue.trim() || null;
                  if (nextIcon !== editingFolder.icon) {
                    await runAction({
                      environmentId,
                      input: {
                        _tag: "apply",
                        change: {
                          kind: "folder-icon",
                          accountId: activeAccount.id,
                          path: targetPath,
                          icon: nextIcon,
                        },
                      },
                    });
                  }
                  setBusy(false);
                  setEditingFolder(null);
                }}
              >
                <T>Save</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {/* Compose dialog */}
      {composing && activeAccount ? (
        <Dialog open onOpenChange={(open) => !open && setComposing(false)}>
          <DialogPopup className="sm:max-w-xl">
            <DialogHeader>
              <DialogTitle>
                {composeDraftRef ? (
                  <T>Edit draft</T>
                ) : composeReplyTo ? (
                  <T>Reply</T>
                ) : (
                  <T>Compose email</T>
                )}
              </DialogTitle>
              <div className="mt-2 flex flex-wrap items-center gap-1">
                {draftSlots.map((slot, index) => {
                  const isActive = slot.id === activeDraftSlotId;
                  const labelText = isActive
                    ? composeSubject.trim() || gt`Draft ${{ num: String(index + 1) }}`
                    : slot.subject.trim() || gt`Draft ${{ num: String(index + 1) }}`;
                  return (
                    <div
                      key={slot.id}
                      className={`inline-flex max-w-44 items-center gap-1 rounded-md border px-1.5 py-0.5 text-xs ${
                        isActive
                          ? "border-primary bg-secondary text-foreground"
                          : "border-border bg-muted/40 text-muted-foreground"
                      }`}
                    >
                      <button
                        type="button"
                        className="truncate text-left"
                        onClick={() => switchDraftSlot(slot.id)}
                      >
                        {labelText}
                      </button>
                      <button
                        type="button"
                        aria-label={gt`Close draft ${{ name: labelText }}`}
                        onClick={() => closeDraftSlot(slot.id)}
                        className="rounded p-0.5 hover:bg-accent"
                      >
                        <XIcon className="size-3" aria-hidden />
                      </button>
                    </div>
                  );
                })}
                <Button type="button" size="xs" variant="ghost" onClick={createNewDraftSlot}>
                  <PlusIcon className="size-3" aria-hidden />
                  <T>New draft</T>
                </Button>
              </div>
            </DialogHeader>
            <DialogPanel>
              <div className="space-y-2.5">
                <Input
                  value={composeFrom}
                  onChange={(e) => setComposeFrom(e.target.value)}
                  placeholder={gt`From`}
                />
                {composeAccount && composeAccount.aliases.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1">
                    {[composeAccount.address, ...composeAccount.aliases].map((address) => (
                      <Button
                        key={address}
                        size="xs"
                        variant={composeFrom === address ? "secondary" : "outline"}
                        onClick={() => setComposeFrom(address)}
                      >
                        {address}
                      </Button>
                    ))}
                  </div>
                ) : null}
                <EmailRecipientField
                  label={gt`To`}
                  value={composeTo}
                  placeholder={gt`Add recipients…`}
                  disabled={busy}
                  onChange={setComposeTo}
                />
                <EmailRecipientField
                  label={gt`Cc`}
                  value={composeCc}
                  placeholder={gt`Add Cc recipients…`}
                  disabled={busy}
                  onChange={setComposeCc}
                />
                <EmailRecipientField
                  label={gt`Bcc`}
                  value={composeBcc}
                  placeholder={gt`Add Bcc recipients…`}
                  disabled={busy}
                  onChange={setComposeBcc}
                />
                {hasInvalidComposeRecipients ? (
                  <p className="text-xs text-destructive" role="alert">
                    <T>Fix or remove invalid email addresses before sending.</T>
                  </p>
                ) : null}
                {tooManyComposeRecipients ? (
                  <p className="text-xs text-destructive" role="alert">
                    <T>
                      You can send to at most <Var>{MAX_SEND_RECIPIENTS}</Var> recipients.
                    </T>
                  </p>
                ) : null}
                <Input
                  value={composeSubject}
                  onChange={(e) => setComposeSubject(e.target.value)}
                  placeholder={gt`Subject`}
                />
                <TextFieldDictationCover speech={composeSpeech}>
                  <Textarea
                    ref={composeTextRef}
                    value={composeText}
                    onChange={(e) => setComposeText(e.target.value)}
                    placeholder={gt`Write your message…`}
                    rows={6}
                  />
                </TextFieldDictationCover>

                {/* Reply bar & AI Polish / Rewrite toolbar */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <TextFieldSpeechControls speech={composeSpeech} disabled={aiPolishing} />
                  {composeReplyTo && composeReplyAllCandidates.length > 0 ? (
                    <Button
                      size="xs"
                      variant={replyAllAdded ? "secondary" : "ghost"}
                      aria-pressed={replyAllAdded}
                      onClick={toggleComposeReplyAll}
                    >
                      <ReplyAllIcon className="size-3.5" />
                      <T>Reply all</T>
                    </Button>
                  ) : null}
                  <Button
                    size="xs"
                    variant="outline"
                    disabled={aiPolishing || !composeText.trim()}
                    onClick={() => void polishComposeWithAi()}
                  >
                    <Wand2Icon className="size-3.5" />
                    {aiPolishing ? <T>Polishing…</T> : <T>Polish with AI</T>}
                  </Button>
                  {composeReplyRefs.length > 0 && composeText.trim()
                    ? REWRITE_STYLES.map((style) => (
                        <Button
                          key={style.id}
                          size="xs"
                          variant="ghost"
                          disabled={aiPolishing}
                          onClick={() => void rewriteComposeWithAi(style.id)}
                        >
                          {messages(style.label)}
                        </Button>
                      ))
                    : null}
                  {composeUndoText !== null ? (
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() => {
                        setComposeText(composeUndoText);
                        setComposeUndoText(null);
                      }}
                    >
                      <Undo2Icon className="size-3.5" />
                      <T>Undo AI</T>
                    </Button>
                  ) : null}
                </div>
                {composeText.trim() ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <div className="min-w-44 flex-1">
                      <Input
                        size="sm"
                        value={composeCustomRewrite}
                        disabled={aiPolishing}
                        placeholder={gt`Custom AI rewrite instruction (e.g. make it concise and upbeat)…`}
                        onChange={(e) => setComposeCustomRewrite(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && composeCustomRewrite.trim()) {
                            e.preventDefault();
                            void rewriteComposeWithAi("custom", composeCustomRewrite);
                          }
                        }}
                      />
                    </div>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={aiPolishing || !composeCustomRewrite.trim()}
                      onClick={() => void rewriteComposeWithAi("custom", composeCustomRewrite)}
                    >
                      <Wand2Icon className="size-3" />
                      <T>Rewrite</T>
                    </Button>
                  </div>
                ) : null}

                {/* Attachments picker */}
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <input
                      ref={composeFileInputRef}
                      type="file"
                      multiple
                      className="hidden"
                      onChange={(e) => {
                        void attachComposeFiles(e.target.files);
                        e.target.value = "";
                      }}
                    />
                    <Button
                      size="xs"
                      variant="outline"
                      onClick={() => composeFileInputRef.current?.click()}
                    >
                      <PaperclipIcon className="size-3.5" />
                      <T>Attach files</T>
                    </Button>
                    {snapshot.templates.signatures.length > 0 ? (
                      <div className="flex flex-wrap items-center gap-1">
                        <Button
                          size="xs"
                          variant={composeSignature === "" ? "secondary" : "ghost"}
                          onClick={() => setComposeSignature("")}
                        >
                          <T>No signature</T>
                        </Button>
                        {snapshot.templates.signatures.map((sig) => (
                          <Button
                            key={sig.id}
                            size="xs"
                            variant={composeSignature === sig.id ? "secondary" : "outline"}
                            onClick={() => setComposeSignature(sig.id)}
                          >
                            {sig.name}
                          </Button>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  {composeAttachments.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {composeAttachments.map((att) => (
                        <div
                          key={att.id}
                          className="flex items-center gap-1 rounded border border-border/60 px-2 py-1 text-xs"
                        >
                          <PaperclipIcon className="size-3 text-muted-foreground" />
                          <span>
                            {att.name} ({formatBytes(att.size)})
                          </span>
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            aria-label={gt`Remove attachment`}
                            onClick={() =>
                              setComposeAttachments((prev) =>
                                prev.filter((item) => item.id !== att.id),
                              )
                            }
                          >
                            <XIcon className="size-3" />
                          </Button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>

                {snapshot.templates.templates.length > 0 || composeTemplate ? (
                  <div className="flex flex-wrap items-center gap-1">
                    {composeTemplate ? (
                      <Button
                        size="xs"
                        variant="secondary"
                        onClick={() => setComposeTemplate(undefined)}
                      >
                        <XIcon className="size-3" aria-hidden />
                        <T>Clear template</T>
                      </Button>
                    ) : null}
                    {snapshot.templates.templates.map((tpl) => {
                      const isActiveTemplate =
                        composeTemplate?.design === tpl.design &&
                        composeTemplate?.color === tpl.color &&
                        composeTemplate?.logo?.id === tpl.logo?.id &&
                        composeTemplate?.picture?.id === tpl.picture?.id;
                      return (
                        <Button
                          key={tpl.id}
                          size="xs"
                          variant={isActiveTemplate ? "secondary" : "outline"}
                          onClick={() => {
                            if (!composeSubject) setComposeSubject(tpl.subject);
                            setComposeText(tpl.text);
                            setComposeTemplate({
                              design: tpl.design,
                              color: tpl.color,
                              logo: tpl.logo,
                              picture: tpl.picture,
                            });
                          }}
                        >
                          {tpl.name}
                        </Button>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={() => setComposing(false)}>
                <T>Cancel</T>
              </Button>
              <Button variant="outline" disabled={busy} onClick={() => void sendOrDraft(true)}>
                <T>Save draft</T>
              </Button>
              <Button
                disabled={
                  busy ||
                  currentComposeToList.length === 0 ||
                  tooManyComposeRecipients ||
                  !allComposeRecipientsValid
                }
                onClick={() => void sendOrDraft(false)}
              >
                <T>Send</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}

      {deepLinkModalOpen ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setDeepLinkModalOpen(false);
          }}
        >
          <DialogPopup className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                <T>Open email deep link</T>
              </DialogTitle>
              <DialogDescription>
                <T>
                  Paste an openbot://email/… or web email link to jump straight to that message.
                </T>
              </DialogDescription>
            </DialogHeader>
            <DialogPanel>
              <Input
                value={deepLinkUrl}
                placeholder={gt`openbot://email/…`}
                onChange={(event) => setDeepLinkUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && deepLinkUrl.trim()) {
                    event.preventDefault();
                    void resolveAndOpenDeepLink(deepLinkUrl);
                  }
                }}
              />
            </DialogPanel>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDeepLinkModalOpen(false)}>
                <T>Cancel</T>
              </Button>
              <Button
                disabled={busy || !deepLinkUrl.trim()}
                onClick={() => void resolveAndOpenDeepLink(deepLinkUrl)}
              >
                <T>Open</T>
              </Button>
            </DialogFooter>
          </DialogPopup>
        </Dialog>
      ) : null}
    </div>
  );
}

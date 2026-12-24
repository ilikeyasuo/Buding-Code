import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotEmailAccount,
  OpenBotEmailPendingConfirmation,
  OpenBotEmailSendConfirmationDecision,
} from "@t3tools/contracts/openbotEmail";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, Var } from "gt-react";
import { CheckIcon, CopyIcon, ImageIcon, MailIcon, ReplyIcon } from "lucide-react";
import { useState } from "react";

import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentBots } from "../channels/ChannelDialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

interface EmailConfirmDraft {
  readonly subject: string;
  readonly body: string;
}

type BodyViewMode = "plain" | "html";

const DROPPED_HTML_ELEMENTS =
  "script,noscript,iframe,frame,frameset,object,embed,applet,link,meta,base,form,input,button,select,textarea,audio,video,source,track,svg,math,template,portal,canvas";

const DROPPED_HTML_ATTRIBUTES = new Set([
  "srcdoc",
  "srcset",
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
  "ping",
]);

const REMOTE_URL = /^\s*(?:https?:)?\/\//iu;
const CSS_REMOTE_URL = /(?:url\(|@import)\s*['"]?\s*(?:https?:)?\/\//iu;
const SAFE_LINK = /^\s*(?:https?|mailto):/iu;
const DATA_PICTURE = /^\s*data:image\/(?:png|jpeg|gif|webp|bmp);base64,[A-Za-z0-9+/=\s]+$/iu;

const PREVIEW_BASE_STYLE = [
  ":root{color-scheme:light only}",
  "html{overflow:auto hidden}",
  "body{display:flow-root;margin:0;padding:12px 14px;background:#ffffff;color:#1f2328;font:13px/1.5 -apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;overflow-wrap:break-word}",
  ":root:root,:root:root>body{height:auto!important;min-height:0!important;max-height:none!important}",
  "img{max-width:100%;height:auto}",
  "a{color:#2563eb;word-break:break-word}",
].join("");

function normalizeRemoteSource(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith("//") ? `https:${trimmed}` : trimmed.replace(/^http:/iu, "https:");
}

function sanitizeConfirmEmailHtml(
  source: string,
  showRemote: boolean,
): { readonly html: string; readonly remote: boolean } {
  if (typeof DOMParser === "undefined") {
    return { html: "", remote: false };
  }
  const parsed = new DOMParser().parseFromString(source, "text/html");
  for (const node of parsed.querySelectorAll(DROPPED_HTML_ELEMENTS)) {
    node.remove();
  }
  let remote = false;
  for (const element of parsed.querySelectorAll("*")) {
    const tag = element.tagName.toLowerCase();
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on") || DROPPED_HTML_ATTRIBUTES.has(name)) {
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
      if (DATA_PICTURE.test(imgSource)) {
        element.setAttribute("src", imgSource.trim());
      } else if (REMOTE_URL.test(imgSource)) {
        if (showRemote) element.setAttribute("src", normalizeRemoteSource(imgSource));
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

function buildConfirmEmailSrcDoc(html: string, showRemote: boolean): string {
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
    `<style>${PREVIEW_BASE_STYLE}</style>`,
    "</head><body>",
    html,
    "</body></html>",
  ].join("");
}

const accountLabel = (accountId: string, accounts: readonly OpenBotEmailAccount[]): string => {
  const account = accounts.find((entry) => entry.id === accountId);
  if (!account) return accountId;
  return account.name ? `${account.name} <${account.address}>` : account.address;
};

function RecipientChip({ address }: { readonly address: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard();
  return (
    <Button
      type="button"
      size="xs-pill"
      variant="outline"
      aria-label={isCopied ? gt`Copied ${{ address }}` : gt`Copy ${{ address }}`}
      title={gt`Copy ${{ address }}`}
      onClick={() => copyToClipboard(address, undefined)}
    >
      <span className="max-w-56 truncate">{address}</span>
      {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
    </Button>
  );
}

function RecipientRow({
  label,
  addresses,
}: {
  readonly label: string;
  readonly addresses: ReadonlyArray<string>;
}) {
  if (addresses.length === 0) return null;
  const uniqueAddresses = [...new Set(addresses)];
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-xs font-medium text-muted-foreground">{label}</span>
      <div className="flex flex-wrap items-center gap-1">
        {uniqueAddresses.map((address) => (
          <RecipientChip key={address} address={address} />
        ))}
      </div>
    </div>
  );
}

function EmailHtmlPreview({
  html,
  bodyEdited,
}: {
  readonly html: string;
  readonly bodyEdited: boolean;
}) {
  const gt = useGT();
  const [showRemote, setShowRemote] = useState(false);
  const cleaned = sanitizeConfirmEmailHtml(html, showRemote);
  const srcDoc = buildConfirmEmailSrcDoc(cleaned.html, showRemote);

  return (
    <div className="grid gap-1.5">
      {bodyEdited ? (
        <p className="text-xs text-muted-foreground">
          <T>Showing original HTML preview. Your plain text edits will be sent.</T>
        </p>
      ) : null}
      {cleaned.remote && !showRemote ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground">
          <span>
            <T>Remote images are hidden for privacy.</T>
          </span>
          <Button type="button" size="xs" variant="outline" onClick={() => setShowRemote(true)}>
            <ImageIcon aria-hidden />
            <T>Show remote images</T>
          </Button>
        </div>
      ) : null}
      <iframe
        title={gt`Email HTML preview`}
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={srcDoc}
        className="h-56 w-full rounded-md border border-border/60 bg-white"
      />
    </div>
  );
}

export function BotEmailConfirmCard({
  environmentId,
  agentId,
  agentIds,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentId?: string | null | undefined;
  readonly agentIds?: ReadonlyArray<string> | null | undefined;
}) {
  const gt = useGT();
  const snapshotResult = useAtomValue(serverEnvironment.openbotEmail({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotEmailAction.permissionAtom(environmentId),
  );
  const bots = useEnvironmentBots(environmentId);
  const runAction = useAtomCommand(serverEnvironment.openbotEmailAction, {
    label: "email send confirmation",
    reportFailure: false,
    reportDefect: false,
  });
  const [drafts, setDrafts] = useState<Record<string, EmailConfirmDraft>>({});
  const [bodyViews, setBodyViews] = useState<Record<string, BodyViewMode>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  if (!AsyncResult.isSuccess(snapshotResult)) return null;

  const snapshot = snapshotResult.value;
  const agentIdSet = agentIds != null ? new Set(agentIds) : null;
  const pending = (snapshot.pendingConfirmations ?? []).filter((confirmation) => {
    if (agentId) return confirmation.agentId === agentId;
    if (agentIdSet) return agentIdSet.has(confirmation.agentId);
    return true;
  });
  if (pending.length === 0) return null;

  const draftFor = (confirmation: OpenBotEmailPendingConfirmation): EmailConfirmDraft =>
    drafts[confirmation.id] ?? {
      subject: confirmation.subject,
      body: confirmation.body,
    };

  const updateDraft = (
    confirmation: OpenBotEmailPendingConfirmation,
    patch: Partial<EmailConfirmDraft>,
  ) => {
    setDrafts((current) => {
      const base = current[confirmation.id] ?? {
        subject: confirmation.subject,
        body: confirmation.body,
      };
      return { ...current, [confirmation.id]: { ...base, ...patch } };
    });
  };

  const respond = async (
    confirmation: OpenBotEmailPendingConfirmation,
    decision: OpenBotEmailSendConfirmationDecision,
  ) => {
    const draft = draftFor(confirmation);
    setSubmittingId(confirmation.id);
    const result = await runAction({
      environmentId,
      input:
        decision === "cancel"
          ? {
              _tag: "respondSendConfirmation",
              confirmationId: confirmation.id,
              decision: "cancel",
            }
          : {
              _tag: "respondSendConfirmation",
              confirmationId: confirmation.id,
              decision,
              editedSubject: draft.subject,
              editedBody: draft.body,
            },
    });
    setSubmittingId(null);
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not respond to the email confirmation`,
      });
      return;
    }
    setDrafts((current) => {
      const next = { ...current };
      delete next[confirmation.id];
      return next;
    });
    setBodyViews((current) => {
      const next = { ...current };
      delete next[confirmation.id];
      return next;
    });
  };

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-2.5 rounded-xl border border-primary/40 bg-card p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <MailIcon className="size-4 shrink-0 text-primary" aria-hidden />
          <span className="font-medium">
            <T>Email send confirmation</T>
          </span>
          {pending.length > 1 ? <Badge variant="outline">{pending.length}</Badge> : null}
        </div>
        <span className="text-xs text-muted-foreground">
          <T>Review or edit before sending.</T>
        </span>
      </div>

      <div className="flex flex-col gap-2.5">
        {pending.map((confirmation) => {
          const draft = draftFor(confirmation);
          const busy = submittingId !== null;
          const fromLabel = accountLabel(confirmation.accountId, snapshot.overview.accounts);
          const botName =
            bots.find((entry) => entry.id === confirmation.agentId)?.name ?? confirmation.agentId;
          const htmlBody =
            typeof confirmation.html === "string" && confirmation.html.trim().length > 0
              ? confirmation.html
              : null;
          const bodyView: BodyViewMode =
            htmlBody === null ? "plain" : (bodyViews[confirmation.id] ?? "html");
          const bodyEdited = draft.body !== confirmation.body;
          const replyTo = confirmation.replyTo ?? null;
          const emailThreadId =
            typeof confirmation.threadId === "string" && confirmation.threadId.trim().length > 0
              ? confirmation.threadId
              : null;

          return (
            <div
              key={confirmation.id}
              className="flex flex-col gap-2.5 rounded-lg border bg-background p-2.5"
            >
              <div className="min-w-0 space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="secondary">{fromLabel}</Badge>
                  {botName ? <Badge variant="outline">{botName}</Badge> : null}
                </div>

                {replyTo || emailThreadId ? (
                  <div className="flex flex-wrap items-center gap-1.5 rounded-md bg-muted/50 px-2 py-1 text-xs text-muted-foreground">
                    <ReplyIcon className="size-3.5 shrink-0" aria-hidden />
                    {replyTo ? (
                      <span className="wrap-anywhere">
                        <T>
                          Replying to message #<Var>{replyTo.uid}</Var> in{" "}
                          <Var>{replyTo.folderPath}</Var>
                        </T>
                      </span>
                    ) : null}
                    {emailThreadId ? (
                      <Badge variant="outline" size="sm">
                        <T>
                          Thread <Var>{emailThreadId}</Var>
                        </T>
                      </Badge>
                    ) : null}
                  </div>
                ) : null}

                <div className="grid gap-1">
                  <RecipientRow label={gt`To:`} addresses={confirmation.to} />
                  <RecipientRow label={gt`Cc:`} addresses={confirmation.cc} />
                  <RecipientRow label={gt`Bcc:`} addresses={confirmation.bcc} />
                </div>
              </div>

              <div className="grid gap-2">
                <label className="grid gap-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    <T>Subject</T>
                  </span>
                  <Input
                    size="sm"
                    disabled={!canManage || busy}
                    value={draft.subject}
                    onChange={(event) => updateDraft(confirmation, { subject: event.target.value })}
                    placeholder={gt`Subject`}
                  />
                </label>

                <div className="grid gap-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-muted-foreground">
                      <T>Body</T>
                    </span>
                    {htmlBody !== null ? (
                      <ToggleGroup
                        aria-label={gt`Email body view`}
                        size="sm"
                        value={[bodyView]}
                        onValueChange={([next]) => {
                          if (next === "plain" || next === "html") {
                            setBodyViews((current) => ({
                              ...current,
                              [confirmation.id]: next,
                            }));
                          }
                        }}
                      >
                        <ToggleGroupItem value="html">
                          <T>HTML preview</T>
                        </ToggleGroupItem>
                        <ToggleGroupItem value="plain">
                          <T>Plain text</T>
                        </ToggleGroupItem>
                      </ToggleGroup>
                    ) : null}
                  </div>
                  {bodyView === "html" && htmlBody !== null ? (
                    <EmailHtmlPreview html={htmlBody} bodyEdited={bodyEdited} />
                  ) : (
                    <Textarea
                      size="sm"
                      rows={4}
                      aria-label={gt`Email body`}
                      disabled={!canManage || busy}
                      value={draft.body}
                      onChange={(event) => updateDraft(confirmation, { body: event.target.value })}
                      placeholder={gt`Email body`}
                    />
                  )}
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canManage || busy}
                  onClick={() => void respond(confirmation, "cancel")}
                >
                  <T>Cancel</T>
                </Button>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={!canManage || busy}
                  onClick={() => void respond(confirmation, "always_send")}
                >
                  <T>Always send for this agent</T>
                </Button>
                <Button
                  size="sm"
                  variant="default"
                  disabled={!canManage || busy}
                  onClick={() => void respond(confirmation, "send")}
                >
                  <T>Send</T>
                </Button>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

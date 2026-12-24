import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { CheckIcon, ExternalLinkIcon, KeyRoundIcon, PlayIcon } from "lucide-react";
import { useState } from "react";

import { useOwnerWindow } from "../../../lib/ownerWindow";
import { readOpenBotDesktopBridge } from "../../../openbotDesktopBridge";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { OpenBotChatCard, type OpenBotCardStatus } from "./OpenBotChatCard";

export interface OpenBotMcpSignInCardData {
  readonly kind: "mcp-sign-in";
  readonly mcpServerId: string;
  readonly name: string;
  readonly url?: string | undefined;
  readonly signedIn?: boolean | undefined;
  readonly signInUrl?: string | undefined;
  readonly note?: string | undefined;
}

export interface McpSignInChatCardProps {
  readonly environmentId: EnvironmentId;
  readonly data: OpenBotMcpSignInCardData;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean) | undefined;
}

function displayAddress(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return raw;
  }
}

function safeExternalUrl(raw: string | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function McpSignInChatCard({ data, onReply }: McpSignInChatCardProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const ownerWindow = useOwnerWindow();
  const [signedIn, setSignedIn] = useState(data.signedIn === true);
  const [sending, setSending] = useState(false);
  const [continued, setContinued] = useState(false);

  const address = displayAddress(data.url);
  const directSignInUrl = safeExternalUrl(data.signInUrl);

  const handleSignIn = () => {
    if (directSignInUrl) {
      const externalLinks = readOpenBotDesktopBridge()?.externalLinks;
      if (externalLinks) {
        void externalLinks.open(directSignInUrl).catch(() => undefined);
      } else if (window.desktopBridge?.openExternal) {
        void window.desktopBridge.openExternal(directSignInUrl).catch(() => undefined);
      } else {
        ownerWindow.open(directSignInUrl, "_blank", "noopener,noreferrer");
      }
      setSignedIn(true);
      return;
    }
    void navigate({ to: "/settings/tools", hash: "mcp-access" });
    setSignedIn(true);
  };

  const handleContinue = async () => {
    if (sending || continued || !onReply) return;
    setSending(true);
    const body = gt`I signed in to ${{ name: data.name }}. Please continue.`;
    const sent = await Promise.resolve(onReply(body)).catch(() => false);
    setSending(false);
    if (sent) setContinued(true);
  };

  const status: OpenBotCardStatus | undefined = continued
    ? { kind: "done", text: gt`Continued with ${{ name: data.name }}` }
    : signedIn
      ? { kind: "note", text: gt`Signed in. Click Continue to resume.` }
      : undefined;

  return (
    <OpenBotChatCard
      icon={<KeyRoundIcon className="size-4" />}
      eyebrow={<T>MCP sign-in</T>}
      title={data.name}
      subtitle={
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          <Badge size="sm" variant={signedIn ? "success" : "warning"}>
            {signedIn ? <T>Signed in</T> : <T>Sign-in required</T>}
          </Badge>
          {address ? (
            <span className="truncate font-mono text-2xs text-muted-foreground">{address}</span>
          ) : null}
        </div>
      }
      status={status}
    >
      {data.note ? <p className="text-xs text-muted-foreground">{data.note}</p> : null}
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        <Button
          type="button"
          size="xs"
          variant={signedIn ? "outline" : "default"}
          disabled={sending}
          onClick={handleSignIn}
        >
          <ExternalLinkIcon className="size-3" aria-hidden />
          {signedIn ? <T>Open MCP settings</T> : <T>Sign in</T>}
        </Button>
        {onReply ? (
          <Button
            type="button"
            size="xs"
            variant={signedIn ? "default" : "outline"}
            disabled={sending || continued}
            onClick={() => void handleContinue()}
          >
            {continued ? (
              <CheckIcon className="size-3" aria-hidden />
            ) : (
              <PlayIcon className="size-3" aria-hidden />
            )}
            {continued ? <T>Continued</T> : <T>Continue</T>}
          </Button>
        ) : null}
      </div>
    </OpenBotChatCard>
  );
}

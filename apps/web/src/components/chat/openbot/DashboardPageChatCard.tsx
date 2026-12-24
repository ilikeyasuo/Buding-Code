import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT } from "gt-react";
import { CheckIcon, CopyIcon, ExternalLinkIcon, LayoutDashboardIcon, LockIcon } from "lucide-react";

import { useCopyToClipboard } from "../../../hooks/useCopyToClipboard";
import { serverEnvironment } from "../../../state/server";
import { openOpenBotWorkspaceModal } from "../../sidebar/OpenBotWorkspaceModalsHost";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";
import { OpenBotChatCard } from "./OpenBotChatCard";
import type { OpenBotDashboardPageCardData } from "./parseOpenBotChatCards";

export interface DashboardPageChatCardProps {
  readonly environmentId: EnvironmentId;
  readonly data: OpenBotDashboardPageCardData;
}

function safePublicHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw, window.location.origin);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.href;
    }
    return null;
  } catch {
    return null;
  }
}

export function DashboardPageChatCard({ environmentId, data }: DashboardPageChatCardProps) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    onCopy: () => toastManager.add({ type: "success", title: gt`Dashboard link copied` }),
  });

  const pagesResult = useAtomValue(
    serverEnvironment.openbotDashboardPages({ environmentId, input: {} }),
  );
  const livePage = AsyncResult.isSuccess(pagesResult)
    ? pagesResult.value.pages.find((page) => page.id === data.pageId)
    : undefined;

  const title = livePage?.title ?? data.title;
  const publicUrl = safePublicHref(livePage?.publicUrl ?? data.publicUrl);
  const isProtected = livePage?.protected === true || data.protected === true;

  const eyebrow =
    data.action === "published" ? (
      <T>Dashboard page published</T>
    ) : data.action === "updated" ? (
      <T>Dashboard page updated</T>
    ) : data.action === "shown" ? (
      <T>Dashboard page</T>
    ) : data.action === "created" ? (
      <T>Dashboard page created</T>
    ) : (
      (data.action ?? "")
    );

  const openPublicLink = () => {
    if (!publicUrl) return;
    if (window.desktopBridge?.openExternal) {
      void window.desktopBridge.openExternal(publicUrl);
    } else {
      window.open(publicUrl, "_blank", "noopener,noreferrer");
    }
  };

  return (
    <OpenBotChatCard
      icon={<LayoutDashboardIcon className="size-4" />}
      eyebrow={eyebrow}
      title={title}
      subtitle={
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {publicUrl ? (
            <Badge size="sm" variant="success">
              <T>Published</T>
            </Badge>
          ) : (
            <Badge size="sm" variant="secondary">
              <T>Workspace page</T>
            </Badge>
          )}
          {isProtected ? (
            <Badge size="sm" variant="outline">
              <LockIcon className="size-3" aria-hidden />
              <T>Password protected</T>
            </Badge>
          ) : null}
        </div>
      }
      onOpen={() =>
        openOpenBotWorkspaceModal("dashboard", {
          dashboardTab: "pages",
          itemId: data.pageId,
        })
      }
      openLabel={gt`Open dashboard page ${{ title }}`}
    >
      {publicUrl ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-muted/40 px-2.5 py-1.5">
          <span className="min-w-0 flex-1 truncate font-mono text-xs text-muted-foreground">
            {publicUrl}
          </span>
          <div className="flex shrink-0 items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => copyToClipboard(publicUrl, undefined)}
            >
              {isCopied ? <CheckIcon aria-hidden /> : <CopyIcon aria-hidden />}
              {isCopied ? <T>Copied</T> : <T>Copy link</T>}
            </Button>
            <Button type="button" size="xs" variant="outline" onClick={openPublicLink}>
              <ExternalLinkIcon aria-hidden />
              <T>Open link</T>
            </Button>
          </div>
        </div>
      ) : null}
    </OpenBotChatCard>
  );
}

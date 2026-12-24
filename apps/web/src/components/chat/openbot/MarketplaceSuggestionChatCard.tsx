import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { CheckIcon, PuzzleIcon, StoreIcon } from "lucide-react";
import { useState } from "react";

import { enqueueOpenBotDeepLink } from "../../../openBotDeepLinkStore";
import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { openOpenBotWorkspaceModal } from "../../sidebar/OpenBotWorkspaceModalsHost";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { toastManager } from "../../ui/toast";
import { OpenBotChatCard, useSuggestionDismissed } from "./OpenBotChatCard";
import type { OpenBotMarketplaceSuggestionCardData } from "./parseOpenBotChatCards";

export interface MarketplaceSuggestionChatCardProps {
  readonly environmentId: EnvironmentId;
  readonly cardKey: string;
  readonly data: OpenBotMarketplaceSuggestionCardData;
  readonly botId?: string | null | undefined;
}

export function MarketplaceSuggestionChatCard({
  environmentId,
  cardKey,
  data,
  botId,
}: MarketplaceSuggestionChatCardProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useSuggestionDismissed(`market:${cardKey}`);
  const [status, setStatus] = useState<"available" | "busy" | "done" | "error">("available");
  const [errorText, setErrorText] = useState<string | null>(null);

  const canUseMarketplace = useAtomValue(
    serverEnvironment.openBotMarketplace.permissionAtom(environmentId),
  );
  const runMarketplace = useAtomCommand(serverEnvironment.openBotMarketplace, {
    label: "install from marketplace",
    reportFailure: false,
  });

  if (dismissed) {
    return (
      <div
        role="status"
        className="flex w-full max-w-2xl items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
      >
        <span>
          <T>
            Dismissed <Var>{data.name}</Var>
          </T>
        </span>
        <Button type="button" size="xs" variant="ghost" onClick={() => setDismissed(false)}>
          <T>Undo</T>
        </Button>
      </div>
    );
  }

  const openPreview = () => {
    const isPluginKind = data.itemKind === "plugin" || data.itemKind === "app";
    if (isPluginKind) {
      enqueueOpenBotDeepLink({
        kind: "plugin",
        slug: data.appId,
        url: data.shareUrl || `https://openbot.run/plugins/${encodeURIComponent(data.appId)}`,
      });
      void navigate({ to: "/settings/tools", hash: "openbot-plugins" });
      return;
    }
    if (data.shareUrl) {
      enqueueOpenBotDeepLink({ kind: "marketplace", url: data.shareUrl });
    }
    openOpenBotWorkspaceModal("marketplace");
  };

  const handleInstall = async () => {
    if (status === "busy" || status === "done") return;
    setErrorText(null);

    const targetBotId = data.botId ?? botId ?? null;
    const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";

    if (canUseMarketplace && data.itemKind === "agent" && data.listingId && data.versionId) {
      setStatus("busy");
      const result = await runMarketplace({
        environmentId,
        input: {
          _tag: "installAgent",
          listingId: data.listingId,
          versionId: data.versionId,
          timezone,
          ...(targetBotId ? { botId: targetBotId } : {}),
        },
      });
      if (result._tag === "Success") {
        setStatus("done");
        toastManager.add({
          type: "success",
          title: gt`Installed "${{ name: data.name }}"`,
        });
        return;
      }
      setStatus("error");
      setErrorText(gt`Could not install from marketplace.`);
      return;
    }

    if (
      canUseMarketplace &&
      data.itemKind === "skill" &&
      data.listingId &&
      data.versionId &&
      targetBotId
    ) {
      setStatus("busy");
      const result = await runMarketplace({
        environmentId,
        input: {
          _tag: "installSkill",
          botId: targetBotId,
          skillId: data.listingId,
          versionId: data.versionId,
        },
      });
      if (result._tag === "Success") {
        setStatus("done");
        toastManager.add({
          type: "success",
          title: gt`Installed skill "${{ name: data.name }}"`,
        });
        return;
      }
      setStatus("error");
      setErrorText(gt`Could not install skill from marketplace.`);
      return;
    }

    openPreview();
  };

  const kindBadge =
    data.itemKind === "agent" ? (
      <T>Agent</T>
    ) : data.itemKind === "skill" ? (
      <T>Skill</T>
    ) : data.itemKind === "app" ? (
      <T>App</T>
    ) : data.itemKind === "plugin" ? (
      <T>Plugin</T>
    ) : (
      data.itemKind
    );

  const primaryActionLabel = data.itemKind === "app" ? gt`Connect` : gt`Install`;
  const doneLabel = data.itemKind === "app" ? gt`Connected` : gt`Installed`;

  return (
    <OpenBotChatCard
      icon={
        data.itemKind === "agent" ? (
          <StoreIcon className="size-4" />
        ) : (
          <PuzzleIcon className="size-4" />
        )
      }
      eyebrow={<T>Marketplace</T>}
      title={data.name}
      subtitle={
        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
          {kindBadge ? (
            <Badge size="sm" variant="secondary">
              {kindBadge}
            </Badge>
          ) : null}
          <span className="truncate font-mono text-2xs text-muted-foreground">{data.appId}</span>
        </div>
      }
      onOpen={openPreview}
      openLabel={gt`Preview ${{ name: data.name }} in marketplace`}
      status={
        status === "error" && errorText
          ? { kind: "error", text: errorText }
          : status === "done"
            ? { kind: "done", text: doneLabel }
            : undefined
      }
    >
      {data.description ? (
        <p className="text-xs leading-relaxed text-muted-foreground">{data.description}</p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {status !== "done" ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={status === "busy"}
            onClick={() => setDismissed(true)}
          >
            <T>Skip</T>
          </Button>
        ) : null}
        <Button type="button" size="sm" variant="outline" onClick={openPreview}>
          <T>Preview</T>
        </Button>
        <Button
          type="button"
          size="sm"
          variant={status === "done" ? "secondary" : "default"}
          disabled={status === "busy" || status === "done"}
          onClick={() => void handleInstall()}
        >
          {status === "busy" ? (
            <Spinner className="size-3.5" />
          ) : status === "done" ? (
            <CheckIcon aria-hidden />
          ) : null}
          {status === "done" ? doneLabel : primaryActionLabel}
        </Button>
      </div>
    </OpenBotChatCard>
  );
}

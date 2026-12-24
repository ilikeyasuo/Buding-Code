import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { BookOpenIcon, CheckIcon } from "lucide-react";
import { useState } from "react";

import { serverEnvironment } from "../../../state/server";
import { useAtomCommand } from "../../../state/use-atom-command";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { toastManager } from "../../ui/toast";
import { OpenBotChatCard, useSuggestionDismissed } from "./OpenBotChatCard";
import type { OpenBotSkillSuggestionCardData } from "./parseOpenBotChatCards";

export interface SkillSuggestionChatCardProps {
  readonly environmentId: EnvironmentId;
  readonly cardKey: string;
  readonly data: OpenBotSkillSuggestionCardData;
  readonly botId?: string | null | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean) | undefined;
}

export function SkillSuggestionChatCard({
  environmentId,
  cardKey,
  data,
  botId,
  onReply,
}: SkillSuggestionChatCardProps) {
  const gt = useGT();
  const navigate = useNavigate();
  const [dismissed, setDismissed] = useSuggestionDismissed(`skill:${cardKey}`);
  const [status, setStatus] = useState<"available" | "busy" | "done" | "error">("available");
  const [errorText, setErrorText] = useState<string | null>(null);

  const canChangeSkill = useAtomValue(
    serverEnvironment.changeOpenBotSkill.permissionAtom(environmentId),
  );
  const canUseMarketplace = useAtomValue(
    serverEnvironment.openBotMarketplace.permissionAtom(environmentId),
  );
  const changeSkill = useAtomCommand(serverEnvironment.changeOpenBotSkill, {
    label: "update bot skill",
    reportFailure: false,
  });
  const runMarketplace = useAtomCommand(serverEnvironment.openBotMarketplace, {
    label: "install marketplace skill",
    reportFailure: false,
  });

  const targetBotId = data.botId ?? botId ?? null;

  if (dismissed) {
    return (
      <div
        role="status"
        className="flex w-full max-w-2xl items-center justify-between gap-2 rounded-xl border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground"
      >
        <span>
          <T>
            Skipped skill suggestion <Var>{data.skillName}</Var>
          </T>
        </span>
        <Button type="button" size="xs" variant="ghost" onClick={() => setDismissed(false)}>
          <T>Undo</T>
        </Button>
      </div>
    );
  }

  const actionLabel =
    data.action === "update"
      ? gt`Update skill`
      : data.action === "install"
        ? gt`Install skill`
        : data.action === "create"
          ? gt`Save skill`
          : (data.action ?? gt`Save skill`);

  const doneLabel =
    data.action === "update"
      ? gt`Updated`
      : data.action === "install"
        ? gt`Installed`
        : data.action === "create"
          ? gt`Saved`
          : (data.action ?? "");

  const handleApply = async () => {
    if (status === "busy" || status === "done") return;
    setErrorText(null);
    setStatus("busy");

    if (targetBotId && data.suggestionId && canChangeSkill) {
      const result = await changeSkill({
        environmentId,
        input: {
          botId: targetBotId,
          change: { _tag: "decide", suggestionId: data.suggestionId, accept: true },
        },
      });
      if (result._tag === "Success") {
        setStatus("done");
        toastManager.add({
          type: "success",
          title: gt`Saved skill "${{ name: data.skillName }}"`,
        });
        return;
      }
      setStatus("error");
      setErrorText(gt`Could not apply the skill suggestion.`);
      return;
    }

    if (
      targetBotId &&
      data.action === "install" &&
      data.skillId &&
      data.versionId &&
      canUseMarketplace
    ) {
      const result = await runMarketplace({
        environmentId,
        input: {
          _tag: "installSkill",
          botId: targetBotId,
          skillId: data.skillId,
          versionId: data.versionId,
        },
      });
      if (result._tag === "Success") {
        setStatus("done");
        toastManager.add({
          type: "success",
          title: gt`Installed skill "${{ name: data.skillName }}"`,
        });
        return;
      }
      setStatus("error");
      setErrorText(gt`Could not install the skill from marketplace.`);
      return;
    }

    if (
      targetBotId &&
      data.skillId &&
      data.version &&
      data.action === "install" &&
      canChangeSkill
    ) {
      const result = await changeSkill({
        environmentId,
        input: {
          botId: targetBotId,
          change: { _tag: "install", skillId: data.skillId, version: data.version },
        },
      });
      if (result._tag === "Success") {
        setStatus("done");
        toastManager.add({
          type: "success",
          title: gt`Installed skill "${{ name: data.skillName }}"`,
        });
        return;
      }
      setStatus("error");
      setErrorText(gt`Could not install the skill.`);
      return;
    }

    if (targetBotId && data.skillId && data.action === "install" && canChangeSkill) {
      const result = await changeSkill({
        environmentId,
        input: {
          botId: targetBotId,
          change: { _tag: "enable", skillId: data.skillId, enabled: true },
        },
      });
      if (result._tag === "Success") {
        setStatus("done");
        toastManager.add({
          type: "success",
          title: gt`Enabled skill "${{ name: data.skillName }}"`,
        });
        return;
      }
      setStatus("error");
      setErrorText(gt`Could not enable the skill.`);
      return;
    }

    if (targetBotId && data.action === "create" && data.instructions && canChangeSkill) {
      const result = await changeSkill({
        environmentId,
        input: {
          botId: targetBotId,
          change: {
            _tag: "create",
            name: data.skillName.slice(0, 80),
            description: (data.description ?? data.question).slice(0, 500),
            instructions: data.instructions.slice(0, 20_000),
          },
        },
      });
      if (result._tag === "Success") {
        setStatus("done");
        toastManager.add({
          type: "success",
          title: gt`Created skill "${{ name: data.skillName }}"`,
        });
        return;
      }
      setStatus("error");
      setErrorText(gt`Could not save the skill.`);
      return;
    }

    if (onReply) {
      const replyText =
        data.action === "update"
          ? `Yes, please update the "${data.skillName}" skill.`
          : data.action === "install"
            ? `Yes, please install and enable the "${data.skillName}" skill.`
            : `Yes, please save "${data.skillName}" as a reusable skill.`;
      const ok = await Promise.resolve(onReply(replyText)).catch(() => false);
      if (ok) {
        setStatus("done");
        return;
      }
      setStatus("error");
      setErrorText(gt`Could not send confirmation reply.`);
      return;
    }

    setStatus("available");
    void navigate({ to: "/settings/skills" });
  };

  const handleSkip = async () => {
    if (status === "busy") return;
    if (targetBotId && data.suggestionId && canChangeSkill) {
      setErrorText(null);
      setStatus("busy");
      const result = await changeSkill({
        environmentId,
        input: {
          botId: targetBotId,
          change: { _tag: "decide", suggestionId: data.suggestionId, accept: false },
        },
      });
      if (result._tag !== "Success") {
        setStatus("error");
        setErrorText(gt`Could not skip the skill suggestion.`);
        return;
      }
      setStatus("available");
    }
    setDismissed(true);
  };

  return (
    <OpenBotChatCard
      icon={<BookOpenIcon className="size-4" />}
      eyebrow={<T>Skill suggestion</T>}
      title={data.skillName}
      subtitle={
        data.action || data.skillId ? (
          <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
            {data.action ? (
              <Badge size="sm" variant="secondary">
                {data.action === "update" ? (
                  <T>Update</T>
                ) : data.action === "install" ? (
                  <T>Install</T>
                ) : data.action === "create" ? (
                  <T>New skill</T>
                ) : (
                  data.action
                )}
              </Badge>
            ) : null}
            {data.skillId ? (
              <span className="truncate font-mono text-2xs text-muted-foreground">
                {data.skillId}
              </span>
            ) : null}
          </div>
        ) : undefined
      }
      onOpen={() => void navigate({ to: "/settings/skills" })}
      openLabel={gt`Open skills settings for ${{ name: data.skillName }}`}
      status={
        status === "error" && errorText
          ? { kind: "error", text: errorText }
          : status === "done"
            ? { kind: "done", text: doneLabel }
            : undefined
      }
    >
      <p className="text-xs leading-relaxed text-muted-foreground">{data.question}</p>
      <div className="flex flex-wrap items-center justify-end gap-1.5">
        {status !== "done" ? (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={status === "busy"}
            onClick={() => void handleSkip()}
          >
            <T>Skip</T>
          </Button>
        ) : null}
        <Button
          type="button"
          size="sm"
          variant={status === "done" ? "secondary" : "default"}
          disabled={status === "busy" || status === "done"}
          onClick={() => void handleApply()}
        >
          {status === "busy" ? (
            <Spinner className="size-3.5" />
          ) : status === "done" ? (
            <CheckIcon aria-hidden />
          ) : null}
          {status === "done" ? doneLabel : actionLabel}
        </Button>
      </div>
    </OpenBotChatCard>
  );
}

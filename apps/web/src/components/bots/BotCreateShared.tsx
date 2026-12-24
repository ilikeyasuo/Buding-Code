import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import {
  OPENBOT_AVATAR_HUES,
  OPENBOT_TASK_LIMITS,
  type OpenBotAvatarHue,
  type OpenBotProfileDraft,
  type OpenBotRunSettings,
} from "@t3tools/contracts/openbot";
import type { OpenBotSettingLinkId } from "@t3tools/contracts/openbotSettingLinks";
import type { ProfileAppearance } from "@t3tools/shared/openbotProfile";
import { T, useGT } from "gt-react";
import { ShuffleIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportBotFailure } from "../BotDialog";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";

/** Stable DOM id for a BotDialog-targeted setting link so SettingLinkChatCard can scroll to it. */
export function botSettingAnchorId(settingId: OpenBotSettingLinkId): string {
  return `bot-setting-${settingId.replaceAll(".", "-")}`;
}

const FIRST_BOT_AVATAR_SEEDS: readonly string[] = [
  "first-bot:cercle-attentif",
  "first-bot:squircle-curieux",
  "first-bot:triangle-neutre",
  "first-bot:hexagone-surpris",
  "first-bot:carre-attentif",
  "first-bot:galet-curieux",
  "first-bot:pentagone-neutre",
  "first-bot:capsule-attentif",
  "first-bot:losange-curieux",
  "first-bot:nuage-surpris",
  "first-bot:squircle-neutre",
  "first-bot:cercle-curieux",
];

export function BotProfileGenerator(props: {
  readonly environmentId: EnvironmentId;
  readonly modelSelection: ModelSelection | null;
  readonly folders: readonly { readonly id: string; readonly name: string }[];
  readonly draft?: {
    readonly name: string;
    readonly title: string;
    readonly description: string;
    readonly avatarSeed: string;
    readonly avatarHue: OpenBotAvatarHue | null;
    readonly sectionId: string | null;
  };
  readonly disabled?: boolean;
  readonly preview: OpenBotProfileDraft | null;
  readonly onPreviewChange: (preview: OpenBotProfileDraft | null) => void;
  readonly onApply: (profile: OpenBotProfileDraft) => void;
  readonly onBusyChange?: (busy: boolean) => void;
}) {
  const gt = useGT();
  const [prompt, setPrompt] = useState("");
  const [generating, setGenerating] = useState(false);
  const generate = useAtomCommand(serverEnvironment.generateOpenBotProfile, {
    reportFailure: false,
  });

  if (!props.modelSelection) return null;

  const busy = props.disabled === true || generating;
  const generateProfile = async () => {
    if (!props.modelSelection || busy || !prompt.trim()) return;
    setGenerating(true);
    props.onBusyChange?.(true);
    const result = await generate({
      environmentId: props.environmentId,
      input: {
        modelSelection: props.modelSelection,
        prompt: prompt.trim(),
        sections: props.folders.map(({ id, name }) => ({ id, name })),
        ...(props.preview || props.draft ? { draft: props.preview ?? props.draft } : {}),
      },
    }).finally(() => {
      setGenerating(false);
      props.onBusyChange?.(false);
    });
    if (result._tag !== "Success") {
      reportBotFailure(gt`Could not generate profile`, result);
      return;
    }
    props.onPreviewChange(result.value);
    setPrompt("");
  };

  return (
    <details className="grid gap-2">
      <summary className="cursor-pointer text-sm font-medium">
        <T>Generate profile</T>
      </summary>
      <div className="mt-2 grid gap-2">
        <Textarea
          value={prompt}
          placeholder={gt`Describe the bot or a change to its profile`}
          disabled={busy}
          onChange={(event) => setPrompt(event.target.value)}
        />
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={
            busy || !prompt.trim() || (props.draft && props.draft.description.length > 2000)
          }
          onClick={() => void generateProfile()}
        >
          {busy ? gt`Generating…` : gt`Generate`}
        </Button>
        {props.preview ? (
          <div className="grid gap-2 rounded-lg border p-3 text-sm">
            <div className="flex items-center gap-2">
              <MemberAvatar
                id={props.preview.avatarSeed}
                name={props.preview.name}
                avatarHue={props.preview.avatarHue}
                className="size-9"
              />
              <div className="min-w-0 break-words">
                <strong>{props.preview.name}</strong>
                <p className="text-muted-foreground">{props.preview.title}</p>
              </div>
            </div>
            <p className="max-h-44 overflow-y-auto whitespace-pre-wrap wrap-anywhere">
              {props.preview.description}
            </p>
            {props.preview.sectionId ? (
              <span>{props.folders.find((f) => f.id === props.preview?.sectionId)?.name}</span>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => props.onPreviewChange(null)}
              >
                <T>Discard</T>
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => {
                  if (props.preview) props.onApply(props.preview);
                }}
              >
                <T>Apply</T>
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </details>
  );
}

export function BotAvatarLookPicker(props: {
  readonly name: string;
  readonly appearance: ProfileAppearance;
  readonly disabled?: boolean;
  readonly onChange: (next: ProfileAppearance) => void;
}) {
  const gt = useGT();
  const shuffleSeed = () => {
    const others = FIRST_BOT_AVATAR_SEEDS.filter((seed) => seed !== props.appearance.avatarSeed);
    const picked = others[Math.floor(Math.random() * others.length)] ?? FIRST_BOT_AVATAR_SEEDS[0]!;
    props.onChange({ ...props.appearance, avatarSeed: picked });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-4">
        <MemberAvatar
          id={props.appearance.avatarSeed}
          name={props.name}
          avatarSeed={props.appearance.avatarSeed}
          avatarHue={props.appearance.avatarHue}
          className="size-12"
        />
        <div className="min-w-0 flex-1 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              <T>Avatar color</T>
            </span>
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={props.disabled}
              onClick={shuffleSeed}
            >
              <ShuffleIcon className="size-3" aria-hidden />
              <T>Shuffle look</T>
            </Button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={props.disabled}
              aria-label={gt`Automatic avatar color`}
              aria-pressed={props.appearance.avatarHue === null}
              onClick={() => props.onChange({ ...props.appearance, avatarHue: null })}
              className={cn(
                "grid size-5 cursor-pointer place-items-center rounded-full border border-border bg-muted text-2xs font-semibold text-foreground transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden",
                props.appearance.avatarHue === null && "ring-2 ring-foreground ring-inset",
              )}
            >
              A
            </button>
            {OPENBOT_AVATAR_HUES.map((hue) => (
              <button
                key={hue}
                type="button"
                disabled={props.disabled}
                aria-label={gt`Avatar color ${{ hue: String(hue) }}`}
                aria-pressed={props.appearance.avatarHue === hue}
                onClick={() => props.onChange({ ...props.appearance, avatarHue: hue })}
                className={cn(
                  "size-5 cursor-pointer rounded-full transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden",
                  props.appearance.avatarHue === hue && "ring-2 ring-foreground ring-inset",
                )}
                style={{ backgroundColor: `oklch(0.72 0.14 ${hue})` }}
              />
            ))}
          </div>
        </div>
      </div>
      <div
        className="flex flex-wrap items-center gap-1.5"
        role="group"
        aria-label={gt`Avatar style`}
      >
        {FIRST_BOT_AVATAR_SEEDS.slice(0, 8).map((seed, index) => {
          const selected = props.appearance.avatarSeed === seed;
          return (
            <button
              key={seed}
              type="button"
              disabled={props.disabled}
              aria-label={gt`Avatar look ${{ number: String(index + 1) }}`}
              aria-pressed={selected}
              onClick={() => props.onChange({ ...props.appearance, avatarSeed: seed })}
              className={cn(
                "cursor-pointer rounded-full p-0.5 transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-hidden",
                selected ? "ring-2 ring-primary ring-inset" : "hover:bg-accent/50",
              )}
            >
              <MemberAvatar
                id={seed}
                name={props.name}
                avatarSeed={seed}
                avatarHue={props.appearance.avatarHue}
                className="size-6"
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function BotRunSettingsFields(props: {
  readonly runSettings: OpenBotRunSettings;
  readonly disabled?: boolean;
  readonly onChange: (patch: OpenBotRunSettings) => void;
}) {
  const gt = useGT();
  const busyMode = props.runSettings.busyMessageMode ?? "default";
  const taskLimit = props.runSettings.taskLimit ?? "default";
  const quickAck = props.runSettings.quickAcknowledgement ?? false;

  return (
    <div className="grid gap-3">
      <div
        id={botSettingAnchorId("agent.access")}
        data-setting-link-id="agent.access"
        className="flex flex-wrap items-center justify-between gap-2"
      >
        <Label>
          <T>File access</T>
        </Label>
        <ToggleGroup
          aria-label={gt`File access`}
          value={[props.runSettings.access ?? "full"]}
          onValueChange={([access]) => {
            if (access === "workspace" || access === "full") props.onChange({ access });
          }}
        >
          <ToggleGroupItem value="full" disabled={props.disabled}>
            <T>Full</T>
          </ToggleGroupItem>
          <ToggleGroupItem value="workspace" disabled={props.disabled}>
            <T>Workspace only</T>
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div
        id={botSettingAnchorId("agent.busy-message")}
        data-setting-link-id="agent.busy-message"
        className="flex flex-wrap items-center justify-between gap-2"
      >
        <Label>
          <T>When busy</T>
        </Label>
        <ToggleGroup
          aria-label={gt`When busy`}
          value={[busyMode]}
          onValueChange={([mode]) => {
            if (mode === "queue" || mode === "steer" || mode === "default") {
              props.onChange({
                busyMessageMode: mode === "default" ? null : mode,
              });
            }
          }}
        >
          <ToggleGroupItem value="default" disabled={props.disabled}>
            <T>Default</T>
          </ToggleGroupItem>
          <ToggleGroupItem value="queue" disabled={props.disabled}>
            <T>Queue</T>
          </ToggleGroupItem>
          <ToggleGroupItem value="steer" disabled={props.disabled}>
            <T>Steer</T>
          </ToggleGroupItem>
        </ToggleGroup>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label>
          <T>Concurrent tasks</T>
        </Label>
        <ToggleGroup
          aria-label={gt`Concurrent tasks`}
          value={[String(taskLimit)]}
          onValueChange={([value]) => {
            if (value) {
              props.onChange({
                taskLimit: OPENBOT_TASK_LIMITS.find((limit) => String(limit) === value) ?? null,
              });
            }
          }}
        >
          <ToggleGroupItem value="default" disabled={props.disabled}>
            <T>Default</T>
          </ToggleGroupItem>
          {OPENBOT_TASK_LIMITS.map((limit) => (
            <ToggleGroupItem key={limit} value={String(limit)} disabled={props.disabled}>
              {limit}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
      <div
        id={botSettingAnchorId("agent.plan-card")}
        data-setting-link-id="agent.plan-card"
        className="flex items-center justify-between gap-3"
      >
        <div className="grid gap-0.5">
          <Label>
            <T>Quick acknowledgement</T>
          </Label>
          <p className="text-xs text-muted-foreground">
            <T>Send a brief reply before starting longer tasks.</T>
          </p>
        </div>
        <Switch
          aria-label={gt`Quick acknowledgement`}
          checked={quickAck}
          disabled={props.disabled}
          onCheckedChange={(checked) => props.onChange({ quickAcknowledgement: Boolean(checked) })}
        />
      </div>
    </div>
  );
}

import { OPENBOT_BOT_NAME_MAX_LENGTH, OPENBOT_BOT_TITLE_MAX_LENGTH } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BotIcon } from "lucide-react";
import { type KeyboardEvent, useId, useState } from "react";

import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { type BotNameTarget, ITEM_ICON_CLASS } from "./CommandPalette.logic";
import { CommandPaletteSubmitButton } from "./CommandPaletteAddProject";
import { CommandPaletteContent } from "./CommandPaletteContent";
import { PickerRowContent } from "./ui/picker-row-content";

/** Names a new bot, or renames one or changes its title, in the shape of naming a space. */
export function CommandPaletteBotName(props: {
  readonly target: BotNameTarget;
  readonly setOpen: (open: boolean) => void;
}) {
  const gt = useGT();
  const { target } = props;
  const createBot = useAtomCommand(serverEnvironment.createOpenBotBot);
  const updateBot = useAtomCommand(serverEnvironment.updateOpenBotBot);
  const initialValue = target.kind === "create" ? "" : target.value;
  const [value, setValue] = useState(initialValue);
  const [pending, setPending] = useState(false);
  const submitButtonId = useId();
  const trimmed = value.trim();
  const canSubmit =
    !pending && trimmed !== initialValue && (target.kind === "title" || trimmed.length > 0);
  const actionLabel = target.kind === "create" ? gt`Create` : gt`Save`;

  const submit = async () => {
    if (!canSubmit) return;
    setPending(true);
    const result =
      target.kind === "create"
        ? await createBot({ environmentId: target.environmentId, input: { name: trimmed } })
        : await updateBot({
            environmentId: target.environmentId,
            input:
              target.kind === "name"
                ? { botId: target.botId, name: trimmed }
                : { botId: target.botId, title: trimmed },
          });
    setPending(false);
    if (result._tag === "Success") props.setOpen(false);
  };

  const ariaLabel =
    target.kind === "create"
      ? gt`New bot`
      : target.kind === "name"
        ? gt`Rename bot`
        : gt`Change bot title`;
  const placeholder = target.kind === "title" ? gt`Title, such as Designer` : gt`Bot name`;
  const description =
    target.kind === "create"
      ? gt`Creates the bot with its own project and rules file`
      : target.kind === "name"
        ? gt`Renames ${{ bot: target.botName }}`
        : gt`Sets the title of ${{ bot: target.botName }}`;

  return (
    <CommandPaletteContent
      aria-label={ariaLabel}
      autoHighlight={false}
      footerActionLabel={actionLabel}
      inputAccessory={
        <CommandPaletteSubmitButton
          id={submitButtonId}
          label={actionLabel}
          shortcutLabel="Enter"
          ariaLabel={gt`${{ action: actionLabel }} (Enter)`}
          tooltip={gt`${{ action: actionLabel }} (Enter)`}
          disabled={!canSubmit}
          onSubmit={() => void submit()}
        />
      }
      inputProps={{
        className: "*:data-[slot=autocomplete-input]:pe-32!",
        placeholder,
        maxLength:
          target.kind === "title" ? OPENBOT_BOT_TITLE_MAX_LENGTH : OPENBOT_BOT_NAME_MAX_LENGTH,
        "aria-describedby": submitButtonId,
        startAddon: <BotIcon />,
        onKeyDown: (event: KeyboardEvent<HTMLInputElement>) => {
          if (event.key !== "Enter") return;
          // Base UI would otherwise act on Enter too; IME confirmation is part of typing.
          (event as typeof event & { preventBaseUIHandler?: () => void }).preventBaseUIHandler?.();
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          event.preventDefault();
          void submit();
        },
      }}
      mode="none"
      items={[]}
      value={value}
      onValueChange={(next: string) => setValue(next)}
    >
      <div className="p-2">
        <div className="flex min-h-8 items-center rounded-sm px-2 py-1.5">
          <PickerRowContent
            variant="palette"
            icon={<BotIcon className={ITEM_ICON_CLASS} />}
            title={
              <span className="truncate">
                {trimmed.length > 0
                  ? trimmed
                  : target.kind === "create"
                    ? gt`New bot`
                    : target.kind === "name"
                      ? target.botName
                      : gt`No title`}
              </span>
            }
            description={
              <span className="truncate text-muted-foreground/85 text-xs">{description}</span>
            }
          />
        </div>
      </div>
    </CommandPaletteContent>
  );
}

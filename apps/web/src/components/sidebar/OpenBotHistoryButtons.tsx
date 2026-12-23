import { useAtomValue } from "@effect/atom-react";
import { useLocation } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { ArrowLeftIcon, ArrowRightIcon } from "lucide-react";

import { formatOpenBotHistoryShortcutLabel } from "../../keybindings";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { useQuietThreadShells } from "../../state/entities";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useBotsSidebarStore } from "./botsSidebarStore";
import {
  isOpenBotHistoryEntryValid,
  nearestOpenBotHistoryIndex,
  resolveOpenBotChatEntryFromPathname,
  resolveOpenBotHistoryEntryLabel,
  useOpenBotChatHistoryStore,
} from "./openbotChatHistory";
import { useActiveOpenBotWorkspaceModal } from "./OpenBotWorkspaceModalsHost";
import { SidebarHeaderIconButton } from "./SidebarThreadHeader";

export function OpenBotHistoryButtons() {
  const gt = useGT();
  const pathname = useLocation({ select: (location) => location.pathname });
  const environments = useOpenBotEnvironments();
  const threads = useQuietThreadShells();
  const hiddenBotKeys = useBotsSidebarStore((state) => state.hiddenBotKeys);
  const activeWorkspaceModal = useActiveOpenBotWorkspaceModal();
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const entries = useOpenBotChatHistoryStore((state) => state.entries);
  const index = useOpenBotChatHistoryStore((state) => state.index);
  const goBackHandler = useOpenBotChatHistoryStore((state) => state.goBackHandler);
  const goForwardHandler = useOpenBotChatHistoryStore((state) => state.goForwardHandler);

  const exists = (entry: (typeof entries)[number]) =>
    isOpenBotHistoryEntryValid(entry, { environments, threads, hiddenBotKeys });

  const previousIndex = nearestOpenBotHistoryIndex({ entries, index }, -1, exists);
  const nextIndex = nearestOpenBotHistoryIndex({ entries, index }, 1, exists);
  const previousEntry = previousIndex >= 0 ? entries[previousIndex] : undefined;
  const nextEntry = nextIndex >= 0 ? entries[nextIndex] : undefined;

  const currentChat = resolveOpenBotChatEntryFromPathname(pathname, environments, threads);
  const chatUnderPage = activeWorkspaceModal !== null ? currentChat : null;

  const canGoBack =
    goBackHandler !== null && (activeWorkspaceModal !== null || previousEntry !== undefined);
  const canGoForward = goForwardHandler !== null && nextEntry !== undefined;

  const backTargetName = resolveOpenBotHistoryEntryLabel(
    chatUnderPage ?? previousEntry,
    environments,
  );
  const forwardTargetName = resolveOpenBotHistoryEntryLabel(nextEntry, environments);

  const backKey = formatOpenBotHistoryShortcutLabel("back", keybindings);
  const forwardKey = formatOpenBotHistoryShortcutLabel("forward", keybindings);

  const backLabel = backTargetName
    ? gt`Back to ${{ name: backTargetName }} (${{ shortcut: backKey }})`
    : gt`Back (${{ shortcut: backKey }})`;
  const forwardLabel = forwardTargetName
    ? gt`Forward to ${{ name: forwardTargetName }} (${{ shortcut: forwardKey }})`
    : gt`Forward (${{ shortcut: forwardKey }})`;

  return (
    <div className="flex shrink-0 items-center">
      <SidebarHeaderIconButton
        label={backLabel}
        disabled={!canGoBack}
        onClick={() => goBackHandler?.()}
      >
        <ArrowLeftIcon aria-hidden />
      </SidebarHeaderIconButton>
      <SidebarHeaderIconButton
        label={forwardLabel}
        disabled={!canGoForward}
        onClick={() => goForwardHandler?.()}
      >
        <ArrowRightIcon aria-hidden />
      </SidebarHeaderIconButton>
    </div>
  );
}

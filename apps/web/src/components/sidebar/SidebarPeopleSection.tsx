import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotChannelSummary } from "@t3tools/contracts/openbotChannels";
import type { OpenBotOrgMember } from "@t3tools/contracts/openbotExtensions";
import { expandChatTagReferences } from "@t3tools/shared/chat-tag-references";
import { useNavigate, useParams } from "@tanstack/react-router";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { T, useGT, useMessages, Var } from "gt-react";
import { ChevronDownIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { reportChannelFailure } from "../channels/ChannelDialog";
import { SidebarGroup, useSidebarMobile } from "../ui/sidebar";
import { toastManager } from "../ui/toast";

export function isPersonDirectChannel(
  channel: Pick<OpenBotChannelSummary, "instructions">,
): boolean {
  return /\[dm:[^\]]+\]/u.test(channel.instructions);
}

function findDirectChannelForMember(
  channels: ReadonlyArray<OpenBotChannelSummary>,
  member: OpenBotOrgMember,
): OpenBotChannelSummary | undefined {
  const marker = `[dm:${member.id}]`;
  const byMarker = channels.find(
    (channel) => !channel.archived && channel.instructions.includes(marker),
  );
  if (byMarker) return byMarker;
  const emailLower = member.email.toLowerCase();
  const displayNameLower = (member.displayName || member.email).toLowerCase();
  return channels.find(
    (channel) =>
      !channel.archived &&
      channel.members.length === 0 &&
      (channel.title.toLowerCase() === emailLower ||
        channel.title === `dm:${member.id}` ||
        channel.name.toLowerCase() === displayNameLower),
  );
}

function EnvironmentPeopleRows({
  environment,
  searchQuery,
  onSelectPerson,
}: {
  readonly environment: OpenBotEnvironment;
  readonly searchQuery: string;
  readonly onSelectPerson?:
    | ((environmentId: EnvironmentId, member: OpenBotOrgMember) => void)
    | undefined;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const params = useParams({ strict: false });
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [collapsed, setCollapsed] = useState(false);
  const [openingMemberId, setOpeningMemberId] = useState<string | null>(null);
  const canSaveChannel = useAtomValue(
    serverEnvironment.saveOpenBotChannel.permissionAtom(environment.environmentId),
  );
  const saveChannel = useAtomCommand(serverEnvironment.saveOpenBotChannel, {
    reportFailure: false,
  });
  const extResult = useAtomValue(
    serverEnvironment.openbotExtensions({ environmentId: environment.environmentId, input: {} }),
  );
  const snapshot = AsyncResult.getOrElse(extResult, () => null);
  const channels = AsyncResult.getOrElse(environment.channels, () => null)?.channels ?? [];
  const orgs = snapshot?.orgs ?? [];
  const memberById = new Map<string, OpenBotOrgMember>();
  for (const org of orgs) {
    for (const member of org.members) {
      if (!memberById.has(member.id)) {
        memberById.set(member.id, member);
      }
    }
  }
  const allMembers = [...memberById.values()];
  // Match OpenBot: only display People section when a multi-member team is active.
  if (allMembers.length <= 1) return null;

  const needle = searchQuery.trim().toLowerCase();
  const visibleMembers = needle
    ? allMembers.filter(
        (member) =>
          member.displayName.toLowerCase().includes(needle) ||
          member.email.toLowerCase().includes(needle),
      )
    : allMembers;
  if (needle && visibleMembers.length === 0) return null;

  const isExpanded = Boolean(needle) || !collapsed;

  const openPersonDm = async (
    member: OpenBotOrgMember,
    existingChannel: OpenBotChannelSummary | undefined,
  ) => {
    if (isMobile) setOpenMobile(false);
    if (onSelectPerson) {
      onSelectPerson(environment.environmentId, member);
      return;
    }
    if (existingChannel) {
      void navigate({
        to: "/channels/$environmentId/$channelId",
        params: { environmentId: environment.environmentId, channelId: existingChannel.id },
      });
      return;
    }
    if (!canSaveChannel) {
      toastManager.add({
        type: "info",
        title: gt`Direct messaging is read-only on this connection`,
      });
      return;
    }
    if (openingMemberId !== null) return;
    setOpeningMemberId(member.id);
    const label = (member.displayName || member.email).trim().slice(0, 80);
    const result = await saveChannel({
      environmentId: environment.environmentId,
      input: {
        draft: {
          name: label,
          title: member.email.slice(0, 120),
          instructions: `Direct conversation with ${label} (${member.email}) [dm:${member.id}]`,
          members: [],
          leadAgentId: null,
        },
      },
    });
    setOpeningMemberId(null);
    if (result._tag !== "Success") {
      reportChannelFailure(gt`Could not open direct conversation.`, result);
      return;
    }
    void navigate({
      to: "/channels/$environmentId/$channelId",
      params: { environmentId: environment.environmentId, channelId: result.value.id },
    });
  };

  return (
    <SidebarGroup>
      <button
        type="button"
        aria-expanded={isExpanded}
        onClick={() => setCollapsed((current) => !current)}
        className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-sm text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3.5 shrink-0 transition-transform", !isExpanded && "-rotate-90")}
        />
        <UsersIcon aria-hidden className="size-3.5 shrink-0" />
        <span className="min-w-0 flex-1 truncate text-left">
          <T>People</T>
        </span>
        <span className="text-xs tabular-nums">{visibleMembers.length}</span>
      </button>
      {isExpanded ? (
        <ul className="mt-1 flex flex-col gap-0.5" aria-label={gt`People`}>
          {visibleMembers.map((member) => {
            const name = member.displayName || member.email;
            const online = member.disabled !== true;
            const presenceLabel = online ? gt`Online` : gt`Offline`;
            const dmChannel = findDirectChannelForMember(channels, member);
            const active =
              dmChannel !== undefined &&
              params.environmentId === environment.environmentId &&
              params.channelId === dmChannel.id;
            const unreadCount = dmChannel?.unreadCount ?? 0;
            const lastMessage = dmChannel?.lastMessage ?? null;
            const previewText = lastMessage
              ? expandChatTagReferences(lastMessage.text)
              : presenceLabel;
            const timestamp = lastMessage ? formatCompactRelativeTime(lastMessage.at, m) : "";
            const isOpening = openingMemberId === member.id;
            return (
              <li key={member.id}>
                <button
                  type="button"
                  disabled={isOpening}
                  aria-current={active ? "page" : undefined}
                  aria-pressed={active}
                  aria-label={`${name}. ${previewText}`}
                  data-cuelume-tap="navigate"
                  onClick={() => void openPersonDm(member, dmChannel)}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                    active
                      ? "bg-background shadow-xs/5 dark:bg-input/40"
                      : "hover:bg-sidebar-row-hover",
                  )}
                >
                  <span className="relative shrink-0">
                    <MemberAvatar
                      id={member.id}
                      name={name}
                      environmentId={environment.environmentId}
                      className="size-7 rounded-lg text-xs"
                    />
                    <span
                      aria-hidden
                      className={cn(
                        "absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-sidebar",
                        online ? "bg-success" : "bg-muted-foreground/45",
                      )}
                    />
                  </span>
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          "min-w-0 flex-1 truncate text-sm text-sidebar-foreground",
                          unreadCount > 0 ? "font-semibold" : "font-medium",
                        )}
                      >
                        {name}
                      </span>
                      {timestamp ? (
                        <span className="shrink-0 text-2xs text-sidebar-muted-foreground tabular-nums">
                          {timestamp}
                        </span>
                      ) : null}
                      {unreadCount > 0 ? (
                        <span className="flex min-w-4 shrink-0 items-center justify-center rounded-full bg-primary px-1 text-2xs font-semibold text-primary-foreground tabular-nums">
                          {Math.min(99, unreadCount)}
                        </span>
                      ) : null}
                    </span>
                    <span className="truncate text-xs text-sidebar-muted-foreground">
                      {previewText}
                    </span>
                  </span>
                  {unreadCount > 0 ? (
                    <span className="sr-only">
                      <T>
                        <Var>{unreadCount}</Var> unread
                      </T>
                    </span>
                  ) : null}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </SidebarGroup>
  );
}

export function SidebarPeopleSection({
  environments,
  searchQuery,
  onSelectPerson,
}: {
  readonly environments: ReadonlyArray<OpenBotEnvironment>;
  readonly searchQuery: string;
  readonly onSelectPerson?:
    | ((environmentId: EnvironmentId, member: OpenBotOrgMember) => void)
    | undefined;
}) {
  if (environments.length === 0) return null;
  return (
    <>
      {environments.map((environment) => (
        <EnvironmentPeopleRows
          key={`people:${environment.environmentId as EnvironmentId}`}
          environment={environment}
          searchQuery={searchQuery}
          onSelectPerson={onSelectPerson}
        />
      ))}
    </>
  );
}

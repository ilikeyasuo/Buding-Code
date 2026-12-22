import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, OpenBotOrgMember } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, UsersIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import type { OpenBotEnvironment } from "../../state/botProjects";
import { serverEnvironment } from "../../state/server";
import { MemberAvatar } from "../channels/ChannelAvatar";
import { Badge } from "../ui/badge";
import { SidebarGroup } from "../ui/sidebar";

function EnvironmentPeopleRows({
  environment,
  searchQuery,
}: {
  readonly environment: OpenBotEnvironment;
  readonly searchQuery: string;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(false);
  const extResult = useAtomValue(
    serverEnvironment.openbotExtensions({ environmentId: environment.environmentId, input: {} }),
  );
  const snapshot = AsyncResult.getOrElse(extResult, () => null);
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
          {visibleMembers.map((member) => (
            <li key={member.id}>
              <button
                type="button"
                onClick={() => {
                  void navigate({ to: "/settings/platform", hash: "platform" });
                }}
                className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <MemberAvatar
                  id={member.id}
                  name={member.displayName || member.email}
                  environmentId={environment.environmentId}
                  className="size-7 rounded-lg text-xs"
                />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium text-sidebar-foreground">
                      {member.displayName || member.email}
                    </span>
                    <Badge size="sm" variant="outline">
                      {member.role}
                    </Badge>
                  </span>
                  <span className="truncate text-xs text-sidebar-muted-foreground">
                    {member.email}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </SidebarGroup>
  );
}

export function SidebarPeopleSection({
  environments,
  searchQuery,
}: {
  readonly environments: ReadonlyArray<OpenBotEnvironment>;
  readonly searchQuery: string;
}) {
  if (environments.length === 0) return null;
  return (
    <>
      {environments.map((environment) => (
        <EnvironmentPeopleRows
          key={`people:${environment.environmentId as EnvironmentId}`}
          environment={environment}
          searchQuery={searchQuery}
        />
      ))}
    </>
  );
}

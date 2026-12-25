import { groupModelOptions, type SandboxModelOption } from "@t3tools/client-runtime/sandbox";
import { T, Var, useGT } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "~/lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";
import { Label } from "../ui/label";

export interface SandboxModelPickerProps {
  readonly options: ReadonlyArray<SandboxModelOption>;
  readonly selectedKeys: ReadonlySet<string>;
  readonly onChange: (nextKeys: Set<string>) => void;
  readonly disabled?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly scopeKey?: string | undefined;
  readonly showReasoningHint?: boolean | undefined;
}

export function SandboxModelPicker(props: SandboxModelPickerProps) {
  const gt = useGT();
  const idPrefix = useId();
  const [query, setQuery] = useState("");
  const [selectedProviderId, setSelectedProviderId] = useState<string | null>(null);
  const disabled = props.disabled ?? false;
  const compact = props.compact ?? false;
  const scope = props.scopeKey ?? "models";

  const groups = groupModelOptions(props.options);
  const activeGroup =
    groups.find((group) => group.instanceId === selectedProviderId) ?? groups[0] ?? null;

  const trimmedQuery = query.trim().toLowerCase();
  const visibleOptions =
    trimmedQuery.length > 0
      ? props.options.filter(
          (option) =>
            option.label.toLowerCase().includes(trimmedQuery) ||
            option.slug.toLowerCase().includes(trimmedQuery) ||
            option.providerDisplayName.toLowerCase().includes(trimmedQuery),
        )
      : (activeGroup?.options ?? []);

  const selectedCount = props.options.reduce(
    (count, option) => count + (props.selectedKeys.has(option.key) ? 1 : 0),
    0,
  );

  const toggleSingle = (key: string, checked: boolean) => {
    const next = new Set(props.selectedKeys);
    if (checked) next.add(key);
    else next.delete(key);
    props.onChange(next);
  };

  const toggleGroup = (groupOptions: ReadonlyArray<SandboxModelOption>) => {
    const allSelected = groupOptions.every((option) => props.selectedKeys.has(option.key));
    const next = new Set(props.selectedKeys);
    for (const option of groupOptions) {
      if (allSelected) next.delete(option.key);
      else next.add(option.key);
    }
    props.onChange(next);
  };

  const activeGroupSelectedCount = activeGroup
    ? activeGroup.options.reduce(
        (count, option) => count + (props.selectedKeys.has(option.key) ? 1 : 0),
        0,
      )
    : 0;
  const allActiveGroupSelected =
    activeGroup !== null && activeGroupSelectedCount === activeGroup.options.length;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Label>
            <T>Allowed models</T>
          </Label>
          {props.options.length > 0 ? (
            <Badge size="sm" variant="secondary">
              <Var>{selectedCount}</Var> / <Var>{props.options.length}</Var>
            </Badge>
          ) : null}
        </div>
        {props.options.length > 0 ? (
          <div className="flex items-center gap-1">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={disabled || selectedCount === props.options.length}
              onClick={() => props.onChange(new Set(props.options.map((option) => option.key)))}
            >
              <T>Select all</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={disabled || selectedCount === 0}
              onClick={() => props.onChange(new Set())}
            >
              <T>Clear all</T>
            </Button>
          </div>
        ) : null}
      </div>

      {props.showReasoningHint !== false && props.options.length > 0 ? (
        <p className="text-muted-foreground text-xs">
          <T>Collaborators can still adjust reasoning effort on any allowed model.</T>
        </p>
      ) : null}

      {props.options.length === 0 ? (
        <p className="rounded-lg border border-dashed p-3 text-muted-foreground text-xs">
          <T>
            No shareable Antigravity or Codex models are currently reported on this environment.
          </T>
        </p>
      ) : (
        <div className="flex overflow-hidden rounded-xl border bg-popover/60">
          {groups.length > 1 ? (
            <div
              role="tablist"
              aria-label={gt`Model providers`}
              className="flex w-16 shrink-0 flex-col gap-1 border-r bg-muted/30 p-1.5"
            >
              {groups.map((group) => {
                const isSelectedTab =
                  trimmedQuery.length === 0 && activeGroup?.instanceId === group.instanceId;
                const groupSelected = group.options.reduce(
                  (count, option) => count + (props.selectedKeys.has(option.key) ? 1 : 0),
                  0,
                );
                return (
                  <button
                    key={group.instanceId}
                    type="button"
                    role="tab"
                    aria-selected={isSelectedTab}
                    aria-label={group.name}
                    onClick={() => {
                      setQuery("");
                      setSelectedProviderId(group.instanceId);
                    }}
                    className={cn(
                      "flex flex-col items-center justify-center gap-1 rounded-lg px-1 py-2 text-center transition-colors hover:bg-foreground/8 focus-visible:bg-foreground/10 focus-visible:outline-none",
                      isSelectedTab && "bg-background shadow-xs ring-1 ring-border/70",
                    )}
                  >
                    <ProviderInstanceIcon
                      driverKind={group.providerKind}
                      displayName={group.name}
                      accentColor={group.accentColor}
                      showBadge={false}
                      className="size-5"
                      iconClassName="size-4.5"
                    />
                    <span className="text-2xs text-muted-foreground tabular-nums leading-none">
                      {groupSelected}/{group.options.length}
                    </span>
                  </button>
                );
              })}
            </div>
          ) : null}

          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-3 py-1.5">
              <div className="flex min-w-0 items-center gap-2">
                {trimmedQuery.length === 0 && activeGroup ? (
                  <>
                    <ProviderInstanceIcon
                      driverKind={activeGroup.providerKind}
                      displayName={activeGroup.name}
                      accentColor={activeGroup.accentColor}
                      showBadge={false}
                      size="compact"
                      className="h-4 shrink-0"
                      iconClassName="size-4"
                    />
                    <span className="truncate font-medium text-xs">{activeGroup.name}</span>
                    <span className="text-2xs text-muted-foreground tabular-nums">
                      {activeGroupSelectedCount}/{activeGroup.options.length}
                    </span>
                  </>
                ) : (
                  <span className="font-medium text-xs">
                    <T>Search results</T>
                  </span>
                )}
              </div>
              {trimmedQuery.length === 0 && activeGroup ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={disabled}
                  onClick={() => toggleGroup(activeGroup.options)}
                >
                  {allActiveGroupSelected ? <T>Clear group</T> : <T>Select group</T>}
                </Button>
              ) : null}
            </div>

            {props.options.length >= 6 ? (
              <div className="border-b px-2.5 py-2">
                <InputGroup>
                  <InputGroupAddon align="inline-start">
                    <SearchIcon className="size-3.5 text-muted-foreground" />
                  </InputGroupAddon>
                  <InputGroupInput
                    size="sm"
                    aria-label={gt`Filter models`}
                    value={query}
                    onChange={(event) => setQuery(event.currentTarget.value)}
                    placeholder={gt`Search models…`}
                    disabled={disabled}
                  />
                </InputGroup>
              </div>
            ) : null}

            <div
              className={cn(
                "flex flex-col gap-0.5 overflow-y-auto p-1.5",
                compact ? "max-h-44" : "max-h-56",
              )}
            >
              {visibleOptions.length === 0 ? (
                <p className="py-5 text-center text-muted-foreground text-xs">
                  <T>No models match your search.</T>
                </p>
              ) : (
                visibleOptions.map((option) => {
                  const checked = props.selectedKeys.has(option.key);
                  const checkboxId = `${idPrefix}-${scope}-${encodeURIComponent(option.key)}`;
                  const showSlug = option.slug !== option.label;
                  return (
                    <label
                      key={option.key}
                      htmlFor={checkboxId}
                      className={cn(
                        "flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1.5 transition-colors hover:bg-muted/60",
                        checked && "bg-primary/6",
                        disabled && "cursor-not-allowed opacity-60",
                      )}
                    >
                      <Checkbox
                        id={checkboxId}
                        checked={checked}
                        disabled={disabled}
                        onCheckedChange={(value) => toggleSingle(option.key, Boolean(value))}
                      />
                      <ProviderInstanceIcon
                        driverKind={option.providerKind}
                        displayName={option.providerDisplayName}
                        accentColor={option.providerAccentColor}
                        showBadge={false}
                        size="compact"
                        className="h-4 shrink-0"
                        iconClassName="size-4"
                      />
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <span
                          className={cn(
                            "min-w-0 truncate font-normal leading-snug",
                            compact ? "text-xs" : "text-sm",
                          )}
                        >
                          {option.label}
                        </span>
                        {option.supportsReasoningEffort ? (
                          <Badge size="sm" variant="secondary">
                            <T>Reasoning</T>
                          </Badge>
                        ) : null}
                      </div>
                      {showSlug ? (
                        <span
                          dir="ltr"
                          className="hidden max-w-44 shrink-0 truncate font-mono text-2xs text-muted-foreground/80 sm:inline"
                        >
                          {option.slug}
                        </span>
                      ) : null}
                    </label>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {props.options.length > 0 && selectedCount === 0 ? (
        <p role="alert" className="text-warning-foreground text-xs">
          <T>Select at least one model to avoid denying all models.</T>
        </p>
      ) : null}
    </div>
  );
}

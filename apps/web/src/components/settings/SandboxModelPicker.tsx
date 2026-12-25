import { groupModelOptions, type SandboxModelOption } from "@t3tools/client-runtime/sandbox";
import { T, Var, useGT } from "gt-react";
import { SearchIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "~/lib/utils";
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
  const disabled = props.disabled ?? false;
  const compact = props.compact ?? false;
  const scope = props.scopeKey ?? "models";

  const trimmedQuery = query.trim().toLowerCase();
  const filteredOptions =
    trimmedQuery.length === 0
      ? props.options
      : props.options.filter(
          (option) =>
            option.label.toLowerCase().includes(trimmedQuery) ||
            option.slug.toLowerCase().includes(trimmedQuery) ||
            (option.group?.toLowerCase().includes(trimmedQuery) ?? false),
        );
  const groups = groupModelOptions(filteredOptions);
  const showGroupHeaders = groups.length > 1;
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
              <T>All</T>
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disabled={disabled || selectedCount === 0}
              onClick={() => props.onChange(new Set())}
            >
              <T>None</T>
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
          <T>No Antigravity models are currently reported on this environment.</T>
        </p>
      ) : (
        <div className="flex flex-col gap-2">
          {props.options.length >= 6 ? (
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
          ) : null}

          <div
            className={cn(
              "flex flex-col gap-3 overflow-y-auto rounded-lg border bg-muted/15 p-2.5",
              compact ? "max-h-48" : "max-h-60",
            )}
          >
            {groups.length === 0 ? (
              <p className="py-4 text-center text-muted-foreground text-xs">
                <T>No models match your search.</T>
              </p>
            ) : (
              groups.map((group) => {
                const groupSelectedCount = group.options.reduce(
                  (count, option) => count + (props.selectedKeys.has(option.key) ? 1 : 0),
                  0,
                );
                const allGroupSelected = groupSelectedCount === group.options.length;
                return (
                  <div key={group.name ?? "__other__"} className="flex flex-col gap-1.5">
                    {showGroupHeaders ? (
                      <div className="flex items-center justify-between gap-2 px-1">
                        <div className="flex items-center gap-1.5">
                          <span className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
                            {group.name ?? <T>Other</T>}
                          </span>
                          <span className="text-muted-foreground text-2xs tabular-nums">
                            {groupSelectedCount}/{group.options.length}
                          </span>
                        </div>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disabled={disabled}
                          onClick={() => toggleGroup(group.options)}
                        >
                          {allGroupSelected ? <T>Clear</T> : <T>Select group</T>}
                        </Button>
                      </div>
                    ) : null}
                    <div
                      className={cn("grid gap-1.5", compact ? "sm:grid-cols-2" : "sm:grid-cols-2")}
                    >
                      {group.options.map((option) => {
                        const checked = props.selectedKeys.has(option.key);
                        const checkboxId = `${idPrefix}-${scope}-${encodeURIComponent(option.key)}`;
                        const showSlug = option.slug !== option.label;
                        return (
                          <label
                            key={option.key}
                            htmlFor={checkboxId}
                            className={cn(
                              "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 transition-colors",
                              checked
                                ? "border-primary/40 bg-primary/5"
                                : "border-border/60 bg-background hover:bg-muted/40",
                              disabled && "cursor-not-allowed opacity-60",
                            )}
                          >
                            <div className="pt-0.5">
                              <Checkbox
                                id={checkboxId}
                                checked={checked}
                                disabled={disabled}
                                onCheckedChange={(value) =>
                                  toggleSingle(option.key, Boolean(value))
                                }
                              />
                            </div>
                            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span
                                  className={cn(
                                    "truncate font-medium",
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
                                  className="truncate font-mono text-2xs text-muted-foreground"
                                >
                                  {option.slug}
                                </span>
                              ) : null}
                            </div>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                );
              })
            )}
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

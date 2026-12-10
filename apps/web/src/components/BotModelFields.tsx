import { Radio as RadioPrimitive } from "@base-ui/react/radio";
import { useAtomValue } from "@effect/atom-react";
import { managedRuntimeModeDenial } from "@t3tools/client-runtime/contract-labels";
import type {
  EnvironmentId,
  ModelSelection,
  OpenBotBot,
  ProviderInstanceId,
  RuntimeMode,
} from "@t3tools/contracts";
import { createModelSelection, pickModelSelection } from "@t3tools/shared/model";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages } from "gt-react";
import { CheckIcon } from "lucide-react";
import { useState } from "react";

import { useEnvironmentSettings } from "../hooks/useSettings";
import { getCustomModelOptionsByInstance } from "../modelSelection";
import {
  getDefaultProviderInstanceModel,
  isProviderInstancePickerReady,
  isProviderInstancePickerVisible,
  providerInstanceEntriesFor,
  resolveDefaultProviderModelSelection,
} from "../providerInstances";
import { useManagedPolicy } from "../state/managedPolicy";
import { EMPTY_SERVER_PROVIDERS, serverEnvironment } from "../state/server";
import { ProviderInstanceIcon } from "./chat/ProviderInstanceIcon";
import { ProviderModelPicker } from "./chat/ProviderModelPicker";
import { runtimeModeConfig, runtimeModeOptions } from "./chat/runtimeModeConfig";
import { TraitsPicker } from "./chat/TraitsPicker";
import { SETTINGS_PICKER_TRIGGER_CLASSNAME } from "./settings/settingsLayout";
import { Button } from "./ui/button";
import { RadioGroup } from "./ui/radio-group";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";

/**
 * What a bot runs on: its project's model and permissions. A new bot starts from the
 * environment's defaults; an existing one from its own, and only a change is saved.
 */
export function useBotRuntime(environmentId: EnvironmentId, bot: OpenBotBot | null) {
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? EMPTY_SERVER_PROVIDERS;
  const entries = providerInstanceEntriesFor(providers, settings, bot?.projectId ?? null);
  const [pickedSelection, setPickedSelection] = useState<ModelSelection | null>(null);
  const [pickedMode, setPickedMode] = useState<RuntimeMode | null>(null);
  const selection =
    pickedSelection ??
    bot?.modelSelection ??
    resolveDefaultProviderModelSelection(providers, settings.defaultModelSelection);
  const runtimeMode = pickedMode ?? bot?.runtimeMode ?? settings.defaultRuntimeMode;
  return {
    environmentId,
    settings,
    providers,
    entries,
    readyEntries: entries.filter(
      (entry) => isProviderInstancePickerVisible(entry) && isProviderInstancePickerReady(entry),
    ),
    selection,
    runtimeMode,
    modelChanged: pickedSelection !== null,
    modeChanged: pickedMode !== null && pickedMode !== bot?.runtimeMode,
    setSelection: setPickedSelection,
    setRuntimeMode: setPickedMode,
    pickInstance: (instanceId: ProviderInstanceId) => {
      if (selection?.instanceId === instanceId) return;
      const model = getDefaultProviderInstanceModel(providers, instanceId);
      if (model) setPickedSelection({ instanceId, model });
    },
  };
}

export type BotRuntime = ReturnType<typeof useBotRuntime>;

/** The environment's ready providers as cards; picking one takes its default model. */
export function BotProviderGrid({
  runtime,
  onAddProvider,
  ...labelProps
}: {
  readonly runtime: BotRuntime;
  readonly onAddProvider: () => void;
  readonly "aria-labelledby": string;
}) {
  const navigate = useNavigate();
  if (runtime.readyEntries.length === 0) {
    return (
      <div className="grid justify-items-start gap-2 rounded-lg bg-card px-3 py-3 text-sm text-muted-foreground ring-1 ring-black/5 dark:bg-white/3 dark:ring-white/5">
        <T>
          No provider is ready on this environment. Add one first, or create the bot now and pick
          its model later.
        </T>
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            onAddProvider();
            void navigate({ to: "/settings/providers" });
          }}
        >
          <T>Open provider settings</T>
        </Button>
      </div>
    );
  }
  return (
    <RadioGroup
      {...labelProps}
      value={runtime.selection?.instanceId ?? ""}
      onValueChange={(value) => runtime.pickInstance(value as ProviderInstanceId)}
      className="grid grid-cols-1 sm:grid-cols-2"
    >
      {runtime.readyEntries.map((entry) => (
        <RadioPrimitive.Root
          key={entry.instanceId}
          value={entry.instanceId}
          className="relative flex cursor-pointer items-center gap-3 rounded-lg bg-card px-3 py-3 text-left text-muted-foreground outline-none ring-1 ring-black/5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-checked:bg-primary/8 data-checked:text-foreground data-checked:ring-2 data-checked:ring-inset data-checked:ring-primary data-checked:hover:bg-primary/8 dark:bg-white/3 dark:ring-white/5 dark:hover:bg-white/5 dark:data-checked:bg-primary/15 dark:data-checked:ring-primary dark:data-checked:hover:bg-primary/15"
        >
          <ProviderInstanceIcon
            driverKind={entry.driverKind}
            displayName={entry.displayName}
            accentColor={entry.accentColor}
            acpRegistryAgentId={entry.acpRegistryAgentId}
            acpRegistryIconUrl={entry.acpRegistryIconUrl}
            iconClassName="size-4"
          />
          <span className="min-w-0 flex-1 truncate text-sm font-medium text-foreground">
            {entry.displayName}
          </span>
          <RadioPrimitive.Indicator
            className="grid size-5 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground"
            aria-hidden
          >
            <CheckIcon className="size-3.5 shrink-0" />
          </RadioPrimitive.Indicator>
        </RadioPrimitive.Root>
      ))}
    </RadioGroup>
  );
}

/** The model with its effort, and the permissions, as two labelled rows. */
export function BotModelControls({ runtime }: { readonly runtime: BotRuntime }) {
  const gt = useGT();
  const m = useMessages();
  const managedPolicy = useManagedPolicy(runtime.environmentId);
  const { selection, runtimeMode } = runtime;
  const activeEntry = runtime.entries.find((entry) => entry.instanceId === selection?.instanceId);
  const modelOptions = getCustomModelOptionsByInstance(
    runtime.settings,
    runtime.providers,
    selection?.instanceId,
    selection?.model,
  );
  const PermissionIcon = runtimeModeConfig[runtimeMode].icon;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">
          <T>Model</T>
        </span>
        {selection ? (
          <div className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
            <ProviderModelPicker
              environmentId={runtime.environmentId}
              activeInstanceId={selection.instanceId}
              model={selection.model}
              lockedProvider={null}
              instanceEntries={runtime.entries}
              modelOptionsByInstance={modelOptions}
              triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
              triggerAriaLabel={gt`Bot model`}
              onInstanceModelChange={(instanceId, model) =>
                runtime.setSelection(pickModelSelection(selection, instanceId, model))
              }
            />
            {activeEntry ? (
              <TraitsPicker
                provider={activeEntry.driverKind}
                models={activeEntry.models}
                model={selection.model}
                modelOptions={selection.options ?? []}
                allowPromptInjectedEffort={false}
                triggerClassName={SETTINGS_PICKER_TRIGGER_CLASSNAME}
                onModelOptionsChange={(options) =>
                  runtime.setSelection(
                    createModelSelection(selection.instanceId, selection.model, options),
                  )
                }
              />
            ) : null}
          </div>
        ) : (
          <span className="text-sm text-muted-foreground">
            <T>No providers available</T>
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium text-foreground">
          <T>Permissions</T>
        </span>
        <Select
          value={runtimeMode}
          onValueChange={(value) => {
            if (value) runtime.setRuntimeMode(value);
          }}
        >
          <SelectTrigger size="sm" aria-label={gt`Bot permissions`}>
            <PermissionIcon className="size-3.5 shrink-0 text-muted-foreground" />
            <SelectValue>{m(runtimeModeConfig[runtimeMode].label)}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {runtimeModeOptions.map((mode) => {
              const option = runtimeModeConfig[mode];
              const Icon = option.icon;
              const managedReason = managedRuntimeModeDenial(managedPolicy, mode, m);
              return (
                <SelectItem
                  key={mode}
                  value={mode}
                  disabled={managedReason !== undefined}
                  className="min-w-64"
                >
                  <div className="grid gap-0.5">
                    <span className="inline-flex items-center gap-1.5 font-medium">
                      <Icon className="size-3.5 shrink-0 text-muted-foreground" />
                      {m(option.label)}
                    </span>
                    <span className="text-xs leading-4 text-muted-foreground">
                      {managedReason ?? m(option.description)}
                    </span>
                  </div>
                </SelectItem>
              );
            })}
          </SelectPopup>
        </Select>
      </div>
    </div>
  );
}

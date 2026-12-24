import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopBotScreens } from "@t3tools/contracts/ipc";
import { useGT } from "gt-react";
import { useEnvironments } from "../../../state/environments";
import { Button } from "../../ui/button";
import { SettingsRow, SettingsSection, SettingResetButton } from "../../settings/settingsLayout";
import { useSearchableSetting } from "../../settings/settingsSearch";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../../ui/select";
import { Switch } from "../../ui/switch";
import { ToggleGroup, ToggleGroupItem } from "../../ui/toggle-group";
import { usePanelEnvironments, type PanelEnvironment } from "./activity";
import { useBotDisplays } from "./BotPanelWindow";
import { IslandHeader } from "./DynamicIsland";
import {
  islandInlineReply,
  islandVisible,
  type DockPreference,
  useBrowserDockPreference,
  useDockPreference,
  useDockSeats,
  useIslandPreference,
} from "./preferences";

function Toggle({
  label,
  description,
  checked,
  change,
  disabled,
}: {
  readonly label: string;
  readonly description?: string;
  readonly checked: boolean;
  readonly change: (value: boolean) => void;
  readonly disabled?: boolean;
}) {
  return (
    <SettingsRow
      title={label}
      description={description}
      devicePreference
      control={
        <Switch aria-label={label} checked={checked} onCheckedChange={change} disabled={disabled} />
      }
    />
  );
}

function Scale({
  label,
  value,
  min,
  max,
  step,
  disabled,
  change,
}: {
  readonly label: string;
  readonly value: number;
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly disabled?: boolean;
  readonly change: (value: number) => void;
}) {
  const gt = useGT();
  return (
    <SettingsRow
      title={label}
      devicePreference
      resetAction={
        !disabled && value != 100 ? (
          <SettingResetButton ariaLabel={gt`Reset to 100%`} onClick={() => change(100)} />
        ) : null
      }
      control={
        <label className="flex items-center gap-2">
          <input
            type="range"
            aria-label={label}
            min={min}
            max={max}
            step={step}
            value={value}
            disabled={disabled}
            className="w-28 accent-primary disabled:opacity-50 sm:w-40"
            onChange={(event) => change(event.currentTarget.valueAsNumber)}
          />
          <span className="w-10 text-right text-xs tabular-nums">{value}%</span>
        </label>
      }
    />
  );
}

function Shortcuts({
  environment,
  disabled,
}: {
  readonly environment: PanelEnvironment;
  readonly disabled?: boolean;
}) {
  const gt = useGT();
  const seats = environment.seats.filter((seat) => seat.kind == "bot");
  const { saved, save } = useDockSeats(
    environment.environmentId,
    seats.map((seat) => seat.key),
  );
  if (!seats.length) return null;
  return (
    <SettingsRow
      title={gt`Dock shortcuts`}
      devicePreference
      description={gt`Drag shortcuts in the Dock to reorder them. Use the plus button there to add channels.`}
    >
      <div className="max-h-64 overflow-auto">
        {seats.map(({ key, name }) => (
          <label key={key} className="flex items-center justify-between gap-3 py-1.5 text-sm">
            <span className="truncate">{name}</span>
            <Switch
              aria-label={name}
              checked={saved.includes(key)}
              disabled={disabled || (saved.length >= 24 && !saved.includes(key))}
              onCheckedChange={(value) =>
                save(value ? [...saved, key] : saved.filter((id) => id != key))
              }
            />
          </label>
        ))}
      </div>
    </SettingsRow>
  );
}

function LinuxOverlay({ support }: { readonly support: DesktopBotScreens["support"] }) {
  const gt = useGT();
  if (support == "native" || support == "xwayland") return null;
  return (
    <SettingsRow
      title={gt`Display above other apps`}
      devicePreference
      description={
        support == "no-compositor"
          ? gt`Enable an X11 compositor to show transparent windows.`
          : support == "restart"
            ? gt`Restart with XWayland to place panels above other apps. Your in-window Dock remains available.`
            : gt`This desktop cannot show panels above other apps. The Dock can still appear inside the window.`
      }
      control={
        support == "restart" && (
          <Button
            size="sm"
            variant="outline"
            onClick={() => void window.desktopBridge?.botPanels?.setXWayland(true)}
          >
            {gt`Restart with XWayland`}
          </Button>
        )
      }
    />
  );
}

export default function BotPanelSettings({
  environmentId,
}: {
  readonly environmentId: EnvironmentId | undefined;
}) {
  const gt = useGT();
  const setting = useSearchableSetting();
  const hasDesktopPanels =
    typeof window !== "undefined" && Boolean(window.desktopBridge?.botPanels);
  const screens = useBotDisplays(hasDesktopPanels);
  const displays = screens?.displays ?? [];
  const { environments } = useEnvironments();
  const environment = usePanelEnvironments().find((env) => env.environmentId == environmentId);
  const [island, update] = useIslandPreference();
  const [dock, updateDock] = useDockPreference();
  const [browserDock, updateBrowserDock] = useBrowserDockPreference();
  const notch = displays.find((screen) => screen.internal)?.notch ?? null;
  const effectiveDockPlacement = hasDesktopPanels ? dock.placement : "window";
  const options: { value: DockPreference["display"]; label: string }[] = [
    { value: "main", label: gt`Follow main window` },
    { value: "primary", label: gt`Primary display` },
    { value: "all", label: gt`All displays` },
    ...displays.map(({ id, label, bounds }) => ({
      value: id,
      label: `${label} (${bounds.width} × ${bounds.height})`,
    })),
  ];
  return (
    <>
      {hasDesktopPanels ? (
        <SettingsSection
          {...setting("dynamic-island")}
          description={gt`See bot activity, answer questions and review approvals at the top of your screen.`}
        >
          <Toggle
            label={gt`Show Dynamic Island`}
            checked={island.enabled}
            change={(enabled) => update({ enabled })}
          />
          {island.enabled && screens && <LinuxOverlay support={screens.support} />}
          <Toggle
            label={gt`Show when idle`}
            checked={island.idle}
            disabled={!island.enabled}
            change={(idle) => update({ idle })}
          />
          <Toggle
            label={gt`Show on additional displays`}
            checked={island.additionalDisplays}
            disabled={!island.enabled}
            change={(additionalDisplays) => update({ additionalDisplays })}
          />
          <Toggle
            label={gt`Inline replies`}
            description={gt`Reply to messages, answer questions, and stop running bots directly from Dynamic Island.`}
            checked={islandInlineReply(island)}
            disabled={!island.enabled}
            change={(inlineReply) => update({ inlineReply })}
          />
          {window.desktopBridge?.getClientPlatform() == "darwin" && (
            <Toggle
              label={gt`Haptic feedback`}
              description={gt`Feel a tap on supported trackpads when interacting with the island.`}
              checked={island.haptics}
              disabled={!island.enabled}
              change={(haptics) => update({ haptics })}
            />
          )}
          <div
            inert
            className="flex flex-col items-center gap-3 overflow-hidden border-b bg-muted/40 pb-5"
          >
            <IslandHeader
              preference={island}
              notch={notch}
              items={[]}
              expanded={false}
              onClick={() => {}}
            />
            {notch && (
              <IslandHeader
                preference={island}
                notch={null}
                items={[]}
                expanded={false}
                onClick={() => {}}
              />
            )}
          </div>
          <Scale
            label={gt`Island width`}
            value={island.width}
            min={20}
            max={130}
            step={5}
            disabled={!island.enabled}
            change={(width) => update({ width })}
          />
          <Scale
            label={gt`Island height`}
            value={island.height}
            min={75}
            max={125}
            step={5}
            disabled={!island.enabled}
            change={(height) => update({ height })}
          />
          <Toggle
            label={gt`Include new environments`}
            checked={island.newEnvironments}
            disabled={!island.enabled}
            change={(newEnvironments) => {
              const current = { ...island.environments };
              for (const env of environments)
                current[env.environmentId] = islandVisible(island, env.environmentId);
              update({ newEnvironments, environments: current });
            }}
          />
          {environments.map((env) => (
            <Toggle
              key={env.environmentId}
              label={env.label}
              checked={islandVisible(island, env.environmentId)}
              disabled={!island.enabled}
              change={(value) =>
                update({ environments: { ...island.environments, [env.environmentId]: value } })
              }
            />
          ))}
        </SettingsSection>
      ) : null}
      <SettingsSection
        {...setting("agent-dock")}
        description={
          hasDesktopPanels
            ? gt`Keep bots and channels within reach while using other apps.`
            : gt`Keep bots and channels within reach inside the browser window. Above-apps floating mode requires the Desktop app.`
        }
      >
        <Toggle
          label={gt`Show Agent Dock`}
          checked={dock.enabled}
          change={(enabled) => updateDock({ enabled })}
        />
        {hasDesktopPanels ? (
          <SettingsRow
            title={gt`Placement`}
            devicePreference
            control={
              <ToggleGroup
                aria-label={gt`Placement`}
                disabled={!dock.enabled}
                value={[effectiveDockPlacement]}
                onValueChange={([placement]) => {
                  if (placement == "screen" || placement == "window") updateDock({ placement });
                }}
              >
                <ToggleGroupItem value="screen">{gt`Above apps`}</ToggleGroupItem>
                <ToggleGroupItem value="window">{gt`In window`}</ToggleGroupItem>
              </ToggleGroup>
            }
          />
        ) : null}
        {hasDesktopPanels && dock.enabled && effectiveDockPlacement == "screen" && screens && (
          <LinuxOverlay support={screens.support} />
        )}
        {hasDesktopPanels && effectiveDockPlacement == "screen" && (
          <SettingsRow
            title={gt`Display`}
            description={gt`Drag the handle to adjust the Dock position on each display.`}
            devicePreference
            control={
              <Select<DockPreference["display"]>
                value={dock.display}
                disabled={!dock.enabled}
                onValueChange={(display) => {
                  if (display != null) updateDock({ display });
                }}
              >
                <SelectTrigger size="sm" aria-label={gt`Display`}>
                  <SelectValue>
                    {options.find(({ value }) => value == dock.display)?.label ??
                      gt`Display disconnected`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {options.map(({ value, label }) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        )}
        <SettingsRow
          title={gt`Screen edge`}
          devicePreference
          control={
            <ToggleGroup
              aria-label={gt`Screen edge`}
              disabled={!dock.enabled}
              value={[dock.edge]}
              onValueChange={([edge]) => {
                if (edge == "left" || edge == "right") updateDock({ edge });
              }}
            >
              <ToggleGroupItem value="left">{gt`Left`}</ToggleGroupItem>
              <ToggleGroupItem value="right">{gt`Right`}</ToggleGroupItem>
            </ToggleGroup>
          }
        />
        <Scale
          label={gt`Dock size`}
          value={dock.size}
          min={70}
          max={140}
          step={1}
          disabled={!dock.enabled}
          change={(size) => updateDock({ size })}
        />
        <Toggle
          label={gt`Automatically hide Dock`}
          checked={dock.autoHide}
          disabled={!dock.enabled}
          change={(autoHide) => updateDock({ autoHide })}
        />
        <Toggle
          label={gt`Show status strip when hidden`}
          checked={dock.edgeStrip}
          disabled={!dock.enabled || !dock.autoHide}
          change={(edgeStrip) => updateDock({ edgeStrip })}
        />
        <Toggle
          label={gt`Show unread replies`}
          checked={dock.results}
          disabled={!dock.enabled}
          change={(results) => updateDock({ results })}
        />
        <Toggle
          label={gt`Show temporary shortcuts`}
          description={gt`Include unpinned bots and channels with unread messages or pending requests.`}
          checked={dock.activeSeats}
          disabled={!dock.enabled}
          change={(activeSeats) => updateDock({ activeSeats })}
        />
        {environment && <Shortcuts environment={environment} disabled={!dock.enabled} />}
      </SettingsSection>
      <SettingsSection
        id="browser-dock"
        title={gt`Browser Dock`}
        description={
          hasDesktopPanels
            ? gt`Control active bot browser sessions, jump to URLs, teach tasks, and handle takeovers from a floating bar.`
            : gt`Control active bot browser sessions, jump to URLs, teach tasks, and handle takeovers inside the browser window.`
        }
      >
        <Toggle
          label={gt`Show Browser Dock`}
          checked={browserDock.browserDockEnabled}
          change={(browserDockEnabled) => updateBrowserDock({ browserDockEnabled })}
        />
        {hasDesktopPanels && browserDock.browserDockEnabled && screens && (
          <LinuxOverlay support={screens.support} />
        )}
        <SettingsRow
          title={gt`Screen edge`}
          devicePreference
          control={
            <ToggleGroup
              aria-label={gt`Browser Dock screen edge`}
              disabled={!browserDock.browserDockEnabled}
              value={[browserDock.browserDockPosition]}
              onValueChange={([browserDockPosition]) => {
                if (
                  browserDockPosition == "bottom" ||
                  browserDockPosition == "left" ||
                  browserDockPosition == "right"
                ) {
                  updateBrowserDock({ browserDockPosition });
                }
              }}
            >
              <ToggleGroupItem value="bottom">{gt`Bottom`}</ToggleGroupItem>
              <ToggleGroupItem value="left">{gt`Left`}</ToggleGroupItem>
              <ToggleGroupItem value="right">{gt`Right`}</ToggleGroupItem>
            </ToggleGroup>
          }
        />
        <Toggle
          label={gt`Auto-show during browser sessions`}
          description={gt`Automatically appear when a bot browser session or takeover request is active.`}
          checked={browserDock.browserDockAutoShow}
          change={(browserDockAutoShow) => updateBrowserDock({ browserDockAutoShow })}
        />
      </SettingsSection>
    </>
  );
}

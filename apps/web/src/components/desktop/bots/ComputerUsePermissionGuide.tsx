import { ArrowUpIcon, MonitorIcon } from "lucide-react";
import { useEffect, useState } from "react";

export interface ComputerUsePermissionAppInfo {
  readonly name: string;
  readonly iconDataUrl: string | null;
}

export interface ComputerUsePermissionGuideProps {
  readonly iconDataUrl?: string | null | undefined;
  readonly loadPermissionApp?: (() => Promise<ComputerUsePermissionAppInfo | null>) | undefined;
}

export function ComputerUsePermissionGuide({
  iconDataUrl,
  loadPermissionApp,
}: ComputerUsePermissionGuideProps) {
  const [loadedIcon, setLoadedIcon] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch host application icon once from desktop bridge when no icon prop is provided.
  useEffect(() => {
    if (iconDataUrl !== undefined || !loadPermissionApp) return;
    let active = true;
    void loadPermissionApp()
      .then((app) => {
        if (active) setLoadedIcon(app?.iconDataUrl ?? null);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [iconDataUrl, loadPermissionApp]);

  const resolvedIcon = iconDataUrl !== undefined ? iconDataUrl : loadedIcon;

  return (
    <div
      className="pointer-events-none flex h-full w-full flex-col items-center justify-between p-4 select-none"
      aria-hidden="true"
    >
      <div className="h-14 w-full max-w-sm rounded-xl border-2 border-dashed border-primary/70 bg-primary/10 shadow-sm" />
      <div className="relative flex flex-1 flex-col items-center justify-center gap-2 py-3">
        <ArrowUpIcon className="size-5 text-primary" aria-hidden="true" />
        <div className="h-16 w-0.5 rounded-full bg-gradient-to-t from-primary/20 to-primary/80" />
        <div className="flex size-12 items-center justify-center rounded-2xl border border-border/80 bg-background/95 shadow-lg">
          {resolvedIcon ? (
            <img src={resolvedIcon} alt="" className="size-8 rounded-lg object-contain" />
          ) : (
            <MonitorIcon className="size-6 text-foreground" aria-hidden="true" />
          )}
        </div>
      </div>
    </div>
  );
}

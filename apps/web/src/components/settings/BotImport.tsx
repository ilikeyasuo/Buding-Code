import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { AuthProvidersManageScope } from "@t3tools/contracts";
import { BotImportSession } from "@t3tools/shared/openbotImport";
import { msg, T, useGT, useMessages } from "gt-react";
import { ArrowLeftRightIcon, FolderOpenIcon } from "lucide-react";
import { useRef, useState, useSyncExternalStore } from "react";

import { desktopLocalBackendId } from "../../connection/desktopLocal";
import type { EnvironmentPresentation } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";

export function BotImport({
  environment,
  openBot,
}: {
  environment: EnvironmentPresentation;
  openBot: (id: string) => void;
}) {
  const environmentId = environment.environmentId;
  const picker = window.desktopBridge?.pickFolder;
  const targetEnvironmentId = picker ? desktopLocalBackendId(environment.entry.target) : null;
  const hasNativePicker = Boolean(picker && targetEnvironmentId != null);
  const canManageProviders = useEnvironmentScope(environmentId, AuthProvidersManageScope);
  const gt = useGT();
  const m = useMessages();
  const fileInput = useRef<HTMLInputElement>(null);
  const [manualPath, setManualPath] = useState("");
  const [manualPathOpen, setManualPathOpen] = useState(false);
  const allowed = useAtomValue(serverEnvironment.openBotImport.permissionAtom(environmentId));
  const request = useAtomCommand(serverEnvironment.openBotImport);
  const [session] = useState(
    () =>
      new BotImportSession(async (input) => {
        const result = await request({ environmentId, input });
        return result._tag == "Success" ? result.value : null;
      }),
  );
  const page = useSyncExternalStore(session.subscribe, session.snapshot);
  if (!allowed) return null;

  const chooseFolderButtonKey = "button/" + m(msg("Choose the Hermes folder"));
  const chooseAnotherFolderButtonKey = "button/" + m(msg("Choose another folder"));
  const hermesDefaultHome =
    page._tag === "hermesReview"
      ? page.preview.home
      : page._tag === "hermesMissing"
        ? page.home
        : null;

  const items = session.items(page, m, {
    canManageProviders,
    openBot,
    pickHermesFolder: hasNativePicker
      ? (home) =>
          picker!({
            initialPath: home,
            targetEnvironmentId: targetEnvironmentId!,
            showHiddenFiles: true,
          })
      : async () => manualPath.trim() || null,
  });

  const submitManualPath = (runPick: () => void) => {
    const trimmed = manualPath.trim();
    if (!trimmed) return;
    setManualPathOpen(false);
    runPick();
  };

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 p-3">
      {page._tag == "idle" || page._tag == "error" || page._tag == "review" ? (
        <>
          <input
            hidden
            ref={fileInput}
            type="file"
            accept=".zip,application/zip"
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (file)
                void session.choose(async () => ({
                  size: file.size,
                  read: async (offset, length) =>
                    new Uint8Array(await file.slice(offset, offset + length).arrayBuffer()),
                }));
            }}
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => fileInput.current?.click()}
          >
            {page._tag == "review" ? <T>Choose file</T> : <T>Import bots from ZIP</T>}
          </Button>
        </>
      ) : null}
      {items.map((item) => {
        if (item.kind == "note")
          return (
            <p className="w-full text-xs text-muted-foreground wrap-anywhere" key={item.key}>
              {item.label}
            </p>
          );
        if (item.kind == "choice")
          return (
            <label
              key={item.key}
              className="flex w-full cursor-pointer items-start gap-2 rounded-lg border p-3 has-disabled:opacity-60"
            >
              <Checkbox
                checked={item.checked}
                disabled={item.disabled}
                onCheckedChange={item.run}
                aria-label={item.label}
              />
              <span className="min-w-0 text-sm wrap-anywhere">
                {item.label}
                <span className="block text-xs whitespace-pre-wrap text-muted-foreground">
                  {item.detail}
                </span>
              </span>
            </label>
          );
        if (
          !hasNativePicker &&
          (item.key === chooseFolderButtonKey || item.key === chooseAnotherFolderButtonKey)
        ) {
          const showInlineInput = item.key === chooseFolderButtonKey || manualPathOpen;
          if (!showInlineInput) {
            return (
              <Button
                key={item.key}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  if (!manualPath && hermesDefaultHome) setManualPath(hermesDefaultHome);
                  setManualPathOpen(true);
                }}
              >
                <FolderOpenIcon className="size-3.5" aria-hidden />
                {item.label}
              </Button>
            );
          }
          return (
            <form
              key={item.key}
              className="flex w-full flex-wrap items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                submitManualPath(item.run);
              }}
            >
              <div className="min-w-56 flex-1">
                <Input
                  size="compact"
                  value={manualPath}
                  onChange={(event) => setManualPath(event.target.value)}
                  placeholder={
                    hermesDefaultHome
                      ? gt`Server Hermes directory (e.g. ${{ path: hermesDefaultHome }})`
                      : gt`Server Hermes directory path (e.g. ~/.hermes)`
                  }
                  aria-label={gt`Server Hermes directory path`}
                />
              </div>
              <Button type="submit" size="sm" variant="outline" disabled={!manualPath.trim()}>
                <FolderOpenIcon className="size-3.5" aria-hidden />
                <T>Load folder</T>
              </Button>
              {item.key === chooseAnotherFolderButtonKey ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setManualPathOpen(false)}
                >
                  <T>Cancel</T>
                </Button>
              ) : null}
            </form>
          );
        }
        return (
          <Button
            key={item.key}
            type="button"
            variant={item.primary ? "default" : "outline"}
            size="sm"
            disabled={item.disabled}
            onClick={item.run}
          >
            {item.label}
          </Button>
        );
      })}
      {page._tag == "idle" || page._tag == "error" ? (
        <Button
          size="sm"
          variant="outline"
          render={
            <Link
              to="/settings/maintenance"
              search={{ machine: environmentId }}
              hash="instance-transfer"
            />
          }
        >
          <ArrowLeftRightIcon className="size-3.5" aria-hidden />
          <T>Transfer from another computer</T>
        </Button>
      ) : null}
    </div>
  );
}

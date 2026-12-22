import { T, useGT } from "gt-react";
import { ImageIcon, XIcon } from "lucide-react";

import {
  clearChatVisualBackdrop,
  setChatVisualBackdrop,
  useChatVisualBackdrop,
} from "../../../lib/chatVisualBackdrop";
import { Button } from "../../ui/button";
import { toastManager } from "../../ui/toast";

function isImageSource(src: string): boolean {
  return (
    src.startsWith("data:image/") || /\.(?:png|jpe?g|gif|webp|avif|svg)(?:[?#].*)?$/iu.test(src)
  );
}

export function ChatVisualBackdropLayer() {
  const gt = useGT();
  const backdrop = useChatVisualBackdrop();

  if (!backdrop) return null;

  const handleRemove = () => {
    const previous = backdrop;
    clearChatVisualBackdrop();
    const toastId = toastManager.add({
      type: "info",
      title: gt`Chat backdrop removed`,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          toastManager.close(toastId);
          setChatVisualBackdrop(previous);
        },
      },
    });
  };

  return (
    <>
      <div
        aria-hidden
        data-chat-visual-backdrop="true"
        className="pointer-events-none absolute inset-0 z-0 overflow-hidden select-none"
      >
        {backdrop.html ? (
          <iframe
            title={backdrop.title || gt`Chat backdrop`}
            sandbox=""
            tabIndex={-1}
            srcDoc={backdrop.html}
            className="h-full w-full border-0 opacity-20 dark:opacity-15"
          />
        ) : backdrop.src ? (
          isImageSource(backdrop.src) ? (
            <img
              src={backdrop.src}
              alt=""
              className="h-full w-full object-cover opacity-20 dark:opacity-15"
            />
          ) : (
            <iframe
              title={backdrop.title || gt`Chat backdrop`}
              sandbox=""
              tabIndex={-1}
              src={backdrop.src}
              className="h-full w-full border-0 opacity-20 dark:opacity-15"
            />
          )
        ) : null}
        <div className="absolute inset-0 bg-gradient-to-b from-background/55 via-background/70 to-background/85" />
      </div>
      <div className="pointer-events-none absolute top-2 right-3 z-20 flex items-center">
        <div className="pointer-events-auto flex items-center gap-1.5 rounded-full border border-border/70 bg-background/85 py-0.5 ps-2.5 pe-1 text-xs text-muted-foreground shadow-xs backdrop-blur-xs">
          <ImageIcon className="size-3 shrink-0" aria-hidden />
          <span className="max-w-36 truncate">
            {backdrop.title ? backdrop.title : <T>Chat backdrop</T>}
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Remove chat backdrop`}
            title={gt`Remove chat backdrop`}
            onClick={handleRemove}
          >
            <XIcon className="size-3" aria-hidden />
          </Button>
        </div>
      </div>
    </>
  );
}

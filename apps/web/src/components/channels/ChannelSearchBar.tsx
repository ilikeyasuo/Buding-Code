import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, SearchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";

import { findStepFromShortcut } from "../../keybindings";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { InputGroup, InputGroupAddon, InputGroupInput } from "../ui/input-group";

export interface ChannelSearchBarProps {
  readonly open: boolean;
  readonly query: string;
  readonly currentIndex: number;
  readonly totalMatches: number;
  readonly focusRequestId: number;
  readonly onQueryChange: (query: string) => void;
  readonly onPrevious: () => void;
  readonly onNext: () => void;
  readonly onClose: () => void;
}

export function ChannelSearchBar(props: ChannelSearchBarProps) {
  const gt = useGT();
  const inputRef = useRef<HTMLInputElement | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- focuses and selects the search input when opened or when Cmd/Ctrl+F fires again
  useEffect(() => {
    if (!props.open) return;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- focusRequestId bumps on every Cmd/Ctrl+F press to refocus an already-open bar
    props.focusRequestId,
    props.open,
  ]);

  if (!props.open) return null;

  const hasQuery = props.query.trim().length > 0;
  const noResults = hasQuery && props.totalMatches === 0;
  const position =
    props.totalMatches > 0
      ? `${props.currentIndex + 1} / ${props.totalMatches}`
      : hasQuery
        ? "0 / 0"
        : "";

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      props.onClose();
      return;
    }
    const step =
      event.key === "Enter" ? (event.shiftKey ? -1 : 1) : findStepFromShortcut(event.nativeEvent);
    if (step === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (props.totalMatches === 0) return;
    if (step === -1) props.onPrevious();
    else props.onNext();
  };

  return (
    <div
      data-channel-search-bar="true"
      className="absolute top-3 right-3 z-30 w-[min(22rem,calc(100%-1.5rem))] transition-opacity duration-150 ease-out starting:opacity-0 motion-reduce:transition-none"
    >
      <InputGroup
        variant="popover"
        size="lg"
        role="search"
        aria-label={gt`Search conversation`}
        className="w-full"
        onContextMenu={(event) => event.stopPropagation()}
      >
        <InputGroupAddon align="inline-start">
          <SearchIcon aria-hidden />
        </InputGroupAddon>
        <InputGroupInput
          ref={inputRef}
          type="search"
          size="sm"
          value={props.query}
          aria-label={gt`Search messages`}
          placeholder={gt`Search messages`}
          maxLength={200}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          onChange={(event) => props.onQueryChange(event.target.value)}
          onKeyDown={handleKeyDown}
        />
        <InputGroupAddon align="inline-end" inset="pill">
          <span
            aria-live="polite"
            aria-atomic="true"
            className={cn(
              "min-w-10 text-center text-xs tabular-nums",
              noResults ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {position}
          </span>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Previous match`}
            disabled={props.totalMatches === 0}
            onClick={props.onPrevious}
          >
            <ChevronUpIcon aria-hidden />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Next match`}
            disabled={props.totalMatches === 0}
            onClick={props.onNext}
          >
            <ChevronDownIcon aria-hidden />
          </Button>
          <Button
            type="button"
            size="icon-xs"
            variant="ghost"
            aria-label={gt`Close conversation search`}
            onClick={props.onClose}
          >
            <XIcon aria-hidden />
          </Button>
        </InputGroupAddon>
      </InputGroup>
    </div>
  );
}

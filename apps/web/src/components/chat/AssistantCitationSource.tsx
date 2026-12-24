import type { LegendListRef } from "@legendapp/list/react";
import type { AssistantCitation } from "@t3tools/contracts/assistantCitations";
import type { MessageId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type M, useMessages, msg } from "gt-react";
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import {
  resolveAssistantCitationRange,
  type AssistantCitationSourceAnchor,
} from "~/lib/assistantTextSelection";
import { toastManager } from "../ui/toast";
import { observeResize } from "~/lib/observeResize";

export const CITATION_PULSE_DURATION_MS = 650;
export const CITATION_HIGHLIGHT_HOLD_MS = 1575;
export const CITATION_HIGHLIGHT_FADE_MS = 450;
export const CITATION_HIGHLIGHT_TOTAL_MS =
  1.5 * CITATION_PULSE_DURATION_MS + CITATION_HIGHLIGHT_HOLD_MS + CITATION_HIGHLIGHT_FADE_MS;
export const CITATION_HIGHLIGHT_OPACITY = "--assistant-citation-highlight-opacity";
export const CITATION_HIGHLIGHT_PEAK = 1;
export const CITATION_WHOLE_MESSAGE_HIGHLIGHT_PEAK = 0.16;
const CITATION_HIGHLIGHT_NAME = "t3-assistant-citation";
const CITATION_PULSE_ANIMATION_ID = "t3-assistant-citation-pulse";
const COMMENT_HIGHLIGHT_NAME = "t3-assistant-citation-comment";
/** The body belongs to this window. A pop-out mirrors the main window's root attributes. */
const COMMENT_HIGHLIGHT_MARKER = "data-citation-comment-highlights";

export function citationTopInset(viewportHeight: number): number {
  return Math.min(120, viewportHeight / 3);
}

export function focusCitationTargetIfIdle(element: HTMLElement): void {
  // Screen readers follow focus, not scroll; leave someone already typing alone.
  const active = element.ownerDocument.activeElement;
  if (
    !(active instanceof HTMLElement) ||
    !(active.isContentEditable || active.matches("input, textarea, select"))
  ) {
    element.focus({ preventScroll: true });
  }
}

export function startCitationHighlightPulse(
  element: HTMLElement,
  {
    reducedMotion,
    peak = CITATION_HIGHLIGHT_PEAK,
    startedAt = performance.now(),
    onFinish,
  }: {
    reducedMotion: boolean;
    peak?: number;
    startedAt?: number;
    onFinish?: () => void;
  },
): Animation | null {
  if (typeof element.animate !== "function") return null;
  const at = (milliseconds: number) => milliseconds / CITATION_HIGHLIGHT_TOTAL_MS;
  const holdEnd = at(CITATION_HIGHLIGHT_TOTAL_MS - CITATION_HIGHLIGHT_FADE_MS);
  const animation = element.animate(
    reducedMotion
      ? [
          { offset: 0, [CITATION_HIGHLIGHT_OPACITY]: peak },
          { offset: holdEnd, [CITATION_HIGHLIGHT_OPACITY]: peak },
          { offset: 1, [CITATION_HIGHLIGHT_OPACITY]: 0 },
        ]
      : [
          { offset: 0, [CITATION_HIGHLIGHT_OPACITY]: 0 },
          {
            offset: at(CITATION_PULSE_DURATION_MS * 0.5),
            [CITATION_HIGHLIGHT_OPACITY]: peak,
          },
          { offset: at(CITATION_PULSE_DURATION_MS), [CITATION_HIGHLIGHT_OPACITY]: 0 },
          {
            offset: at(CITATION_PULSE_DURATION_MS * 1.5),
            [CITATION_HIGHLIGHT_OPACITY]: peak,
          },
          { offset: holdEnd, [CITATION_HIGHLIGHT_OPACITY]: peak },
          { offset: 1, [CITATION_HIGHLIGHT_OPACITY]: 0 },
        ],
    { duration: CITATION_HIGHLIGHT_TOTAL_MS, easing: "ease-in-out" },
  );
  animation.id = CITATION_PULSE_ANIMATION_ID;
  animation.currentTime = Math.max(0, performance.now() - startedAt);
  if (onFinish) {
    void animation.finished.then(onFinish, () => {});
  }
  return animation;
}

function findScrollContainer(element: HTMLElement): HTMLElement | null {
  const view = element.ownerDocument.defaultView;
  let parent = element.parentElement;
  while (parent) {
    const overflowY = view?.getComputedStyle(parent).overflowY;
    if (overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay") {
      return parent;
    }
    parent = parent.parentElement;
  }
  return null;
}

export function scrollCitationTargetIntoView({
  target,
  range,
  scrollContainer,
  reducedMotion,
}: {
  target: HTMLElement;
  range?: Range | null | undefined;
  scrollContainer?: HTMLElement | null | undefined;
  reducedMotion: boolean;
}): void {
  const behavior: ScrollBehavior = reducedMotion ? "auto" : "smooth";
  const scrollNode = scrollContainer ?? findScrollContainer(target);
  const rect = (range ?? target).getBoundingClientRect();
  if (scrollNode && scrollNode.clientHeight > 0 && rect.height > 0) {
    const scrollRect = scrollNode.getBoundingClientRect();
    const delta = rect.top - scrollRect.top - citationTopInset(scrollNode.clientHeight);
    if (Math.abs(delta) > 1) {
      scrollNode.scrollTo({
        top: scrollNode.scrollTop + delta,
        behavior,
      });
    }
    return;
  }
  target.scrollIntoView({ block: "nearest", behavior });
}

/**
 * Scrolls to a cited passage or replied message in a standard scrollable timeline and plays the
 * same highlight pulse as Code chat citations.
 */
export function revealCitationTarget({
  target,
  source,
  citation,
  scrollContainer,
  m,
}: {
  target: HTMLElement;
  source?: HTMLElement | null | undefined;
  citation?: AssistantCitation | undefined;
  scrollContainer?: HTMLElement | null | undefined;
  m: M;
}): () => void {
  const view = target.ownerDocument.defaultView ?? window;
  const reducedMotion = view.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const range = citation && source ? resolveAssistantCitationRange(source, citation) : null;

  scrollCitationTargetIntoView({
    target,
    range,
    scrollContainer,
    reducedMotion,
  });
  focusCitationTargetIfIdle(target);

  if (citation && !range) {
    toastManager.add({
      type: "warning",
      title: m(msg("The quoted text has changed")),
      description: m(msg("Showing the source response. The saved quote is unchanged.")),
    });
    return () => {};
  }

  const registry = view.CSS?.highlights;
  let highlighted: Highlight | null = null;
  let selected: { range: Range; snapshot: Range } | null = null;
  let pulseAnimation: Animation | null = null;
  let fallbackTimer: number | null = null;
  let disposed = false;

  const ownsSelection = (selection: Selection | null) =>
    selected !== null &&
    selection?.rangeCount === 1 &&
    selection.getRangeAt(0) === selected.range &&
    selected.range.startContainer === selected.snapshot.startContainer &&
    selected.range.startOffset === selected.snapshot.startOffset &&
    selected.range.endContainer === selected.snapshot.endContainer &&
    selected.range.endOffset === selected.snapshot.endOffset;

  const highlightRoot = range && source ? source : target;
  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (fallbackTimer !== null) {
      view.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    pulseAnimation?.cancel();
    pulseAnimation = null;
    if (highlighted && registry?.get(CITATION_HIGHLIGHT_NAME) === highlighted) {
      registry.delete(CITATION_HIGHLIGHT_NAME);
    }
    highlighted = null;
    const selection = selected ? target.ownerDocument.getSelection() : null;
    if (selected && ownsSelection(selection)) selection?.removeRange(selected.range);
    selected = null;
    delete highlightRoot.dataset.citationHighlighted;
    highlightRoot.style.removeProperty(CITATION_HIGHLIGHT_OPACITY);
    if (!range) highlightRoot.style.removeProperty("background-color");
  };

  if (range) {
    if (view.Highlight && registry) {
      highlighted = new view.Highlight(range);
      registry.set(CITATION_HIGHLIGHT_NAME, highlighted);
      highlightRoot.dataset.citationHighlighted = "true";
    } else {
      const selection = target.ownerDocument.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(range);
        selected = { range: selection.getRangeAt(0), snapshot: range.cloneRange() };
        highlightRoot.dataset.citationHighlighted = "true";
      } else {
        return dispose;
      }
    }
  } else {
    highlightRoot.dataset.citationHighlighted = "true";
    highlightRoot.style.backgroundColor = `color-mix(in oklab, var(--primary) calc(var(${CITATION_HIGHLIGHT_OPACITY}) * 100%), transparent)`;
  }

  const peak = range ? CITATION_HIGHLIGHT_PEAK : CITATION_WHOLE_MESSAGE_HIGHLIGHT_PEAK;
  pulseAnimation = startCitationHighlightPulse(highlightRoot, {
    reducedMotion,
    peak,
    onFinish: dispose,
  });
  if (!pulseAnimation) {
    highlightRoot.style.setProperty(CITATION_HIGHLIGHT_OPACITY, String(peak));
    fallbackTimer = view.setTimeout(dispose, CITATION_HIGHLIGHT_TOTAL_MS);
  }
  return dispose;
}

export function observeAssistantCitationCommentSource({
  anchor,
  citation,
  onUnavailable,
}: {
  anchor: AssistantCitationSourceAnchor;
  citation: AssistantCitation;
  onUnavailable: () => void;
}): () => void {
  const { source, range, viewport } = anchor;
  const view = source.ownerDocument.defaultView;
  const registry = view?.CSS?.highlights;
  const body = source.ownerDocument.body;
  let highlight: Highlight | null = null;
  let stopped = false;
  const observer = new MutationObserver((records) => {
    if (stopped) return;
    const sourceChanged = records.some((record) => source.contains(record.target));
    validate(sourceChanged);
  });
  const dispose = () => {
    if (stopped) return;
    stopped = true;
    observer.disconnect();
    if (!highlight) return;
    highlight.delete(range);
    if (highlight.size === 0 && registry?.get(COMMENT_HIGHLIGHT_NAME) === highlight) {
      registry.delete(COMMENT_HIGHLIGHT_NAME);
      body.removeAttribute(COMMENT_HIGHLIGHT_MARKER);
    }
  };
  const unavailable = () => {
    if (stopped) return;
    dispose();
    onUnavailable();
  };
  const validate = (sourceChanged: boolean): boolean => {
    if (!source.isConnected || !viewport.contains(source)) {
      unavailable();
      return false;
    }
    if (
      sourceChanged ||
      range.collapsed ||
      !source.contains(range.startContainer) ||
      !source.contains(range.endContainer)
    ) {
      const repaired = resolveAssistantCitationRange(source, citation);
      if (!repaired) {
        unavailable();
        return false;
      }
      range.setStart(repaired.startContainer, repaired.startOffset);
      range.setEnd(repaired.endContainer, repaired.endOffset);
    }
    return true;
  };

  if (!validate(false)) return dispose;
  if (view?.Highlight && registry) {
    const existing = registry.get(COMMENT_HIGHLIGHT_NAME);
    highlight = existing ?? new view.Highlight();
    highlight.add(range);
    if (!existing) {
      registry.set(COMMENT_HIGHLIGHT_NAME, highlight);
      body.setAttribute(COMMENT_HIGHLIGHT_MARKER, "");
    }
  }
  observer.observe(viewport, { childList: true, subtree: true, characterData: true });
  return dispose;
}

export interface AssistantCitationRequest {
  citation: AssistantCitation;
  key: string;
}

/** Navigation owns activation state across virtual row remounts. */
export interface AssistantCitationTarget extends AssistantCitationRequest {
  activationRef: RefObject<{
    scrolled: boolean;
    dismissed: boolean;
    cancelScroll?: () => void;
    pulse?: { startedAt: number; reducedMotion: boolean };
  }>;
  onComplete: () => void;
}

function observeAssistantCitationSource(
  {
    root,
    itemKey,
    request,
    list,
  }: {
    root: HTMLElement;
    itemKey: string;
    request: AssistantCitationTarget;
    list: LegendListRef;
  },
  m: M,
) {
  const activation = request.activationRef.current;
  if (activation.dismissed) return;
  const scrollNode = list.getScrollableNode();
  if (!(scrollNode instanceof HTMLElement)) return;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  // The window that shows the quote paints it: a thread pop-out has its own highlight registry.
  const view = root.ownerDocument.defaultView;
  const registry = view?.CSS?.highlights;
  let highlighted: Highlight | null = null;
  let ownedRange: Range | null = null;
  let selected: { range: Range; snapshot: Range } | null = null;
  let frame: number | null = null;
  let scrolling = false;
  let stopped = false;
  let pulseAnimation: Animation | null = null;
  let canReplaceSelection = !activation.scrolled;
  const ownsSelection = (selection: Selection | null) =>
    selected !== null &&
    selection?.rangeCount === 1 &&
    selection.getRangeAt(0) === selected.range &&
    selected.range.startContainer === selected.snapshot.startContainer &&
    selected.range.startOffset === selected.snapshot.startOffset &&
    selected.range.endContainer === selected.snapshot.endContainer &&
    selected.range.endOffset === selected.snapshot.endOffset;
  const clear = () => {
    if (highlighted && registry?.get(CITATION_HIGHLIGHT_NAME) === highlighted) {
      registry.delete(CITATION_HIGHLIGHT_NAME);
    }
    highlighted = null;
    ownedRange = null;
    const selection = selected ? root.ownerDocument.getSelection() : null;
    if (selected && ownsSelection(selection)) selection?.removeRange(selected.range);
    selected = null;
    delete root.dataset.citationHighlighted;
  };
  const finishHighlight = () => {
    if (stopped) return;
    activation.dismissed = true;
    dispose();
  };
  const highlight = () => {
    frame = null;
    if (stopped || activation.dismissed || !root.isConnected || !scrollNode.contains(root)) {
      clear();
      return;
    }
    if (
      activation.pulse &&
      performance.now() - activation.pulse.startedAt >= CITATION_HIGHLIGHT_TOTAL_MS
    ) {
      finishHighlight();
      return;
    }
    const state = list.getState();
    const index = state.indexByKey(itemKey);
    if (index === undefined || !(state.sizeAtIndex(index) > 0)) return;
    const range = resolveAssistantCitationRange(root, request.citation);
    const rect = (range ?? root).getBoundingClientRect();
    if (rect.height <= 0 || scrollNode.clientHeight <= 0) {
      clear();
      return;
    }
    if (!activation.scrolled) {
      if (scrolling) return;
      const scrollRect = scrollNode.getBoundingClientRect();
      const offset = Math.max(
        0,
        Math.min(
          scrollNode.scrollHeight - scrollNode.clientHeight,
          state.scroll + rect.top - scrollRect.top - citationTopInset(scrollNode.clientHeight),
        ),
      );
      if (Math.abs(offset - state.scroll) > 1) {
        scrolling = true;
        void list.scrollToOffset({ offset, animated: !reducedMotion }).then(
          () => {
            scrolling = false;
            if (!stopped && !activation.dismissed) schedule();
          },
          () => {
            scrolling = false;
            if (stopped || activation.dismissed) return;
            activation.dismissed = true;
            clear();
            request.onComplete();
            toastManager.add({
              type: "warning",
              title: m(msg("Could not open the cited response")),
              description: m(msg("Click the citation to try again.")),
            });
          },
        );
        return;
      }
      if (rect.bottom <= scrollRect.top || rect.top >= scrollRect.bottom) return;
      activation.scrolled = true;
      request.onComplete();
      focusCitationTargetIfIdle(root);
      if (!range) {
        toastManager.add({
          type: "warning",
          title: m(msg("The quoted text has changed")),
          description: m(msg("Showing the source response. The saved quote is unchanged.")),
        });
      }
    }
    if (!range) {
      finishHighlight();
      return;
    }
    if (view?.Highlight && registry) {
      highlighted = new view.Highlight(range);
      registry.set(CITATION_HIGHLIGHT_NAME, highlighted);
      ownedRange = range;
      root.dataset.citationHighlighted = "true";
    } else {
      const selection = root.ownerDocument.getSelection();
      if (selection && (canReplaceSelection || ownsSelection(selection))) {
        selection.removeAllRanges();
        selection.addRange(range);
        selected = { range: selection.getRangeAt(0), snapshot: range.cloneRange() };
        canReplaceSelection = false;
        ownedRange = range;
        root.dataset.citationHighlighted = "true";
      } else {
        finishHighlight();
        return;
      }
    }
    if (!pulseAnimation) {
      const pulse = (activation.pulse ??= {
        startedAt: performance.now(),
        reducedMotion,
      });
      pulseAnimation = startCitationHighlightPulse(root, {
        reducedMotion: pulse.reducedMotion,
        startedAt: pulse.startedAt,
        onFinish: finishHighlight,
      });
    }
  };
  const schedule = () => {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = requestAnimationFrame(highlight);
  };
  const observer = new MutationObserver((records) => {
    const rangeMoved =
      ownedRange !== null &&
      (ownedRange.collapsed ||
        !root.contains(ownedRange.startContainer) ||
        !root.contains(ownedRange.endContainer));
    if (rangeMoved) {
      canReplaceSelection ||= selected !== null && ownsSelection(root.ownerDocument.getSelection());
      clear();
    }
    if (
      rangeMoved ||
      records.some(
        (record) =>
          root.contains(record.target) ||
          [...record.addedNodes, ...record.removedNodes].some((node) => node.contains(root)),
      )
    ) {
      schedule();
    }
  });
  observer.observe(scrollNode, { childList: true, characterData: true, subtree: true });
  const stopObservingResize = observeResize([root, scrollNode], schedule);
  const state = list.getState();
  const unsubscribe = [
    state.listenToPosition(itemKey, schedule),
    state.listen("totalSize", schedule),
    state.listen("headerSize", schedule),
  ];
  const cancelScroll = () => {
    if (scrolling) {
      scrolling = false;
      void list.scrollToOffset({
        // Legend may defer reading the offset until after the user scrolls.
        get offset() {
          return scrollNode.scrollTop;
        },
        animated: false,
      });
    }
  };
  activation.cancelScroll = cancelScroll;
  schedule();
  const dispose = () => {
    if (stopped) return;
    stopped = true;
    cancelScroll();
    pulseAnimation?.cancel();
    if (frame !== null) cancelAnimationFrame(frame);
    observer.disconnect();
    stopObservingResize();
    for (const stop of unsubscribe) stop();
    if (activation.cancelScroll === cancelScroll) delete activation.cancelScroll;
    clear();
  };
  return dispose;
}

export function AssistantCitationSource({
  messageId,
  threadRef,
  itemKey,
  request,
  listRef,
  children,
}: {
  messageId: MessageId;
  threadRef?: ScopedThreadRef;
  itemKey: string;
  request: AssistantCitationTarget | null;
  listRef: RefObject<LegendListRef | null>;
  children: ReactNode;
}) {
  const m = useMessages();
  const rootRef = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes this message's DOM for a citation reveal request and scrolls the LegendList to it
  useEffect(() => {
    const root = rootRef.current;
    const list = listRef.current;
    if (!root || !list || !request || request.citation.messageId !== messageId) return;
    return observeAssistantCitationSource({ root, itemKey, request, list }, m);
  }, [itemKey, listRef, messageId, request, m]);

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      className="outline-none"
      data-assistant-citation-source={messageId}
      data-assistant-citation-environment={threadRef?.environmentId}
      data-assistant-citation-thread={threadRef?.threadId}
    >
      {children}
    </div>
  );
}

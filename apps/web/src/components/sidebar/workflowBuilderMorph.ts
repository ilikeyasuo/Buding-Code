import type { WorkflowGraph } from "@t3tools/shared/openbotWorkflows";
import { getOpenBotPreference } from "../../lib/openbotPreferencesStore";

export interface Spring {
  readonly response: number;
  readonly dampingFraction: number;
}

export interface BoxSize {
  readonly width: number;
  readonly height: number;
}

export interface MorphGoal {
  readonly width: number;
  readonly covers: boolean;
}

export interface GraphLayoutSnapshot {
  readonly nodes: ReadonlyMap<string, { readonly x: number; readonly y: number }>;
  readonly edgeIds: ReadonlySet<string>;
}

export const GROW: Spring = { response: 0.3, dampingFraction: 0.9 };
export const SHRINK: Spring = { response: 0.26, dampingFraction: 1 };
export const CONTENT_SPRING: Spring = { response: 0.34, dampingFraction: 0.88 };
export const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

const FADE_SHARE = 0.35;
const FADE_IN_DELAY = 0.2;
const SETTLE_SHIFT = 8;

const px = (value: number) => `${value}px`;
const ms = (spring: Spring) => spring.response * 1000;
const mix = (from: number, to: number, progress: number) => from + (to - from) * progress;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function isWorkflowMotionEnabled(ownerWindow?: Window | null): boolean {
  if (!getOpenBotPreference("iconAnimations")) return false;
  const target = ownerWindow ?? (typeof window !== "undefined" ? window : null);
  if (!target || typeof target.matchMedia !== "function") return true;
  return !target.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function springProgress(time: number, spring: Spring): number {
  const angularFrequency = (2 * Math.PI) / spring.response;
  const damping = spring.dampingFraction;
  if (damping === 1) {
    const phase = angularFrequency * time;
    return 1 - Math.exp(-phase) * (1 + phase);
  }
  const dampedFrequency = angularFrequency * Math.sqrt(1 - damping * damping);
  const envelope = Math.exp(-damping * angularFrequency * time);
  const phase = dampedFrequency * time;
  return (
    1 -
    envelope * (Math.cos(phase) + (damping * Math.sin(phase)) / Math.sqrt(1 - damping * damping))
  );
}

export function springKeyframes(
  spring: Spring,
  frame: (progress: number) => Keyframe,
  sampleCount = 24,
): Keyframe[] {
  const finalProgress = springProgress(spring.response, spring);
  return Array.from({ length: sampleCount + 1 }, (_, index) => {
    const offset = index / sampleCount;
    const rawProgress = springProgress(offset * spring.response, spring);
    const progress = index === sampleCount ? 1 : rawProgress / finalProgress;
    return { ...frame(progress), offset };
  });
}

function safeAnimate(
  element: Element,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
): Animation | null {
  if (typeof element.animate !== "function") return null;
  return element.animate(keyframes, options);
}

export function contentIn(
  element: HTMLElement,
  delay = 0,
  motion: (rest: number) => string = (rest) => `scale(${1 - 0.04 * rest})`,
): Animation | null {
  return safeAnimate(
    element,
    springKeyframes(CONTENT_SPRING, (progress) => ({
      opacity: clamp(progress * 1.5, 0, 1),
      filter: `blur(${Math.max(0, 4 * (1 - progress))}px)`,
      transform: motion(1 - progress),
    })),
    { duration: ms(CONTENT_SPRING), delay, easing: "linear", fill: "backwards" },
  );
}

function sizeOf(element: Element): BoxSize {
  const { width, height } = element.getBoundingClientRect();
  return { width, height };
}

function bodyParts(box: HTMLElement): HTMLElement[] {
  return [...box.querySelectorAll<HTMLElement>("[data-wfb-body]")];
}

function headerOf(box: HTMLElement): HTMLElement | null {
  return box.querySelector<HTMLElement>("[data-wfb-header]");
}

function fadeOut(element: Element, spring: Spring): Animation | null {
  return safeAnimate(element, [{ opacity: 1 }, { opacity: 0 }], {
    duration: ms(spring) * FADE_SHARE,
    easing: EASE_OUT,
    fill: "forwards",
  });
}

export function createPanelMorph(onGoal: () => void) {
  let running: Animation[] = [];
  let goal: MorphGoal | undefined;
  let full: BoxSize | undefined;

  const track = (animation: Animation | null) => {
    if (animation) running.push(animation);
    return animation;
  };

  const release = (box: HTMLElement) => {
    for (const animation of running) animation.cancel();
    running = [];
    delete box.dataset.morphing;
    box.style.removeProperty("--wfb-morph-width");
    box.style.removeProperty("--wfb-morph-height");
  };

  const settle = (box: HTMLElement) => {
    release(box);
    goal = undefined;
    onGoal();
  };

  const size = (box: HTMLElement, from: BoxSize, to: BoxSize, spring: Spring) => {
    const open = full ?? (to.height >= from.height ? to : from);
    box.dataset.morphing = "";
    box.style.setProperty("--wfb-morph-width", px(open.width));
    box.style.setProperty("--wfb-morph-height", px(open.height));
    return track(
      safeAnimate(
        box,
        springKeyframes(spring, (progress) => ({
          width: px(mix(from.width, to.width, progress)),
          height: px(mix(from.height, to.height, progress)),
        })),
        { duration: ms(spring), easing: "linear", fill: "none" },
      ),
    );
  };

  const remember = (box: HTMLElement) => {
    if (!box.hasAttribute("data-minimized") && !box.hasAttribute("data-morphing")) {
      full = sizeOf(box);
    }
  };

  return {
    goal: () => goal,

    remember,

    enter(box: HTMLElement) {
      remember(box);
      if (!isWorkflowMotionEnabled(box.ownerDocument.defaultView)) return;
      for (const animation of running) animation.cancel();
      running = [];
      track(
        safeAnimate(
          box,
          [
            { opacity: 0, translate: `0 ${px(SETTLE_SHIFT)}` },
            { opacity: 1, translate: "0 0" },
          ],
          {
            duration: ms(SHRINK),
            easing: EASE_OUT,
          },
        ),
      );
    },

    resize(box: HTMLElement, change: () => void) {
      const from = sizeOf(box);
      remember(box);
      release(box);
      change();
      const to = sizeOf(box);
      const opening = !box.hasAttribute("data-minimized");
      if (opening) full = to;
      if (
        !isWorkflowMotionEnabled(box.ownerDocument.defaultView) ||
        (from.width === to.width && from.height === to.height)
      ) {
        settle(box);
        return;
      }
      goal = { width: to.width, covers: opening };
      onGoal();
      const spring = opening ? GROW : SHRINK;
      const sizing = size(box, from, to, spring);
      const header = headerOf(box);
      if (header) track(contentIn(header, opening ? 0 : ms(spring) * FADE_SHARE * 0.5));
      for (const part of bodyParts(box)) {
        if (opening) track(contentIn(part, ms(spring) * FADE_IN_DELAY));
        else track(fadeOut(part, spring));
      }
      if (!sizing) {
        settle(box);
        return;
      }
      sizing.addEventListener("finish", () => {
        if (running.includes(sizing)) settle(box);
      });
    },

    dispose(box: HTMLElement | undefined | null) {
      for (const animation of running) animation.cancel();
      running = [];
      goal = undefined;
      if (box) release(box);
    },
  };
}

export function captureGraphLayout(graph: WorkflowGraph): GraphLayoutSnapshot {
  const nodes = new Map<string, { readonly x: number; readonly y: number }>();
  for (const node of graph.nodes) {
    nodes.set(node.id, { x: node.at.x, y: node.at.y });
  }
  const edgeIds = new Set(graph.edges.map((edge) => edge.id));
  return { nodes, edgeIds };
}

/**
 * Runs one-shot spring WAAPI transitions on moved/added/updated workflow nodes
 * and newly connected edges after an AI builder edit. Returns a dispose callback
 * that cancels any in-flight animations.
 */
export function animateGraphMorph(
  stage: HTMLElement,
  previous: GraphLayoutSnapshot,
  nextGraph: WorkflowGraph,
  highlightedNodeIds?: ReadonlySet<string>,
): () => void {
  if (!isWorkflowMotionEnabled(stage.ownerDocument.defaultView)) {
    return () => {};
  }

  const animations: Animation[] = [];
  const track = (animation: Animation | null) => {
    if (animation) animations.push(animation);
  };

  for (const node of nextGraph.nodes) {
    const element = stage.querySelector<HTMLElement>(`[data-node="${CSS.escape(node.id)}"]`);
    if (!element) continue;
    const before = previous.nodes.get(node.id);
    if (!before) {
      track(
        safeAnimate(
          element,
          springKeyframes(GROW, (progress) => ({
            opacity: clamp(progress * 1.4, 0, 1),
            transform: `translateY(${mix(SETTLE_SHIFT, 0, progress)}px) scale(${mix(0.9, 1, progress)})`,
          })),
          { duration: ms(GROW), easing: "linear", fill: "none" },
        ),
      );
      continue;
    }

    const dx = before.x - node.at.x;
    const dy = before.y - node.at.y;
    if (Math.abs(dx) > 0.5 || Math.abs(dy) > 0.5) {
      track(
        safeAnimate(
          element,
          springKeyframes(GROW, (progress) => ({
            transform: `translate(${mix(dx, 0, progress)}px, ${mix(dy, 0, progress)}px)`,
          })),
          { duration: ms(GROW), easing: "linear", fill: "none" },
        ),
      );
    } else if (highlightedNodeIds?.has(node.id)) {
      track(
        safeAnimate(
          element,
          [
            { transform: "scale(1)" },
            { transform: "scale(1.028)", offset: 0.42 },
            { transform: "scale(1)" },
          ],
          { duration: 320, easing: EASE_OUT, fill: "none" },
        ),
      );
    }
  }

  for (const edge of nextGraph.edges) {
    if (previous.edgeIds.has(edge.id)) continue;
    const path = stage.querySelector<SVGPathElement>(`[data-edge-line="${CSS.escape(edge.id)}"]`);
    if (!path) continue;
    const length = typeof path.getTotalLength === "function" ? path.getTotalLength() : 0;
    if (length > 1) {
      track(
        safeAnimate(
          path,
          [
            { strokeDasharray: `${length} ${length}`, strokeDashoffset: length, opacity: 0.2 },
            { strokeDasharray: `${length} ${length}`, strokeDashoffset: 0, opacity: 1 },
          ],
          { duration: 320, easing: EASE_OUT, fill: "none" },
        ),
      );
    } else {
      track(
        safeAnimate(path, [{ opacity: 0 }, { opacity: 1 }], {
          duration: 240,
          easing: EASE_OUT,
          fill: "none",
        }),
      );
    }
  }

  return () => {
    for (const animation of animations) animation.cancel();
  };
}

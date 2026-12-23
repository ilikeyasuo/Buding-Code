import { useEffect, useRef, useState } from "react";
import { useOpenBotPreference } from "../../lib/openbotPreferencesStore";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { cn } from "../../lib/utils";

const CONFETTI_PIECES = 56;
const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

const PIECE_TONES = [
  "bg-primary",
  "bg-success",
  "bg-warning",
  "bg-destructive",
  "bg-info",
] as const;

interface ConfettiPiece {
  readonly index: number;
  readonly dx: number;
  readonly dy: number;
  readonly spin: number;
  readonly delay: number;
  readonly duration: number;
  readonly toneClass: string;
  readonly round: boolean;
}

function seededUnit(seed: number): number {
  const x = Math.sin(seed * 12.9898 + 78.233) * 43758.5453;
  return x - Math.floor(x);
}

function createConfettiPieces(burstKey: number): ConfettiPiece[] {
  return Array.from({ length: CONFETTI_PIECES }, (_, index) => {
    const s1 = seededUnit(burstKey * 97 + index * 3 + 1);
    const s2 = seededUnit(burstKey * 97 + index * 3 + 2);
    const s3 = seededUnit(burstKey * 97 + index * 3 + 3);
    const s4 = seededUnit(burstKey * 97 + index * 3 + 4);
    const s5 = seededUnit(burstKey * 97 + index * 3 + 5);
    const angle = (index / CONFETTI_PIECES) * Math.PI * 2 + s1 * 0.4;
    const reach = 120 + s2 * 170;
    return {
      index,
      dx: Math.cos(angle) * reach,
      dy: Math.sin(angle) * reach * 0.7 - 80,
      spin: Math.round(s3 * 720 - 360),
      delay: Math.round(s4 * 120),
      duration: Math.round(1_300 + s5 * 700),
      toneClass: PIECE_TONES[index % PIECE_TONES.length] ?? PIECE_TONES[0],
      round: index % 3 === 2,
    };
  });
}

function prefersReducedMotion(ownerWindow: Window): boolean {
  return (
    typeof ownerWindow.matchMedia === "function" &&
    ownerWindow.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export function ConfettiBurst({
  origin,
  burstKey,
}: {
  readonly origin?: Element | null;
  readonly burstKey: number;
}) {
  const ownerWindow = useOwnerWindow();
  const iconAnimations = useOpenBotPreference("iconAnimations");
  const containerRef = useRef<HTMLDivElement>(null);
  const [doneForKey, setDoneForKey] = useState<number | null>(null);
  const enabled = iconAnimations && !prefersReducedMotion(ownerWindow);

  const pieces = enabled && doneForKey !== burstKey ? createConfettiPieces(burstKey) : [];

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Run a one-shot WAAPI confetti burst from the anchor origin and unmount once finished.
  useEffect(() => {
    if (!enabled || doneForKey === burstKey) return;
    const container = containerRef.current;
    if (!container) return;

    const parentBox = container.getBoundingClientRect();
    const anchorBox = origin?.getBoundingClientRect();
    const originX = anchorBox
      ? anchorBox.left + anchorBox.width / 2 - parentBox.left
      : parentBox.width / 2;
    const originY = anchorBox
      ? anchorBox.top + anchorBox.height / 2 - parentBox.top
      : parentBox.height / 3;

    const elements = container.querySelectorAll<HTMLElement>("[data-confetti-piece]");
    const animations: Animation[] = [];
    let longestEnd = 0;

    elements.forEach((element, idx) => {
      const piece = pieces[idx];
      if (!piece) return;
      element.style.left = `${originX}px`;
      element.style.top = `${originY}px`;
      if (typeof element.animate !== "function") return;
      const animation = element.animate(
        [
          {
            opacity: 1,
            transform: "translate(-50%, -50%) scale(0.3) rotate(0deg)",
          },
          {
            opacity: 1,
            offset: 0.3,
            transform: `translate(calc(-50% + ${piece.dx}px), calc(-50% + ${piece.dy}px)) rotate(${piece.spin / 2}deg) scale(1)`,
          },
          {
            opacity: 0,
            transform: `translate(calc(-50% + ${piece.dx * 1.15}px), calc(-50% + ${piece.dy + 340}px)) rotate(${piece.spin}deg) scale(0.9)`,
          },
        ],
        {
          duration: piece.duration,
          delay: piece.delay,
          easing: EASE_OUT,
          fill: "both",
          iterations: 1,
        },
      );
      animations.push(animation);
      longestEnd = Math.max(longestEnd, piece.delay + piece.duration);
    });

    const timer = ownerWindow.setTimeout(() => {
      setDoneForKey(burstKey);
    }, longestEnd + 80);

    return () => {
      ownerWindow.clearTimeout(timer);
      for (const animation of animations) animation.cancel();
    };
  }, [burstKey, doneForKey, enabled, origin, ownerWindow, pieces]);

  if (!enabled || doneForKey === burstKey) return null;

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 z-10 overflow-hidden"
    >
      {pieces.map((piece) => (
        <span
          key={piece.index}
          data-confetti-piece=""
          className={cn(
            "absolute opacity-0",
            piece.toneClass,
            piece.round ? "size-2 rounded-full" : "h-3 w-1.5 rounded-xs",
          )}
        />
      ))}
    </div>
  );
}

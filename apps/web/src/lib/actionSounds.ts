import {
  type ActionSoundTheme,
  useBotNotificationMatrixStore,
} from "../botNotificationMatrixStore";

export type ActionSoundName = "tap" | "toggle" | "navigate" | "success" | "close";

interface ToneStep {
  readonly frequency: number;
  readonly endFrequency?: number;
  readonly type: OscillatorType;
  readonly durationSec: number;
  readonly delaySec?: number;
  readonly gain: number;
}

const MIN_INTERVAL_MS = 32;

let sharedAudioContext: AudioContext | null = null;
let lastPlayedAt = 0;

function getAudioContext(): AudioContext | null {
  if (typeof window === "undefined") return null;
  const AudioCtx =
    window.AudioContext ??
    (window as typeof window & { readonly webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtx) return null;
  if (!sharedAudioContext || sharedAudioContext.state === "closed") {
    sharedAudioContext = new AudioCtx();
  }
  return sharedAudioContext;
}

function stepsFor(theme: ActionSoundTheme, sound: ActionSoundName): readonly ToneStep[] {
  if (theme === "mech") {
    switch (sound) {
      case "toggle":
        return [
          { frequency: 1200, endFrequency: 780, type: "square", durationSec: 0.022, gain: 0.032 },
          {
            frequency: 1650,
            endFrequency: 1100,
            type: "triangle",
            durationSec: 0.02,
            delaySec: 0.018,
            gain: 0.026,
          },
        ];
      case "navigate":
        return [
          { frequency: 940, endFrequency: 620, type: "square", durationSec: 0.02, gain: 0.028 },
        ];
      case "success":
        return [
          { frequency: 1100, type: "square", durationSec: 0.024, gain: 0.03 },
          { frequency: 1560, type: "triangle", durationSec: 0.045, delaySec: 0.03, gain: 0.032 },
        ];
      case "close":
        return [
          { frequency: 880, endFrequency: 440, type: "square", durationSec: 0.03, gain: 0.028 },
        ];
      case "tap":
      default:
        return [
          { frequency: 1320, endFrequency: 640, type: "square", durationSec: 0.018, gain: 0.03 },
        ];
    }
  }

  if (theme === "bubble") {
    switch (sound) {
      case "toggle":
        return [
          { frequency: 380, endFrequency: 640, type: "sine", durationSec: 0.05, gain: 0.045 },
        ];
      case "navigate":
        return [
          { frequency: 440, endFrequency: 660, type: "sine", durationSec: 0.042, gain: 0.04 },
        ];
      case "success":
        return [
          { frequency: 460, endFrequency: 690, type: "sine", durationSec: 0.055, gain: 0.045 },
          {
            frequency: 690,
            endFrequency: 920,
            type: "sine",
            durationSec: 0.07,
            delaySec: 0.048,
            gain: 0.045,
          },
        ];
      case "close":
        return [
          { frequency: 580, endFrequency: 310, type: "sine", durationSec: 0.055, gain: 0.04 },
        ];
      case "tap":
      default:
        return [
          { frequency: 420, endFrequency: 620, type: "sine", durationSec: 0.038, gain: 0.042 },
        ];
    }
  }

  if (theme === "press") {
    switch (sound) {
      case "toggle":
        return [
          { frequency: 240, endFrequency: 160, type: "triangle", durationSec: 0.034, gain: 0.055 },
          {
            frequency: 360,
            endFrequency: 280,
            type: "sine",
            durationSec: 0.03,
            delaySec: 0.025,
            gain: 0.04,
          },
        ];
      case "navigate":
        return [
          { frequency: 260, endFrequency: 185, type: "triangle", durationSec: 0.03, gain: 0.05 },
        ];
      case "success":
        return [
          { frequency: 280, endFrequency: 340, type: "triangle", durationSec: 0.04, gain: 0.05 },
          {
            frequency: 420,
            endFrequency: 520,
            type: "sine",
            durationSec: 0.06,
            delaySec: 0.038,
            gain: 0.045,
          },
        ];
      case "close":
        return [
          { frequency: 260, endFrequency: 140, type: "triangle", durationSec: 0.045, gain: 0.048 },
        ];
      case "tap":
      default:
        return [
          { frequency: 220, endFrequency: 145, type: "triangle", durationSec: 0.028, gain: 0.052 },
        ];
    }
  }

  // Default theme: crisp, subtle harmonic cue.
  switch (sound) {
    case "toggle":
      return [{ frequency: 520, endFrequency: 680, type: "sine", durationSec: 0.035, gain: 0.038 }];
    case "navigate":
      return [
        { frequency: 580, endFrequency: 720, type: "triangle", durationSec: 0.03, gain: 0.034 },
      ];
    case "success":
      return [
        { frequency: 587, type: "sine", durationSec: 0.048, gain: 0.04 },
        { frequency: 880, type: "sine", durationSec: 0.075, delaySec: 0.045, gain: 0.042 },
      ];
    case "close":
      return [{ frequency: 520, endFrequency: 360, type: "sine", durationSec: 0.048, gain: 0.036 }];
    case "tap":
    default:
      return [
        { frequency: 640, endFrequency: 500, type: "triangle", durationSec: 0.024, gain: 0.034 },
      ];
  }
}

export function playActionSound(
  sound: ActionSoundName,
  options?: { readonly theme?: ActionSoundTheme; readonly force?: boolean },
): void {
  const state = useBotNotificationMatrixStore.getState();
  if (!options?.force && !state.soundFeedback) return;

  const now = performance.now();
  if (!options?.force && now - lastPlayedAt < MIN_INTERVAL_MS) return;
  lastPlayedAt = now;

  const ctx = getAudioContext();
  if (!ctx) return;

  const schedule = () => {
    const theme = options?.theme ?? state.soundTheme ?? "default";
    const steps = stepsFor(theme, sound);
    const baseTime = ctx.currentTime;
    for (const step of steps) {
      const startAt = baseTime + (step.delaySec ?? 0);
      const endAt = startAt + step.durationSec;
      const oscillator = ctx.createOscillator();
      const gain = ctx.createGain();
      oscillator.type = step.type;
      oscillator.frequency.setValueAtTime(step.frequency, startAt);
      if (step.endFrequency !== undefined) {
        oscillator.frequency.exponentialRampToValueAtTime(Math.max(40, step.endFrequency), endAt);
      }
      gain.gain.setValueAtTime(0.0001, startAt);
      gain.gain.linearRampToValueAtTime(step.gain, startAt + Math.min(0.006, step.durationSec / 3));
      gain.gain.exponentialRampToValueAtTime(0.0001, endAt);
      oscillator.connect(gain);
      gain.connect(ctx.destination);
      oscillator.start(startAt);
      oscillator.stop(endAt + 0.01);
    }
  };

  if (ctx.state === "suspended") {
    void ctx
      .resume()
      .then(schedule)
      .catch(() => undefined);
    return;
  }
  schedule();
}

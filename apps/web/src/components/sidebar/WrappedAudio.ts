export interface WrappedAudioController {
  readonly setEnabled: (enabled: boolean) => void;
  readonly setPlaying: (playing: boolean) => void;
  readonly playSlideCue: (slideIndex: number) => void;
  readonly playRevealFanfare: () => void;
  readonly dispose: () => void;
}

const AMBIENT_MOTIF_HZ = [261.63, 329.63, 392.0, 493.88, 523.25, 392.0, 329.63, 293.66] as const;
const FANFARE_HZ = [392.0, 493.88, 587.33, 783.99, 987.77] as const;

type WindowWithWebkitAudio = Window & {
  readonly AudioContext?: typeof AudioContext;
  readonly webkitAudioContext?: typeof AudioContext;
};

function createAudioContext(ownerWindow: Window): AudioContext | null {
  const win = ownerWindow as WindowWithWebkitAudio;
  const Ctor = win.AudioContext ?? win.webkitAudioContext;
  if (!Ctor) return null;
  try {
    return new Ctor();
  } catch {
    return null;
  }
}

function scheduleTone(
  ctx: AudioContext,
  frequency: number,
  startOffsetSec: number,
  durationSec: number,
  gainPeak: number,
  type: OscillatorType = "sine",
): void {
  const now = ctx.currentTime + startOffsetSec;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(frequency, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.02);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + durationSec + 0.03);
}

export function createWrappedAudio(ownerWindow: Window): WrappedAudioController {
  let ctx: AudioContext | null = null;
  let enabled = false;
  let playing = false;
  let loopTimer: number | null = null;
  let stepIndex = 0;

  const ensureContext = (): AudioContext | null => {
    if (!ctx) ctx = createAudioContext(ownerWindow);
    if (ctx && ctx.state === "suspended") {
      void ctx.resume().catch(() => undefined);
    }
    return ctx;
  };

  const stopLoop = () => {
    if (loopTimer !== null) {
      ownerWindow.clearInterval(loopTimer);
      loopTimer = null;
    }
  };

  const syncLoop = () => {
    if (!enabled || !playing) {
      stopLoop();
      return;
    }
    if (loopTimer !== null) return;
    const playStep = () => {
      if (!enabled || !playing) return;
      const active = ensureContext();
      if (!active) return;
      const note = AMBIENT_MOTIF_HZ[stepIndex % AMBIENT_MOTIF_HZ.length] ?? AMBIENT_MOTIF_HZ[0];
      stepIndex += 1;
      scheduleTone(active, note, 0, 0.42, 0.028, "triangle");
    };
    playStep();
    loopTimer = ownerWindow.setInterval(playStep, 520);
  };

  return {
    setEnabled(nextEnabled) {
      enabled = nextEnabled;
      if (!enabled) {
        stopLoop();
        if (ctx && ctx.state === "running") {
          void ctx.suspend().catch(() => undefined);
        }
        return;
      }
      const active = ensureContext();
      if (active) {
        scheduleTone(active, 523.25, 0, 0.14, 0.035, "sine");
      }
      syncLoop();
    },

    setPlaying(nextPlaying) {
      playing = nextPlaying;
      syncLoop();
    },

    playSlideCue(slideIndex) {
      if (!enabled) return;
      const active = ensureContext();
      if (!active) return;
      const base = 392 + (slideIndex % 5) * 44;
      scheduleTone(active, base, 0, 0.14, 0.035, "sine");
    },

    playRevealFanfare() {
      if (!enabled) return;
      const active = ensureContext();
      if (!active) return;
      FANFARE_HZ.forEach((hz, idx) => {
        scheduleTone(active, hz, idx * 0.075, 0.55, 0.042, "triangle");
      });
    },

    dispose() {
      enabled = false;
      playing = false;
      stopLoop();
      if (ctx) {
        const closing = ctx;
        ctx = null;
        void closing.close().catch(() => undefined);
      }
    },
  };
}

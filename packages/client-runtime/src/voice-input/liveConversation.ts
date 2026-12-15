import { mFallback, msg, type M } from "gt-i18n";

type Reply = { readonly id: string; readonly text: string };
type VoiceConversationState = {
  readonly phase: "closed" | "listening" | "sending" | "thinking" | "speaking" | "offline";
  readonly muted: boolean;
  readonly held: boolean;
  readonly pushToTalk: boolean;
  readonly caption: string;
  readonly error: string | null;
};

const closed: VoiceConversationState = {
  phase: "closed",
  muted: false,
  held: false,
  pushToTalk: false,
  caption: "",
  error: null,
};

// Leave the last sentence in the stream until a following one confirms the boundary.
function stablePrefix(text: string, spoken: number) {
  const sentences = text.slice(spoken).match(/[^.!?…。！？]+(?:[.!?…。！？]+|$)/gu);
  if (!sentences || sentences.length < 2) return "";
  const prefix = sentences.slice(0, -1).join("");
  return prefix.length >= (spoken === 0 ? 25 : 60) ? prefix : "";
}

// Match OpenBot's interruption filter, including scripts without word boundaries.
function interruptsReply(heard: string, reply: string) {
  const letters = (value: string) =>
    value
      .toLocaleLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .trim();
  const said = letters(heard);
  if (said.replace(/ /g, "").length < 3) return false;
  const spoken = letters(reply);
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(said)
    ? !spoken.includes(said)
    : !(" " + spoken + " ").includes(" " + said + " ");
}

export function createVoiceConversation(input: {
  readonly listen: (duringReply?: boolean) => void;
  /** Only recorders that can capture while the player is active can listen for interruptions. */
  readonly duplex?:
    | {
        readonly pause: () => void;
        readonly resume: () => void;
        readonly cancelRecording: () => void;
      }
    | undefined;
  readonly cancel: () => void;
  readonly finish: () => void;
  readonly send: (text: string) => Promise<boolean>;
  readonly speak: (id: string, text: string) => Promise<void>;
  readonly stopSpeaking: () => void;
  readonly pauseMs?: number;
  readonly resolve?: M;
}) {
  const resolve = input.resolve ?? mFallback;
  const listeners = new Set<() => void>();
  let state = closed;
  let generation = 0;
  let firstVoice = -1;
  let lastVoice = -1;
  let spoken = "";
  let answer: Reply | null = null;
  let finished = false;
  let reading = false;
  let monitoring = false;
  let heldReply: "thinking" | "speaking" | null = null;
  let noiseDb = Infinity;
  let peakDb = -Infinity;
  let loudFor = 0;
  let previousSample = 0;

  function resetMeter() {
    firstVoice = lastVoice = -1;
    noiseDb = Infinity;
    peakDb = -Infinity;
    loudFor = previousSample = 0;
  }

  function monitor() {
    if (
      !input.duplex ||
      monitoring ||
      state.muted ||
      state.pushToTalk ||
      (state.phase !== "thinking" && state.phase !== "speaking")
    )
      return;
    resetMeter();
    monitoring = true;
    input.listen(true);
  }

  function stopMonitoring() {
    if (!monitoring) return;
    monitoring = false;
    input.duplex?.cancelRecording();
  }

  function releaseReply() {
    if (!heldReply) return;
    const phase = heldReply;
    heldReply = null;
    set({ phase });
    input.duplex?.resume();
    monitor();
    void read();
  }

  function set(change: Partial<VoiceConversationState>) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }

  function drop() {
    generation++;
    input.cancel();
    if (reading) input.stopSpeaking();
    resetMeter();
    monitoring = false;
    heldReply = null;
    spoken = "";
    answer = null;
    finished = reading = false;
  }

  function listen(error: string | null = null) {
    drop();
    set({ phase: "listening", caption: "", held: false, error });
    if (!state.muted && !state.pushToTalk) input.listen();
  }

  function fail(error: string) {
    if (state.phase === "closed") return;
    drop();
    set({ phase: "listening", held: false, muted: true, error });
  }

  function sendNow() {
    if (state.phase !== "listening" || state.muted || (state.pushToTalk && !state.held)) return;
    set({ phase: "sending", held: false });
    input.finish();
  }

  async function hear(text: string) {
    if ((state.phase !== "listening" && state.phase !== "sending") || state.muted) return;
    if (heldReply) {
      if (!interruptsReply(text, spoken)) return releaseReply();
      drop();
    }
    if (!text.trim()) return listen();
    const own = generation;
    set({ phase: "thinking", held: false, caption: text, error: null });
    const sent = await input.send(text);
    if (generation !== own) return;
    if (sent) monitor();
    else listen(resolve(msg("Could not send the message.")));
  }

  async function read() {
    if (reading || (state.phase !== "thinking" && state.phase !== "speaking")) return;
    if (!answer) {
      if (finished) listen();
      return;
    }
    if (!answer.text.startsWith(spoken)) spoken = "";
    const text = finished
      ? answer.text.slice(spoken.length)
      : stablePrefix(answer.text, spoken.length);
    if (!text.trim()) {
      if (finished) listen();
      return;
    }
    const own = generation;
    reading = true;
    spoken += text;
    set({ phase: "speaking", caption: spoken });
    await input.speak(answer.id, text);
    if (generation !== own) return;
    reading = false;
    await read();
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start() {
      if (state.phase === "closed") listen();
    },
    end() {
      if (state.phase === "closed") return;
      drop();
      set({ ...closed, pushToTalk: state.pushToTalk });
    },
    fail,
    hear,
    sendNow,
    sample(durationMillis: number, decibels: number) {
      if ((state.phase !== "listening" && !monitoring) || state.muted || state.pushToTalk) return;
      if (input.duplex) {
        // OpenBot measures the room and requires louder, sustained speech over a reply.
        const elapsed = Math.max(0, Math.min(80, durationMillis - previousSample));
        previousSample = durationMillis;
        if (decibels > -90) {
          noiseDb = Math.min(decibels, noiseDb + (0.1 * elapsed) / 80);
          peakDb = Math.max(decibels, peakDb - (0.05 * elapsed) / 80);
        }
        const loudness = (decibels - noiseDb - 6) / Math.max(12, peakDb - noiseDb - 6);
        const speaking = state.phase === "speaking";
        if (loudness >= (speaking ? 0.5 : 0.3)) {
          loudFor += elapsed;
          lastVoice = durationMillis;
          if (firstVoice < 0 && loudFor >= (speaking ? 400 : 240)) {
            firstVoice = durationMillis;
            if (monitoring && (state.phase === "thinking" || state.phase === "speaking")) {
              monitoring = false;
              heldReply = state.phase;
              if (speaking) input.duplex.pause();
              set({ phase: "listening" });
            }
          }
        } else loudFor = 0;
      } else if (decibels > -40) {
        if (firstVoice < 0) firstVoice = durationMillis;
        lastVoice = durationMillis;
      }
      if (
        firstVoice >= 0 &&
        (durationMillis - lastVoice >= (input.pauseMs ?? 1_500) ||
          durationMillis - firstVoice >= (input.duplex ? 120_000 : 60_000))
      )
        sendNow();
    },
    interrupt() {
      if (state.phase === "thinking" || state.phase === "speaking") listen();
    },
    toggleMute() {
      if (state.phase === "closed" || state.phase === "sending") return;
      set({ muted: !state.muted, held: false, error: null });
      if (heldReply) {
        input.duplex?.cancelRecording();
        releaseReply();
      } else if (state.phase === "listening") listen();
      else if (state.muted) stopMonitoring();
      else monitor();
    },
    setPushToTalk(enabled: boolean) {
      if (state.pushToTalk === enabled) return;
      set({ pushToTalk: enabled, held: false });
      if (heldReply) {
        input.duplex?.cancelRecording();
        releaseReply();
      } else if (state.phase === "listening") listen();
      else if (enabled) stopMonitoring();
      else monitor();
    },
    press() {
      if (!state.pushToTalk || state.held || state.muted) return;
      if (state.phase === "speaking" || state.phase === "thinking") listen();
      if (state.phase !== "listening") return;
      set({ held: true });
      input.listen();
    },
    release() {
      if (state.held) sendNow();
    },
    connection(online: boolean) {
      if (state.phase === "closed") return;
      if (!online && state.phase !== "offline") {
        drop();
        set({ phase: "offline", caption: "", held: false });
      } else if (online && state.phase === "offline") listen();
    },
    update(reply: Reply) {
      if (finished) return;
      answer = reply;
      void read();
    },
    reply(reply: Reply | null) {
      if (finished) return;
      answer = reply;
      finished = true;
      void read();
    },
  };
}

import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotVoiceInput } from "@t3tools/contracts/openbot";
import * as Atom from "effect/reactivity/Atom";
import type * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { msg, type M } from "gt-i18n";
import { runAtomCommand, squashAtomCommandFailure } from "../state/runtime.ts";
import type { VoiceReplySource } from "./transcribedConversation.ts";
import type { createServerEnvironmentAtoms } from "../state/server.ts";

// Mobile promotes the draft to a different composer when its first message or call creates a DM.
type MobileVoiceDraft = {
  readonly scope: string;
  readonly createdAt: number;
  readonly action: "phone" | "gpt" | VoiceReplySource;
};
export const mobileVoiceDraft = Atom.make<MobileVoiceDraft | null>(null).pipe(Atom.keepAlive);

export function receiveMobileVoiceDraft(
  registry: AtomRegistry.AtomRegistry,
  scope: string,
  call: { start(): void; dictated(source: VoiceReplySource, scope: string): void },
  live: { choose(): void },
  now: () => number,
) {
  const accept = (draft: MobileVoiceDraft | null) => {
    if (!draft || draft.scope != scope) return;
    registry.set(mobileVoiceDraft, null);
    if (now() - draft.createdAt > 10_000) return;
    if (draft.action == "gpt") live.choose();
    else if (draft.action == "phone") call.start();
    else call.dictated(draft.action, scope);
  };
  accept(registry.get(mobileVoiceDraft));
  return registry.subscribe(mobileVoiceDraft, accept);
}

// The inline document has a dedicated secure origin for getUserMedia and never loads a remote page.
export const LIVE_VOICE_ORIGIN = "https://voice.t3.invalid/";
export const LIVE_VOICE_DOCUMENT = `<!doctype html>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; media-src blob:">
<audio autoplay playsinline></audio>
<script>
  const audio = document.querySelector("audio");
  const send = value => window.ReactNativeWebView.postMessage(value);
  let peer, stream, muted = false, closed = false, silenced = null, currentReply = null, skipNext = false;
  function close() {
    closed = true;
    stream?.getTracks().forEach(track => track.stop());
    peer?.close();
    audio.srcObject = null;
  }
  function fail() {
    if (!closed) send("failed");
    close();
  }
  function modelEvent(event) {
    const {type, turn} = JSON.parse(event.data);
    if (type == "delegation.created" && !currentReply && !skipNext) send("thinking");
    if (!turn) return;
    if (turn.role == "user" && type == "turn.created") {
      skipNext = false;
      if (!silenced) audio.muted = false;
      send("listening");
    } else if (turn.role == "user" && type == "turn.done" && !currentReply && !skipNext) {
      send("thinking");
    } else if (turn.role == "assistant" && type == "turn.created") {
      currentReply = turn.id;
      if (skipNext) {
        skipNext = false;
        silenced = turn.id;
      } else send("speaking");
    } else if (turn.role == "assistant" && type == "turn.done") {
      currentReply = null;
      if (silenced == turn.id) {
        silenced = null;
        audio.muted = false;
      }
      send("listening");
    }
  }
  window.addEventListener("pagehide", close);
  window.addEventListener("message", async ({data}) => {
    if (closed) return;
    if (data.type == "end") close();
    if (data.type == "mute") {
      muted = data.muted;
      stream?.getAudioTracks().forEach(track => track.enabled = !muted);
    }
    if (data.type == "interrupt") {
      if (currentReply) silenced = currentReply;
      else skipNext = true;
      audio.muted = true;
      send("listening");
    }
    if (data.type == "answer") {
      try {
        await peer.setRemoteDescription(data);
        send("listening");
      } catch { fail(); }
    }
  });
  async function start() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({audio:true, video:false});
      if (closed) return close();
      peer = new RTCPeerConnection();
      for (const track of stream.getAudioTracks()) {
        track.enabled = !muted;
        track.onended = fail;
        peer.addTrack(track, stream);
      }
      peer.onconnectionstatechange = () => {
        if (peer.connectionState == "failed") fail();
      };
      peer.ontrack = async ({track}) => {
        audio.srcObject = new MediaStream([track]);
        try { await audio.play(); } catch { fail(); }
      };
      peer.createDataChannel("oai-events").onmessage = modelEvent;
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      if (!closed) send("offer:" + peer.localDescription.sdp);
    } catch { fail(); }
  }
  start();
</script>`;

type LiveState = {
  readonly phase:
    | "closed"
    | "choosing"
    | "starting"
    | "listening"
    | "thinking"
    | "speaking"
    | "failed";
  readonly caption: string;
  readonly muted: boolean;
  readonly error: string | null;
};

type Target = {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerInstanceId: OpenBotVoiceInput["providerInstanceId"];
  readonly voice: OpenBotVoiceInput["voice"];
};

export function createMobileLiveVoice(options: {
  readonly registry: AtomRegistry.AtomRegistry;
  readonly command: ReturnType<typeof createServerEnvironmentAtoms>["openBotVoiceLive"];
  readonly permission: () => Promise<boolean>;
  readonly resolve: M;
}) {
  const closed: LiveState = { phase: "closed", caption: "", muted: false, error: null };
  const listeners = new Set<() => void>();
  let state = closed;
  let controller: AbortController | null = null;
  let target: Target | null = null;
  let post: ((message: unknown) => void) | undefined;
  let role: string | null = null;

  function set(change: Partial<LiveState>) {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  }

  function end() {
    if (state.phase == "closed") return;
    controller?.abort();
    controller = null;
    target = null;
    role = null;
    post?.({ type: "end" });
    post = undefined;
    set(closed);
  }

  function fail(message = options.resolve(msg("Could not start live voice."))) {
    if (!controller || controller.signal.aborted) return;
    end();
    set({ phase: "failed", error: message });
  }

  async function receive(data: string) {
    if (!controller || controller.signal.aborted) return;
    if (data == "failed") return fail();
    if (data == "listening" || data == "thinking" || data == "speaking") {
      set({ phase: data });
      return;
    }
    if (!target || !data.startsWith("offer:")) return;
    const { environmentId, ...input } = target;
    target = null;
    const { signal } = controller;
    const result = await runAtomCommand(
      options.registry,
      options.command,
      {
        environmentId,
        input: { ...input, sdp: data.slice(6), source: "mobile" },
        onEvent(event) {
          if (signal.aborted) return;
          if (event.type == "answer") post?.(event);
          if (event.type == "transcript") {
            set({
              caption: event.final || role != event.role ? event.text : state.caption + event.text,
            });
            role = event.final ? null : event.role;
          }
          if (event.type == "ended") {
            if (event.error) fail(event.error);
            else end();
          }
        },
      },
      { signal, reportFailure: false },
    );
    if (signal.aborted) return;
    if (result._tag == "Failure") {
      const error = squashAtomCommandFailure(result);
      fail(
        error instanceof Error ? error.message : options.resolve(msg("Live voice disconnected.")),
      );
    } else end();
  }

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    choose: () => set({ phase: "choosing" }),
    async start(next: Target) {
      if (controller) return;
      controller = new AbortController();
      const { signal } = controller;
      let granted: boolean;
      try {
        granted = await options.permission();
      } catch {
        if (!signal.aborted) fail(options.resolve(msg("Could not start voice recording.")));
        return;
      }
      if (signal.aborted) return;
      if (!granted)
        return fail(options.resolve(msg("Microphone access is required for voice input.")));
      target = next;
      set({ ...closed, phase: "starting" });
    },
    attach(send: (message: unknown) => void) {
      post = send;
    },
    receive,
    fail,
    end,
    toggleMute() {
      set({ muted: !state.muted });
      post?.({ type: "mute", muted: state.muted });
    },
    interrupt() {
      post?.({ type: "interrupt" });
    },
  };
}

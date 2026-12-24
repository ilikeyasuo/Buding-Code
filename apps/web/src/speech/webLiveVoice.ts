import type { OpenBotVoiceEvent } from "@t3tools/contracts/openbot";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { getMessages, msg } from "gt-react";
import { chooseRecordingMicrophone } from "./browserMicrophones";
import { requestMicrophone } from "./requestMicrophone";

const parseEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.String,
      turn: Schema.optional(Schema.Struct({ role: Schema.String, id: Schema.String })),
    }),
  ),
);

interface CallState {
  readonly phase: "starting" | "listening" | "thinking" | "speaking" | "closed";
  readonly muted: boolean;
  readonly pushToTalk: boolean;
  readonly held: boolean;
  readonly caption: string;
  readonly error: string | null;
}

export function createWebLiveVoice(
  connect: (
    sdp: string,
    signal: AbortSignal,
    onEvent: (event: OpenBotVoiceEvent) => void,
  ) => Promise<void>,
) {
  const listeners = new Set<() => void>();
  let state: CallState = {
    phase: "closed",
    muted: false,
    pushToTalk: false,
    held: false,
    caption: "",
    error: null,
  };
  const set = (change: Partial<CallState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };
  let peer: RTCPeerConnection | undefined;
  let microphone: MediaStream | undefined;
  let controller: AbortController | undefined;
  let reply: HTMLAudioElement;
  let currentReply: string | null = null;
  let silenced: string | null = null;
  let skipNext = false;
  let role: string | null = null;

  function end(error: string | null = null) {
    controller?.abort();
    controller = undefined;
    peer?.close();
    peer = undefined;
    microphone?.getTracks().forEach((track) => track.stop());
    microphone = undefined;
    if (reply) {
      reply.pause();
      reply.srcObject = null;
    }
    set({ phase: "closed", caption: "", held: false, error });
  }

  function interrupt() {
    if (state.phase == "speaking") silenced = currentReply;
    else if (state.phase == "thinking") skipNext = true;
    else return;
    reply.muted = true;
    set({ phase: "listening" });
  }

  function modelEvent(event: MessageEvent) {
    const decoded = Option.getOrNull(parseEvent(event.data));
    if (!decoded) return;
    if (decoded.type == "delegation.created" && state.phase != "speaking" && !skipNext)
      set({ phase: "thinking" });
    const turn = decoded.turn;
    if (!turn) return;
    if (turn.role == "user" && decoded.type == "turn.created") {
      skipNext = false;
      if (!silenced) reply.muted = false;
      set({ phase: "listening" });
    } else if (
      turn.role == "user" &&
      decoded.type == "turn.done" &&
      state.phase != "speaking" &&
      !skipNext
    ) {
      set({ phase: "thinking" });
    } else if (turn.role == "assistant" && decoded.type == "turn.created") {
      currentReply = turn.id;
      if (skipNext) {
        skipNext = false;
        silenced = turn.id;
      } else set({ phase: "speaking" });
    } else if (turn.role == "assistant" && decoded.type == "turn.done") {
      if (currentReply == turn.id) currentReply = null;
      if (silenced == turn.id) {
        silenced = null;
        reply.muted = false;
      } else if (state.phase == "speaking") set({ phase: "listening" });
    }
  }

  function enableAudio(enabled: boolean) {
    for (const track of microphone?.getAudioTracks() ?? []) track.enabled = enabled;
  }

  async function start() {
    if (controller) return;
    reply = new Audio();
    controller = new AbortController();
    const { signal } = controller;
    set({ phase: "starting", error: null });
    const m = await getMessages();
    if (signal.aborted) return;
    const fail = (error: unknown) => {
      if (!signal.aborted)
        end(error instanceof Error ? error.message : m(msg("Could not start live voice.")));
    };
    try {
      const selected = await chooseRecordingMicrophone();
      if (signal.aborted) return;
      const capture = await requestMicrophone(selected, signal, true);
      if (signal.aborted) {
        capture.getTracks().forEach((track) => track.stop());
        return;
      }
      microphone = capture;
      enableAudio(!state.muted && (!state.pushToTalk || state.held));
      const rtc = new RTCPeerConnection();
      peer = rtc;
      for (const track of capture.getAudioTracks()) {
        rtc.addTrack(track, capture);
        track.addEventListener("ended", () => fail(new Error(m(msg("Microphone disconnected.")))), {
          signal,
        });
      }
      rtc.addEventListener(
        "track",
        ({ track }) => {
          reply.srcObject = new MediaStream([track]);
          void play();
        },
        { signal },
      );
      async function play() {
        try {
          await reply.play();
        } catch (error) {
          fail(error);
        }
      }
      rtc.addEventListener(
        "connectionstatechange",
        () => {
          if (rtc.connectionState == "failed") fail(new Error(m(msg("Live voice disconnected."))));
        },
        { signal },
      );
      rtc.createDataChannel("oai-events").addEventListener("message", modelEvent, { signal });
      const offer = await rtc.createOffer();
      await rtc.setLocalDescription(offer);
      if (signal.aborted) return;
      const localSdp = rtc.localDescription?.sdp;
      if (!localSdp) return end(m(msg("Could not create a voice call.")));
      const answer = async (sdp: string) => {
        try {
          await rtc.setRemoteDescription({ type: "answer", sdp });
          if (!signal.aborted) set({ phase: "listening" });
        } catch (error) {
          fail(error);
        }
      };
      await connect(localSdp, signal, (event) => {
        if (signal.aborted) return;
        if (event.type == "answer") void answer(event.sdp);
        if (event.type == "ended") end(event.error);
        if (event.type == "transcript") {
          set({
            caption: event.final || role != event.role ? event.text : state.caption + event.text,
          });
          role = event.final ? null : event.role;
        }
      });
      if (!signal.aborted) end(m(msg("Live voice disconnected.")));
    } catch (error) {
      fail(error);
    }
  }

  return {
    start,
    end,
    interrupt,
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    toggleMute() {
      set({ muted: !state.muted });
      enableAudio(!state.muted);
    },
    setPushToTalk(enabled: boolean) {
      set({ pushToTalk: enabled, held: false, muted: false });
      enableAudio(!enabled);
    },
    press() {
      if (!state.pushToTalk || state.held) return;
      if (state.phase == "speaking") reply.muted = true;
      enableAudio(true);
      set({ held: true });
    },
    release() {
      if (!state.held) return;
      if (state.phase == "speaking") interrupt();
      if (!silenced && !skipNext) reply.muted = false;
      enableAudio(false);
      set({ held: false });
    },
  };
}

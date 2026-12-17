import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import {
  createTranscribedConversation,
  type ConversationInput,
} from "@t3tools/client-runtime/voice-input";
import {
  AuthOrchestrationOperateScope,
  type EnvironmentId,
  type ModelSelection,
  type OpenBotGeminiLiveLine,
  type OpenBotGeminiLiveSession,
  type ProjectId,
  type ProviderInstanceId,
  type RuntimeMode,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { T, useGT, useMessages } from "gt-react";
import { AudioLinesIcon, CircleStopIcon, MicIcon, MicOffIcon, PhoneOffIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { finalizePromotedDraftThreadByRef } from "../../composerDraftStore";
import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { newMessageId } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { chooseRecordingMicrophone } from "../../speech/browserMicrophones";
import { followDictatedBotReply } from "../../speech/dictatedBotReply";
import { readAloudController } from "../../speech/readAloud";
import { requestMicrophone } from "../../speech/requestMicrophone";
import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { useAudioChoice } from "../../speech/voiceConsent";
import { createWebLiveVoice } from "../../speech/webLiveVoice";
import { useOpenBotEnvironments } from "../../state/botProjects";
import { waitForThreadShell } from "../../state/entities";
import { useEnvironment } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { environmentThreadDetails, threadEnvironment } from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { VoiceInputSetup } from "./VoiceInputSetup";
import { VoiceWaveform } from "./VoiceInputPill";

type Direct = {
  readonly thread: ScopedThreadRef;
  readonly projectId: ProjectId;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  readonly draft: boolean;
  readonly branch: string | null;
  readonly worktreePath: string | null;
  readonly providers: ReadonlyArray<ServerProvider>;
};
type Channel = {
  readonly environmentId: EnvironmentId;
  readonly channelId: string;
  readonly afterSequence: number;
  readonly send: (text: string) => Promise<boolean>;
};
type Target = Direct | Channel;
type CallMode =
  | { readonly kind: "transcribed" }
  | { readonly kind: "live"; readonly providerInstanceId: ProviderInstanceId }
  | { readonly kind: "gemini-live"; readonly agentId: string };

const environmentOf = (target: Target) =>
  "thread" in target ? target.thread.environmentId : target.environmentId;
const scopeOf = (target: Target) =>
  "thread" in target
    ? `${scopedThreadKey(target.thread)}:`
    : `openbot-channel:${target.channelId}:`;

// A new DM has a local draft route until its server thread exists.
let starting: { readonly scope: string; readonly mode: CallMode } | null = null;

export function BotVoiceButton({
  target,
  disabled,
}: {
  readonly target: Target;
  readonly disabled: boolean;
}) {
  const gt = useGT();
  const navigate = useNavigate();
  const environmentId = environmentOf(target);
  const allowed = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const extrasResult = useAtomValue(
    serverEnvironment.openbotAgentExtras({ environmentId, input: {} }),
  );
  const canUseGeminiLive = useAtomValue(
    serverEnvironment.openbotAgentExtrasAction.permissionAtom(environmentId),
  );
  const openBotEnvironments = useOpenBotEnvironments();
  const settings = useClientSettings((value) => value.readAloud);
  const audio = useAudioChoice();
  const create = useOrchestrationCommand(threadEnvironment.create);
  const [mode, setMode] = useState<CallMode | null>(() =>
    starting?.scope == scopeOf(target) ? starting.mode : null,
  );
  const [open, setOpen] = useState(mode != null);
  const [preparing, setPreparing] = useState(false);
  const cancelled = useRef(false);
  const scope = scopeOf(target);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Consume the call request on the promoted route and cancel pending microphone access on navigation.
  useEffect(() => {
    if (starting?.scope == scope) starting = null;
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, [scope]);
  const start = async (next: CallMode) => {
    if (preparing) return;
    readAloudController.stop();
    if ("thread" in target) {
      followDictatedBotReply(target.thread, null);
      if (target.draft) {
        setPreparing(true);
        const created = await create({
          environmentId,
          input: {
            threadId: target.thread.threadId,
            projectId: target.projectId,
            title: gt`Voice conversation`,
            modelSelection: target.modelSelection,
            runtimeMode: target.runtimeMode,
            interactionMode: "default",
            branch: target.branch,
            worktreePath: target.worktreePath,
          },
        });
        if (created._tag == "Failure" || !(await waitForThreadShell(target.thread))) {
          setPreparing(false);
          toastManager.add({ type: "error", title: gt`Could not open the bot conversation.` });
          return;
        }
        if (cancelled.current) {
          setPreparing(false);
          return;
        }
        const request = { scope: scopeOf(target), mode: next };
        starting = request;
        finalizePromotedDraftThreadByRef(target.thread);
        await navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(target.thread),
        });
        if (starting == request) {
          starting = null;
          setMode(next);
          setPreparing(false);
        }
        return;
      }
    }
    setMode(next);
  };
  const close = () => {
    cancelled.current = true;
    setOpen(false);
    setMode(null);
  };
  if (!allowed) return null;
  const geminiLiveConfigured =
    AsyncResult.getOrElse(extrasResult, () => null)?.geminiLive.configured === true;
  const currentOpenBotEnv = openBotEnvironments.find(
    (entry) => entry.environmentId === environmentId,
  );
  const geminiAgentId = (() => {
    if ("thread" in target) {
      const bots =
        currentOpenBotEnv && AsyncResult.isSuccess(currentOpenBotEnv.bots)
          ? currentOpenBotEnv.bots.value.bots
          : [];
      return bots.find((bot) => bot.projectId === target.projectId)?.id ?? "code";
    }
    const channels =
      currentOpenBotEnv && AsyncResult.isSuccess(currentOpenBotEnv.channels)
        ? currentOpenBotEnv.channels.value.channels
        : [];
    const channel = channels.find((candidate) => candidate.id === target.channelId);
    return channel?.leadAgentId ?? channel?.members[0]?.agentId ?? "code";
  })();
  const accounts =
    "thread" in target
      ? target.providers.filter(
          (provider) =>
            provider.driver == "codex" && provider.enabled && provider.status == "ready",
        )
      : [];
  const transcribed = audio && audio != "off" && settings.provider != "off";
  const standard = transcribed ? (
    <Button
      type="button"
      variant="outline"
      size="sm"
      disabled={preparing}
      onClick={() => void start({ kind: "transcribed" })}
    >
      <T>Transcribed conversation</T>
    </Button>
  ) : (
    <Button
      type="button"
      variant="outline"
      size="sm"
      onClick={() => void navigate({ to: "/settings/voice" })}
    >
      <T>Set up voice input and reading</T>
    </Button>
  );
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next) {
          cancelled.current = false;
          setOpen(true);
        } else close();
      }}
    >
      <PopoverTrigger
        render={
          <Button
            type="button"
            size="icon-sm"
            variant={mode ? "default" : "ghost"}
            disabled={!mode && disabled}
            aria-label={gt`Voice conversation`}
          />
        }
      >
        <AudioLinesIcon aria-hidden />
      </PopoverTrigger>
      <PopoverPopup width="md" side={"thread" in target ? "top" : "bottom"} align="end">
        <div className="flex flex-col gap-3">
          <PopoverTitle>
            <T>Voice conversation</T>
          </PopoverTitle>
          {mode?.kind == "transcribed" ? (
            <TranscribedCall target={target} close={close} />
          ) : mode?.kind == "live" && "thread" in target ? (
            <LiveCall
              thread={target.thread}
              providerInstanceId={mode.providerInstanceId}
              close={close}
            />
          ) : mode?.kind == "gemini-live" ? (
            <GeminiLiveCall environmentId={environmentId} agentId={mode.agentId} close={close} />
          ) : (
            <>
              {!settings.gptLive && standard}
              {accounts.length > 0 && typeof RTCPeerConnection != "undefined" ? (
                <>
                  <div className="text-xs text-muted-foreground">
                    <T>GPT Live sends audio directly to OpenAI. Choose a Codex account to start.</T>
                  </div>
                  {accounts.map((account) => (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      key={account.instanceId}
                      disabled={preparing}
                      onClick={() =>
                        void start({ kind: "live", providerInstanceId: account.instanceId })
                      }
                    >
                      {gt`GPT Live · ${{ account: account.displayName ?? account.instanceId }}`}
                    </Button>
                  ))}
                </>
              ) : null}
              {geminiLiveConfigured && canUseGeminiLive && typeof WebSocket != "undefined" ? (
                <>
                  <div className="text-xs text-muted-foreground">
                    <T>Gemini Live streams audio directly to Google Gemini.</T>
                  </div>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={preparing}
                    onClick={() => void start({ kind: "gemini-live", agentId: geminiAgentId })}
                  >
                    <T>Gemini Live</T>
                  </Button>
                </>
              ) : null}
              {settings.gptLive && standard}
            </>
          )}
        </div>
      </PopoverPopup>
    </Popover>
  );
}

function TranscribedCall({
  target,
  close,
}: {
  readonly target: Target;
  readonly close: () => void;
}) {
  const gt = useGT();
  const m = useStableCallback(useMessages());
  const environmentId = environmentOf(target);
  const scope = scopeOf(target);
  const settings = useClientSettings((value) => value.readAloud);
  const sendTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const online = useEnvironment(environmentId)?.connection.phase == "connected";
  const current = useStableCallback((): ConversationInput => ({
    scope,
    settings,
    send: async (text) => {
      if ("thread" in target) {
        const messageId = newMessageId();
        const result = await sendTurn({
          environmentId,
          input: {
            threadId: target.thread.threadId,
            message: { messageId, role: "user", text, attachments: [] },
            modelSelection: target.modelSelection,
            runtimeMode: target.runtimeMode,
            interactionMode: "default",
            dispatchMode: "queue",
          },
        });
        if (result._tag == "Failure") return null;
        return { thread: environmentThreadDetails.threadAtom(target.thread), messageId };
      }
      const { channelId, afterSequence } = target;
      if (!(await target.send(text))) return null;
      return {
        channel: serverEnvironment.openbotChannelLive({ environmentId, input: { channelId } }),
        afterSequence,
      };
    },
  }));
  const commit = useRef<((text: string) => void) | null>(null);
  const speech = useEnvironmentSpeechInput({
    environmentId,
    projectId: "thread" in target ? target.projectId : null,
    ownerKey: scope + "voice-call",
    conversation: true,
    label: gt`Voice conversation`,
    readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
    commitDraft: (text) => commit.current?.(text),
  });
  const start = useStableCallback(
    async (input: { readonly commitDraft: (text: string) => void }) => {
      commit.current = input.commitDraft;
      await speech.start();
    },
  );
  const cancel = useStableCallback(() => {
    commit.current = null;
    speech.cancel();
  });
  const stop = useStableCallback(() => void speech.stop());
  const [call] = useState(() =>
    createTranscribedConversation({
      current,
      now: Date.now,
      resolve: m,
      registry: appAtomRegistry,
      player: readAloudController,
      canListenDuringPlayback: true,
      session: {
        start,
        stop,
        cancel,
        recordingReleased: speech.recordingReleased,
        setOwnerFocused: () => {},
      },
    }),
  );
  const state = useSyncExternalStore(call.subscribe, call.getSnapshot);
  const ready = speech.sessionReady && !speech.busyElsewhere;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The call owns microphone capture and reply subscriptions until it leaves the screen.
  useEffect(() => {
    if (!ready) return;
    call.enter(scope);
    call.start();
    return () => call.leave(scope);
  }, [call, ready, scope]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release the microphone if the destination disconnects.
  useEffect(() => {
    if (ready) call.connection(online);
  }, [call, online, ready]);
  const { phase, error, errorCode } = speech.state;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Transfer recorder errors and a push-to-talk release during permission setup to the call controller.
  useEffect(() => {
    if (phase == "error" && errorCode == "no-speech") commit.current?.("");
    else if (phase == "error" && error) call.fail(error);
    if (phase == "recording" && state.phase == "sending") stop();
  }, [call, error, errorCode, phase, state.phase, stop]);
  const level = speech.level;
  const started = speech.recordingStartedAt;
  const sample = useStableCallback(() => {
    if (started != null)
      call.sample(Date.now() - started, 20 * Math.log10(Math.max(level / 4, 1e-5)));
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The meter can stay at zero for the entire pause after a sentence.
  useEffect(() => {
    if (phase != "recording") return;
    const timer = window.setInterval(sample, 80);
    return () => window.clearInterval(timer);
  }, [phase, sample]);
  const setup = speech.setup;
  if (!ready)
    return <span className="text-sm" role="status">{gt`Voice input is not available`}</span>;
  return (
    <>
      <VoiceControls state={state} call={call} close={close} level={level} sendNow={call.sendNow} />
      <VoiceInputSetup
        environmentId={speech.transcriptionEnvironmentId}
        open={setup.open}
        step={setup.step}
        status={speech.status}
        model={setup.model}
        language={setup.language}
        downloading={setup.downloading}
        error={setup.error}
        onOpenChange={setup.setOpen}
        onRetryCatalog={setup.retryCatalog}
        onDownload={() => void setup.download()}
        onCancelDownload={() => void setup.cancelDownload()}
        onStartRecording={() => void setup.startRecording()}
      />
    </>
  );
}

function LiveCall({
  thread,
  providerInstanceId,
  close,
}: {
  readonly thread: ScopedThreadRef;
  readonly providerInstanceId: ProviderInstanceId;
  readonly close: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const voice = useClientSettings((value) => value.readAloud.codexLiveVoice);
  const run = useAtomCommand(serverEnvironment.openBotVoiceLive, { reportFailure: false });
  const connect = useStableCallback<
    Parameters<Parameters<typeof createWebLiveVoice>[0]>,
    Promise<void>
  >(async (sdp, signal, onEvent) => {
    const result = await run(
      {
        environmentId: thread.environmentId,
        input: { threadId: thread.threadId, sdp, voice, source: "web", providerInstanceId },
        onEvent,
      },
      { signal },
    );
    if (result._tag == "Failure" && !signal.aborted) {
      const error = squashAtomCommandFailure(result);
      throw new Error(thrownErrorMessage(error, m) ?? gt`Could not start live voice.`);
    }
  });
  const [call] = useState(() => createWebLiveVoice(connect));
  const state = useSyncExternalStore(call.subscribe, call.getSnapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The WebRTC transport and the RPC stream have the same lifetime as the call.
  useEffect(() => {
    void call.start();
    return () => call.end();
  }, [call]);
  return <VoiceControls state={state} call={call} close={close} />;
}

const GEMINI_LIVE_WS_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained";
const GEMINI_INPUT_RATE = 16_000;
const GEMINI_OUTPUT_RATE = 24_000;
const GEMINI_CAPTURE_FRAMES = 4_096;
const GEMINI_ASK_TOOL = "ask_agent";
const GEMINI_HEARD_LIMIT = 40;
const GEMINI_HEARD_LINE_LIMIT = 4_000;
const GEMINI_REQUEST_LIMIT = 20_000;

const GeminiTranscription = Schema.Struct({
  text: Schema.optionalKey(Schema.String),
});
const GeminiServerContent = Schema.Struct({
  modelTurn: Schema.optionalKey(
    Schema.Struct({
      parts: Schema.optionalKey(
        Schema.Array(
          Schema.Struct({
            inlineData: Schema.optionalKey(
              Schema.Struct({ data: Schema.optionalKey(Schema.String) }),
            ),
          }),
        ),
      ),
    }),
  ),
  inputTranscription: Schema.optionalKey(GeminiTranscription),
  outputTranscription: Schema.optionalKey(GeminiTranscription),
  interrupted: Schema.optionalKey(Schema.Boolean),
  turnComplete: Schema.optionalKey(Schema.Boolean),
});
const GeminiFunctionCall = Schema.Struct({
  id: Schema.optionalKey(Schema.String),
  name: Schema.optionalKey(Schema.String),
  args: Schema.optionalKey(Schema.Struct({ request: Schema.optionalKey(Schema.Unknown) })),
});
const decodeGeminiServerMessage = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      setupComplete: Schema.optionalKey(Schema.Unknown),
      toolCall: Schema.optionalKey(
        Schema.Struct({ functionCalls: Schema.optionalKey(Schema.Array(GeminiFunctionCall)) }),
      ),
      serverContent: Schema.optionalKey(GeminiServerContent),
    }),
  ),
);

function downsamplePcm16(input: Float32Array, rate: number): Int16Array<ArrayBuffer> {
  const ratio = rate / GEMINI_INPUT_RATE;
  const output = new Int16Array(Math.floor(input.length / ratio));
  for (let index = 0; index < output.length; index += 1) {
    const start = Math.floor(index * ratio);
    const end = Math.min(input.length, Math.floor((index + 1) * ratio));
    let sum = 0;
    for (let at = start; at < end; at += 1) sum += input[at] ?? 0;
    const sample = end > start ? sum / (end - start) : (input[start] ?? 0);
    output[index] = Math.round(Math.max(-1, Math.min(1, sample)) * 0x7fff);
  }
  return output;
}

function encodeBase64Bytes(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }
  return btoa(binary);
}

function decodePcm16Samples(data: string): Float32Array<ArrayBuffer> {
  const binary = atob(data);
  const samples = new Float32Array(Math.floor(binary.length / 2));
  for (let index = 0; index < samples.length; index += 1) {
    const value = binary.charCodeAt(index * 2) | (binary.charCodeAt(index * 2 + 1) << 8);
    samples[index] = (value >= 0x8000 ? value - 0x10000 : value) / 0x8000;
  }
  return samples;
}

interface GeminiCallState {
  readonly phase: "starting" | "listening" | "thinking" | "speaking" | "closed";
  readonly muted: boolean;
  readonly pushToTalk: boolean;
  readonly held: boolean;
  readonly caption: string;
  readonly error: string | null;
}

function createGeminiLiveVoiceCall(hooks: {
  readonly startSession: () => Promise<OpenBotGeminiLiveSession>;
  readonly stopSession: (sessionId: string) => Promise<void>;
  readonly askSession: (input: {
    readonly sessionId: string;
    readonly callId: string;
    readonly request: string;
    readonly heard: ReadonlyArray<OpenBotGeminiLiveLine>;
  }) => Promise<void>;
  readonly disconnectedMessage: () => string;
  readonly startFailedMessage: () => string;
}) {
  const listeners = new Set<() => void>();
  let state: GeminiCallState = {
    phase: "closed",
    muted: false,
    pushToTalk: false,
    held: false,
    caption: "",
    error: null,
  };
  const set = (change: Partial<GeminiCallState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  let controller: AbortController | undefined;
  let socket: WebSocket | null = null;
  let sessionId: string | null = null;
  let ready = false;
  let microphone: MediaStream | undefined;
  let audioContext: AudioContext | undefined;
  let captureNode: ScriptProcessorNode | undefined;
  let captureSource: MediaStreamAudioSourceNode | undefined;
  let captureSink: GainNode | undefined;
  let outputGain: GainNode | undefined;
  const playing = new Set<AudioBufferSourceNode>();
  let playAt = 0;
  let turnDone = true;
  let silenced = false;
  let heard: OpenBotGeminiLiveLine[] = [];
  let userLine = "";
  let assistantLine = "";

  const isAudioAllowed = () => !state.muted && (!state.pushToTalk || state.held);

  const applyMicEnabled = () => {
    const enabled = isAudioAllowed();
    for (const track of microphone?.getAudioTracks() ?? []) track.enabled = enabled;
    if (!enabled && ready && socket?.readyState === WebSocket.OPEN) {
      socket.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    }
  };

  const stopPlayback = () => {
    for (const source of playing) {
      source.onended = null;
      try {
        source.stop();
      } catch {
        // Ignore already-stopped audio sources.
      }
    }
    playing.clear();
    playAt = 0;
  };

  const flushHeard = () => {
    for (const [role, line] of [
      ["user", userLine],
      ["assistant", assistantLine],
    ] as const) {
      const trimmed = line.trim();
      if (trimmed) heard.push({ role, text: trimmed.slice(0, GEMINI_HEARD_LINE_LIMIT) });
    }
    userLine = "";
    assistantLine = "";
    if (heard.length > GEMINI_HEARD_LIMIT) heard = heard.slice(-GEMINI_HEARD_LIMIT);
  };

  const playAudioChunk = (data: string) => {
    if (!audioContext || !outputGain) return;
    const samples = decodePcm16Samples(data);
    if (samples.length === 0) return;
    const buffer = audioContext.createBuffer(1, samples.length, GEMINI_OUTPUT_RATE);
    buffer.copyToChannel(samples, 0);
    const source = audioContext.createBufferSource();
    source.buffer = buffer;
    source.connect(outputGain);
    const at = Math.max(audioContext.currentTime, playAt);
    source.start(at);
    playAt = at + buffer.duration;
    playing.add(source);
    source.onended = () => {
      playing.delete(source);
      if (playing.size === 0 && turnDone && state.phase == "speaking") {
        set({ phase: "listening" });
      }
    };
    if (state.phase != "speaking") set({ phase: "speaking" });
  };

  const end = (error: string | null = null) => {
    controller?.abort();
    controller = undefined;
    const activeSessionId = sessionId;
    sessionId = null;
    if (activeSessionId) {
      void hooks.stopSession(activeSessionId).catch(() => undefined);
    }
    const closing = socket;
    socket = null;
    ready = false;
    closing?.close();
    stopPlayback();
    captureNode?.disconnect();
    captureSource?.disconnect();
    captureSink?.disconnect();
    captureNode = undefined;
    captureSource = undefined;
    captureSink = undefined;
    outputGain = undefined;
    microphone?.getTracks().forEach((track) => track.stop());
    microphone = undefined;
    void audioContext?.close().catch(() => undefined);
    audioContext = undefined;
    heard = [];
    userLine = "";
    assistantLine = "";
    set({ phase: "closed", caption: "", held: false, error });
  };

  const interrupt = () => {
    if (state.phase != "speaking" && state.phase != "thinking") return;
    stopPlayback();
    silenced = !turnDone;
    assistantLine = "";
    set({ phase: "listening" });
  };

  const startCapture = () => {
    if (captureNode || !audioContext || !microphone) return;
    const ctx = audioContext;
    captureSource = ctx.createMediaStreamSource(microphone);
    captureNode = ctx.createScriptProcessor(GEMINI_CAPTURE_FRAMES, 1, 1);
    captureSink = ctx.createGain();
    captureSink.gain.value = 0;
    captureNode.addEventListener("audioprocess", (event) => {
      if (!ready || !isAudioAllowed() || socket?.readyState !== WebSocket.OPEN) return;
      const pcm = downsamplePcm16(event.inputBuffer.getChannelData(0), ctx.sampleRate);
      socket.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              data: encodeBase64Bytes(new Uint8Array(pcm.buffer)),
              mimeType: `audio/pcm;rate=${GEMINI_INPUT_RATE}`,
            },
          },
        }),
      );
    });
    captureSource.connect(captureNode);
    captureNode.connect(captureSink);
    captureSink.connect(ctx.destination);
  };

  const start = async () => {
    if (controller) return;
    controller = new AbortController();
    const { signal } = controller;
    set({ phase: "starting", error: null, caption: "" });
    try {
      const selected = await chooseRecordingMicrophone();
      if (signal.aborted) return;
      const capture = await requestMicrophone(selected, signal, true);
      if (signal.aborted) {
        capture.getTracks().forEach((track) => track.stop());
        return;
      }
      microphone = capture;
      applyMicEnabled();
      audioContext = new AudioContext();
      outputGain = audioContext.createGain();
      outputGain.connect(audioContext.destination);

      const session = await hooks.startSession();
      if (signal.aborted) {
        void hooks.stopSession(session.sessionId).catch(() => undefined);
        return;
      }
      sessionId = session.sessionId;

      const ws = new WebSocket(
        `${GEMINI_LIVE_WS_URL}?access_token=${encodeURIComponent(session.token)}`,
      );
      ws.binaryType = "arraybuffer";
      socket = ws;
      ws.addEventListener("open", () => {
        if (socket !== ws || signal.aborted) return;
        try {
          ws.send(session.setup);
        } catch {
          ws.close();
        }
      });
      ws.addEventListener("message", (event) => {
        if (socket !== ws || signal.aborted) return;
        const raw =
          typeof event.data === "string"
            ? event.data
            : event.data instanceof ArrayBuffer
              ? new TextDecoder().decode(event.data)
              : null;
        if (raw === null) return;
        const decoded = Option.getOrNull(decodeGeminiServerMessage(raw));
        if (!decoded) return;
        if (decoded.setupComplete !== undefined) {
          ready = true;
          startCapture();
          if (state.phase == "starting") set({ phase: "listening" });
        }
        if (decoded.toolCall?.functionCalls && sessionId) {
          const activeId = sessionId;
          for (const call of decoded.toolCall.functionCalls) {
            if (!call.id) continue;
            const request = call.args?.request;
            if (call.name !== GEMINI_ASK_TOOL || typeof request !== "string") {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    toolResponse: {
                      functionResponses: [
                        {
                          id: call.id,
                          name: call.name ?? GEMINI_ASK_TOOL,
                          // oxlint-disable-next-line t3code/no-untranslated-copy -- Model-facing tool error sent to Gemini Live API.
                          response: { error: "Only ask_agent is available." },
                        },
                      ],
                    },
                  }),
                );
              }
              continue;
            }
            flushHeard();
            const lines = heard;
            heard = [];
            if (state.phase != "speaking") set({ phase: "thinking" });
            void hooks
              .askSession({
                sessionId: activeId,
                callId: call.id,
                request: request.slice(0, GEMINI_REQUEST_LIMIT),
                heard: lines,
              })
              .catch(() => {
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(
                    JSON.stringify({
                      toolResponse: {
                        functionResponses: [
                          {
                            id: call.id,
                            name: GEMINI_ASK_TOOL,
                            response: { error: hooks.disconnectedMessage() },
                          },
                        ],
                      },
                    }),
                  );
                }
              });
          }
        }
        const content = decoded.serverContent;
        if (content) {
          if (content.interrupted === true) {
            stopPlayback();
            silenced = false;
            if (state.phase == "speaking") set({ phase: "listening" });
          }
          const heardText = content.inputTranscription?.text;
          if (heardText) {
            if (assistantLine.trim()) flushHeard();
            userLine += heardText;
            set({ caption: userLine });
          }
          const spoken = content.outputTranscription?.text;
          if (spoken && !silenced) {
            assistantLine += spoken;
            set({ caption: assistantLine });
          }
          for (const part of content.modelTurn?.parts ?? []) {
            const audio = part.inlineData?.data;
            if (audio && !silenced) {
              turnDone = false;
              playAudioChunk(audio);
            }
          }
          if (content.turnComplete === true) {
            flushHeard();
            silenced = false;
            turnDone = true;
            if (playing.size === 0 && state.phase == "speaking") set({ phase: "listening" });
          }
        }
      });
      ws.addEventListener("close", (event) => {
        if (socket !== ws || signal.aborted) return;
        end(event.reason || hooks.disconnectedMessage());
      });
    } catch (error) {
      if (!signal.aborted) {
        end(error instanceof Error && error.message ? error.message : hooks.startFailedMessage());
      }
    }
  };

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
      applyMicEnabled();
    },
    setPushToTalk(enabled: boolean) {
      set({ pushToTalk: enabled, held: false, muted: false });
      applyMicEnabled();
    },
    press() {
      if (!state.pushToTalk || state.held) return;
      if (state.phase == "speaking") interrupt();
      set({ held: true });
      applyMicEnabled();
    },
    release() {
      if (!state.held) return;
      set({ held: false });
      applyMicEnabled();
    },
  };
}

function GeminiLiveCall({
  environmentId,
  agentId,
  close,
}: {
  readonly environmentId: EnvironmentId;
  readonly agentId: string;
  readonly close: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const runExtrasAction = useAtomCommand(serverEnvironment.openbotAgentExtrasAction, {
    reportFailure: false,
  });
  const startSession = useStableCallback(async (): Promise<OpenBotGeminiLiveSession> => {
    const result = await runExtrasAction({
      environmentId,
      input: { _tag: "geminiLiveSessionStart", agentId },
    });
    if (result._tag == "Failure") {
      const error = squashAtomCommandFailure(result);
      throw new Error(thrownErrorMessage(error, m) ?? gt`Could not start Gemini Live voice.`);
    }
    if (result.value._tag !== "geminiLiveSession") {
      throw new Error(gt`Could not start Gemini Live voice.`);
    }
    return result.value.session;
  });
  const stopSession = useStableCallback(async (sessionId: string) => {
    await runExtrasAction({
      environmentId,
      input: { _tag: "geminiLiveSessionStop", sessionId },
    });
  });
  const askSession = useStableCallback(
    async (input: {
      readonly sessionId: string;
      readonly callId: string;
      readonly request: string;
      readonly heard: ReadonlyArray<OpenBotGeminiLiveLine>;
    }) => {
      const result = await runExtrasAction({
        environmentId,
        input: {
          _tag: "geminiLiveAsk",
          sessionId: input.sessionId,
          callId: input.callId,
          request: input.request,
          heard: input.heard,
        },
      });
      if (result._tag == "Failure") {
        const error = squashAtomCommandFailure(result);
        throw new Error(thrownErrorMessage(error, m) ?? gt`Gemini Live voice disconnected.`);
      }
    },
  );
  const disconnectedMessage = useStableCallback(() => gt`Gemini Live voice disconnected.`);
  const startFailedMessage = useStableCallback(() => gt`Could not start Gemini Live voice.`);
  const [call] = useState(() =>
    createGeminiLiveVoiceCall({
      startSession,
      stopSession,
      askSession,
      disconnectedMessage,
      startFailedMessage,
    }),
  );
  const state = useSyncExternalStore(call.subscribe, call.getSnapshot);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The Gemini Live WebSocket session and audio capture share the lifetime of the call.
  useEffect(() => {
    void call.start();
    return () => call.end();
  }, [call]);
  return <VoiceControls state={state} call={call} close={close} />;
}

type VoiceCall =
  | ReturnType<typeof createTranscribedConversation>
  | ReturnType<typeof createWebLiveVoice>
  | ReturnType<typeof createGeminiLiveVoiceCall>;
function VoiceControls({
  state,
  call,
  close,
  level,
  sendNow,
}: {
  readonly state: ReturnType<VoiceCall["getSnapshot"]>;
  readonly call: VoiceCall;
  readonly close: () => void;
  readonly level?: number;
  readonly sendNow?: () => void;
}) {
  const gt = useGT();
  const { phase, muted, pushToTalk, held } = state;
  const waiting = phase == "thinking" || phase == "speaking";
  const status =
    phase == "speaking"
      ? gt`Speaking`
      : phase == "thinking"
        ? gt`Thinking`
        : phase == "sending"
          ? gt`Transcribing`
          : phase == "starting"
            ? gt`Connecting…`
            : phase == "offline"
              ? gt`Offline`
              : phase == "closed"
                ? gt`Call ended`
                : muted
                  ? gt`Muted`
                  : pushToTalk && !held
                    ? gt`Ready`
                    : gt`Listening`;
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <span role="status" className="text-sm">
          {status}
        </span>
        {level != null && phase == "listening" && (
          <div className="flex w-24">
            <VoiceWaveform level={level} />
          </div>
        )}
      </div>
      {state.caption && (
        <p dir="auto" className="max-h-24 overflow-y-auto text-sm text-muted-foreground">
          {state.caption}
        </p>
      )}
      {state.error && (
        <p role="alert" className="text-xs text-destructive">
          {state.error}
        </p>
      )}
      {phase != "closed" && (
        <label className="flex items-center justify-between gap-2 text-sm">
          <T>Push to talk</T>
          <Switch
            aria-label={gt`Push to talk`}
            checked={pushToTalk}
            onCheckedChange={call.setPushToTalk}
          />
        </label>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {phase != "closed" &&
          (pushToTalk && !muted ? (
            <Button
              type="button"
              size="sm"
              variant={held ? "default" : "outline"}
              onPointerDown={(event) => {
                event.currentTarget.setPointerCapture(event.pointerId);
                call.press();
              }}
              onPointerUp={call.release}
              onPointerCancel={call.release}
              onKeyDown={(event) => {
                if (event.code == "Space" && !event.repeat) call.press();
              }}
              onKeyUp={(event) => {
                if (event.code == "Space") call.release();
              }}
              onBlur={call.release}
            >
              {held ? gt`Release to send` : gt`Hold to talk`}
            </Button>
          ) : (
            <Button
              type="button"
              size="icon-sm"
              variant="outline"
              aria-label={muted ? gt`Unmute` : gt`Mute`}
              onClick={call.toggleMute}
            >
              {muted ? <MicOffIcon /> : <MicIcon />}
            </Button>
          ))}
        {waiting && (
          <Button type="button" size="sm" variant="outline" onClick={call.interrupt}>
            <CircleStopIcon />
            <T>Interrupt</T>
          </Button>
        )}
        {sendNow && !pushToTalk && !muted && phase == "listening" && (
          <Button type="button" size="sm" variant="outline" onClick={sendNow}>
            <T>Send now</T>
          </Button>
        )}
        <div className="ms-auto">
          <Button
            type="button"
            size="icon-sm"
            variant="destructive"
            aria-label={gt`End call`}
            onClick={close}
          >
            <PhoneOffIcon />
          </Button>
        </div>
      </div>
    </>
  );
}

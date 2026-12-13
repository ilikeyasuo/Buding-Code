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
  type ProjectId,
  type ProviderInstanceId,
  type RuntimeMode,
  type ScopedThreadRef,
  type ServerProvider,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { AudioLinesIcon, CircleStopIcon, MicIcon, MicOffIcon, PhoneOffIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { finalizePromotedDraftThreadByRef } from "../../composerDraftStore";
import { useClientSettings } from "../../hooks/useSettings";
import { useStableCallback } from "../../hooks/useStableCallback";
import { m } from "../../i18n/messages";
import { newMessageId } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { followDictatedBotReply } from "../../speech/dictatedBotReply";
import { readAloudController } from "../../speech/readAloud";
import { useEnvironmentSpeechInput } from "../../speech/useEnvironmentSpeechInput";
import { useAudioChoice } from "../../speech/voiceConsent";
import { createWebLiveVoice } from "../../speech/webLiveVoice";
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
  | { readonly kind: "live"; readonly providerInstanceId: ProviderInstanceId };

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
    commitDraft: (text) => void finishTurn(text),
  });
  // The transcription callback runs before the microphone has been released.
  const finishTurn = useStableCallback(async (text: string) => {
    const receive = commit.current;
    await speech.recordingReleased();
    if (receive == commit.current) receive?.(text);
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
      session: { start, stop, cancel, setOwnerFocused: () => {} },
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
    if (phase == "error" && errorCode == "no-speech") void finishTurn("");
    else if (phase == "error" && error) call.fail(error);
    if (phase == "recording" && state.phase == "sending") stop();
  }, [call, error, errorCode, finishTurn, phase, state.phase, stop]);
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

type VoiceCall =
  | ReturnType<typeof createTranscribedConversation>
  | ReturnType<typeof createWebLiveVoice>;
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

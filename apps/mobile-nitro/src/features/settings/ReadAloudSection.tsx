import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  cancelSpeechSynthesisModelDownload,
  downloadSpeechSynthesisModel,
  removeSpeechSynthesisModel,
  getSpeechSynthesisModels,
} from "@t3tools/client-runtime/voice-input";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import {
  CODEX_LIVE_VOICES,
  READ_ALOUD_LABELS,
  READ_ALOUD_SPEEDS,
  CloudSpeechSynthesisProvider,
  type ReadAloudSettings,
} from "@t3tools/contracts/readAloud";
import { CLOUD_SPEECH_PROVIDER_NAMES } from "@t3tools/contracts/speech";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { msg } from "gt-i18n";
import { useEffect, useState, useSyncExternalStore } from "react";

import { connectionAtomRuntime } from "../../connection/runtime.ts";
import type { SettingsRoutes } from "../../routes.ts";
import { environmentSession, useEnvironmentScope } from "../../state/server.ts";
import { useMessages } from "../../i18n/messages.ts";
import { environmentPresentations } from "../../state/environments.ts";
import { preferencesAtom, savePreferences } from "../../state/preferences.ts";
import { runSpeech } from "../../state/voice.ts";
import { GroupedRow, GroupedSection } from "../../ui/Grouped.tsx";
import { alert, chooseOption, confirmAlert } from "../../ui/uikit.ts";
import { readAloudController, speechConnection } from "../voice/ReadAloud.tsx";
import { ActionRow, Note, ToggleRow } from "./controls.tsx";

const synthesisCatalog = connectionAtomRuntime.atom((get) => {
  const { environmentId, provider } = get(preferencesAtom).readAloud;
  if (!environmentId || provider == "system" || provider == "off") return Effect.succeed(null);
  const connection = get(environmentSession.preparedConnectionValueAtom(environmentId));
  return Option.isSome(connection)
    ? getSpeechSynthesisModels(connection.value, provider)
    : Effect.succeed(null);
});

export function ReadAloudSection() {
  const m = useMessages();
  const settings = useAtomValue(preferencesAtom, (preferences) => preferences.readAloud);
  const environments = useAtomValue(environmentPresentations.presentationsAtom);
  const playback = useSyncExternalStore(
    readAloudController.subscribe,
    readAloudController.getSnapshot,
  );
  const preview = playback.id == "preview" && playback.status != "error";
  const navigation = useNavigation<StackNavigationProp<SettingsRoutes>>();
  const result = useAtomValue(synthesisCatalog);
  const refresh = useAtomRefresh(synthesisCatalog);
  const catalog = AsyncResult.getOrElse(result, () => null);
  const { provider, environmentId } = settings;
  const failed =
    AsyncResult.isFailure(result) || (environmentId && AsyncResult.isSuccess(result) && !catalog);
  const canManage = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const [installing, setInstalling] = useState<string | null>(null);
  const change = (patch: Partial<ReadAloudSettings>) => {
    readAloudController.stop();
    void savePreferences({ readAloud: { ...settings, ...patch } });
  };
  useEffect(
    () => () => {
      if (readAloudController.getSnapshot().id == "preview") readAloudController.stop();
    },
    [],
  );
  const sources = [
    {
      title: m(msg({ context: "read aloud disabled" })`Off`),
      provider: "off" as const,
      environmentId: null,
    },
    { title: m(msg("System voices")), provider: "system" as const, environmentId: null },
    ...[...environments.values()].flatMap((environment) =>
      (["local", ...CloudSpeechSynthesisProvider.literals] as const).map((choice) => ({
        title: m(
          msg`${{ provider: READ_ALOUD_LABELS[choice] }} via ${{ environment: environment.entry.target.label }}`,
        ),
        provider: choice,
        environmentId: environment.entry.target.environmentId,
      })),
    ),
  ];
  const source = sources.find(
    (item) => item.provider == provider && item.environmentId == environmentId,
  );
  const modelId = settings.model == "" ? catalog?.defaultModel : settings.model;
  const model = catalog?.models.find((item) => item.id == modelId);
  const install = provider == "local" ? model?.install : undefined;
  const key = JSON.stringify([environmentId, model?.id]);
  const downloading =
    installing == key || install?.state == "downloading" || install?.state == "verifying";
  useEffect(() => {
    if (!downloading || result.waiting) return;
    const timer = setTimeout(refresh, 1000);
    return () => clearTimeout(timer);
  }, [downloading, refresh, result]);
  const changeInstall = async () => {
    if (!environmentId || !canManage || !model || !install) return;
    const connection = speechConnection(environmentId);
    if (!connection) return;
    const installed = install.state == "installed";
    if (!downloading && !installed) setInstalling(key);
    try {
      await runSpeech(
        downloading
          ? cancelSpeechSynthesisModelDownload(connection, model.id)
          : installed
            ? removeSpeechSynthesisModel(connection, model.id)
            : downloadSpeechSynthesisModel(connection, model.id),
      );
    } catch {
      alert(m(msg("Local model")), m(msg("Could not change the model. Try again.")));
    } finally {
      setInstalling((active) => (active == key ? null : active));
      refresh();
    }
  };
  const choose = async <A,>(
    title: string,
    choices: ReadonlyArray<A>,
    value: A | undefined,
    label: (option: A) => string,
    apply: (option: A) => void,
  ) => {
    const index = await chooseOption(
      title,
      choices.map((item) => ({ title: label(item), selected: value == item })),
    );
    const selected = choices[index];
    if (selected !== undefined) apply(selected);
  };
  const speed = (speed: number) => m(msg`${{ speed: String(speed) }}×`);
  const seconds = (pause: number) => m(msg`${{ seconds: String(pause / 1000) }} s`);
  const voiceName = (voice: string | null) =>
    voice ? voice : m(msg({ context: "default voice" })`Default`);
  return (
    <>
      <GroupedSection
        title={m(msg("Read aloud"))}
        footer={m(
          msg(
            "Hosted providers receive response text through your selected environment, use API billing, and share keys with dictation. A local model runs on that environment. Playback stops when you leave the thread.",
          ),
        )}
      >
        <GroupedRow
          title={m(msg("Speech provider"))}
          detail={source?.title ?? m(msg("Unavailable environment"))}
          onPress={async () => {
            const index = await chooseOption(
              m(msg("Speech provider")),
              sources.map((item) => ({ title: item.title, selected: item == source })),
            );
            const picked = sources[index];
            if (!picked || picked == source) return;
            const provider = picked.provider;
            if (provider != "off" && provider != "system" && provider != "local") {
              const label = environments.get(picked.environmentId)?.entry.target.label;
              if (!label) return;
              const confirmed = await confirmAlert({
                title: m(msg("Speech provider")),
                message: m(
                  msg`Replies you play are sent to ${{ company: CLOUD_SPEECH_PROVIDER_NAMES[provider] }} through ${{ environment: label }}, which bills its API key. The key is shared with dictation.`,
                ),
                confirmTitle: m(msg("Use provider")),
              });
              if (!confirmed) return;
            }
            change({
              provider: picked.provider,
              environmentId: picked.environmentId,
              model: "",
              voice: "",
            });
          }}
        />
        {provider != "off" ? (
          <>
            {catalog?.supportsModelSelection ? (
              <GroupedRow
                title={m(msg("Model"))}
                detail={model?.name}
                onPress={() =>
                  void choose(
                    m(msg("Model")),
                    catalog.models,
                    model,
                    (item) => item.name,
                    (item) => change({ model: item.id, voice: "" }),
                  )
                }
              />
            ) : null}
            {environmentId && catalog?.apiKeyProvider ? (
              <GroupedRow
                title={m(msg("Speech API key"))}
                chevron
                onPress={() => navigation.push("CloudVoice", { environmentId })}
              />
            ) : null}
            {install && model ? (
              <GroupedRow
                title={
                  downloading
                    ? m(msg`Cancel ${{ name: model.name }} download`)
                    : install.state == "installed"
                      ? m(msg`Remove ${{ name: model.name }}`)
                      : m(msg`Download ${{ name: model.name }}`)
                }
                detail={
                  install.state == "verifying"
                    ? m(msg("Verifying…"))
                    : m(msg`${{ size: Math.round(install.size / 1024 / 1024) }} MB`)
                }
                disabled={!canManage}
                onPress={() => void changeInstall()}
              />
            ) : null}
            {catalog?.supportsVoiceSelection && model ? (
              <GroupedRow
                title={m(msg("Voice"))}
                detail={voiceName(settings.voice)}
                onPress={() =>
                  void choose(
                    m(msg("Voice")),
                    ["", ...model.voices],
                    settings.voice,
                    voiceName,
                    (voice) => change({ voice }),
                  )
                }
              />
            ) : null}
            <GroupedRow
              title={m(msg("Speed"))}
              detail={speed(settings.speed)}
              onPress={() =>
                void choose(m(msg("Speed")), READ_ALOUD_SPEEDS, settings.speed, speed, (speed) =>
                  change({ speed }),
                )
              }
            />
            <ToggleRow
              title={m(msg("Skip code blocks"))}
              value={settings.skipCodeBlocks}
              onChange={(skipCodeBlocks) => change({ skipCodeBlocks })}
            />
            <ToggleRow
              title={m(msg("Background playback"))}
              value={settings.backgroundPlayback}
              onChange={(backgroundPlayback) => change({ backgroundPlayback })}
            />
            <ToggleRow
              title={m(msg("Read replies aloud"))}
              value={settings.readReplies}
              onChange={(readReplies) => change({ readReplies })}
            />
            <ActionRow
              icon={preview ? "stop.fill" : "play"}
              title={preview ? m(msg("Stop preview")) : m(msg("Play preview"))}
              onPress={() => {
                if (preview) readAloudController.stop();
                else
                  void readAloudController.start(
                    "preview",
                    m(msg("This is Bud Code. Your agent’s response is ready to read aloud.")),
                    settings,
                  );
              }}
            />
          </>
        ) : null}
      </GroupedSection>
      {failed ? (
        <Note>
          {m(
            msg(
              "Could not load speech models. Check the environment connection and speech server setup.",
            ),
          )}
        </Note>
      ) : null}
      {catalog?.error ? <Note>{catalog.error}</Note> : null}
      {playback.id == "preview" && playback.error ? <Note>{playback.error}</Note> : null}
      <GroupedSection
        title={m(msg("Voice conversation"))}
        footer={m(
          msg(
            "GPT Live sends microphone audio to your chosen Codex account for bot calls. Channels use dictation and read aloud.",
          ),
        )}
      >
        <GroupedRow
          title={m(msg("Pause before sending"))}
          detail={seconds(settings.turnPauseMs)}
          onPress={() =>
            void choose(
              m(msg("Pause before sending")),
              Array.from({ length: 19 }, (_, index) => 1000 + index * 500),
              settings.turnPauseMs,
              seconds,
              (turnPauseMs) => change({ turnPauseMs }),
            )
          }
        />
        <ToggleRow
          title={m(msg("Interrupt replies by speaking"))}
          value={settings.interruptions}
          onChange={(interruptions) => change({ interruptions })}
        />
        <ToggleRow
          title={m(msg("Prefer GPT Live"))}
          value={settings.gptLive}
          onChange={(gptLive) => change({ gptLive })}
        />
        {settings.gptLive ? (
          <GroupedRow
            title={m(msg("GPT Live voice"))}
            detail={voiceName(settings.codexLiveVoice)}
            onPress={() =>
              void choose(
                m(msg("GPT Live voice")),
                [null, ...CODEX_LIVE_VOICES],
                settings.codexLiveVoice,
                voiceName,
                (codexLiveVoice) => change({ codexLiveVoice }),
              )
            }
          />
        ) : null}
      </GroupedSection>
    </>
  );
}

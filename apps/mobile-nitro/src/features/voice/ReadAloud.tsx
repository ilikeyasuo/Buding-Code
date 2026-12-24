import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentReadAloud,
  createReadAloudController,
  readAloudButtonAction,
} from "@t3tools/client-runtime/read-aloud";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";
import { useSyncExternalStore } from "react";

import { m, useMessages } from "../../i18n/messages.ts";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { preferencesAtom } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { getNativeVoice, runSpeech } from "../../state/voice.ts";
import { Icon } from "../../ui/Icon.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert } from "../../ui/uikit.ts";

export const speechConnection = (environmentId: EnvironmentId) =>
  Option.getOrNull(
    appAtomRegistry.get(environmentSession.preparedConnectionValueAtom(environmentId)),
  );
const environment = createEnvironmentReadAloud({ connection: speechConnection, run: runSpeech });

export const readAloudController = createReadAloudController(
  async (text, settings, signal, from) => {
    const stream =
      settings.provider == "system" ? null : await environment.start(text, settings, signal, from);
    const voice = getNativeVoice();
    let finish: (success: boolean) => void;
    const finished = new Promise<void>((resolve, reject) => {
      finish = (success) => {
        if (success) resolve();
        else reject(new Error(m(msg("Could not read this response."))));
      };
    });
    const unsubscribe = onAppStateChange((state) => {
      if (!settings.backgroundPlayback && state == "background") readAloudController.stop();
    });
    let playing = false;
    return {
      finished,
      async play() {
        signal.throwIfAborted();
        playing = true;
        if (stream) voice.playSpeech(stream.url, stream.rate(settings.speed), finish);
        else voice.speak(text, settings.speed, finish);
      },
      pause: () => voice.stopSpeech(),
      stop() {
        unsubscribe();
        if (playing) voice.stopSpeech();
        finish(true);
      },
    };
  },
  () => Promise.resolve(m),
);

export function ReadAloudButton(props: { readonly id: string; readonly text: string }) {
  const resolve = useMessages();
  const theme = useTheme();
  const settings = useAtomValue(preferencesAtom, (preferences) => preferences.readAloud);
  const action = useSyncExternalStore(readAloudController.subscribe, () =>
    readAloudButtonAction(readAloudController.getSnapshot(), props.id),
  );
  if (settings.provider == "off") return null;
  return (
    <Pressable
      layout={{ width: 30, height: 30, alignItems: "center", justifyContent: "center" }}
      onPress={async () => {
        await readAloudController.toggle(props.id, props.text, settings);
        const result = readAloudController.getSnapshot();
        if (result.id == props.id && result.status == "error" && result.error) {
          alert(resolve(msg("Could not read aloud")), result.error);
        }
      }}
    >
      <Icon
        name={action == "read" ? "waveform" : "stop.fill"}
        size={15}
        color={action == "read" ? theme.iconSubtle : theme.primary}
      />
    </Pressable>
  );
}

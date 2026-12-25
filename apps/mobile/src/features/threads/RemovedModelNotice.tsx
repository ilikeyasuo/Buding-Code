import { useAtomValue } from "@effect/atom-react";
import {
  findFirstAllowedFallbackModel,
  isSharedRestrictedSession,
} from "@t3tools/client-runtime/sandbox";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ModelSelection } from "@t3tools/contracts/modelSelection";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { environmentSession } from "../../state/session";
import {
  updateComposerDraftSettings,
  useComposerDraftSettings,
} from "../../state/use-composer-drafts";

/**
 * Shown on restricted/policy-scoped shared environments when the thread's persisted model
 * is no longer present in the environment's allowed models list.
 */
export function RemovedModelNotice(props: {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
  readonly threadModelSelection: ModelSelection;
  readonly providers: ReadonlyArray<ServerProvider> | undefined;
}) {
  const gt = useGT();
  const sessionState = useAtomValue(environmentSession.sessionStateAtom(props.environmentId));
  const draftSettings = useComposerDraftSettings(props.threadKey);
  const session = AsyncResult.getOrElse(sessionState, () => null);
  const isPolicyScoped = isSharedRestrictedSession(session) || session?.modelPolicy !== undefined;
  if (!isPolicyScoped || !props.providers || props.providers.length === 0) return null;

  const activeSelection = draftSettings.modelSelection ?? props.threadModelSelection;
  const resolution = findFirstAllowedFallbackModel({
    currentSelection: activeSelection,
    providers: props.providers,
  });
  if (!resolution.isMissing) return null;
  const fallback = resolution.fallback;

  return (
    <View className="gap-2 px-4 pb-3">
      <AppText textRole="footnote" className="text-foreground-muted">
        {fallback
          ? gt`Model ${{ model: activeSelection.model }} is no longer allowed. Switch to an available model to continue this thread.`
          : gt`Model ${{ model: activeSelection.model }} is no longer allowed, and no models are currently available on this shared environment.`}
      </AppText>
      {fallback ? (
        <Button
          label={gt`Switch to ${{ model: fallback.label }}`}
          onPress={() =>
            updateComposerDraftSettings(props.threadKey, {
              modelSelection: {
                instanceId: ProviderInstanceId.make(fallback.instanceId),
                model: fallback.model,
              },
            })
          }
        />
      ) : null}
    </View>
  );
}

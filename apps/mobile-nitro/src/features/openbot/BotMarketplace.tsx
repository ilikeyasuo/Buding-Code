import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  marketplaceItems,
  marketplaceResult,
  requestMarketplace,
  type MarketplaceAction,
  type MarketplaceProps,
  type MarketplaceState,
} from "@t3tools/shared/openbotMarketplace";
import { msg } from "gt-i18n";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { serverEnvironment } from "../../state/server.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { promptSecret } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

export function BotMarketplace(
  props: MarketplaceProps & { environmentId: EnvironmentId; onInstall?: () => void },
) {
  const m = useMessages();
  const [state, setState] = useState<MarketplaceState | null>(null);
  const [busy, setBusy] = useState(false);
  const { environmentId } = props;
  const allowed = useAtomValue(serverEnvironment.openBotMarketplace.permissionAtom(environmentId));
  const theme = useTheme();
  const title = m(msg("OpenBot marketplace"));
  const run = async (input: MarketplaceAction) => {
    if (input._tag == "display") return setState(input.state);
    setBusy(true);
    const result = await requestMarketplace(
      input,
      !state || input._tag == "verify" ? props.incoming?.preview : undefined,
      (command) =>
        runAtomCommand(appAtomRegistry, serverEnvironment.openBotMarketplace, {
          environmentId,
          input: command,
        }),
    );
    setBusy(false);
    if (result._tag != "Success") return reportOpenBotFailure(title, result, m);
    if (result.value._tag == "installed" && !props.botId && props.onInstall)
      return props.onInstall();
    setState(marketplaceResult(state, input, result.value));
  };
  const opened = useRef(false);
  const previewLink = useEffectEvent(() => {
    void run({ _tag: "account" });
  });
  // Resume the inbound link when this host first grants access.
  useEffect(() => {
    if (opened.current || !allowed || !props.incoming?.autoOpen) return;
    opened.current = true;
    previewLink();
  }, [allowed, props.incoming?.autoOpen]);
  if (!allowed) return null;

  const enterCode = async (challengeId: string) => {
    const code = await promptSecret({
      title,
      placeholder: m(msg("Verification code")),
      message: m(msg("Verification code")),
      confirmText: m(msg("Sign in")),
    });
    if (code?.trim()) await run({ _tag: "verify", challengeId, code: code.trim() });
  };
  return (
    <GroupedSection title={title}>
      <View layout={{ gap: 8, padding: 16 }}>
        <Button
          compact
          tone="secondary"
          disabled={busy}
          label={state ? m(msg("Collapse")) : props.incoming ? m(msg("Preview")) : m(msg("Open"))}
          onPress={() => (state ? setState(null) : void run({ _tag: "account" }))}
        />
        {state
          ? marketplaceItems(state, props, m).map((item) => {
              if (item.kind == "field")
                return item.type == "code" ? null : (
                  <TextInput
                    key={item.type}
                    placeholder={item.label}
                    defaultValue={state.value}
                    onTextChanged={(event) =>
                      setState({ ...state, value: event.text.slice(0, item.maxLength) })
                    }
                    layout={{ minHeight: 34 }}
                  />
                );
              if (item.kind == "text")
                return (
                  <Text
                    key={item.key}
                    fontSize={item.strong ? 14 : 12}
                    color={item.strong ? theme.primaryText : theme.secondary}
                    numberOfLines={0}
                  >
                    {item.text}
                  </Text>
                );
              const action = item.action;
              if (action._tag == "verify")
                return (
                  <Button
                    key={item.key}
                    compact
                    label={item.label}
                    disabled={busy}
                    onPress={() => void enterCode(action.challengeId)}
                  />
                );
              return (
                <Button
                  key={item.key}
                  compact
                  tone={item.primary ? "primary" : "secondary"}
                  label={item.label}
                  disabled={busy || item.disabled}
                  onPress={() => void run(item.action)}
                />
              );
            })
          : null}
      </View>
    </GroupedSection>
  );
}

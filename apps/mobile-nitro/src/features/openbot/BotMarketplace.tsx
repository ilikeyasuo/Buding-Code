import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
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
                return (
                  <View key={item.type} layout={{ gap: 6 }}>
                    {item.type == "code" ? (
                      <Text fontSize={12} color={theme.secondary} numberOfLines={0}>
                        {m(msg("Enter the verification code sent to your email."))}
                      </Text>
                    ) : null}
                    <View
                      layout={{
                        paddingLeft: 10,
                        paddingRight: 10,
                        paddingTop: 4,
                        paddingBottom: 4,
                        borderWidth: 1,
                      }}
                      style={{
                        background: theme.screen,
                        borderColor: theme.border,
                        cornerRadius: 8,
                      }}
                    >
                      <TextInput
                        placeholder={item.label}
                        defaultValue={state.value}
                        onTextChanged={(event) =>
                          setState({ ...state, value: event.text.slice(0, item.maxLength) })
                        }
                        layout={{ minHeight: 34 }}
                      />
                    </View>
                  </View>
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

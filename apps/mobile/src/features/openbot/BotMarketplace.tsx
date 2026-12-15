import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import {
  marketplaceItems,
  marketplaceResult,
  type MarketplaceAction,
  type MarketplaceProps,
  type MarketplaceState,
} from "@t3tools/shared/openbotMarketplace";
import { useState } from "react";
import { msg, useMessages } from "gt-react-native";
import { View, TextInput } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportOpenBotFailure } from "./openbotHelpers";
import { SettingsSection } from "../settings/components/SettingsSection";

export function BotMarketplace(
  props: MarketplaceProps & { environmentId: EnvironmentId; onInstall: () => void },
) {
  const m = useMessages();
  const [state, setState] = useState<MarketplaceState | null>(null);
  const [busy, setBusy] = useState(false);
  const { environmentId } = props;
  const allowed = useAtomValue(serverEnvironment.openBotMarketplace.permissionAtom(environmentId));
  const request = useAtomCommand(serverEnvironment.openBotMarketplace, { reportFailure: false });
  if (!allowed) return null;
  const title = m(msg("OpenBot marketplace"));
  const run = async (input: MarketplaceAction) => {
    if (input._tag == "display") return setState(input.state);
    setBusy(true);
    const result = await request({ environmentId, input });
    setBusy(false);
    if (result._tag != "Success") return reportOpenBotFailure(title, result);
    if (result.value._tag == "installed" && !props.botId) return props.onInstall();
    setState(marketplaceResult(state, input, result.value));
  };
  return (
    <SettingsSection title={title}>
      <View className="gap-2 px-4 py-3">
        <Button
          size="compact"
          tone="secondary"
          disabled={busy}
          label={state ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => (state ? setState(null) : void run({ _tag: "account" }))}
        />
        {state
          ? marketplaceItems(state, props, m).map((item) => {
              if (item.kind == "field")
                return (
                  <TextInput
                    key={item.type}
                    value={state.value}
                    editable={!busy}
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={item.maxLength}
                    secureTextEntry={item.type == "code"}
                    keyboardType={item.type == "email" ? "email-address" : "default"}
                    placeholder={item.label}
                    accessibilityLabel={item.label}
                    className="rounded-lg border border-border px-3 py-2 text-foreground"
                    onChangeText={(value) => setState({ ...state, value })}
                  />
                );
              if (item.kind == "text")
                return (
                  <Text
                    key={item.key}
                    selectable
                    className={
                      item.strong
                        ? "text-sm font-medium text-foreground"
                        : "text-xs text-foreground-muted"
                    }
                  >
                    {item.text}
                  </Text>
                );
              return (
                <Button
                  key={item.key}
                  size="compact"
                  tone={item.primary ? "primary" : "secondary"}
                  label={item.label}
                  disabled={busy || item.disabled}
                  onPress={() => void run(item.action)}
                />
              );
            })
          : null}
      </View>
    </SettingsSection>
  );
}

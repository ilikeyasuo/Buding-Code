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
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { msg, useMessages } from "gt-react-native";
import { Modal, Pressable, TextInput, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportOpenBotFailure } from "./openbotHelpers";
import { SettingsSection } from "../settings/components/SettingsSection";

export function BotMarketplace(
  props: MarketplaceProps & { environmentId: EnvironmentId; onInstall?: () => void },
) {
  const m = useMessages();
  const [state, setState] = useState<MarketplaceState | null>(null);
  const [busy, setBusy] = useState(false);
  const [verifyChallengeId, setVerifyChallengeId] = useState<string | null>(null);
  const [verifyCode, setVerifyCode] = useState("");
  const { environmentId } = props;
  const allowed = useAtomValue(serverEnvironment.openBotMarketplace.permissionAtom(environmentId));
  const request = useAtomCommand(serverEnvironment.openBotMarketplace, { reportFailure: false });
  const title = m(msg("OpenBot marketplace"));
  const run = async (input: MarketplaceAction) => {
    if (input._tag == "display") return setState(input.state);
    setBusy(true);
    const result = await requestMarketplace(
      input,
      !state || input._tag == "verify" ? props.incoming?.preview : undefined,
      (command) => request({ environmentId, input: command }),
    );
    setBusy(false);
    if (result._tag != "Success") return reportOpenBotFailure(title, result);
    if (result.value._tag == "installed" && !props.botId && props.onInstall)
      return props.onInstall();
    setState(marketplaceResult(state, input, result.value));
  };
  const opened = useRef(false);
  const previewLink = useEffectEvent(() => {
    void run({ _tag: "account" });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Resume the inbound link when this host first grants access.
  useEffect(() => {
    if (opened.current || !allowed || !props.incoming?.autoOpen) return;
    opened.current = true;
    previewLink();
  }, [allowed, props.incoming?.autoOpen]);
  if (!allowed) return null;

  const submitVerifyCode = async () => {
    const challengeId = verifyChallengeId;
    const code = verifyCode.trim();
    if (!challengeId || !code || busy) return;
    setVerifyChallengeId(null);
    setVerifyCode("");
    await run({ _tag: "verify", challengeId, code });
  };

  return (
    <SettingsSection title={title}>
      <View className="gap-2 px-4 py-3">
        <Button
          size="compact"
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
                    value={state.value}
                    editable={!busy}
                    autoCapitalize="none"
                    autoCorrect={false}
                    maxLength={item.maxLength}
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
              if (item.action._tag == "verify") {
                const { challengeId } = item.action;
                return (
                  <Button
                    key={item.key}
                    size="compact"
                    tone={item.primary ? "primary" : "secondary"}
                    label={item.label}
                    disabled={busy}
                    onPress={() => {
                      setVerifyCode("");
                      setVerifyChallengeId(challengeId);
                    }}
                  />
                );
              }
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
      <Modal
        visible={verifyChallengeId !== null}
        transparent
        animationType="fade"
        onRequestClose={() => setVerifyChallengeId(null)}
      >
        <Pressable
          className="flex-1 items-center justify-center bg-black/60 px-6"
          onPress={() => setVerifyChallengeId(null)}
        >
          <Pressable
            className="w-full max-w-sm gap-3 rounded-2xl border border-border bg-surface p-4"
            onPress={() => undefined}
          >
            <Text className="font-t3-semibold text-base text-foreground">{title}</Text>
            <Text className="text-xs text-foreground-muted">
              {m(msg("Enter the verification code sent to your email."))}
            </Text>
            <TextInput
              value={verifyCode}
              onChangeText={setVerifyCode}
              placeholder={m(msg("Verification code"))}
              accessibilityLabel={m(msg("Verification code"))}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus
              secureTextEntry
              className="rounded-xl border border-border bg-screen px-3 py-2.5 text-sm text-foreground"
              onSubmitEditing={() => void submitVerifyCode()}
            />
            <View className="flex-row justify-end gap-2">
              <Button
                size="compact"
                tone="secondary"
                label={m(msg("Cancel"))}
                onPress={() => {
                  setVerifyChallengeId(null);
                  setVerifyCode("");
                }}
              />
              <Button
                size="compact"
                tone="primary"
                label={m(msg("Sign in"))}
                disabled={busy || !verifyCode.trim()}
                onPress={() => void submitVerifyCode()}
              />
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </SettingsSection>
  );
}

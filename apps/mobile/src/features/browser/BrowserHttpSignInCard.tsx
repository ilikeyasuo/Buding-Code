import * as Haptics from "expo-haptics";
import { msg, useMessages } from "gt-react-native";
import { type ComponentRef, useRef, useState } from "react";
import { TextInput, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import {
  BROWSER_HTTP_SIGN_IN_PASSWORD_LIMIT,
  BROWSER_HTTP_SIGN_IN_USERNAME_LIMIT,
} from "./browserOverlayLogic";

export {
  BROWSER_HTTP_SIGN_IN_PASSWORD_LIMIT,
  BROWSER_HTTP_SIGN_IN_USERNAME_LIMIT,
  parseAuthDialogMessage,
  type ParsedAuthDialog,
} from "./browserOverlayLogic";

export function BrowserHttpSignInCard({
  site,
  realm,
  refused,
  initialUsername,
  onUsernameChange,
  answer,
}: {
  readonly site: string;
  readonly realm?: string | null;
  readonly refused: boolean;
  readonly initialUsername: string;
  readonly onUsernameChange: (username: string) => void;
  readonly answer: (
    value: { readonly username: string; readonly password: string } | null,
  ) => Promise<void> | void;
}) {
  const m = useMessages();
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const passwordField = useRef<ComponentRef<typeof TextInput>>(null);
  const ready = !pending && Boolean(username || password);

  const run = async (value: { readonly username: string; readonly password: string } | null) => {
    if (pending) return;
    setPending(true);
    setFailed(false);
    try {
      await answer(value);
    } catch {
      setFailed(true);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
    } finally {
      setPassword("");
      setPending(false);
    }
  };

  const submit = () => {
    if (ready) void run({ username, password });
  };

  const notice = failed
    ? m(msg("Could not send the sign-in."))
    : refused
      ? m(msg("The site did not accept this username or password."))
      : realm
        ? m(msg`This site asks for its own username and password (${{ realm }}).`)
        : m(msg("This site asks for its own username and password."));

  return (
    <View
      className="gap-3 rounded-2xl border border-secondary-border bg-secondary p-4"
      style={{ borderCurve: "continuous" }}
      accessibilityState={{ busy: pending }}
    >
      <View className="gap-0.5">
        <View className="flex-row items-center gap-2">
          <SymbolView
            name="person.crop.circle"
            size={16}
            tintColorClassName="accent-foreground"
            type="monochrome"
          />
          <AppText
            className="min-w-0 flex-1 text-sm font-semibold text-foreground"
            accessibilityRole="header"
          >
            {m(msg`Sign in to ${{ site }}`)}
          </AppText>
        </View>
        <AppText
          className={
            failed || refused ? "text-xs text-danger-text" : "text-xs text-foreground-muted"
          }
          accessibilityLiveRegion={failed || refused ? "polite" : undefined}
        >
          {notice}
        </AppText>
      </View>
      <TextInput
        accessibilityLabel={m(msg("Username"))}
        placeholder={m(msg("Username"))}
        placeholderTextColorClassName="accent-placeholder"
        selectionColorClassName="accent-focus/32"
        className="min-h-[44px] rounded-xl border border-input-border bg-input px-3 py-2 text-base text-foreground"
        autoCorrect={false}
        autoCapitalize="none"
        autoComplete="off"
        maxLength={BROWSER_HTTP_SIGN_IN_USERNAME_LIMIT}
        value={username}
        editable={!pending}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => passwordField.current?.focus()}
        onChangeText={(value) => {
          setUsername(value);
          onUsernameChange(value);
        }}
      />
      <TextInput
        ref={passwordField}
        accessibilityLabel={m(msg("Password"))}
        placeholder={m(msg("Password"))}
        placeholderTextColorClassName="accent-placeholder"
        selectionColorClassName="accent-focus/32"
        className="min-h-[44px] rounded-xl border border-input-border bg-input px-3 py-2 text-base text-foreground"
        secureTextEntry
        autoCorrect={false}
        autoCapitalize="none"
        autoComplete="off"
        maxLength={BROWSER_HTTP_SIGN_IN_PASSWORD_LIMIT}
        value={password}
        editable={!pending}
        returnKeyType="go"
        onSubmitEditing={submit}
        onChangeText={setPassword}
      />
      <View className="flex-row justify-end gap-2">
        <Button
          label={m(msg("Cancel"))}
          tone="text"
          disabled={pending}
          onPress={() => void run(null)}
        />
        <Button label={m(msg("Sign in"))} tone="secondary" disabled={!ready} onPress={submit} />
      </View>
    </View>
  );
}

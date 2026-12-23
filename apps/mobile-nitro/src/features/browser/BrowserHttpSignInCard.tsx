import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { useTheme } from "../../ui/theme.ts";
import { impactHaptic } from "../../ui/uikit.ts";
import {
  BROWSER_HTTP_SIGN_IN_PASSWORD_LIMIT,
  BROWSER_HTTP_SIGN_IN_USERNAME_LIMIT,
} from "./browserOverlayLogic.ts";

export {
  BROWSER_HTTP_SIGN_IN_PASSWORD_LIMIT,
  BROWSER_HTTP_SIGN_IN_USERNAME_LIMIT,
  parseAuthDialogMessage,
  type ParsedAuthDialog,
} from "./browserOverlayLogic.ts";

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
  const theme = useTheme();
  const [username, setUsername] = useState(initialUsername);
  const [password, setPassword] = useState("");
  const [passwordResetKey, setPasswordResetKey] = useState(0);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const ready = !pending && Boolean(username || password);

  const run = async (value: { readonly username: string; readonly password: string } | null) => {
    if (pending) return;
    setPending(true);
    setFailed(false);
    try {
      await answer(value);
    } catch {
      setFailed(true);
      impactHaptic();
    } finally {
      setPassword("");
      setPasswordResetKey((k) => k + 1);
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
      layout={{ gap: 12, padding: 16, borderWidth: 1 }}
      style={{
        background: theme.card,
        cornerRadius: 18,
        borderColor: theme.border,
      }}
    >
      <View layout={{ gap: 4 }}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
          <Icon name="person.crop.circle" size={16} color={theme.foreground} />
          <Text
            fontSize={14}
            fontWeight="semibold"
            color={theme.foreground}
            numberOfLines={1}
            layout={{ flex: 1 }}
          >
            {m(msg`Sign in to ${{ site }}`)}
          </Text>
        </View>
        <Text
          fontSize={12}
          color={failed || refused ? theme.danger : theme.secondary}
          numberOfLines={0}
        >
          {notice}
        </Text>
      </View>
      <View
        layout={{ paddingLeft: 10, paddingRight: 10, borderWidth: 1 }}
        style={{
          background: theme.subtle,
          cornerRadius: 10,
          borderColor: theme.border,
        }}
      >
        <TextInput
          defaultValue={initialUsername}
          placeholder={m(msg("Username"))}
          onBeforeTextChange={(edit) =>
            edit.proposedText.slice(0, BROWSER_HTTP_SIGN_IN_USERNAME_LIMIT)
          }
          onTextChanged={(change) => {
            setUsername(change.text);
            onUsernameChange(change.text);
          }}
          layout={{ height: 42 }}
        />
      </View>
      <View
        layout={{ paddingLeft: 10, paddingRight: 10, borderWidth: 1 }}
        style={{
          background: theme.subtle,
          cornerRadius: 10,
          borderColor: theme.border,
        }}
      >
        <TextInput
          key={passwordResetKey}
          defaultValue=""
          placeholder={m(msg("Password"))}
          onBeforeTextChange={(edit) =>
            edit.proposedText.slice(0, BROWSER_HTTP_SIGN_IN_PASSWORD_LIMIT)
          }
          onTextChanged={(change) => setPassword(change.text)}
          layout={{ height: 42 }}
        />
      </View>
      <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
        <Button
          compact
          tone="text"
          label={m(msg("Cancel"))}
          disabled={pending}
          onPress={() => void run(null)}
        />
        <Button
          compact
          tone="secondary"
          label={m(msg("Sign in"))}
          disabled={!ready}
          onPress={submit}
        />
      </View>
    </View>
  );
}

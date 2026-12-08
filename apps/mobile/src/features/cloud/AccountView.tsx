import { useAuth } from "@clerk/expo";
import {
  AuthView,
  type UserProfileCustomPage,
  UserProfileView,
} from "@clerk/expo/native-components";
import type { OidcAccountSession } from "@t3tools/client-runtime/relay";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { useGT } from "gt-react-native";
import { useEffect, useState } from "react";
import { Text, View } from "react-native";

import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useOidcAccount } from "./accountAuth";
import { getOidcSession, isOidcSignInCancelled } from "./oidcSession";
import { ClerkButtonRow, ClerkRow, T3ConnectProfilePage } from "./T3ConnectProfilePage";

const USER_PROFILE_CUSTOM_PAGES = [
  {
    path: "t3-connect",
    label: "T3 Connect",
    icon: "globe",
    content: <T3ConnectProfilePage />,
  },
] satisfies UserProfileCustomPage[];

/** Sign-in or the profile. Signing in or out finishes its job, so it closes. */
export function AccountView(props: { readonly onClose: () => void }) {
  const oidcSession = getOidcSession();
  if (oidcSession !== null) {
    return <OidcAccountView session={oidcSession} onClose={props.onClose} />;
  }
  return <ClerkAccountView onClose={props.onClose} />;
}

/** Self-hosted relay builds: sign in through the relay's OIDC provider in the system browser. */
function OidcAccountView(props: {
  readonly session: OidcAccountSession;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const account = useOidcAccount();
  const [signingIn, setSigningIn] = useState(false);

  const signIn = async () => {
    setSigningIn(true);
    const result = await settlePromise(() => props.session.signIn()).finally(() =>
      setSigningIn(false),
    );
    if (result._tag === "Success") return;
    const error = squashAtomCommandFailure(result);
    if (isOidcSignInCancelled(error)) return;
    Dialog.alert(gt`Sign-in did not finish`, error instanceof Error ? error.message : undefined);
  };

  const confirmSignOut = () =>
    Dialog.confirm({
      title: gt`Sign out?`,
      message: gt`This device stops reaching your servers through the relay until you sign in again. Direct connections keep working.`,
      confirmText: gt`Sign out`,
      destructive: true,
      onConfirm: () => {
        props.session.signOut();
        props.onClose();
      },
    });

  return (
    <View collapsable={false} className="flex-1 overflow-hidden bg-clerk-page">
      <SheetHeader presentation="inline" title={gt`Account`} onClose={props.onClose} />
      {account === null ? (
        <View className="flex-1 items-center justify-center gap-4 px-8">
          <Text className="text-center text-xl font-semibold text-clerk-foreground">
            {gt`Sign in to your relay`}
          </Text>
          <Text className="text-center text-base leading-normal text-clerk-foreground-muted">
            {gt`Your account lets this device reach your servers through the relay when it is not on the same network.`}
          </Text>
          <Button
            label={gt`Sign in`}
            tone="contrast"
            loading={signingIn}
            onPress={() => void signIn()}
          />
        </View>
      ) : (
        <T3ConnectProfilePage
          header={
            <>
              <ClerkRow
                title={account.name ?? account.email ?? account.id}
                subtitle={account.email ?? account.id}
              />
              <ClerkButtonRow label={gt`Sign out`} onPress={confirmSignOut} />
            </>
          }
        />
      )}
    </View>
  );
}

function ClerkAccountView(props: { readonly onClose: () => void }) {
  const { isLoaded, isSignedIn } = useAuth({ treatPendingAsSignedOut: false });
  // Fixed once Clerk loads, so signing out closes the profile instead of flashing the
  // sign-in form, and signing in closes before onboarding presents its own sheet.
  const [shownSignedIn, setShownSignedIn] = useState<boolean | null>(null);
  if (isLoaded && shownSignedIn === null) setShownSignedIn(isSignedIn === true);
  const { onClose } = props;

  // Clerk reports sign-in and sign-out only through its auth store (the native views and the
  // T3 Connect page can each change it), so this follows that store.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- closes the sheet when Clerk's auth store reports a sign-in or sign-out
  useEffect(() => {
    if (shownSignedIn !== null && isLoaded && (isSignedIn === true) !== shownSignedIn) onClose();
  }, [isLoaded, isSignedIn, onClose, shownSignedIn]);

  return (
    <View collapsable={false} className="flex-1 overflow-hidden bg-sheet">
      {shownSignedIn === null ? null : shownSignedIn ? (
        <UserProfileView
          customPages={USER_PROFILE_CUSTOM_PAGES}
          isDismissible={false}
          onHostBack={onClose}
        />
      ) : (
        <AuthView isDismissible={false} onHostBack={onClose} />
      )}
    </View>
  );
}

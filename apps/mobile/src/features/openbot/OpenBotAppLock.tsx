import { useAtomValue } from "@effect/atom-react";
import { BlurView } from "expo-blur";
import * as Haptics from "expo-haptics";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { AppState, Modal, Platform, Pressable, StyleSheet, TextInput, View } from "react-native";
import { FullWindowOverlay } from "react-native-screens";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { appAtomRegistry } from "../../state/atom-registry";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import {
  authenticateOpenBotBiometric,
  configureOpenBotNativeAppLock,
  createSaltedPinHashAsync,
  getOpenBotBiometricStatus,
  isOpenBotScopeLocked,
  lockOpenBotNow,
  markOpenBotUnlocked,
  openbotAppLockAtom,
  openbotPinBlockedUntil,
  persistOpenBotLockConfig,
  requiresOpenBotReauthForConfigChange,
  requiresOpenBotReauthForPinChange,
  setOpenBotSecureScreen,
  shouldLockAfterAway,
  takeOpenBotAwayState,
  verifyOpenBotPinAsync,
  type OpenBotAppLockConfig,
  type OpenBotBiometricKind,
  type OpenBotLockScope,
} from "./openbotAppLockStore";

const PIN_KEYS = [
  { id: "d1", label: "1" },
  { id: "d2", label: "2" },
  { id: "d3", label: "3" },
  { id: "d4", label: "4" },
  { id: "d5", label: "5" },
  { id: "d6", label: "6" },
  { id: "d7", label: "7" },
  { id: "d8", label: "8" },
  { id: "d9", label: "9" },
  { id: "spacer", label: "" },
  { id: "d0", label: "0" },
  { id: "del", label: "⌫" },
] as const;

const LOCK_TIMEOUTS = [
  { ms: 0, label: msg("Immediately") },
  { ms: 60_000, label: msg("1 min") },
  { ms: 5 * 60_000, label: msg("5 min") },
  { ms: 15 * 60_000, label: msg("15 min") },
] as const;

function biometricLabelFor(kind: OpenBotBiometricKind, m: ReturnType<typeof useMessages>): string {
  switch (kind) {
    case "faceId":
      return m(msg("Face ID"));
    case "touchId":
      return m(msg("Touch ID"));
    case "opticId":
      return m(msg("Optic ID"));
    case "phone":
      return m(msg("Device biometrics"));
    case "none":
      return m(msg("Biometrics"));
  }
}

function LockPadCard({
  scope,
  autoPromptBiometric = false,
}: {
  readonly scope: OpenBotLockScope;
  readonly autoPromptBiometric?: boolean;
}) {
  const m = useMessages();
  const state = useAtomValue(openbotAppLockAtom);
  const [pin, setPin] = useState("");
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [biometricKind, setBiometricKind] = useState<OpenBotBiometricKind>("none");
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const autoPromptedRef = useRef(false);

  const blockedUntil = openbotPinBlockedUntil(state.attempts, now);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes native OS biometric availability when lock pad mounts
  useEffect(() => {
    let active = true;
    void getOpenBotBiometricStatus().then((status) => {
      if (!active) return;
      setBiometricAvailable(status.available);
      setBiometricKind(status.kind);
    });
    return () => {
      active = false;
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ticks countdown clock while PIN lockout is active
  useEffect(() => {
    if (blockedUntil === null) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [blockedUntil]);

  const handleBiometric = async () => {
    const ok = await authenticateOpenBotBiometric(m(msg("Unlock Bud Code")), m(msg("Use PIN")));
    if (ok) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => undefined,
      );
      markOpenBotUnlocked(appAtomRegistry);
      setPin("");
      setError(null);
    }
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- auto-prompts Face ID / Touch ID once on full-app lock presentation
  useEffect(() => {
    if (
      !autoPromptBiometric ||
      autoPromptedRef.current ||
      !state.config.biometricEnabled ||
      !biometricAvailable ||
      AppState.currentState !== "active"
    ) {
      return;
    }
    autoPromptedRef.current = true;
    void handleBiometric();
  });

  const expectedPinLength = state.config.pinLength ?? null;
  const maxPinLength = expectedPinLength ?? 6;
  const remainingSec = blockedUntil ? Math.max(1, Math.ceil((blockedUntil - now) / 1000)) : 0;

  const submitPin = async (candidate: string) => {
    if (verifying) return;
    setVerifying(true);
    const attemptAt = Date.now();
    setNow(attemptAt);
    const outcome = await verifyOpenBotPinAsync(appAtomRegistry, candidate, attemptAt).finally(() =>
      setVerifying(false),
    );
    setPin("");
    if (outcome === "unlocked") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(
        () => undefined,
      );
      setError(null);
    } else if (outcome === "blocked") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
      setError(null);
    } else {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
      setError(m(msg("Incorrect PIN.")));
    }
  };

  const handleDigit = (digit: string) => {
    if (digit === "" || verifying) return;
    setNow(Date.now());
    setError(null);
    if (digit === "⌫") {
      setPin((prev) => prev.slice(0, -1));
      return;
    }
    const next = (pin + digit).slice(0, maxPinLength);
    setPin(next);
    if (expectedPinLength !== null && next.length === expectedPinLength) {
      void submitPin(next);
    }
  };

  const handleSubmitPin = () => {
    if (pin.length < 4) {
      setError(m(msg("Enter at least 4 digits.")));
      return;
    }
    void submitPin(pin);
  };

  const scopeLabel =
    scope === "app"
      ? m(msg("Bud Code"))
      : scope === "vault"
        ? m(msg("Vault"))
        : scope === "remoteDesktop"
          ? m(msg("Remote Desktop"))
          : m(msg("OpenBot Hub"));

  const hasPin = state.config.pinHash !== null;
  const canBiometric = state.config.biometricEnabled && biometricAvailable;
  const methodLabel = biometricLabelFor(biometricKind, m);

  return (
    <View className="flex-1 items-center justify-center gap-4 bg-screen px-6 py-8">
      <View className="w-full max-w-sm gap-3 rounded-2xl border border-border-subtle bg-sheet p-5">
        <Text className="text-center font-t3-semibold text-base text-foreground">
          {m(msg`${{ scope: scopeLabel }} is locked`)}
        </Text>
        <Text className="text-center text-xs text-foreground-muted">
          {hasPin
            ? canBiometric
              ? m(msg`Use ${{ method: methodLabel }} or enter your PIN to continue.`)
              : m(msg("Enter your PIN to continue."))
            : m(msg`Authenticate with ${{ method: methodLabel }} to continue.`)}
        </Text>
        {hasPin ? (
          <View className="flex-row justify-center gap-2 py-2">
            {Array.from({ length: maxPinLength }, (_, idx) => (
              <View
                key={idx}
                className={`size-3 rounded-full border ${
                  idx < pin.length ? "border-accent bg-accent" : "border-border-subtle bg-surface"
                }`}
              />
            ))}
          </View>
        ) : null}
        {blockedUntil ? (
          <Text className="text-center text-xs text-danger-foreground">
            {m(msg`Try again in ${{ seconds: remainingSec }}s.`)}
          </Text>
        ) : error ? (
          <Text className="text-center text-xs text-danger-foreground">{error}</Text>
        ) : null}
        {hasPin ? (
          <View className="flex-row flex-wrap justify-center gap-2">
            {PIN_KEYS.map((key) => (
              <Pressable
                key={key.id}
                disabled={key.label === "" || blockedUntil !== null || verifying}
                accessibilityRole="button"
                onPress={() => handleDigit(key.label)}
                className={`h-11 w-20 items-center justify-center rounded-xl ${
                  key.label === ""
                    ? "bg-transparent"
                    : "border border-border-subtle bg-surface active:opacity-70"
                }`}
              >
                <Text className="font-t3-semibold text-base text-foreground">{key.label}</Text>
              </Pressable>
            ))}
          </View>
        ) : null}
        <View className="flex-row flex-wrap justify-center gap-2 pt-1">
          {canBiometric ? (
            <Button
              size="compact"
              tone={hasPin ? "secondary" : "primary"}
              disabled={verifying}
              label={m(msg`Unlock with ${{ method: methodLabel }}`)}
              onPress={() => void handleBiometric()}
            />
          ) : null}
          {hasPin ? (
            <Button
              size="compact"
              tone="primary"
              disabled={pin.length < 4 || blockedUntil !== null || verifying}
              label={verifying ? m(msg("Verifying…")) : m(msg("Unlock"))}
              onPress={handleSubmitPin}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

export function OpenBotLockGate({
  scope,
  children,
}: {
  readonly scope: OpenBotLockScope;
  readonly children: ReactNode;
}) {
  const state = useAtomValue(openbotAppLockAtom);
  const locked = isOpenBotScopeLocked(state, scope);
  if (!locked) return <>{children}</>;
  return <LockPadCard scope={scope} />;
}

/** Root overlay providing full-app lock and OS app-switcher privacy curtain (iOS blur + Android FLAG_SECURE). */
export function OpenBotAppLockOverlay() {
  const m = useMessages();
  const state = useAtomValue(openbotAppLockAtom);
  const [covered, setCovered] = useState(false);
  const backgroundedAtRef = useRef<number | null>(null);
  const { config } = state;
  const shouldProtectRecents = config.enabled && (config.protectApp || config.privacyCurtain);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- syncs native background monitor and Android FLAG_SECURE with app lock config
  useEffect(() => {
    void configureOpenBotNativeAppLock(
      config.enabled,
      config.enabled && config.lockWithPhone !== false,
    );
    void setOpenBotSecureScreen(shouldProtectRecents);
  }, [config.enabled, config.lockWithPhone, shouldProtectRecents]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to AppState transitions for privacy curtain and auto-lock timeout
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (next) => {
      const current = appAtomRegistry.get(openbotAppLockAtom);
      const activeConfig = current.config;
      const curtainActive =
        activeConfig.enabled && (activeConfig.protectApp || activeConfig.privacyCurtain);

      if (next !== "active") {
        if (curtainActive) {
          setCovered(true);
        }
        if (next === "background" && backgroundedAtRef.current === null) {
          backgroundedAtRef.current = Date.now();
        }
        return;
      }

      const fallbackAwayMs =
        backgroundedAtRef.current !== null ? Date.now() - backgroundedAtRef.current : null;
      backgroundedAtRef.current = null;

      void takeOpenBotAwayState().then((nativeAway) => {
        const latest = appAtomRegistry.get(openbotAppLockAtom);
        const awayMs = nativeAway?.awayMs ?? fallbackAwayMs;
        const phoneLocked = nativeAway?.phoneLocked ?? false;
        if (shouldLockAfterAway(latest, awayMs, phoneLocked)) {
          lockOpenBotNow(appAtomRegistry);
        }
        setCovered(false);
      });
    });

    return () => subscription.remove();
  }, []);

  const appLocked = config.enabled && config.protectApp && isOpenBotScopeLocked(state, "app");
  const showCurtain = covered && shouldProtectRecents;

  if (!appLocked && !showCurtain) return null;

  const overlayContent = appLocked ? (
    <View style={StyleSheet.absoluteFill}>
      <LockPadCard scope="app" autoPromptBiometric />
    </View>
  ) : (
    <View style={StyleSheet.absoluteFill}>
      {Platform.OS === "ios" ? (
        <BlurView intensity={85} tint="systemChromeMaterial" style={StyleSheet.absoluteFill}>
          <View className="flex-1 items-center justify-center gap-3 px-8">
            <SymbolView
              name={{ ios: "lock.fill", android: "lock" }}
              size={28}
              tintColorClassName="accent-foreground"
            />
            <Text className="font-t3-semibold text-base text-foreground">{m(msg("Bud Code"))}</Text>
          </View>
        </BlurView>
      ) : (
        <View className="flex-1 items-center justify-center gap-3 bg-screen px-8">
          <SymbolView
            name={{ ios: "lock.fill", android: "lock" }}
            size={28}
            tintColorClassName="accent-foreground"
          />
          <Text className="font-t3-semibold text-base text-foreground">{m(msg("Bud Code"))}</Text>
        </View>
      )}
    </View>
  );

  if (Platform.OS === "ios") {
    return <FullWindowOverlay>{overlayContent}</FullWindowOverlay>;
  }

  return (
    <Modal visible transparent={false} animationType="none" statusBarTranslucent>
      {overlayContent}
    </Modal>
  );
}

export function OpenBotAppLockSettings() {
  const m = useMessages();
  const state = useAtomValue(openbotAppLockAtom);
  const [configuringPin, setConfiguringPin] = useState(false);
  const [pinReauthVerified, setPinReauthVerified] = useState(false);
  const [pinDraft, setPinDraft] = useState("");
  const [confirmDraft, setConfirmDraft] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [savingPin, setSavingPin] = useState(false);
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [biometricKind, setBiometricKind] = useState<OpenBotBiometricKind>("none");
  const [pendingChallenge, setPendingChallenge] = useState<{
    readonly reason: string;
    readonly apply: () => void | Promise<void>;
  } | null>(null);
  const [currentPinDraft, setCurrentPinDraft] = useState("");
  const [verifyingChallenge, setVerifyingChallenge] = useState(false);
  const [challengeError, setChallengeError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes native OS biometric hardware for settings toggle
  useEffect(() => {
    let active = true;
    void getOpenBotBiometricStatus().then((status) => {
      if (!active) return;
      setBiometricAvailable(status.available);
      setBiometricKind(status.kind);
    });
    return () => {
      active = false;
    };
  }, []);

  const blockedUntil = openbotPinBlockedUntil(state.attempts, now);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ticks countdown clock while PIN lockout is active during re-auth
  useEffect(() => {
    if (blockedUntil === null || pendingChallenge === null) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [blockedUntil, pendingChallenge]);

  const { config } = state;
  const methodLabel = biometricLabelFor(biometricKind, m);
  const canBiometricReauth = config.biometricEnabled && biometricAvailable;

  const runProtectedChange = async (reason: string, apply: () => void | Promise<void>) => {
    setPinError(null);
    setChallengeError(null);
    if (canBiometricReauth) {
      const verified = await authenticateOpenBotBiometric(
        reason,
        config.pinHash !== null ? m(msg("Use PIN")) : m(msg("Cancel")),
      );
      if (verified) {
        await apply();
        return;
      }
      if (config.pinHash === null) {
        setPinError(m(msg("Authentication required to change App Lock settings.")));
        return;
      }
    }
    if (config.pinHash !== null) {
      setNow(Date.now());
      setCurrentPinDraft("");
      setChallengeError(null);
      setPendingChallenge({ reason, apply });
      return;
    }
    setPinError(m(msg("Authentication required to change App Lock settings.")));
  };

  const applyConfigChange = (nextConfig: OpenBotAppLockConfig, reason: string) => {
    if (!requiresOpenBotReauthForConfigChange(config, nextConfig)) {
      persistOpenBotLockConfig(appAtomRegistry, nextConfig);
      return;
    }
    void runProtectedChange(reason, () => {
      persistOpenBotLockConfig(appAtomRegistry, nextConfig);
    });
  };

  const submitCurrentPinChallenge = async () => {
    if (!pendingChallenge || verifyingChallenge) return;
    const clean = currentPinDraft.trim();
    if (clean.length < 4) {
      setChallengeError(m(msg("Enter your current PIN.")));
      return;
    }
    setVerifyingChallenge(true);
    const attemptAt = Date.now();
    setNow(attemptAt);
    const outcome = await verifyOpenBotPinAsync(appAtomRegistry, clean, attemptAt).finally(() =>
      setVerifyingChallenge(false),
    );
    setCurrentPinDraft("");
    if (outcome === "unlocked") {
      const action = pendingChallenge.apply;
      setPendingChallenge(null);
      setChallengeError(null);
      await action();
    } else if (outcome === "blocked") {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
      setChallengeError(null);
    } else {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error).catch(() => undefined);
      setChallengeError(m(msg("Incorrect current PIN.")));
    }
  };

  const toggleBiometricMethod = async () => {
    if (!biometricAvailable) return;
    if (config.biometricEnabled) {
      applyConfigChange(
        { ...config, biometricEnabled: false },
        m(msg`Verify your identity to disable ${{ method: methodLabel }}`),
      );
      return;
    }
    const verified = await authenticateOpenBotBiometric(
      m(msg`Enable ${{ method: methodLabel }} for App Lock`),
      m(msg("Cancel")),
    );
    if (!verified) {
      setPinError(m(msg`Could not verify ${{ method: methodLabel }}.`));
      return;
    }
    setPinError(null);
    persistOpenBotLockConfig(appAtomRegistry, {
      ...config,
      enabled: true,
      biometricEnabled: true,
    });
  };

  const openPinEditor = () => {
    if (configuringPin) {
      setConfiguringPin(false);
      setPinReauthVerified(false);
      setPinDraft("");
      setConfirmDraft("");
      setPinError(null);
      return;
    }
    if (!requiresOpenBotReauthForPinChange(config)) {
      setPinReauthVerified(true);
      setConfiguringPin(true);
      setPinError(null);
      return;
    }
    void runProtectedChange(m(msg("Verify your identity to change your PIN")), () => {
      setPinReauthVerified(true);
      setConfiguringPin(true);
      setPinError(null);
    });
  };

  const savePin = async () => {
    if (requiresOpenBotReauthForPinChange(config) && !pinReauthVerified) {
      setPinError(m(msg("Verify your current PIN or biometrics before changing your PIN.")));
      return;
    }
    const clean = pinDraft.trim();
    if (!/^\d{4,6}$/.test(clean)) {
      setPinError(m(msg("PIN must be 4 to 6 digits.")));
      return;
    }
    if (clean !== confirmDraft.trim()) {
      setPinError(m(msg("PINs do not match.")));
      return;
    }
    setSavingPin(true);
    const pinHash = await createSaltedPinHashAsync(clean).finally(() => setSavingPin(false));
    persistOpenBotLockConfig(appAtomRegistry, {
      ...config,
      enabled: true,
      pinHash,
      pinLength: clean.length,
    });
    setConfiguringPin(false);
    setPinReauthVerified(false);
    setPinDraft("");
    setConfirmDraft("");
    setPinError(null);
  };

  const challengeRemainingSec = blockedUntil
    ? Math.max(1, Math.ceil((blockedUntil - now) / 1000))
    : 0;

  return (
    <SettingsSection title={m(msg("App Lock"))}>
      <View className="gap-3 px-4 py-3">
        <Text className="text-xs text-foreground-muted">
          {m(
            msg(
              "Require a salted PIN or Face ID / Touch ID to unlock the entire app or sensitive OpenBot views, and hide app previews in the OS switcher.",
            ),
          )}
        </Text>
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            size="compact"
            tone={config.enabled ? "primary" : "secondary"}
            label={config.enabled ? m(msg("Disable lock")) : m(msg("Enable lock"))}
            onPress={() => {
              if (config.enabled) {
                applyConfigChange(
                  { ...config, enabled: false },
                  m(msg("Verify your identity to disable App Lock")),
                );
              } else if (config.pinHash || (config.biometricEnabled && biometricAvailable)) {
                persistOpenBotLockConfig(appAtomRegistry, { ...config, enabled: true });
              } else if (biometricAvailable) {
                void toggleBiometricMethod();
              } else {
                openPinEditor();
              }
            }}
          />
          <Button
            size="compact"
            tone="secondary"
            label={config.pinHash ? m(msg("Change PIN")) : m(msg("Set PIN"))}
            onPress={openPinEditor}
          />
          {biometricAvailable ? (
            <Button
              size="compact"
              tone={config.biometricEnabled ? "primary" : "secondary"}
              label={
                config.biometricEnabled
                  ? m(msg`${{ method: methodLabel }}: On`)
                  : m(msg`Use ${{ method: methodLabel }}`)
              }
              onPress={() => void toggleBiometricMethod()}
            />
          ) : null}
          {config.enabled ? (
            <Button
              size="compact"
              tone="secondary"
              label={m(msg("Lock now"))}
              onPress={() => lockOpenBotNow(appAtomRegistry)}
            />
          ) : null}
        </View>

        {!configuringPin && pinError ? (
          <Text className="text-xs text-danger-foreground">{pinError}</Text>
        ) : null}

        {pendingChallenge ? (
          <View className="gap-2 rounded-xl border border-border-subtle bg-screen p-3">
            <Text className="font-t3-medium text-xs text-foreground">
              {pendingChallenge.reason}
            </Text>
            <TextInput
              accessibilityLabel={m(msg("Current PIN"))}
              placeholder={m(msg("Enter current PIN"))}
              value={currentPinDraft}
              onChangeText={setCurrentPinDraft}
              keyboardType="number-pad"
              secureTextEntry
              maxLength={6}
              editable={blockedUntil === null && !verifyingChallenge}
              className="min-h-10 rounded-xl border border-border-subtle bg-surface px-3 py-2 text-sm text-foreground"
            />
            {blockedUntil ? (
              <Text className="text-xs text-danger-foreground">
                {m(msg`Try again in ${{ seconds: challengeRemainingSec }}s.`)}
              </Text>
            ) : challengeError ? (
              <Text className="text-xs text-danger-foreground">{challengeError}</Text>
            ) : null}
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                tone="primary"
                disabled={verifyingChallenge || blockedUntil !== null}
                label={verifyingChallenge ? m(msg("Verifying…")) : m(msg("Verify"))}
                onPress={() => void submitCurrentPinChallenge()}
              />
              {canBiometricReauth ? (
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={verifyingChallenge}
                  label={m(msg`Use ${{ method: methodLabel }}`)}
                  onPress={() => {
                    const challenge = pendingChallenge;
                    setPendingChallenge(null);
                    setCurrentPinDraft("");
                    setChallengeError(null);
                    void runProtectedChange(challenge.reason, challenge.apply);
                  }}
                />
              ) : null}
              <Button
                size="compact"
                tone="text"
                disabled={verifyingChallenge}
                label={m(msg("Cancel"))}
                onPress={() => {
                  setPendingChallenge(null);
                  setCurrentPinDraft("");
                  setChallengeError(null);
                }}
              />
            </View>
          </View>
        ) : null}

        {configuringPin ? (
          <View className="gap-2 rounded-xl border border-border-subtle bg-screen p-3">
            <TextInput
              accessibilityLabel={m(msg("New PIN"))}
              placeholder={m(msg("4–6 digit PIN"))}
              value={pinDraft}
              onChangeText={setPinDraft}
              keyboardType="number-pad"
              secureTextEntry
              maxLength={6}
              className="min-h-10 rounded-xl border border-border-subtle bg-surface px-3 py-2 text-sm text-foreground"
            />
            <TextInput
              accessibilityLabel={m(msg("Confirm PIN"))}
              placeholder={m(msg("Confirm PIN"))}
              value={confirmDraft}
              onChangeText={setConfirmDraft}
              keyboardType="number-pad"
              secureTextEntry
              maxLength={6}
              className="min-h-10 rounded-xl border border-border-subtle bg-surface px-3 py-2 text-sm text-foreground"
            />
            {pinError ? <Text className="text-xs text-danger-foreground">{pinError}</Text> : null}
            <View className="flex-row gap-2">
              <Button
                size="compact"
                tone="primary"
                disabled={savingPin}
                label={savingPin ? m(msg("Saving…")) : m(msg("Save PIN"))}
                onPress={() => void savePin()}
              />
              <Button
                size="compact"
                tone="text"
                disabled={savingPin}
                label={m(msg("Cancel"))}
                onPress={() => {
                  setConfiguringPin(false);
                  setPinReauthVerified(false);
                  setPinDraft("");
                  setConfirmDraft("");
                  setPinError(null);
                }}
              />
            </View>
          </View>
        ) : null}

        {config.enabled ? (
          <View className="gap-2">
            <Text className="font-t3-medium text-xs text-foreground-muted">
              {m(msg("Protected scope"))}
            </Text>
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                tone={config.protectApp ? "primary" : "secondary"}
                label={m(msg("Entire app"))}
                onPress={() =>
                  applyConfigChange(
                    { ...config, protectApp: !config.protectApp },
                    m(msg("Verify your identity to turn off Entire App lock")),
                  )
                }
              />
              <Button
                size="compact"
                tone={config.protectVault ? "primary" : "secondary"}
                label={m(msg("Vault"))}
                onPress={() =>
                  applyConfigChange(
                    { ...config, protectVault: !config.protectVault },
                    m(msg("Verify your identity to turn off Vault lock")),
                  )
                }
              />
              <Button
                size="compact"
                tone={config.protectRemoteDesktop ? "primary" : "secondary"}
                label={m(msg("Remote Desktop"))}
                onPress={() =>
                  applyConfigChange(
                    { ...config, protectRemoteDesktop: !config.protectRemoteDesktop },
                    m(msg("Verify your identity to turn off Remote Desktop lock")),
                  )
                }
              />
              <Button
                size="compact"
                tone={config.protectHub ? "primary" : "secondary"}
                label={m(msg("OpenBot Hub"))}
                onPress={() =>
                  applyConfigChange(
                    { ...config, protectHub: !config.protectHub },
                    m(msg("Verify your identity to turn off OpenBot Hub lock")),
                  )
                }
              />
            </View>

            <SettingsSwitchRow
              label={m(msg("Privacy curtain in app switcher"))}
              subtitle={m(msg("Blur app content on iOS and enable FLAG_SECURE on Android."))}
              value={config.privacyCurtain}
              onValueChange={(privacyCurtain) =>
                applyConfigChange(
                  { ...config, privacyCurtain },
                  m(msg("Verify your identity to turn off the privacy curtain")),
                )
              }
            />

            <SettingsSwitchRow
              label={m(msg("Lock when phone locks"))}
              value={config.lockWithPhone !== false}
              onValueChange={(lockWithPhone) =>
                applyConfigChange(
                  { ...config, lockWithPhone },
                  m(msg("Verify your identity to turn off Lock when phone locks")),
                )
              }
            />

            <Text className="font-t3-medium text-xs text-foreground-muted">
              {m(msg("Auto-lock timeout"))}
            </Text>
            <View className="flex-row flex-wrap gap-2">
              {LOCK_TIMEOUTS.map((entry) => (
                <Button
                  key={entry.ms}
                  size="compact"
                  tone={config.lockAfterMs === entry.ms ? "primary" : "secondary"}
                  label={m(entry.label)}
                  onPress={() =>
                    applyConfigChange(
                      { ...config, lockAfterMs: entry.ms },
                      m(msg("Verify your identity to extend the auto-lock timeout")),
                    )
                  }
                />
              ))}
            </View>

            {biometricAvailable ? (
              <SettingsSwitchRow
                label={m(msg`Unlock with ${{ method: biometricLabelFor(biometricKind, m) }}`)}
                value={config.biometricEnabled}
                onValueChange={() => void toggleBiometricMethod()}
              />
            ) : null}
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}

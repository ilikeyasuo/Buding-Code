import { useAtomValue } from "@effect/atom-react";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import {
  rtlRowDirection,
  rtlTextAlign,
  useLayoutDirection,
  useMessages,
} from "../../i18n/messages.ts";
import { PresentedGroup } from "../../navigation/createSheetStackNavigator.tsx";
import { onAppStateChange } from "../../platform/deviceSignals.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { promptSecret } from "../../ui/uikit.ts";
import {
  getOpenBotBiometricType,
  hashOpenBotPin,
  isOpenBotScopeLocked,
  lockOpenBotIfAwayTooLong,
  lockOpenBotNow,
  openbotAppLockAtom,
  openbotPinBlockedUntil,
  persistOpenBotLockConfig,
  requiresOpenBotReauthForConfigChange,
  requiresOpenBotReauthForPinChange,
  syncOpenBotPrivacyCurtain,
  unlockOpenBotWithBiometric,
  verifyOpenBotPin,
  type OpenBotAppLockConfig,
  type OpenBotBiometricType,
  type OpenBotLockScope,
} from "./openbotAppLockStore.ts";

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

export function biometricMethodLabel(
  kind: OpenBotBiometricType,
  m: ReturnType<typeof useMessages>,
): string {
  switch (kind) {
    case "faceId":
      return m(msg("Face ID"));
    case "touchId":
      return m(msg("Touch ID"));
    case "biometric":
      return m(msg("Biometrics"));
    case "passcode":
      return m(msg("Device passcode"));
    case "none":
      return m(msg("Device unlock"));
  }
}

/**
 * Syncs native app-switcher privacy curtain and background auto-lock timers, and presents a
 * full-screen modal lock overlay when Full App Lock (`protectApp`) is enabled without unmounting
 * `NavigationContainer` or any sibling coordinators.
 */
export function OpenBotAppLockCoordinator({ children }: { readonly children?: ReactNode }) {
  const state = useAtomValue(openbotAppLockAtom);
  const { config } = state;

  useEffect(() => {
    syncOpenBotPrivacyCurtain(config);
  }, [config]);

  useEffect(() => {
    return onAppStateChange((nextState) => {
      if (nextState === "active") {
        let awayMs: number | undefined;
        let phoneLocked = false;
        try {
          awayMs = t3Platform().getLastBackgroundDurationMs();
          phoneLocked = t3Platform().wasPhoneLockedSinceLastActive();
        } catch {
          awayMs = undefined;
          phoneLocked = false;
        }
        lockOpenBotIfAwayTooLong(appAtomRegistry, awayMs, phoneLocked);
      }
    });
  }, []);

  return (
    <>
      {children}
      <OpenBotAppLockOverlay />
    </>
  );
}

function OpenBotAppLockOverlay() {
  const state = useAtomValue(openbotAppLockAtom);
  const [presentNonce, setPresentNonce] = useState(0);
  const locked = isOpenBotScopeLocked(state, "app");

  if (!locked) return null;

  return (
    <PresentedGroup
      key={presentNonce}
      presentation="fullScreenModal"
      detents={[]}
      dismissible={false}
      onDismiss={() => {
        if (isOpenBotScopeLocked(appAtomRegistry.get(openbotAppLockAtom), "app")) {
          setPresentNonce((nonce) => nonce + 1);
        }
      }}
    >
      <OpenBotLockScreen scope="app" />
    </PresentedGroup>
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
  return <OpenBotLockScreen scope={scope} />;
}

function OpenBotLockScreen({ scope }: { readonly scope: OpenBotLockScope }) {
  const m = useMessages();
  const theme = useTheme();
  const direction = useLayoutDirection();
  const textAlign = rtlTextAlign(direction);
  const state = useAtomValue(openbotAppLockAtom);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [biometricBusy, setBiometricBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const autoPromptedRef = useRef(false);

  const locked = isOpenBotScopeLocked(state, scope, now);
  const blockedUntil = locked ? openbotPinBlockedUntil(state.attempts, now) : null;
  const biometricType = getOpenBotBiometricType();
  const canBiometric = state.config.biometricEnabled && biometricType !== "none";
  const hasPin = state.config.pinHash !== null;
  const methodLabel = biometricMethodLabel(biometricType, m);

  useEffect(() => {
    if (blockedUntil === null) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [blockedUntil]);

  const scopeLabel =
    scope === "app"
      ? m(msg("Bud Code"))
      : scope === "vault"
        ? m(msg("Vault"))
        : scope === "remoteDesktop"
          ? m(msg("Remote Desktop"))
          : m(msg("OpenBot Hub"));

  const promptBiometric = async () => {
    if (!canBiometric || biometricBusy) return;
    setBiometricBusy(true);
    setError(null);
    const outcome = await unlockOpenBotWithBiometric(
      appAtomRegistry,
      m(msg`Unlock ${{ scope: scopeLabel }}`),
    ).finally(() => setBiometricBusy(false));
    if (outcome === "failed") {
      setError(m(msg`${{ method: methodLabel }} did not match.`));
    } else if (outcome === "unavailable") {
      setError(m(msg`${{ method: methodLabel }} is unavailable on this device.`));
    }
  };

  const autoPromptBiometric = useEffectEvent(() => {
    void promptBiometric();
  });

  useEffect(() => {
    if (!locked) {
      autoPromptedRef.current = false;
      return;
    }
    if (canBiometric && !autoPromptedRef.current) {
      autoPromptedRef.current = true;
      autoPromptBiometric();
    }
  }, [locked, canBiometric]);

  if (!locked) return null;

  const expectedPinLength = state.config.pinLength ?? null;
  const maxPinLength = expectedPinLength ?? 6;
  const remainingSec = blockedUntil ? Math.max(1, Math.ceil((blockedUntil - now) / 1000)) : 0;

  const submitPin = (candidate: string) => {
    const attemptAt = Date.now();
    setNow(attemptAt);
    const outcome = verifyOpenBotPin(appAtomRegistry, candidate, attemptAt);
    setPin("");
    if (outcome === "unlocked" || outcome === "blocked") {
      setError(null);
    } else {
      setError(m(msg("Incorrect PIN.")));
    }
  };

  const handleDigit = (digit: string) => {
    if (digit === "") return;
    setNow(Date.now());
    setError(null);
    if (digit === "⌫") {
      setPin((prev) => prev.slice(0, -1));
      return;
    }
    const next = (pin + digit).slice(0, maxPinLength);
    setPin(next);
    if (expectedPinLength !== null && next.length === expectedPinLength) {
      submitPin(next);
    }
  };

  const handleSubmitPin = () => {
    if (pin.length < 4) {
      setError(m(msg("Enter at least 4 digits.")));
      return;
    }
    submitPin(pin);
  };

  return (
    <View
      layout={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 20 }}
      style={{ background: theme.screen }}
    >
      <View
        layout={{ width: "100%", maxWidth: 340, gap: 12, padding: 20, borderWidth: 1 }}
        style={{ background: theme.card, borderColor: theme.border, cornerRadius: 16 }}
      >
        <Text fontSize={16} fontWeight="semibold" color={theme.foreground} textAlign={textAlign}>
          {m(msg`${{ scope: scopeLabel }} is locked`)}
        </Text>
        <Text fontSize={13} color={theme.secondary} textAlign={textAlign} numberOfLines={0}>
          {hasPin
            ? canBiometric
              ? m(msg`Use ${{ method: methodLabel }} or enter your PIN to continue.`)
              : m(msg("Enter your OpenBot PIN to continue."))
            : m(msg`Authenticate with ${{ method: methodLabel }} to continue.`)}
        </Text>

        {hasPin ? (
          <View
            layout={{
              flexDirection: "row",
              justifyContent: "center",
              gap: 8,
              paddingTop: 6,
              paddingBottom: 6,
            }}
          >
            {Array.from({ length: maxPinLength }, (_, idx) => (
              <View
                key={idx}
                layout={{ width: 12, height: 12, borderWidth: 1 }}
                style={{
                  background: idx < pin.length ? theme.primary : theme.subtle,
                  borderColor: idx < pin.length ? theme.primary : theme.border,
                  cornerRadius: 6,
                }}
              />
            ))}
          </View>
        ) : null}

        {blockedUntil ? (
          <Text fontSize={12} color={theme.danger}>
            {m(msg`Try again in ${{ seconds: remainingSec }}s.`)}
          </Text>
        ) : error ? (
          <Text fontSize={12} color={theme.danger} numberOfLines={0}>
            {error}
          </Text>
        ) : null}

        {hasPin ? (
          <View
            layout={{ flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 }}
          >
            {PIN_KEYS.map((key) => (
              <Pressable
                key={key.id}
                disabled={key.label === "" || blockedUntil !== null}
                onPress={() => handleDigit(key.label)}
                layout={{
                  width: 84,
                  height: 44,
                  alignItems: "center",
                  justifyContent: "center",
                  borderWidth: key.label === "" ? 0 : 1,
                }}
                style={
                  key.label === ""
                    ? undefined
                    : { background: theme.subtle, borderColor: theme.border, cornerRadius: 12 }
                }
              >
                <Text fontSize={17} fontWeight="semibold" color={theme.foreground}>
                  {key.label}
                </Text>
              </Pressable>
            ))}
          </View>
        ) : null}

        <View
          layout={{
            flexDirection: "row",
            flexWrap: "wrap",
            justifyContent: "center",
            gap: 8,
            paddingTop: 4,
          }}
        >
          {canBiometric ? (
            <Button
              compact
              tone={hasPin ? "secondary" : "primary"}
              disabled={biometricBusy}
              label={
                biometricBusy
                  ? m(msg("Authenticating…"))
                  : m(msg`Unlock with ${{ method: methodLabel }}`)
              }
              onPress={() => void promptBiometric()}
            />
          ) : null}
          {hasPin ? (
            <Button
              compact
              tone="primary"
              disabled={pin.length < 4 || blockedUntil !== null}
              label={m(msg("Unlock"))}
              onPress={handleSubmitPin}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

function currentPinLockoutSeconds(): number | null {
  const now = Date.now();
  const blockedUntil = openbotPinBlockedUntil(
    appAtomRegistry.get(openbotAppLockAtom).attempts,
    now,
  );
  return blockedUntil !== null ? Math.max(1, Math.ceil((blockedUntil - now) / 1000)) : null;
}

export function OpenBotAppLockSettings() {
  const m = useMessages();
  const theme = useTheme();
  const direction = useLayoutDirection();
  const rowDirection = rtlRowDirection(direction);
  const textAlign = rtlTextAlign(direction);
  const state = useAtomValue(openbotAppLockAtom);
  const [pinError, setPinError] = useState<string | null>(null);
  const [busyBiometric, setBusyBiometric] = useState(false);

  const { config } = state;
  const biometricType = getOpenBotBiometricType();
  const methodLabel = biometricMethodLabel(biometricType, m);

  const verifyCurrentOwner = async (reason: string): Promise<boolean> => {
    setPinError(null);
    if (config.biometricEnabled && biometricType !== "none") {
      setBusyBiometric(true);
      const outcome = await unlockOpenBotWithBiometric(appAtomRegistry, reason).finally(() =>
        setBusyBiometric(false),
      );
      if (outcome === "authenticated") return true;
      if (config.pinHash === null) {
        setPinError(m(msg("Authentication required to change App Lock settings.")));
        return false;
      }
    }
    if (config.pinHash !== null) {
      const blockedSec = currentPinLockoutSeconds();
      if (blockedSec !== null) {
        setPinError(m(msg`Try again in ${{ seconds: blockedSec }}s.`));
        return false;
      }
      const entered = await promptSecret({
        title: m(msg("Verify current PIN")),
        message: reason,
        placeholder: m(msg("Current PIN")),
        confirmText: m(msg("Verify")),
      });
      if (entered === undefined) return false;
      const outcome = verifyOpenBotPin(appAtomRegistry, entered.trim());
      if (outcome === "unlocked") return true;
      if (outcome === "blocked") {
        const remainingSec = currentPinLockoutSeconds() ?? 30;
        setPinError(m(msg`Try again in ${{ seconds: remainingSec }}s.`));
        return false;
      }
      setPinError(m(msg("Incorrect current PIN.")));
      return false;
    }
    setPinError(m(msg("Authentication required to change App Lock settings.")));
    return false;
  };

  const applyConfigChange = async (nextConfig: OpenBotAppLockConfig, reason: string) => {
    if (requiresOpenBotReauthForConfigChange(config, nextConfig)) {
      const ok = await verifyCurrentOwner(reason);
      if (!ok) return;
    }
    setPinError(null);
    persistOpenBotLockConfig(appAtomRegistry, nextConfig);
  };

  const configurePinSecurely = async () => {
    setPinError(null);
    if (requiresOpenBotReauthForPinChange(config)) {
      const ok = await verifyCurrentOwner(m(msg("Verify your identity to change your PIN.")));
      if (!ok) return;
    }
    const first = await promptSecret({
      title: config.pinHash ? m(msg("Change PIN")) : m(msg("Set PIN")),
      message: m(msg("Enter a 4 to 6 digit numeric PIN.")),
      placeholder: m(msg("4–6 digit PIN")),
      confirmText: m(msg("Next")),
    });
    if (first === undefined) return;
    const clean = first.trim();
    if (!/^\d{4,6}$/.test(clean)) {
      setPinError(m(msg("PIN must be 4 to 6 digits.")));
      return;
    }
    const confirmed = await promptSecret({
      title: m(msg("Confirm PIN")),
      message: m(msg("Re-enter your PIN to confirm.")),
      placeholder: m(msg("Confirm PIN")),
      confirmText: m(msg("Save PIN")),
    });
    if (confirmed === undefined) return;
    if (clean !== confirmed.trim()) {
      setPinError(m(msg("PINs do not match.")));
      return;
    }
    persistOpenBotLockConfig(appAtomRegistry, {
      ...config,
      enabled: true,
      pinHash: hashOpenBotPin(clean),
      pinLength: clean.length,
    });
  };

  const toggleBiometric = async () => {
    if (busyBiometric || biometricType === "none") return;
    if (config.biometricEnabled) {
      await applyConfigChange(
        { ...config, biometricEnabled: false },
        m(msg`Verify your identity to disable ${{ method: methodLabel }}.`),
      );
      return;
    }
    setBusyBiometric(true);
    setPinError(null);
    const outcome = await unlockOpenBotWithBiometric(
      appAtomRegistry,
      m(msg`Enable ${{ method: methodLabel }} for App Lock`),
    ).finally(() => setBusyBiometric(false));
    if (outcome !== "authenticated") {
      setPinError(m(msg`Could not verify ${{ method: methodLabel }}.`));
      return;
    }
    persistOpenBotLockConfig(appAtomRegistry, {
      ...config,
      enabled: true,
      biometricEnabled: true,
    });
  };

  return (
    <GroupedSection title={m(msg("App Lock"))}>
      <View layout={{ padding: 16, gap: 12 }}>
        <Text fontSize={13} color={theme.secondary} textAlign={textAlign} numberOfLines={0}>
          {m(
            msg(
              "Protect Bud Code, Vault, Remote Desktop, or OpenBot Hub with biometrics or a PIN.",
            ),
          )}
        </Text>
        <View
          layout={{
            flexDirection: rowDirection,
            flexWrap: "wrap",
            alignItems: "center",
            gap: 8,
          }}
        >
          <Button
            compact
            tone={config.enabled ? "primary" : "secondary"}
            label={config.enabled ? m(msg("Disable lock")) : m(msg("Enable lock"))}
            onPress={() => {
              if (config.enabled) {
                void applyConfigChange(
                  { ...config, enabled: false },
                  m(msg("Verify your identity to disable App Lock.")),
                );
              } else if (config.pinHash || config.biometricEnabled) {
                persistOpenBotLockConfig(appAtomRegistry, { ...config, enabled: true });
              } else {
                void configurePinSecurely();
              }
            }}
          />
          <Button
            compact
            tone="secondary"
            label={config.pinHash ? m(msg("Change PIN")) : m(msg("Set PIN"))}
            onPress={() => void configurePinSecurely()}
          />
          {biometricType !== "none" ? (
            <Button
              compact
              tone={config.biometricEnabled ? "primary" : "secondary"}
              disabled={busyBiometric}
              label={
                config.biometricEnabled
                  ? m(msg`${{ method: methodLabel }}: On`)
                  : m(msg`Use ${{ method: methodLabel }}`)
              }
              onPress={() => void toggleBiometric()}
            />
          ) : null}
          {config.enabled ? (
            <Button
              compact
              tone="secondary"
              label={m(msg("Lock now"))}
              onPress={() => lockOpenBotNow(appAtomRegistry)}
            />
          ) : null}
        </View>

        {pinError ? (
          <Text fontSize={12} color={theme.danger} numberOfLines={0}>
            {pinError}
          </Text>
        ) : null}

        {config.enabled ? (
          <View layout={{ gap: 10 }}>
            <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
              {m(msg("Protected surfaces"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                compact
                tone={config.protectApp ? "primary" : "secondary"}
                label={m(msg("Full App"))}
                onPress={() =>
                  void applyConfigChange(
                    { ...config, protectApp: !config.protectApp },
                    m(msg("Verify your identity to turn off Full App lock.")),
                  )
                }
              />
              <Button
                compact
                tone={config.protectVault ? "primary" : "secondary"}
                label={m(msg("Vault"))}
                onPress={() =>
                  void applyConfigChange(
                    { ...config, protectVault: !config.protectVault },
                    m(msg("Verify your identity to turn off Vault lock.")),
                  )
                }
              />
              <Button
                compact
                tone={config.protectRemoteDesktop ? "primary" : "secondary"}
                label={m(msg("Remote Desktop"))}
                onPress={() =>
                  void applyConfigChange(
                    { ...config, protectRemoteDesktop: !config.protectRemoteDesktop },
                    m(msg("Verify your identity to turn off Remote Desktop lock.")),
                  )
                }
              />
              <Button
                compact
                tone={config.protectHub ? "primary" : "secondary"}
                label={m(msg("OpenBot Hub"))}
                onPress={() =>
                  void applyConfigChange(
                    { ...config, protectHub: !config.protectHub },
                    m(msg("Verify your identity to turn off OpenBot Hub lock.")),
                  )
                }
              />
            </View>

            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                compact
                tone={config.privacyCurtain ? "primary" : "secondary"}
                label={
                  config.privacyCurtain
                    ? m(msg("Privacy curtain: On"))
                    : m(msg("Privacy curtain: Off"))
                }
                onPress={() =>
                  void applyConfigChange(
                    { ...config, privacyCurtain: !config.privacyCurtain },
                    m(msg("Verify your identity to turn off the privacy curtain.")),
                  )
                }
              />
              <Button
                compact
                tone={config.lockWithPhone !== false ? "primary" : "secondary"}
                label={
                  config.lockWithPhone !== false
                    ? m(msg("Lock with phone: On"))
                    : m(msg("Lock with phone: Off"))
                }
                onPress={() =>
                  void applyConfigChange(
                    { ...config, lockWithPhone: config.lockWithPhone === false },
                    m(msg("Verify your identity to turn off Lock with phone.")),
                  )
                }
              />
            </View>

            <Text fontSize={12} fontWeight="medium" color={theme.secondary}>
              {m(msg("Auto-lock timeout"))}
            </Text>
            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              {LOCK_TIMEOUTS.map((entry) => (
                <Button
                  key={entry.ms}
                  compact
                  tone={config.lockAfterMs === entry.ms ? "primary" : "secondary"}
                  label={m(entry.label)}
                  onPress={() =>
                    void applyConfigChange(
                      { ...config, lockAfterMs: entry.ms },
                      m(msg("Verify your identity to extend the auto-lock timeout.")),
                    )
                  }
                />
              ))}
            </View>
          </View>
        ) : null}
      </View>
    </GroupedSection>
  );
}

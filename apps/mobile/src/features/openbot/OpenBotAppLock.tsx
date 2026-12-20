import { useAtomValue } from "@effect/atom-react";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useState, type ReactNode } from "react";
import { Pressable, TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { appAtomRegistry } from "../../state/atom-registry";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  authenticateOpenBotBiometric,
  hashOpenBotPin,
  isOpenBotBiometricAvailable,
  isOpenBotScopeLocked,
  lockOpenBotNow,
  markOpenBotUnlocked,
  openbotAppLockAtom,
  openbotPinBlockedUntil,
  persistOpenBotLockConfig,
  verifyOpenBotPin,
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
  { ms: 0, label: msg("On lock only") },
  { ms: 60_000, label: msg("1 min") },
  { ms: 5 * 60_000, label: msg("5 min") },
  { ms: 15 * 60_000, label: msg("15 min") },
] as const;

export function OpenBotLockGate({
  scope,
  children,
}: {
  readonly scope: OpenBotLockScope;
  readonly children: ReactNode;
}) {
  const m = useMessages();
  const state = useAtomValue(openbotAppLockAtom);
  const [pin, setPin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [biometricAvailable, setBiometricAvailable] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const locked = isOpenBotScopeLocked(state, scope, now);
  const blockedUntil = locked ? openbotPinBlockedUntil(state.attempts, now) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes optional OS biometric hardware once when lock gate mounts
  useEffect(() => {
    let active = true;
    void isOpenBotBiometricAvailable().then((available) => {
      if (active) setBiometricAvailable(available);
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

  if (!locked) return <>{children}</>;

  const expectedPinLength = state.config.pinLength ?? null;
  const maxPinLength = expectedPinLength ?? 6;
  const remainingSec = blockedUntil ? Math.max(1, Math.ceil((blockedUntil - now) / 1000)) : 0;

  const submitPin = (candidate: string) => {
    const attemptAt = Date.now();
    setNow(attemptAt);
    const outcome = verifyOpenBotPin(appAtomRegistry, candidate, attemptAt);
    setPin("");
    if (outcome === "unlocked") {
      setError(null);
    } else if (outcome === "blocked") {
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

  const handleBiometric = async () => {
    const ok = await authenticateOpenBotBiometric(m(msg("Unlock OpenBot")), m(msg("Use PIN")));
    if (ok) {
      markOpenBotUnlocked(appAtomRegistry);
      setPin("");
      setError(null);
    }
  };

  const scopeLabel =
    scope === "vault"
      ? m(msg("Vault"))
      : scope === "remoteDesktop"
        ? m(msg("Remote Desktop"))
        : m(msg("OpenBot Hub"));

  return (
    <View className="flex-1 items-center justify-center gap-4 px-6 py-8">
      <View className="w-full max-w-sm gap-3 rounded-2xl border border-border-subtle bg-screen p-5">
        <Text className="text-center font-t3-semibold text-base text-foreground">
          {m(msg`${{ scope: scopeLabel }} is locked`)}
        </Text>
        <Text className="text-center text-xs text-foreground-muted">
          {m(msg("Enter your OpenBot PIN to continue."))}
        </Text>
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
        {blockedUntil ? (
          <Text className="text-center text-xs text-danger-foreground">
            {m(msg`Try again in ${{ seconds: remainingSec }}s.`)}
          </Text>
        ) : error ? (
          <Text className="text-center text-xs text-danger-foreground">{error}</Text>
        ) : null}
        <View className="flex-row flex-wrap justify-center gap-2">
          {PIN_KEYS.map((key) => (
            <Pressable
              key={key.id}
              disabled={key.label === "" || blockedUntil !== null}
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
        <View className="flex-row flex-wrap justify-center gap-2 pt-1">
          <Button
            size="compact"
            tone="primary"
            disabled={pin.length < 4 || blockedUntil !== null}
            label={m(msg("Unlock"))}
            onPress={handleSubmitPin}
          />
          {state.config.biometricEnabled && biometricAvailable ? (
            <Button
              size="compact"
              tone="secondary"
              label={m(msg("Biometrics"))}
              onPress={() => void handleBiometric()}
            />
          ) : null}
        </View>
      </View>
    </View>
  );
}

export function OpenBotAppLockSettings() {
  const m = useMessages();
  const state = useAtomValue(openbotAppLockAtom);
  const [configuringPin, setConfiguringPin] = useState(false);
  const [pinDraft, setPinDraft] = useState("");
  const [confirmDraft, setConfirmDraft] = useState("");
  const [pinError, setPinError] = useState<string | null>(null);
  const [biometricAvailable, setBiometricAvailable] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- probes optional OS biometric hardware for settings toggle
  useEffect(() => {
    let active = true;
    void isOpenBotBiometricAvailable().then((available) => {
      if (active) setBiometricAvailable(available);
    });
    return () => {
      active = false;
    };
  }, []);

  const { config } = state;

  const savePin = () => {
    const clean = pinDraft.trim();
    if (!/^\d{4,6}$/.test(clean)) {
      setPinError(m(msg("PIN must be 4 to 6 digits.")));
      return;
    }
    if (clean !== confirmDraft.trim()) {
      setPinError(m(msg("PINs do not match.")));
      return;
    }
    persistOpenBotLockConfig(appAtomRegistry, {
      ...config,
      enabled: true,
      pinHash: hashOpenBotPin(clean),
      pinLength: clean.length,
    });
    setConfiguringPin(false);
    setPinDraft("");
    setConfirmDraft("");
    setPinError(null);
  };

  return (
    <SettingsSection title={m(msg("App Lock"))}>
      <View className="gap-3 px-4 py-3">
        <Text className="text-xs text-foreground-muted">
          {m(msg("Optionally require a PIN or biometrics before opening sensitive OpenBot views."))}
        </Text>
        <View className="flex-row flex-wrap items-center gap-2">
          <Button
            size="compact"
            tone={config.enabled ? "primary" : "secondary"}
            label={config.enabled ? m(msg("Disable lock")) : m(msg("Enable lock"))}
            onPress={() => {
              if (config.enabled) {
                persistOpenBotLockConfig(appAtomRegistry, { ...config, enabled: false });
              } else if (config.pinHash) {
                persistOpenBotLockConfig(appAtomRegistry, { ...config, enabled: true });
              } else {
                setConfiguringPin(true);
              }
            }}
          />
          <Button
            size="compact"
            tone="secondary"
            label={config.pinHash ? m(msg("Change PIN")) : m(msg("Set PIN"))}
            onPress={() => setConfiguringPin((open) => !open)}
          />
          {config.enabled ? (
            <Button
              size="compact"
              tone="secondary"
              label={m(msg("Lock now"))}
              onPress={() => lockOpenBotNow(appAtomRegistry)}
            />
          ) : null}
        </View>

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
              <Button size="compact" tone="primary" label={m(msg("Save PIN"))} onPress={savePin} />
              <Button
                size="compact"
                tone="text"
                label={m(msg("Cancel"))}
                onPress={() => {
                  setConfiguringPin(false);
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
              {m(msg("Protected views"))}
            </Text>
            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                tone={config.protectVault ? "primary" : "secondary"}
                label={m(msg("Vault"))}
                onPress={() =>
                  persistOpenBotLockConfig(appAtomRegistry, {
                    ...config,
                    protectVault: !config.protectVault,
                  })
                }
              />
              <Button
                size="compact"
                tone={config.protectRemoteDesktop ? "primary" : "secondary"}
                label={m(msg("Remote Desktop"))}
                onPress={() =>
                  persistOpenBotLockConfig(appAtomRegistry, {
                    ...config,
                    protectRemoteDesktop: !config.protectRemoteDesktop,
                  })
                }
              />
              <Button
                size="compact"
                tone={config.protectHub ? "primary" : "secondary"}
                label={m(msg("OpenBot Hub"))}
                onPress={() =>
                  persistOpenBotLockConfig(appAtomRegistry, {
                    ...config,
                    protectHub: !config.protectHub,
                  })
                }
              />
            </View>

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
                    persistOpenBotLockConfig(appAtomRegistry, {
                      ...config,
                      lockAfterMs: entry.ms,
                    })
                  }
                />
              ))}
            </View>

            {biometricAvailable ? (
              <Button
                size="compact"
                tone={config.biometricEnabled ? "primary" : "secondary"}
                label={
                  config.biometricEnabled
                    ? m(msg("Biometric unlock: On"))
                    : m(msg("Biometric unlock: Off"))
                }
                onPress={() =>
                  persistOpenBotLockConfig(appAtomRegistry, {
                    ...config,
                    biometricEnabled: !config.biometricEnabled,
                  })
                }
              />
            ) : null}
          </View>
        ) : null}
      </View>
    </SettingsSection>
  );
}

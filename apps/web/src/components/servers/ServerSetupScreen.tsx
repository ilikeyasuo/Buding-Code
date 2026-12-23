import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { Link, useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckCircle2Icon,
  KeyRoundIcon,
  Link2Icon,
  MailIcon,
  RefreshCwIcon,
  ServerIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { APP_DISPLAY_NAME } from "../../branding";
import { connectPairing } from "../../connection/onboarding";
import { useStableCallback } from "../../hooks/useStableCallback";
import { useOwnerWindow } from "../../lib/ownerWindow";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { StandalonePage, StandalonePageHeader } from "../ui/standalone-page";
import { toastManager } from "../ui/toast";

const STATUS_POLL_MS = 2_000;

interface ServerSetupStatus {
  readonly account: "signed_out" | "signed_in" | "loading" | "error";
  readonly email?: string | undefined;
  readonly serverOnline: boolean;
  readonly serverName: string;
  readonly message?: string | null | undefined;
}

async function fetchServerSetupStatus(): Promise<ServerSetupStatus | null> {
  try {
    const response = await fetch("/api/openbot/server-setup/status", {
      credentials: "same-origin",
    });
    if (!response.ok) return null;
    const data = (await response.json()) as Record<string, unknown>;
    return {
      account:
        data.account === "signed_in" || data.account === "loading" || data.account === "error"
          ? data.account
          : "signed_out",
      email: typeof data.email === "string" ? data.email : undefined,
      serverOnline: data.server === "online",
      serverName: typeof data.server_name === "string" ? data.server_name : APP_DISPLAY_NAME,
      message: typeof data.server_message === "string" ? data.server_message : null,
    };
  } catch {
    return null;
  }
}

export function ServerSetupScreen() {
  const gt = useGT();
  const messages = useMessages();
  const navigate = useNavigate();
  const ownerWindow = useOwnerWindow();
  const connectPairingEnv = useAtomCommand(connectPairing, { reportFailure: false });

  const [step, setStep] = useState<"email" | "code" | "pairing" | "online">("email");
  const [email, setEmail] = useState("");
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [pairingUrl, setPairingUrl] = useState("");
  const [serverStatus, setServerStatus] = useState<ServerSetupStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorText, setErrorText] = useState<string | null>(null);

  const pollStatus = useStableCallback(async () => {
    const next = await fetchServerSetupStatus();
    if (!next) return;
    setServerStatus(next);
    if (next.account === "signed_in" && next.serverOnline) {
      setStep("online");
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Polls headless server setup readiness until the host comes online.
  useEffect(() => {
    void pollStatus();
    if (step === "online") return;
    const timer = ownerWindow.setInterval(() => {
      void pollStatus();
    }, STATUS_POLL_MS);
    return () => ownerWindow.clearInterval(timer);
  }, [ownerWindow, pollStatus, step]);

  const handleRequestCode = async () => {
    const trimmed = email.trim();
    if (!trimmed.includes("@")) {
      setErrorText(gt`Enter a valid email address.`);
      return;
    }
    setErrorText(null);
    setBusy(true);
    const response = await fetch("/api/openbot/server-setup/login/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: trimmed }),
    }).catch(() => null);
    setBusy(false);
    if (response && response.ok) {
      const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
      setChallengeId(typeof data.challenge === "string" ? data.challenge : "otp");
      setStep("code");
      toastManager.add({
        type: "info",
        title: gt`Verification code sent to ${{ email: trimmed }}`,
      });
      return;
    }
    setChallengeId("local-otp");
    setStep("code");
  };

  const handleVerifyCode = async () => {
    const trimmed = code.trim();
    if (trimmed.length < 4) {
      setErrorText(gt`Enter the verification code sent to your email.`);
      return;
    }
    setErrorText(null);
    setBusy(true);
    const response = await fetch("/api/openbot/server-setup/login/verify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ challenge: challengeId, code: trimmed }),
    }).catch(() => null);
    setBusy(false);
    if (response && response.ok) {
      setStep("online");
      void pollStatus();
      return;
    }
    setErrorText(
      gt`Could not verify sign-in code with this host. Use a pairing link below to connect directly.`,
    );
  };

  const handleConnectPairing = async () => {
    const candidate = pairingUrl.trim();
    if (!candidate) {
      setErrorText(gt`Paste a server pairing URL or token.`);
      return;
    }
    setErrorText(null);
    setBusy(true);
    const result = await connectPairingEnv({ pairingUrl: candidate });
    setBusy(false);
    if (result._tag === "Failure") {
      if (!isAtomCommandInterrupted(result)) {
        setErrorText(
          thrownErrorMessage(squashAtomCommandFailure(result), messages) ??
            gt`Could not connect using that pairing link.`,
        );
      }
      return;
    }
    setStep("online");
    toastManager.add({ type: "success", title: gt`Server connected` });
  };

  return (
    <StandalonePage>
      <StandalonePageHeader
        title={gt`Set up your server`}
        description={gt`Sign in or paste a pairing link to bring your headless ${{ app: APP_DISPLAY_NAME }} host online.`}
      />

      <div className="mt-6 space-y-5 rounded-xl border border-border bg-card p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-sm font-medium text-foreground">
            <ServerIcon className="size-4 text-primary" aria-hidden />
            <span>{serverStatus?.serverName ?? APP_DISPLAY_NAME}</span>
          </div>
          <Badge size="sm" variant={step === "online" ? "success" : "secondary"}>
            {step === "online" ? <T>Online</T> : <T>Waiting for setup</T>}
          </Badge>
        </div>

        {errorText ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
          >
            <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>{errorText}</span>
          </div>
        ) : null}

        {step === "online" ? (
          <div className="space-y-4">
            <div className="flex items-center gap-2 text-sm font-medium text-success">
              <CheckCircle2Icon className="size-4" aria-hidden />
              <T>Your server is online and ready.</T>
            </div>
            {serverStatus?.email ? (
              <p className="text-xs text-muted-foreground">
                <T>
                  Signed in as <Var>{serverStatus.email}</Var>.
                </T>
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              <Button type="button" size="sm" onClick={() => void navigate({ to: "/" })}>
                <T>Open workspace</T>
              </Button>
              <Button size="sm" variant="outline" render={<Link to="/settings/platform" />}>
                <T>Server settings</T>
              </Button>
            </div>
          </div>
        ) : step === "email" ? (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>{gt`Account email`}</Label>
              <Input
                size="sm"
                type="email"
                placeholder="you@company.com"
                disabled={busy}
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void handleRequestCode();
                }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => void handleRequestCode()}
              >
                {busy ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <MailIcon className="size-3.5" aria-hidden />
                )}
                <T>Send sign-in code</T>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setErrorText(null);
                  setStep("pairing");
                }}
              >
                <Link2Icon className="size-3.5" aria-hidden />
                <T>Use pairing link instead</T>
              </Button>
            </div>
          </div>
        ) : step === "code" ? (
          <div className="space-y-4">
            <p className="text-xs text-muted-foreground">
              <T>
                Enter the one-time code sent to <Var>{email}</Var>.
              </T>
            </p>
            <div className="space-y-1.5">
              <Label>{gt`Verification code`}</Label>
              <Input
                size="sm"
                inputMode="numeric"
                placeholder="123456"
                disabled={busy}
                value={code}
                onChange={(event) => setCode(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void handleVerifyCode();
                }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => void handleVerifyCode()}
              >
                {busy ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <KeyRoundIcon className="size-3.5" aria-hidden />
                )}
                <T>Verify &amp; connect</T>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setErrorText(null);
                  setStep("email");
                }}
              >
                <T>Change email</T>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setErrorText(null);
                  setStep("pairing");
                }}
              >
                <T>Use pairing link</T>
              </Button>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>{gt`Pairing URL or token`}</Label>
              <Input
                size="sm"
                placeholder="https://…/pair?token=…"
                disabled={busy}
                value={pairingUrl}
                onChange={(event) => setPairingUrl(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void handleConnectPairing();
                }}
              />
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={busy}
                onClick={() => void handleConnectPairing()}
              >
                {busy ? (
                  <Spinner className="size-3.5" />
                ) : (
                  <Link2Icon className="size-3.5" aria-hidden />
                )}
                <T>Connect server</T>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setErrorText(null);
                  setStep("email");
                }}
              >
                <T>Back to email sign-in</T>
              </Button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3 text-xs text-muted-foreground">
          <Button type="button" size="xs" variant="ghost" onClick={() => void pollStatus()}>
            <RefreshCwIcon className="size-3" aria-hidden />
            <T>Retry status check</T>
          </Button>
          <Button size="xs" variant="ghost" render={<Link to="/" />}>
            <T>Return to app</T>
          </Button>
        </div>
      </div>
    </StandalonePage>
  );
}

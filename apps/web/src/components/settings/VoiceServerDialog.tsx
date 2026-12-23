import { T, useGT, useMessages } from "gt-react";
import { ServerIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import {
  fitVoiceServerRoutes,
  probeVoiceServer,
  sameCustomProviderOrigin,
  saveOpenBotVoiceServer,
  shortVoiceServerModel,
  useOpenBotVoiceServer,
  validateVoiceServerApiKey,
  voiceServerHost,
  type VoiceServerConnection,
  type VoiceServerInput,
  type VoiceServerModels,
  type VoiceServerProbe,
  type VoiceServerProbeField,
  type VoiceServerRoutes,
  type VoiceServerSettings,
} from "../../lib/openbotVoiceServerPreference";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { toastManager } from "../ui/toast";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const NO_ROUTES: VoiceServerRoutes = {
  dictation: false,
  speech: false,
  transcriptionModel: null,
  speechModel: null,
  voice: null,
};

const ADDRESS_EXAMPLE = "http://studio.local:8000/v1";

type TestState =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "found" }
  | { readonly status: "failed"; readonly field: VoiceServerProbeField; readonly message: string };

function VoiceRouteOptionSelect({
  label,
  options,
  value,
  disabled,
  format,
  onChange,
}: {
  readonly label: string;
  readonly options: readonly string[];
  readonly value: string | null;
  readonly disabled: boolean;
  readonly format: (value: string) => string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Select
      value={value ?? ""}
      disabled={disabled}
      onValueChange={(next) => {
        if (next) onChange(next);
      }}
    >
      <SelectTrigger size="sm" className="w-full min-w-0" aria-label={label}>
        <SelectValue>{value ? format(value) : ""}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        {options.map((option) => (
          <SelectItem key={option} hideIndicator value={option}>
            {format(option)}
          </SelectItem>
        ))}
      </SelectPopup>
    </Select>
  );
}

function VoiceServerRouteRows({
  models,
  routes,
  disabled,
  onChange,
}: {
  readonly models: VoiceServerModels;
  readonly routes: VoiceServerRoutes;
  readonly disabled: boolean;
  readonly onChange: (next: VoiceServerRoutes) => void;
}) {
  const gt = useGT();
  const hasTranscription = models.transcription.length > 0;
  const hasSpeech = models.speech.length > 0;
  const dictationOn = hasTranscription && routes.dictation;
  const speechOn = hasSpeech && routes.speech;

  return (
    <div className="divide-y divide-border/70 rounded-lg border border-border/70 bg-muted/20">
      <div className="flex flex-col gap-2 px-3 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-medium text-foreground">
              <T>Dictation</T>
            </div>
            {!hasTranscription ? (
              <div className="text-xs text-muted-foreground">
                <T>Not on this server</T>
              </div>
            ) : null}
          </div>
          <Switch
            aria-label={gt`Dictation`}
            checked={dictationOn}
            disabled={disabled || !hasTranscription}
            onCheckedChange={(checked) => onChange({ ...routes, dictation: Boolean(checked) })}
          />
        </div>
        {dictationOn ? (
          <VoiceRouteOptionSelect
            label={gt`Dictation model`}
            options={models.transcription}
            value={routes.transcriptionModel}
            disabled={disabled}
            format={shortVoiceServerModel}
            onChange={(transcriptionModel) => onChange({ ...routes, transcriptionModel })}
          />
        ) : null}
      </div>

      <div className="flex flex-col gap-2 px-3 py-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm font-medium text-foreground">
              <T>Spoken replies</T>
            </div>
            {!hasSpeech ? (
              <div className="text-xs text-muted-foreground">
                <T>Not on this server</T>
              </div>
            ) : null}
          </div>
          <Switch
            aria-label={gt`Spoken replies`}
            checked={speechOn}
            disabled={disabled || !hasSpeech}
            onCheckedChange={(checked) => onChange({ ...routes, speech: Boolean(checked) })}
          />
        </div>
        {speechOn ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <VoiceRouteOptionSelect
              label={gt`Spoken replies model`}
              options={models.speech}
              value={routes.speechModel}
              disabled={disabled}
              format={shortVoiceServerModel}
              onChange={(speechModel) => onChange({ ...routes, speechModel })}
            />
            <VoiceRouteOptionSelect
              label={gt`Voice`}
              options={models.voices}
              value={routes.voice}
              disabled={disabled}
              format={(entry) => entry}
              onChange={(voice) => onChange({ ...routes, voice })}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

export interface VoiceServerDialogProps {
  readonly open: boolean;
  readonly saved: VoiceServerSettings | null;
  readonly probe?: (connection: VoiceServerConnection) => Promise<VoiceServerProbe>;
  readonly onSave: (input: VoiceServerInput) => Promise<boolean> | boolean;
  readonly onClose: () => void;
}

export function VoiceServerDialog({
  open,
  saved,
  probe = probeVoiceServer,
  onSave,
  onClose,
}: VoiceServerDialogProps) {
  const gt = useGT();
  const m = useMessages();
  const addressId = useId();
  const apiKeyId = useId();
  const [address, setAddress] = useState(saved?.address ?? "");
  const [apiKey, setApiKey] = useState("");
  const [routes, setRoutes] = useState<VoiceServerRoutes>(saved?.routes ?? NO_ROUTES);
  const [testState, setTestState] = useState<TestState>({ status: "idle" });
  const [knownModels, setKnownModels] = useState<VoiceServerModels | null>(null);
  const [saving, setSaving] = useState(false);
  const runIdRef = useRef(0);

  const runProbe = useStableCallback(async (targetAddress: string, targetApiKey: string) => {
    const runId = ++runIdRef.current;
    const trimmedKey = targetApiKey.trim();
    const keyIssue = validateVoiceServerApiKey(trimmedKey);
    if (keyIssue === "tooLong") {
      setTestState({ status: "failed", field: "apiKey", message: gt`The API key is too long.` });
      return;
    }
    if (keyIssue === "invalidCharacters") {
      setTestState({
        status: "failed",
        field: "apiKey",
        message: gt`The API key contains unsupported characters.`,
      });
      return;
    }
    setTestState({ status: "loading" });
    const result = await probe({
      address: targetAddress.trim(),
      apiKey: trimmedKey || null,
    }).catch((): VoiceServerProbe => ({
      ok: false,
      field: "address",
      message: gt`Could not connect to the voice server.`,
    }));
    if (runId !== runIdRef.current) return;
    if (!result.ok) {
      setTestState({
        status: "failed",
        field: result.field,
        message: typeof result.message === "string" ? result.message : m(result.message),
      });
      return;
    }
    setTestState({ status: "found" });
    setKnownModels(result.models);
    setRoutes((current) => fitVoiceServerRoutes(current, result.models));
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Probes a previously saved voice server automatically when opening the edit dialog.
  useEffect(() => {
    if (!open || !saved) return;
    void runProbe(saved.address, "");
  }, [open, saved, runProbe]);

  const connected = testState.status === "found";
  const testing = testState.status === "loading";
  const busy = testing || saving;
  const keySaved = saved?.hasApiKey === true && sameCustomProviderOrigin(saved.address, address);
  const addressError =
    testState.status === "failed" && testState.field === "address" ? testState.message : undefined;
  const apiKeyError =
    testState.status === "failed" && testState.field === "apiKey" ? testState.message : undefined;

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (busy) return;
    if (!connected) {
      void runProbe(address, apiKey);
      return;
    }
    setSaving(true);
    const savedOk = await Promise.resolve(
      onSave({
        address: address.trim(),
        apiKey: apiKey.trim() || null,
        routes,
      }),
    ).catch(() => false);
    setSaving(false);
    if (savedOk) {
      onClose();
    } else {
      toastManager.add({
        type: "error",
        title: gt`Could not save the voice server.`,
      });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onClose()}>
      <DialogPopup aria-busy={busy ? "true" : undefined}>
        <DialogHeader>
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/50 text-foreground"
            >
              <ServerIcon className="size-4" />
            </span>
            <div className="min-w-0">
              <DialogTitle>{saved ? gt`Edit voice server` : gt`Set up a voice server`}</DialogTitle>
              <DialogDescription>{gt`OpenAI-compatible /v1/audio`}</DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <form onSubmit={(event) => void handleSubmit(event)}>
          <DialogPanel>
            <div className="space-y-4">
              <div className="space-y-1.5">
                <Label htmlFor={addressId}>
                  <T>Address</T>
                </Label>
                <Input
                  id={addressId}
                  inputMode="url"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={ADDRESS_EXAMPLE}
                  aria-invalid={addressError ? "true" : undefined}
                  value={address}
                  onChange={(event) => {
                    runIdRef.current += 1;
                    setAddress(event.currentTarget.value);
                    setTestState({ status: "idle" });
                  }}
                />
                {addressError ? (
                  <p className="text-xs text-destructive" role="alert">
                    {addressError}
                  </p>
                ) : null}
              </div>

              <div className="space-y-1.5">
                <Label htmlFor={apiKeyId}>
                  <T>API key (optional)</T>
                </Label>
                <Input
                  id={apiKeyId}
                  type="password"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={keySaved ? gt`Saved` : undefined}
                  aria-invalid={apiKeyError ? "true" : undefined}
                  value={apiKey}
                  onChange={(event) => {
                    runIdRef.current += 1;
                    setApiKey(event.currentTarget.value);
                    setTestState({ status: "idle" });
                  }}
                />
                {apiKeyError ? (
                  <p className="text-xs text-destructive" role="alert">
                    {apiKeyError}
                  </p>
                ) : null}
              </div>

              {knownModels !== null ? (
                <section aria-label={gt`Use for`} className="space-y-2">
                  <div className="text-xs font-medium text-muted-foreground">
                    <T>Use for</T>
                  </div>
                  <VoiceServerRouteRows
                    models={knownModels}
                    routes={routes}
                    disabled={!connected || saving}
                    onChange={setRoutes}
                  />
                </section>
              ) : null}
            </div>
          </DialogPanel>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!address.trim() || busy}>
              {testing ? gt`Connecting…` : connected ? gt`Save` : gt`Connect`}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function VoiceServerSection() {
  const gt = useGT();
  const saved = useOpenBotVoiceServer();
  const [dialogOpen, setDialogOpen] = useState(false);

  const serverDictates =
    saved?.routes.dictation === true && saved.routes.transcriptionModel !== null;
  const serverSpeaks =
    saved?.routes.speech === true &&
    saved.routes.speechModel !== null &&
    saved.routes.voice !== null;

  const description =
    saved === null ? (
      gt`Not set up`
    ) : !serverDictates && !serverSpeaks ? (
      gt`Not in use`
    ) : (
      <span className="flex flex-col gap-0.5">
        {serverDictates ? (
          <span>
            {gt`Dictation · ${{ model: shortVoiceServerModel(saved.routes.transcriptionModel) }}`}
          </span>
        ) : null}
        {serverSpeaks ? (
          <span>
            {gt`Spoken replies · ${{ model: shortVoiceServerModel(saved.routes.speechModel) }} · ${{ voice: saved.routes.voice ?? "" }}`}
          </span>
        ) : null}
      </span>
    );

  return (
    <SettingsSection id="voice-server" title={gt`Voice server`}>
      <SettingsRow
        id="openbot-voice-server"
        title={saved ? voiceServerHost(saved.address) : gt`OpenAI-compatible server`}
        description={description}
        devicePreference
        control={
          saved === null ? (
            <Button type="button" size="sm" variant="outline" onClick={() => setDialogOpen(true)}>
              <T>Set up</T>
            </Button>
          ) : (
            <div className="flex items-center gap-1.5">
              <Button type="button" size="sm" variant="outline" onClick={() => setDialogOpen(true)}>
                <T>Edit</T>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  const removed = saveOpenBotVoiceServer(null);
                  if (!removed) {
                    toastManager.add({
                      type: "error",
                      title: gt`Could not remove the voice server.`,
                    });
                  }
                }}
              >
                <T>Remove</T>
              </Button>
            </div>
          )
        }
      />

      {dialogOpen ? (
        <VoiceServerDialog
          key={saved?.address ?? "new"}
          open
          saved={saved}
          onSave={(input) => saveOpenBotVoiceServer(input)}
          onClose={() => setDialogOpen(false)}
        />
      ) : null}
    </SettingsSection>
  );
}

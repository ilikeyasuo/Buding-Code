import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ProjectGitConfigInput, ProjectGitCredentialKind } from "@t3tools/contracts/git";
import { ChevronDownIcon, ChevronRightIcon, LockIcon } from "lucide-react";
import { T, Var, useGT, useMessages } from "gt-react";
import { useId, useState } from "react";

import { sandboxEnvironment } from "../../state/sandbox";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../ui/collapsible";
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
import { Textarea } from "../ui/textarea";
import { stackedThreadToast, toastManager } from "../ui/toast";

export interface ProjectGitCloneDraft {
  readonly userName: string;
  readonly userEmail: string;
  readonly credentialKind: ProjectGitCredentialKind;
  readonly httpsUsername: string;
  readonly httpsToken: string;
  readonly sshPrivateKey: string;
  readonly sshPassphrase: string;
}

export const EMPTY_PROJECT_GIT_CLONE_DRAFT: ProjectGitCloneDraft = {
  userName: "",
  userEmail: "",
  credentialKind: "none",
  httpsUsername: "",
  httpsToken: "",
  sshPrivateKey: "",
  sshPassphrase: "",
};

export function toProjectGitConfigInput(
  draft: ProjectGitCloneDraft,
): ProjectGitConfigInput | undefined {
  const userName = draft.userName.trim();
  const userEmail = draft.userEmail.trim();
  let credential: ProjectGitConfigInput["credential"];
  if (draft.credentialKind === "https-token" && draft.httpsToken.trim().length > 0) {
    const username = draft.httpsUsername.trim();
    credential = {
      kind: "https-token",
      ...(username.length > 0 ? { username } : {}),
      token: draft.httpsToken.trim(),
    };
  } else if (draft.credentialKind === "ssh-key" && draft.sshPrivateKey.trim().length > 0) {
    credential = {
      kind: "ssh-key",
      privateKey: draft.sshPrivateKey.trim(),
      ...(draft.sshPassphrase.length > 0 ? { passphrase: draft.sshPassphrase } : {}),
    };
  }
  if (userName.length === 0 && userEmail.length === 0 && credential === undefined) {
    return undefined;
  }
  return {
    ...(userName.length > 0 ? { userName } : {}),
    ...(userEmail.length > 0 ? { userEmail } : {}),
    ...(credential !== undefined ? { credential } : {}),
  };
}

export function ProjectGitCloneCredentialsFields(props: {
  readonly value: ProjectGitCloneDraft;
  readonly onChange: (next: ProjectGitCloneDraft) => void;
}) {
  const gt = useGT();
  const idPrefix = useId();
  const [open, setOpen] = useState(false);
  const { value, onChange } = props;

  const credentialLabel = (kind: ProjectGitCredentialKind) =>
    kind === "https-token" ? gt`HTTPS Token` : kind === "ssh-key" ? gt`SSH Key` : gt`None`;

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <CollapsibleTrigger className="flex w-full items-center gap-1.5 rounded-md px-1 py-1.5 text-left font-medium text-muted-foreground text-xs hover:text-foreground">
        {open ? (
          <ChevronDownIcon className="size-3.5" />
        ) : (
          <ChevronRightIcon className="size-3.5" />
        )}
        <LockIcon className="size-3" />
        <T>Private repository credentials / Git identity</T>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="flex flex-col gap-3 rounded-lg border bg-muted/20 p-3 pt-2.5">
          <div className="grid gap-2.5 sm:grid-cols-2">
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${idPrefix}-name`}>
                <T>Git user.name</T>
              </Label>
              <Input
                id={`${idPrefix}-name`}
                size="sm"
                value={value.userName}
                onChange={(event) => onChange({ ...value, userName: event.currentTarget.value })}
                placeholder={gt`Optional`}
              />
            </div>
            <div className="flex flex-col gap-1">
              <Label htmlFor={`${idPrefix}-email`}>
                <T>Git user.email</T>
              </Label>
              <Input
                id={`${idPrefix}-email`}
                size="sm"
                value={value.userEmail}
                onChange={(event) => onChange({ ...value, userEmail: event.currentTarget.value })}
                placeholder={gt`Optional`}
              />
            </div>
          </div>

          <div className="flex flex-col gap-1">
            <Label htmlFor={`${idPrefix}-cred-kind`}>
              <T>Authentication</T>
            </Label>
            <Select
              value={value.credentialKind}
              onValueChange={(next) => {
                if (next === "none" || next === "https-token" || next === "ssh-key") {
                  onChange({ ...value, credentialKind: next });
                }
              }}
              items={[
                { value: "none", label: credentialLabel("none") },
                { value: "https-token", label: credentialLabel("https-token") },
                { value: "ssh-key", label: credentialLabel("ssh-key") },
              ]}
            >
              <SelectTrigger id={`${idPrefix}-cred-kind`} size="sm" aria-label={gt`Authentication`}>
                <SelectValue />
              </SelectTrigger>
              <SelectPopup>
                <SelectItem value="none">{credentialLabel("none")}</SelectItem>
                <SelectItem value="https-token">{credentialLabel("https-token")}</SelectItem>
                <SelectItem value="ssh-key">{credentialLabel("ssh-key")}</SelectItem>
              </SelectPopup>
            </Select>
          </div>

          {value.credentialKind === "https-token" ? (
            <div className="grid gap-2.5 sm:grid-cols-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${idPrefix}-https-user`}>
                  <T>HTTPS username</T>
                </Label>
                <Input
                  id={`${idPrefix}-https-user`}
                  size="sm"
                  dir="ltr"
                  value={value.httpsUsername}
                  onChange={(event) =>
                    onChange({ ...value, httpsUsername: event.currentTarget.value })
                  }
                  placeholder={gt`Optional`}
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${idPrefix}-https-token`}>
                  <T>Personal access token</T>
                </Label>
                <Input
                  id={`${idPrefix}-https-token`}
                  size="sm"
                  type="password"
                  dir="ltr"
                  value={value.httpsToken}
                  onChange={(event) =>
                    onChange({ ...value, httpsToken: event.currentTarget.value })
                  }
                  placeholder="ghp_..."
                />
              </div>
            </div>
          ) : null}

          {value.credentialKind === "ssh-key" ? (
            <div className="flex flex-col gap-2">
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${idPrefix}-ssh-key`}>
                  <T>SSH private key</T>
                </Label>
                <Textarea
                  id={`${idPrefix}-ssh-key`}
                  dir="ltr"
                  rows={4}
                  value={value.sshPrivateKey}
                  onChange={(event) =>
                    onChange({ ...value, sshPrivateKey: event.currentTarget.value })
                  }
                  // oxlint-disable-next-line t3code/no-untranslated-copy -- standard OpenSSH PEM header placeholder
                  placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${idPrefix}-ssh-passphrase`}>
                  <T>Passphrase (optional)</T>
                </Label>
                <Input
                  id={`${idPrefix}-ssh-passphrase`}
                  size="sm"
                  type="password"
                  dir="ltr"
                  value={value.sshPassphrase}
                  onChange={(event) =>
                    onChange({ ...value, sshPassphrase: event.currentTarget.value })
                  }
                />
              </div>
            </div>
          ) : null}
        </div>
      </CollapsiblePanel>
    </Collapsible>
  );
}

type CredentialAction = "keep" | "clear" | "https-token" | "ssh-key";

export interface ProjectGitConfigDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly cwd: string;
  readonly projectName: string;
}

export function ProjectGitConfigDialog(props: ProjectGitConfigDialogProps) {
  const m = useMessages();
  const canSet = useAtomValue(
    sandboxEnvironment.projectGitConfigSet.permissionAtom(props.environmentId),
  );
  const statusResult = useAtomValue(
    sandboxEnvironment.projectGitConfigGet({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, cwd: props.cwd },
    }),
  );
  const status = statusResult._tag === "Success" ? statusResult.value : null;
  const setConfigCmd = useAtomCommand(sandboxEnvironment.projectGitConfigSet, {
    reportFailure: false,
  });

  const onSave: ProjectGitConfigSaveHandler = async (config) => {
    const result = await setConfigCmd({
      environmentId: props.environmentId,
      input: {
        projectId: props.projectId,
        cwd: props.cwd,
        config,
      },
    });
    if (result._tag === "Failure") {
      if (isAtomCommandInterrupted(result)) return { _tag: "Failure", error: null };
      const err = squashAtomCommandFailure(result);
      return { _tag: "Failure", error: thrownErrorMessage(err, m) ?? "" };
    }
    return { _tag: "Success" };
  };

  return (
    <ProjectGitConfigDialogView
      open={props.open}
      onOpenChange={props.onOpenChange}
      projectName={props.projectName}
      status={status}
      canSet={canSet}
      onSave={onSave}
    />
  );
}

export type ProjectGitConfigSaveHandler = (
  config: Exclude<ProjectGitConfigInput, undefined>,
) => Promise<
  { readonly _tag: "Success" } | { readonly _tag: "Failure"; readonly error: string | null }
>;

export function ProjectGitConfigDialogView(props: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly projectName: string;
  readonly status: {
    readonly userName: string | null;
    readonly userEmail: string | null;
    readonly credentialKind: ProjectGitCredentialKind;
    readonly hasStoredCredential: boolean;
  } | null;
  readonly canSet: boolean;
  readonly onSave: ProjectGitConfigSaveHandler;
}) {
  const gt = useGT();
  const idPrefix = useId();
  const { status, canSet } = props;

  const [userName, setUserName] = useState("");
  const [userEmail, setUserEmail] = useState("");
  const [clearUserName, setClearUserName] = useState(false);
  const [clearUserEmail, setClearUserEmail] = useState(false);
  const [credentialAction, setCredentialAction] = useState<CredentialAction>("keep");
  const [httpsUsername, setHttpsUsername] = useState("");
  const [httpsToken, setHttpsToken] = useState("");
  const [sshPrivateKey, setSshPrivateKey] = useState("");
  const [sshPassphrase, setSshPassphrase] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const resetSecrets = () => {
    setHttpsUsername("");
    setHttpsToken("");
    setSshPrivateKey("");
    setSshPassphrase("");
    setCredentialAction("keep");
  };

  const credentialKindLabel = (kind: ProjectGitCredentialKind) =>
    kind === "https-token" ? gt`HTTPS Token` : kind === "ssh-key" ? gt`SSH Key` : gt`None`;

  const actionLabel = (action: CredentialAction) =>
    action === "keep"
      ? gt`Keep existing`
      : action === "clear"
        ? gt`Clear stored credential`
        : action === "https-token"
          ? gt`Replace with HTTPS Token`
          : gt`Replace with SSH Key`;

  const handleSave = async () => {
    if (!canSet || saving) return;
    const config: {
      userName?: string | null;
      userEmail?: string | null;
      credential?: Exclude<ProjectGitConfigInput["credential"], undefined>;
    } = {};

    if (clearUserName) config.userName = null;
    else if (userName.trim().length > 0) config.userName = userName.trim();

    if (clearUserEmail) config.userEmail = null;
    else if (userEmail.trim().length > 0) config.userEmail = userEmail.trim();

    if (credentialAction === "clear") {
      config.credential = null;
    } else if (credentialAction === "https-token") {
      if (httpsToken.trim().length === 0) {
        setError(gt`Enter an HTTPS token or keep the existing credential.`);
        return;
      }
      const trimmedUser = httpsUsername.trim();
      config.credential = {
        kind: "https-token",
        ...(trimmedUser.length > 0 ? { username: trimmedUser } : {}),
        token: httpsToken.trim(),
      };
    } else if (credentialAction === "ssh-key") {
      if (sshPrivateKey.trim().length === 0) {
        setError(gt`Enter an SSH private key or keep the existing credential.`);
        return;
      }
      config.credential = {
        kind: "ssh-key",
        privateKey: sshPrivateKey.trim(),
        ...(sshPassphrase.length > 0 ? { passphrase: sshPassphrase } : {}),
      };
    }

    setSaving(true);
    setError(null);
    const result = await props.onSave(config);
    setSaving(false);
    if (result._tag === "Failure") {
      if (result.error !== null) {
        setError(result.error || gt`Could not save Git settings.`);
      }
      return;
    }
    setUserName("");
    setUserEmail("");
    setClearUserName(false);
    setClearUserEmail(false);
    resetSecrets();
    toastManager.add(
      stackedThreadToast({
        type: "success",
        title: gt`Project Git settings updated`,
      }),
    );
    props.onOpenChange(false);
  };

  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open) resetSecrets();
        props.onOpenChange(open);
      }}
    >
      <DialogPopup className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <T>
              Git settings for <Var>{props.projectName}</Var>
            </T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Configure commit identity and private repository credentials for this project. Stored
              secrets are never shown again.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-muted/20 p-3 text-xs">
              <span className="font-medium">
                <T>Stored credential</T>
              </span>
              <Badge variant={status?.hasStoredCredential ? "success" : "secondary"}>
                {status ? credentialKindLabel(status.credentialKind) : gt`Loading…`}
              </Badge>
              {status?.userName ? (
                <span className="text-muted-foreground">
                  <T>
                    Name: <Var>{status.userName}</Var>
                  </T>
                </span>
              ) : null}
              {status?.userEmail ? (
                <span className="text-muted-foreground">
                  <T>
                    Email: <Var>{status.userEmail}</Var>
                  </T>
                </span>
              ) : null}
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={`${idPrefix}-user-name`}>
                  <T>Git user.name</T>
                </Label>
                {status?.userName ? (
                  <Button
                    type="button"
                    size="xs"
                    variant={clearUserName ? "secondary" : "ghost"}
                    disabled={!canSet}
                    onClick={() => setClearUserName((current) => !current)}
                  >
                    {clearUserName ? gt`Will clear` : gt`Clear`}
                  </Button>
                ) : null}
              </div>
              <Input
                id={`${idPrefix}-user-name`}
                value={userName}
                disabled={!canSet || clearUserName}
                onChange={(event) => setUserName(event.currentTarget.value)}
                placeholder={status?.userName ?? gt`Leave blank to keep unchanged`}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <div className="flex items-center justify-between gap-2">
                <Label htmlFor={`${idPrefix}-user-email`}>
                  <T>Git user.email</T>
                </Label>
                {status?.userEmail ? (
                  <Button
                    type="button"
                    size="xs"
                    variant={clearUserEmail ? "secondary" : "ghost"}
                    disabled={!canSet}
                    onClick={() => setClearUserEmail((current) => !current)}
                  >
                    {clearUserEmail ? gt`Will clear` : gt`Clear`}
                  </Button>
                ) : null}
              </div>
              <Input
                id={`${idPrefix}-user-email`}
                value={userEmail}
                disabled={!canSet || clearUserEmail}
                onChange={(event) => setUserEmail(event.currentTarget.value)}
                placeholder={status?.userEmail ?? gt`Leave blank to keep unchanged`}
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${idPrefix}-credential-action`}>
                <T>Repository credential</T>
              </Label>
              <Select
                value={credentialAction}
                onValueChange={(next) => {
                  if (
                    next === "keep" ||
                    next === "clear" ||
                    next === "https-token" ||
                    next === "ssh-key"
                  ) {
                    setCredentialAction(next);
                    setError(null);
                  }
                }}
                items={[
                  { value: "keep", label: actionLabel("keep") },
                  { value: "https-token", label: actionLabel("https-token") },
                  { value: "ssh-key", label: actionLabel("ssh-key") },
                  { value: "clear", label: actionLabel("clear") },
                ]}
              >
                <SelectTrigger
                  id={`${idPrefix}-credential-action`}
                  aria-label={gt`Repository credential`}
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="keep">{actionLabel("keep")}</SelectItem>
                  <SelectItem value="https-token">{actionLabel("https-token")}</SelectItem>
                  <SelectItem value="ssh-key">{actionLabel("ssh-key")}</SelectItem>
                  <SelectItem value="clear">{actionLabel("clear")}</SelectItem>
                </SelectPopup>
              </Select>
            </div>

            {credentialAction === "https-token" ? (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${idPrefix}-https-username`}>
                    <T>HTTPS username</T>
                  </Label>
                  <Input
                    id={`${idPrefix}-https-username`}
                    dir="ltr"
                    value={httpsUsername}
                    disabled={!canSet}
                    onChange={(event) => setHttpsUsername(event.currentTarget.value)}
                    placeholder={gt`Optional`}
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${idPrefix}-https-token`}>
                    <T>Personal access token</T>
                  </Label>
                  <Input
                    id={`${idPrefix}-https-token`}
                    type="password"
                    dir="ltr"
                    value={httpsToken}
                    disabled={!canSet}
                    onChange={(event) => setHttpsToken(event.currentTarget.value)}
                  />
                </div>
              </div>
            ) : null}

            {credentialAction === "ssh-key" ? (
              <div className="flex flex-col gap-2">
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${idPrefix}-ssh-key`}>
                    <T>SSH private key</T>
                  </Label>
                  <Textarea
                    id={`${idPrefix}-ssh-key`}
                    dir="ltr"
                    rows={4}
                    value={sshPrivateKey}
                    disabled={!canSet}
                    onChange={(event) => setSshPrivateKey(event.currentTarget.value)}
                    // oxlint-disable-next-line t3code/no-untranslated-copy -- standard OpenSSH PEM header placeholder
                    placeholder="-----BEGIN OPENSSH PRIVATE KEY-----"
                  />
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${idPrefix}-ssh-passphrase`}>
                    <T>Passphrase (optional)</T>
                  </Label>
                  <Input
                    id={`${idPrefix}-ssh-passphrase`}
                    type="password"
                    dir="ltr"
                    value={sshPassphrase}
                    disabled={!canSet}
                    onChange={(event) => setSshPassphrase(event.currentTarget.value)}
                  />
                </div>
              </div>
            ) : null}

            {error ? <p className="text-destructive-foreground text-xs">{error}</p> : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => props.onOpenChange(false)}>
            <T>Cancel</T>
          </Button>
          <Button type="button" disabled={!canSet || saving} onClick={() => void handleSave()}>
            {saving ? gt`Saving…` : gt`Save`}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

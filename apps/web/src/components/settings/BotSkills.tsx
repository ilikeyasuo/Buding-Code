import { useAtomValue } from "@effect/atom-react";
import { AuthFilesystemReadScope, type EnvironmentId } from "@t3tools/contracts";
import {
  emptySkill,
  skillDraftChange,
  skillRows,
  type SkillAction,
  type SkillDraft,
} from "@t3tools/shared/openbotSkills";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

type Props = { environmentId: EnvironmentId; botId: string };

export function BotSkills({ environmentId, botId }: Props) {
  const [opened, setOpened] = useState(false);
  const canRead = useEnvironmentScope(environmentId, AuthFilesystemReadScope);
  const canChange = useAtomValue(
    serverEnvironment.changeOpenBotSkill.permissionAtom(environmentId),
  );
  if (!canRead || !canChange) return null;
  return (
    <details
      className="grid gap-2"
      onToggle={(event) => {
        if (event.currentTarget.open) setOpened(true);
      }}
    >
      <summary className="cursor-pointer text-sm font-medium">
        <T>Local skills</T>
      </summary>
      {opened ? <SkillLibrary environmentId={environmentId} botId={botId} /> : null}
    </details>
  );
}

function SkillLibrary({ environmentId, botId }: Props) {
  const gt = useGT();
  const query = useEnvironmentQuery(
    serverEnvironment.openbotSkillsLive({ environmentId, input: { botId } }),
    useMessages(),
  );
  const load = useAtomCommand(serverEnvironment.readOpenBotSkill);
  const changeSkill = useAtomCommand(serverEnvironment.changeOpenBotSkill);
  const [draft, setDraft] = useState<SkillDraft | null>(null);
  const [busy, setBusy] = useState(false);
  const labels = {
    accept: gt`Accept`,
    reject: gt`Reject`,
    install: gt`Install`,
    update: gt`Update`,
    enable: gt`Enable`,
    disable: gt`Disable`,
    uninstall: gt`Uninstall`,
    edit: gt`Edit`,
  };
  const submit = draft && skillDraftChange(draft);
  const apply = async (change: SkillAction) => {
    setBusy(true);
    if (change._tag == "edit") {
      const result = await load({ environmentId, input: change.source });
      if (result._tag == "Success")
        setDraft({ ...result.value, name: change.name, source: change.source });
    } else {
      const result = await changeSkill({ environmentId, input: { botId, change } });
      if (result._tag == "Success" && (change._tag == "create" || change._tag == "revise"))
        setDraft(null);
    }
    setBusy(false);
  };
  if (query.error)
    return (
      <p role="alert" className="text-xs text-destructive">
        {query.error}
      </p>
    );
  if (!query.data)
    return (
      <p className="text-xs text-muted-foreground">
        <T>Loading…</T>
      </p>
    );
  return (
    <div className="grid gap-3 pt-2">
      {skillRows(query.data).map((row) => (
        <div key={row.id} className="grid gap-1.5 border-b pb-3">
          <div className="text-sm font-medium wrap-anywhere">
            {row.name}{" "}
            {row.version != null ? (
              <span className="text-xs text-muted-foreground">v{row.version}</span>
            ) : null}
          </div>
          <p className="text-xs wrap-anywhere text-muted-foreground">{row.summary}</p>
          <div className="flex flex-wrap gap-2">
            {row.actions.map(({ label, change }) => (
              <Button
                key={label}
                type="button"
                size="xs"
                variant="outline"
                disabled={busy || draft != null}
                onClick={() => void apply(change)}
              >
                {labels[label]}
              </Button>
            ))}
          </div>
        </div>
      ))}
      {draft ? (
        <fieldset className="grid gap-2" disabled={busy}>
          <Input
            aria-label={gt`Skill name`}
            placeholder={gt`Skill name`}
            value={draft.name}
            disabled={draft.source != null}
            maxLength={80}
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            onKeyDown={(e) => {
              if (e.key == "Enter") e.preventDefault();
            }}
          />
          <Textarea
            aria-label={gt`Description`}
            placeholder={gt`Description`}
            rows={2}
            maxLength={500}
            value={draft.description}
            onChange={(e) => setDraft({ ...draft, description: e.target.value })}
          />
          <Textarea
            aria-label={gt`Instructions`}
            placeholder={gt`Instructions`}
            rows={5}
            maxLength={20000}
            value={draft.instructions}
            onChange={(e) => setDraft({ ...draft, instructions: e.target.value })}
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              type="button"
              disabled={!submit || busy}
              onClick={() => submit && void apply(submit)}
            >
              <T>Save skill</T>
            </Button>
            <Button
              size="sm"
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => setDraft(null)}
            >
              <T>Cancel</T>
            </Button>
          </div>
        </fieldset>
      ) : (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => setDraft(emptySkill)}
        >
          <T>New skill</T>
        </Button>
      )}
    </div>
  );
}

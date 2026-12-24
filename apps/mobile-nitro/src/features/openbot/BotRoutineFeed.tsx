import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotRoutineFeedAction } from "@t3tools/contracts/openbotChannels";
import { calendarLinks, feedMessages as labels } from "@t3tools/shared/openbotRoutineFeed";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { Text, View } from "nitro-ui-renderer";
import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { useTheme } from "../../ui/theme.ts";
import { chooseOption, copyText, confirmAlert } from "../../ui/uikit.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

type Props = { environmentId: EnvironmentId; bots: readonly OpenBotBot[] };
export function BotRoutineFeed(props: Props) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  const allowed = useAtomValue(
    serverEnvironment.changeOpenBotRoutineFeed.permissionAtom(props.environmentId),
  );
  if (!allowed) return null;
  return (
    <GroupedSection title={m(labels.title)}>
      <View layout={{ gap: 10, padding: 16 }}>
        <Button
          compact
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <FeedSettings key={props.environmentId} {...props} /> : null}
      </View>
    </GroupedSection>
  );
}
function FeedSettings({ environmentId, bots }: Props) {
  const m = useMessages();
  const result = useAtomValue(serverEnvironment.openbotRoutineFeed({ environmentId, input: {} }));
  const [selection, setSelection] = useState("all");
  const [busy, setBusy] = useState(false);
  const theme = useTheme();
  if (!AsyncResult.isSuccess(result))
    return (
      <Text fontSize={13} color={theme.secondary}>
        {AsyncResult.isFailure(result) ? m(labels.failed) : m(msg("Loading…"))}
      </Text>
    );
  const { url } = result.value;
  const links = url ? calendarLinks(url, bots, selection, m) : null;
  const update = async (action: OpenBotRoutineFeedAction) => {
    if (
      links &&
      !(await confirmAlert({
        title: m(labels.title),
        message: m(action == "create" ? labels.confirmRotate : labels.confirmStop),
        confirmTitle: m(action == "create" ? labels.rotate : labels.stop),
        destructive: true,
      }))
    )
      return;
    setBusy(true);
    const changed = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.changeOpenBotRoutineFeed,
      { environmentId, input: { action } },
    );
    setBusy(false);
    reportOpenBotFailure(m(labels.title), changed, m);
  };
  const choose = async () => {
    if (!links) return;
    const index = await chooseOption(
      m(labels.filter),
      links.options.map(({ id, title }) => ({ title, selected: id == links.selected.id })),
    );
    const option = links.options[index];
    if (option) setSelection(option.id);
  };
  return (
    <>
      <Text color={theme.secondary} fontSize={13}>
        {m(links ? labels.privacy : labels.off)}
      </Text>
      {links ? (
        <>
          <Button
            compact
            tone="secondary"
            label={links.selected.title + " ▾"}
            onPress={() => void choose()}
          />
          <Text color={theme.secondary} fontSize={13}>
            {links.url}
          </Text>
          <Button
            compact
            tone="secondary"
            label={m(labels.copy)}
            onPress={() => copyText(links.url)}
          />
        </>
      ) : null}
      <Button
        compact
        tone="secondary"
        disabled={busy}
        label={m(links ? labels.rotate : labels.create)}
        onPress={() => void update("create")}
      />
      {links ? (
        <Button
          compact
          tone="danger"
          disabled={busy}
          label={m(labels.stop)}
          onPress={() => void update("remove")}
        />
      ) : null}
    </>
  );
}

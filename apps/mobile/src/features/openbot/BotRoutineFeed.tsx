import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type { OpenBotRoutineFeedAction } from "@t3tools/contracts/openbotChannels";
import { calendarLinks, feedMessages as labels } from "@t3tools/shared/openbotRoutineFeed";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useState } from "react";
import { msg, useMessages } from "gt-react-native";
import { View } from "react-native";
import { Menu } from "../../components/ui/Menu";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";

type Props = { environmentId: EnvironmentId; bots: readonly OpenBotBot[] };
export function BotRoutineFeed(props: Props) {
  const [open, setOpen] = useState(false);
  const m = useMessages();
  const allowed = useAtomValue(
    serverEnvironment.changeOpenBotRoutineFeed.permissionAtom(props.environmentId),
  );
  if (!allowed) return null;
  return (
    <SettingsSection title={m(labels.title)}>
      <View className="gap-3 px-4 py-3">
        <Button
          size="compact"
          tone="secondary"
          label={open ? m(msg("Collapse")) : m(msg("Open"))}
          onPress={() => setOpen(!open)}
        />
        {open ? <FeedSettings key={props.environmentId} {...props} /> : null}
      </View>
    </SettingsSection>
  );
}
function FeedSettings({ environmentId, bots }: Props) {
  const m = useMessages();
  const result = useAtomValue(serverEnvironment.openbotRoutineFeed({ environmentId, input: {} }));
  const [selection, setSelection] = useState("all");
  const [busy, setBusy] = useState(false);
  const change = useAtomCommand(serverEnvironment.changeOpenBotRoutineFeed);
  if (!AsyncResult.isSuccess(result))
    return (
      <Text className="text-xs text-foreground-muted">
        {AsyncResult.isFailure(result) ? m(labels.failed) : m(msg("Loading…"))}
      </Text>
    );
  const { url } = result.value;
  const links = url ? calendarLinks(url, bots, selection, m) : null;
  const update = async (action: OpenBotRoutineFeedAction) => {
    setBusy(true);
    await change({ environmentId, input: { action } });
    setBusy(false);
  };
  const confirm = (action: OpenBotRoutineFeedAction) =>
    Dialog.confirm({
      title: m(labels.title),
      message: m(action == "create" ? labels.confirmRotate : labels.confirmStop),
      confirmText: m(action == "create" ? labels.rotate : labels.stop),
      destructive: true,
      onConfirm: () => void update(action),
    });
  return (
    <>
      <Text className="text-xs text-foreground-muted">
        {m(links ? labels.privacy : labels.off)}
      </Text>
      {links ? (
        <>
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel={m(labels.filter)}
            actions={links.options.map(({ id, title }) => ({
              id,
              title,
              state: id == links.selected.id ? "on" : "off",
            }))}
            onPressAction={({ nativeEvent }) => setSelection(nativeEvent.event)}
          >
            <View className="rounded-lg border border-border px-3 py-2">
              <Text className="text-sm text-foreground">{links.selected.title} ▾</Text>
            </View>
          </Menu>
          <Text selectable className="text-xs text-foreground-muted">
            {links.url}
          </Text>
          <Button
            size="compact"
            tone="secondary"
            label={m(labels.copy)}
            onPress={() => copyTextWithHaptic(links.url)}
          />
        </>
      ) : null}
      <Button
        size="compact"
        tone="secondary"
        disabled={busy}
        label={m(links ? labels.rotate : labels.create)}
        onPress={() => (links ? confirm("create") : void update("create"))}
      />
      {links ? (
        <Button
          size="compact"
          tone="danger"
          disabled={busy}
          label={m(labels.stop)}
          onPress={() => confirm("remove")}
        />
      ) : null}
    </>
  );
}

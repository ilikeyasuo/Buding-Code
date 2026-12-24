import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { OpenBotBot } from "@t3tools/contracts/openbot";
import type {
  OpenBotDashboardAction,
  OpenBotDashboardCard,
} from "@t3tools/contracts/openbotChannels";
import type {
  OpenBotDashboardPage,
  OpenBotDashboardPageAction,
  OpenBotDashboardPageIcon,
  OpenBotDashboardPageSummary,
} from "@t3tools/contracts/openbotDashboardPages";
import type {
  OpenBotCustomWidget,
  OpenBotCustomWidgetAction,
  OpenBotCustomWidgetBody,
  OpenBotCustomWidgetPicture,
  OpenBotCustomWidgetRefreshMinutes,
} from "@t3tools/contracts/openbotWidgets";
import {
  dashboardRows,
  dashboardActions,
  dashboardStatus,
  dashboardPrompt,
} from "@t3tools/shared/openbotDashboard";
import { dashboardChart } from "@t3tools/shared/openbotDashboardChart";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { StackActions, useNavigation } from "@react-navigation/native";
import { msg, T, useGT, useLocale, useMessages, Var } from "gt-react-native";
import { Image, Pressable, TextInput, View } from "react-native";
import { WebView } from "react-native-webview";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { SegmentedControl } from "../../components/ui/SegmentedControl";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  createNewTaskDraft,
  setComposerDraftText,
  waitForComposerDraftsLoaded,
} from "../../state/use-composer-drafts";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { SettingsSection } from "../settings/components/SettingsSection";
import { reportOpenBotFailure } from "./openbotHelpers";
import { OpenBotShareCardButton } from "./OpenBotShareCard";

type DashboardTab = "cards" | "pages" | "widgets";

type Props = {
  environmentId: EnvironmentId;
  bots: readonly OpenBotBot[];
  menu: (
    title: string,
    items: { title: string; run: () => void; destructive?: boolean }[],
  ) => ReactNode;
};

function resolveOwnerLabel(
  agentId: string,
  bots: readonly OpenBotBot[],
  codeLabel: string,
): string {
  const matched = bots.find((bot) => bot.id === agentId);
  if (matched) return matched.name;
  return agentId === "code" ? codeLabel : agentId;
}

function formatRefreshCadence(
  minutes: OpenBotCustomWidgetRefreshMinutes,
  gt: ReturnType<typeof useGT>,
): string {
  if (minutes < 60) {
    return gt`Every ${{ minutes }}m`;
  }
  const hours = Math.round(minutes / 60);
  return gt`Every ${{ hours }}h`;
}

export function BotDashboard(props: Props) {
  const [tab, setTab] = useState<DashboardTab>("cards");
  const m = useMessages();
  const gt = useGT();
  return (
    <SettingsSection title={m(msg("Dashboard"))}>
      <View className="gap-3 px-4 py-3">
        <SegmentedControl
          size="compact"
          variant="card"
          role="tab"
          selected={tab}
          onSelect={setTab}
          options={[
            { value: "cards", label: gt`Cards` },
            { value: "pages", label: gt`Pages` },
            { value: "widgets", label: gt`Widgets` },
          ]}
        />
        {tab === "cards" ? (
          <Cards {...props} />
        ) : tab === "pages" ? (
          <Pages environmentId={props.environmentId} bots={props.bots} />
        ) : (
          <Widgets environmentId={props.environmentId} bots={props.bots} />
        )}
      </View>
    </SettingsSection>
  );
}

function Cards({ environmentId, bots, menu }: Props) {
  const m = useMessages();
  const locale = useLocale();
  const snapshot = useAtomValue(serverEnvironment.openbotDashboard({ environmentId, input: {} }));
  const allowed = useAtomValue(
    serverEnvironment.changeOpenBotDashboard.permissionAtom(environmentId),
  );
  const navigation = useNavigation();
  const { themeAppearance } = useAppearancePreferences();
  const mutate = useAtomCommand(serverEnvironment.changeOpenBotDashboard);
  const change = (input: OpenBotDashboardAction, card: OpenBotDashboardCard) => {
    const apply = () => void mutate({ environmentId, input });
    if (input.type != "remove") return apply();
    Dialog.confirm({
      title: m(msg("Remove card?")),
      message: card.title,
      confirmText: m(msg("Remove")),
      destructive: true,
      onConfirm: apply,
    });
  };
  const ask = async (bot: OpenBotBot, card: OpenBotDashboardCard) => {
    await waitForComposerDraftsLoaded();
    const draftId = createNewTaskDraft({ environmentId, projectId: bot.projectId });
    setComposerDraftText(draftId, dashboardPrompt(card, m));
    navigation.dispatch(StackActions.push("Thread", { draft: { draftId, title: bot.name } }));
  };

  if (AsyncResult.isFailure(snapshot))
    return <Text>{m(msg("Could not load the dashboard."))}</Text>;
  if (!AsyncResult.isSuccess(snapshot)) return <Text>{m(msg("Loading…"))}</Text>;
  const cards = snapshot.value.cards;
  if (!cards.length)
    return <Text>{m(msg("Ask a bot to add a number, note or chart to your dashboard."))}</Text>;
  return (
    <View className="gap-2.5">
      <View className="flex-row justify-end">
        <OpenBotShareCardButton
          target={{
            kind: "dashboard",
            label: m(msg("Dashboard")),
            cardCount: cards.length,
            highlights: cards.slice(0, 4).map((card) => card.title),
          }}
        />
      </View>
      {dashboardRows(cards).map((row) => (
        <View key={row[0]!.id} className="flex-row gap-2">
          {row.map((card) => {
            const bot = bots.find((candidate) => candidate.id == card.agentId);
            const { body } = card;
            const height = card.rows >= 3 ? 280 : 200;
            const actions = () =>
              menu(card.title, [
                ...(bot
                  ? [{ title: m(msg("Ask bot to update")), run: () => void ask(bot, card) }]
                  : []),
                ...dashboardActions(cards, card, m).map(({ label, input }) => ({
                  title: label,
                  run: () => void change(input, card),
                  destructive: input.type == "remove",
                })),
              ]);
            return (
              <View key={card.id} className="flex-1 gap-1.5 rounded-xl border border-border p-2.5">
                <View className="flex-row items-center">
                  <Text className="flex-1 font-t3-medium text-sm text-foreground">
                    {card.title}
                  </Text>
                  {allowed ? actions() : null}
                </View>
                {body.kind == "stat" ? (
                  <View>
                    <Text
                      selectable
                      className="font-t3-semibold text-2xl text-foreground"
                      numberOfLines={1}
                      adjustsFontSizeToFit
                    >
                      {body.value}
                    </Text>
                    {body.caption ? (
                      <Text className="text-sm text-foreground-muted">{body.caption}</Text>
                    ) : null}
                  </View>
                ) : body.kind == "numbers" ? (
                  <View className="flex-row flex-wrap gap-3">
                    {body.items.map((item) => (
                      <View key={`${item.label}:${item.value}`} className="min-w-[44%]">
                        <Text selectable className="font-t3-semibold text-xl text-foreground">
                          {item.value}
                        </Text>
                        <Text className="text-xs text-foreground-muted">{item.label}</Text>
                      </View>
                    ))}
                  </View>
                ) : body.kind == "text" ? (
                  <Text selectable className="text-base text-foreground">
                    {body.text}
                  </Text>
                ) : (
                  <View
                    accessible
                    accessibilityRole="image"
                    accessibilityLabel={card.title}
                    style={{ height }}
                  >
                    <WebView
                      source={{
                        html: dashboardChart(
                          body.source,
                          card.title,
                          height,
                          locale,
                          themeAppearance == "dark",
                        ),
                      }}
                      originWhitelist={["*"]}
                      scrollEnabled={false}
                      domStorageEnabled={false}
                      onShouldStartLoadWithRequest={(request) => request.url == "about:blank"}
                    />
                  </View>
                )}
                <Text
                  className={
                    card.refresh?.failure
                      ? "text-xs text-destructive"
                      : "text-xs text-foreground-muted"
                  }
                >
                  {[bot?.name, dashboardStatus(card, m, locale)].filter(Boolean).join(" · ")}
                </Text>
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

function Pages({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
}) {
  const gt = useGT();
  const snapshot = useAtomValue(
    serverEnvironment.openbotDashboardPages({ environmentId, input: {} }),
  );
  const canEdit = useAtomValue(
    serverEnvironment.openbotDashboardPagesAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotDashboardPagesAction, {
    reportFailure: false,
  });

  const [creating, setCreating] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newBody, setNewBody] = useState("");
  const [selectedAgentId, setSelectedAgentId] = useState<string>("code");
  const [selectedPageId, setSelectedPageId] = useState<string | null>(null);
  const [loadedPage, setLoadedPage] = useState<OpenBotDashboardPage | null>(null);
  const [readingPageId, setReadingPageId] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pagePasswords, setPagePasswords] = useState<Record<string, string>>({});
  const readSeq = useRef(0);
  const pageIconChoices: readonly OpenBotDashboardPageIcon[] = [
    "chart",
    "globe",
    "brain",
    "star",
    "shield",
    "workflow",
    "code",
    "book",
  ];

  if (AsyncResult.isFailure(snapshot)) {
    return (
      <Text className="text-xs text-danger">
        <T>Could not load dashboard pages.</T>
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshot)) {
    return (
      <Text className="text-xs text-foreground-muted">
        <T>Loading pages…</T>
      </Text>
    );
  }

  const list = snapshot.value;
  const codeLabel = gt`Code`;
  const ownerOptions: ReadonlyArray<{ readonly id: string; readonly name: string }> = [
    ...(bots.some((bot) => bot.id === "code") ? [] : [{ id: "code", name: codeLabel }]),
    ...bots.map((bot) => ({ id: bot.id, name: bot.name })),
  ];
  const effectiveAgentId = ownerOptions.some((owner) => owner.id === selectedAgentId)
    ? selectedAgentId
    : (ownerOptions[0]?.id ?? "code");

  const dispatch = async (key: string, input: OpenBotDashboardPageAction) => {
    setBusyKey(key);
    const result = await runAction({ environmentId, input });
    setBusyKey(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(gt`Dashboard pages`, result);
    }
    return result;
  };

  const readPage = async (pageId: string) => {
    setSelectedPageId(pageId);
    setReadingPageId(pageId);
    const seq = ++readSeq.current;
    const result = await runAction({ environmentId, input: { _tag: "read", pageId } });
    if (readSeq.current !== seq) return;
    setReadingPageId(null);
    if (result._tag === "Success" && result.value._tag === "page") {
      setLoadedPage(result.value.page);
    } else if (result._tag !== "Success") {
      reportOpenBotFailure(gt`Dashboard pages`, result);
    }
  };

  const handleTogglePage = (pageId: string) => {
    if (selectedPageId === pageId) {
      setSelectedPageId(null);
      return;
    }
    void readPage(pageId);
  };

  const handleCreate = async () => {
    const title = newTitle.trim();
    if (!title || busyKey !== null) return;
    const result = await dispatch("create", {
      _tag: "create",
      agentId: effectiveAgentId,
      title,
      markdown: newBody,
    });
    if (result._tag === "Success" && result.value._tag === "saved") {
      setNewTitle("");
      setNewBody("");
      setCreating(false);
      await readPage(result.value.pageId);
    }
  };

  const handlePublishToggle = async (page: OpenBotDashboardPageSummary, isPublished: boolean) => {
    if (busyKey !== null) return;
    const result = await dispatch(
      `${isPublished ? "unpublish" : "publish"}:${page.id}`,
      isPublished
        ? { _tag: "unpublish", pageId: page.id }
        : {
            _tag: "publish",
            pageId: page.id,
            expectedUpdatedAt: page.updatedAt,
            expectedPublishedAt: page.publishedAt ?? null,
          },
    );
    if (result._tag === "Success" && selectedPageId === page.id) {
      await readPage(page.id);
    }
  };

  const handleDelete = (page: OpenBotDashboardPageSummary) => {
    Dialog.confirm({
      title: gt`Delete page?`,
      message: page.title,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        void (async () => {
          const result = await dispatch(`delete:${page.id}`, {
            _tag: "delete",
            pageId: page.id,
          });
          if (result._tag === "Success" && selectedPageId === page.id) {
            setSelectedPageId(null);
            setLoadedPage(null);
          }
        })();
      },
    });
  };

  return (
    <View className="gap-3">
      <Button
        size="compact"
        tone="secondary"
        disabled={!canEdit}
        label={creating ? gt`Cancel` : gt`New page`}
        onPress={() => setCreating((prev) => !prev)}
      />

      {creating ? (
        <View className="gap-2 rounded-xl border border-border p-3">
          <Text className="font-t3-medium text-xs text-foreground-muted">
            <T>Owner</T>
          </Text>
          <View className="flex-row flex-wrap gap-1.5">
            {ownerOptions.map((owner) => (
              <Button
                key={owner.id}
                size="compact"
                tone={effectiveAgentId === owner.id ? "primary" : "secondary"}
                label={owner.name}
                onPress={() => setSelectedAgentId(owner.id)}
              />
            ))}
          </View>
          <TextInput
            className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={gt`Page title`}
            value={newTitle}
            onChangeText={setNewTitle}
            maxLength={80}
          />
          <TextInput
            className="min-h-24 rounded-lg border border-border px-3 py-2 text-sm text-foreground"
            placeholder={gt`Markdown content`}
            value={newBody}
            onChangeText={setNewBody}
            multiline
            textAlignVertical="top"
          />
          <Button
            size="compact"
            tone="primary"
            disabled={busyKey !== null || !canEdit || !newTitle.trim()}
            label={gt`Create page`}
            onPress={() => void handleCreate()}
          />
        </View>
      ) : null}

      {list.pages.length === 0 ? (
        <Text className="text-xs text-foreground-muted">
          <T>No dashboard pages saved yet.</T>
        </Text>
      ) : (
        list.pages.map((page) => {
          const isMain = list.mainPageId === page.id;
          const isPublished = Boolean(page.publicUrl || page.publishedAt);
          const isSelected = selectedPageId === page.id;
          const activePage = isSelected && loadedPage?.id === page.id ? loadedPage : null;
          const publicUrl = activePage?.publicUrl ?? page.publicUrl;
          const ownerName = resolveOwnerLabel(page.agentId, bots, codeLabel);

          return (
            <View key={page.id} className="gap-2 rounded-xl border border-border p-3">
              <Pressable
                accessibilityRole="button"
                onPress={() => handleTogglePage(page.id)}
                className="gap-1.5 active:opacity-70"
              >
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="flex-1 font-t3-medium text-sm text-foreground">
                    {page.title}
                  </Text>
                  <Text className="text-xs text-primary-text">
                    {isSelected ? <T>Hide</T> : <T>Read</T>}
                  </Text>
                </View>
                <View className="flex-row flex-wrap items-center gap-1.5">
                  <Text className="text-xs text-foreground-muted">{ownerName}</Text>
                  {isMain ? (
                    <View className="rounded-full bg-primary/20 px-2 py-0.5">
                      <Text className="font-t3-medium text-xs text-primary-text">
                        <T>Main</T>
                      </Text>
                    </View>
                  ) : null}
                  {isPublished ? (
                    <View className="rounded-full bg-subtle px-2 py-0.5">
                      <Text className="font-t3-medium text-xs text-foreground">
                        <T>Published</T>
                      </Text>
                    </View>
                  ) : null}
                  {page.protected ? (
                    <View className="rounded-full bg-subtle px-2 py-0.5">
                      <Text className="font-t3-medium text-xs text-foreground-muted">
                        <T>Protected</T>
                      </Text>
                    </View>
                  ) : null}
                </View>
              </Pressable>

              {isSelected ? (
                <View className="gap-2.5 border-t border-border/60 pt-2.5">
                  {readingPageId === page.id ? (
                    <Text className="text-xs text-foreground-muted">
                      <T>Loading page…</T>
                    </Text>
                  ) : activePage ? (
                    <View className="gap-1.5 rounded-lg bg-subtle p-2.5">
                      {activePage.markdown && activePage.markdown.trim().length > 0 ? (
                        <Text selectable className="text-sm text-foreground">
                          {activePage.markdown}
                        </Text>
                      ) : activePage.html ? (
                        <Text className="text-xs text-foreground-muted">
                          <T>Custom HTML page (view on web or open published link).</T>
                        </Text>
                      ) : (
                        <Text className="text-xs text-foreground-muted">
                          <T>This page has no content yet.</T>
                        </Text>
                      )}
                    </View>
                  ) : (
                    <Text className="text-xs text-foreground-muted">
                      <T>Could not read page content.</T>
                    </Text>
                  )}

                  {publicUrl ? (
                    <View className="flex-row items-center justify-between gap-2">
                      <Text
                        selectable
                        numberOfLines={1}
                        className="flex-1 text-xs text-primary-text"
                      >
                        {publicUrl}
                      </Text>
                      <Button
                        size="compact"
                        tone="secondary"
                        label={gt`Open link`}
                        onPress={() => void tryOpenWebLink(publicUrl)}
                      />
                    </View>
                  ) : null}

                  <View className="flex-row flex-wrap gap-2">
                    <Button
                      size="compact"
                      tone="secondary"
                      disabled={busyKey !== null || !canEdit || isMain}
                      label={gt`Set as main`}
                      onPress={() =>
                        void dispatch(`setMain:${page.id}`, { _tag: "setMain", pageId: page.id })
                      }
                    />
                    <Button
                      size="compact"
                      tone="secondary"
                      disabled={busyKey !== null || !canEdit || (!isPublished && !list.canPublish)}
                      label={isPublished ? gt`Unpublish` : gt`Publish`}
                      onPress={() => void handlePublishToggle(page, isPublished)}
                    />
                    <Button
                      size="compact"
                      tone="danger"
                      disabled={busyKey !== null || !canEdit}
                      label={gt`Delete`}
                      onPress={() => handleDelete(page)}
                    />
                  </View>

                  {canEdit ? (
                    <View className="gap-2 border-t border-border/50 pt-2">
                      <View className="gap-1">
                        <Text className="text-xs font-medium text-foreground-muted">
                          <T>Page icon</T>
                        </Text>
                        <View className="flex-row flex-wrap gap-1.5">
                          <Button
                            size="compact"
                            tone={!page.icon ? "primary" : "secondary"}
                            disabled={busyKey !== null}
                            label={gt`None`}
                            onPress={() =>
                              void dispatch(`icon:${page.id}`, {
                                _tag: "setIcon",
                                pageId: page.id,
                                icon: null,
                              })
                            }
                          />
                          {pageIconChoices.map((icon) => (
                            <Button
                              key={icon}
                              size="compact"
                              tone={page.icon === icon ? "primary" : "secondary"}
                              disabled={busyKey !== null}
                              label={icon}
                              onPress={() =>
                                void dispatch(`icon:${page.id}`, {
                                  _tag: "setIcon",
                                  pageId: page.id,
                                  icon,
                                })
                              }
                            />
                          ))}
                        </View>
                      </View>
                      <View className="gap-1.5">
                        <Text className="text-xs font-medium text-foreground-muted">
                          {page.protected ? (
                            <T>Password protection (enabled)</T>
                          ) : (
                            <T>Password protection</T>
                          )}
                        </Text>
                        <View className="flex-row items-center gap-1.5">
                          <TextInput
                            className="flex-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-foreground"
                            value={pagePasswords[page.id] ?? ""}
                            onChangeText={(text) =>
                              setPagePasswords((prev) => ({ ...prev, [page.id]: text }))
                            }
                            secureTextEntry
                            placeholder={gt`Set page password`}
                          />
                          <Button
                            size="compact"
                            tone="secondary"
                            disabled={busyKey !== null || !(pagePasswords[page.id] ?? "").trim()}
                            label={gt`Set`}
                            onPress={() => {
                              const pw = (pagePasswords[page.id] ?? "").trim();
                              if (!pw) return;
                              void dispatch(`protect:${page.id}`, {
                                _tag: "setProtection",
                                pageId: page.id,
                                password: pw,
                                expectedUpdatedAt: page.updatedAt,
                                expectedPublishedAt: page.publishedAt ?? null,
                              }).then((ok) => {
                                if (ok) setPagePasswords((prev) => ({ ...prev, [page.id]: "" }));
                              });
                            }}
                          />
                          {page.protected ? (
                            <Button
                              size="compact"
                              tone="danger"
                              disabled={busyKey !== null}
                              label={gt`Remove`}
                              onPress={() =>
                                void dispatch(`unprotect:${page.id}`, {
                                  _tag: "setProtection",
                                  pageId: page.id,
                                  password: null,
                                  expectedUpdatedAt: page.updatedAt,
                                  expectedPublishedAt: page.publishedAt ?? null,
                                })
                              }
                            />
                          ) : null}
                        </View>
                      </View>
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })
      )}
    </View>
  );
}

function DesignWidgetPreview({
  environmentId,
  widgetId,
  widgetName,
  design,
}: {
  readonly environmentId: EnvironmentId;
  readonly widgetId: string;
  readonly widgetName: string;
  readonly design: Extract<OpenBotCustomWidgetBody, { readonly layout: "design" }>["design"];
}) {
  const gt = useGT();
  const runWidgetsAction = useAtomCommand(serverEnvironment.openbotWidgetsAction, {
    reportFailure: false,
  });
  const pictures = design.pictures ?? [];
  const defaultPicture = pictures.find((entry) => entry.key === "preview") ?? pictures[0] ?? null;
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const activePicture =
    (selectedKey ? pictures.find((entry) => entry.key === selectedKey) : null) ?? defaultPicture;
  const pictureKey = activePicture?.key ?? null;
  const pictureHash = activePicture?.hash ?? "";
  const cacheKey = pictureKey ? `${widgetId}:${pictureKey}:${pictureHash}` : null;

  const [loaded, setLoaded] = useState<{
    readonly cacheKey: string;
    readonly picture: OpenBotCustomWidgetPicture | null;
  } | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Fetch custom widget preview picture bytes via RPC whenever widget picture key or hash changes.
  useEffect(() => {
    if (!pictureKey || !cacheKey) return;
    let cancelled = false;
    void runWidgetsAction({
      environmentId,
      input: { _tag: "readPicture", widgetId, key: pictureKey },
    }).then((res) => {
      if (cancelled) return;
      if (res._tag === "Success" && res.value._tag === "picture" && res.value.picture) {
        setLoaded({ cacheKey, picture: res.value.picture });
      } else {
        setFailedKey(cacheKey);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [cacheKey, environmentId, pictureKey, runWidgetsAction, widgetId]);

  const pictureSwitcher =
    pictures.length > 1 ? (
      <View className="flex-row flex-wrap gap-1.5">
        {pictures.map((entry) => (
          <Button
            key={entry.key}
            size="compact"
            tone={pictureKey === entry.key ? "primary" : "secondary"}
            label={entry.key}
            onPress={() => setSelectedKey(entry.key)}
          />
        ))}
      </View>
    ) : null;

  if (cacheKey && loaded?.cacheKey === cacheKey && loaded.picture) {
    const src = `data:${loaded.picture.type};base64,${loaded.picture.data}`;
    return (
      <View className="gap-2">
        {pictureSwitcher}
        <Image
          source={{ uri: src }}
          accessibilityLabel={gt`${{ widget: widgetName }} preview`}
          className="h-44 w-full rounded-lg bg-subtle"
          resizeMode="contain"
        />
      </View>
    );
  }

  if (cacheKey && failedKey !== cacheKey) {
    return (
      <View className="gap-2">
        {pictureSwitcher}
        <Text className="text-xs text-foreground-muted">
          <T>Loading widget preview…</T>
        </Text>
      </View>
    );
  }

  const valueEntries = design.values ? Object.entries(design.values).slice(0, 4) : [];
  if (valueEntries.length > 0) {
    return (
      <View className="gap-1 rounded-lg bg-subtle p-2">
        {valueEntries.map(([key, val]) => (
          <View key={key} className="flex-row items-baseline justify-between gap-2">
            <Text numberOfLines={1} className="flex-1 text-xs text-foreground-muted">
              {key}
            </Text>
            <Text className="font-t3-medium text-xs text-foreground">
              {typeof val === "string" || typeof val === "number" || typeof val === "boolean"
                ? String(val)
                : JSON.stringify(val)}
            </Text>
          </View>
        ))}
      </View>
    );
  }

  return (
    <Text className="text-xs text-foreground-muted">
      <T>Custom design widget</T>
    </Text>
  );
}

function Widgets({
  environmentId,
  bots,
}: {
  readonly environmentId: EnvironmentId;
  readonly bots: readonly OpenBotBot[];
}) {
  const gt = useGT();
  const snapshot = useAtomValue(serverEnvironment.openbotWidgets({ environmentId, input: {} }));
  const canEdit = useAtomValue(
    serverEnvironment.openbotWidgetsAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotWidgetsAction, {
    reportFailure: false,
  });
  const [busyId, setBusyId] = useState<string | null>(null);

  if (AsyncResult.isFailure(snapshot)) {
    return (
      <Text className="text-xs text-danger">
        <T>Could not load widgets.</T>
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshot)) {
    return (
      <Text className="text-xs text-foreground-muted">
        <T>Loading widgets…</T>
      </Text>
    );
  }

  const widgets = snapshot.value.widgets;
  const codeLabel = gt`Code`;

  const dispatch = async (widgetId: string, input: OpenBotCustomWidgetAction) => {
    setBusyId(widgetId);
    const result = await runAction({ environmentId, input });
    setBusyId(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(gt`Widgets`, result);
    }
    return result;
  };

  const handleRefresh = async (widget: OpenBotCustomWidget) => {
    const result = await dispatch(widget.id, { _tag: "refresh", widgetId: widget.id });
    if (result._tag === "Success" && result.value._tag === "refreshed") {
      const outcome = result.value.result;
      if (outcome._tag === "failed") {
        Dialog.alert(gt`Widget refresh failed`, outcome.detail);
      }
    }
  };

  const handleDelete = (widget: OpenBotCustomWidget) => {
    Dialog.confirm({
      title: gt`Delete widget?`,
      message: widget.name,
      confirmText: gt`Delete`,
      destructive: true,
      onConfirm: () => {
        void dispatch(widget.id, { _tag: "remove", widgetId: widget.id });
      },
    });
  };

  if (widgets.length === 0) {
    return (
      <Text className="text-xs text-foreground-muted">
        <T>No Home Screen widgets created yet.</T>
      </Text>
    );
  }

  return (
    <View className="gap-2.5">
      {widgets.map((widget) => {
        const ownerName = resolveOwnerLabel(widget.agentId, bots, codeLabel);
        const isPaused = widget.refresh !== undefined && !widget.refresh.on;
        const refreshStatusText =
          widget.refresh === undefined
            ? gt`Manual refresh`
            : widget.refresh.source === "command"
              ? formatRefreshCadence(widget.refresh.everyMinutes, gt)
              : gt`Health · ${{ type: widget.refresh.health.type }}`;
        const refreshFailure =
          widget.refresh?.source === "command" ? widget.refresh.failure : undefined;
        const isBusy = busyId !== null;

        return (
          <View key={widget.id} className="gap-2 rounded-xl border border-border p-3">
            <View className="flex-row flex-wrap items-center justify-between gap-2">
              <Text className="flex-1 font-t3-medium text-sm text-foreground">{widget.name}</Text>
              {isPaused ? (
                <View className="rounded-full bg-subtle px-2 py-0.5">
                  <Text className="font-t3-medium text-xs text-foreground-muted">
                    <T>Paused</T>
                  </Text>
                </View>
              ) : null}
            </View>

            <Text
              className={refreshFailure ? "text-xs text-danger" : "text-xs text-foreground-muted"}
            >
              {refreshFailure ? (
                <T>
                  <Var>{ownerName}</Var> · <Var>{refreshStatusText}</Var> · Refresh failed (
                  <Var>{refreshFailure}</Var>)
                </T>
              ) : (
                <T>
                  <Var>{ownerName}</Var> · <Var>{refreshStatusText}</Var>
                </T>
              )}
            </Text>

            {widget.body.layout === "number" ? (
              <View className="gap-0.5">
                <Text selectable className="font-t3-semibold text-xl text-foreground">
                  {widget.body.value}
                </Text>
                {widget.body.caption ? (
                  <Text className="text-xs text-foreground-muted">{widget.body.caption}</Text>
                ) : null}
              </View>
            ) : widget.body.layout === "progress" ? (
              <Text className="text-sm text-foreground">
                {`${widget.body.value} / ${widget.body.max}${widget.body.caption ? ` · ${widget.body.caption}` : ""}`}
              </Text>
            ) : widget.body.layout === "text" ? (
              <Text selectable numberOfLines={3} className="text-sm text-foreground">
                {widget.body.text}
              </Text>
            ) : widget.body.layout === "list" ? (
              <View className="gap-1">
                {widget.body.items.slice(0, 3).map((item) => (
                  <Text key={`${item.label}:${item.value}`} className="text-xs text-foreground">
                    {`${item.label}: ${item.value}`}
                  </Text>
                ))}
              </View>
            ) : (
              <DesignWidgetPreview
                environmentId={environmentId}
                widgetId={widget.id}
                widgetName={widget.name}
                design={widget.body.design}
              />
            )}

            <View className="flex-row flex-wrap gap-2">
              <Button
                size="compact"
                tone="secondary"
                disabled={isBusy || !canEdit}
                label={gt`Refresh`}
                onPress={() => void handleRefresh(widget)}
              />
              {widget.refresh ? (
                <Button
                  size="compact"
                  tone="secondary"
                  disabled={isBusy || !canEdit}
                  label={widget.refresh.on ? gt`Pause` : gt`Resume`}
                  onPress={() =>
                    void dispatch(widget.id, {
                      _tag: "autoRefresh",
                      widgetId: widget.id,
                      on: !widget.refresh!.on,
                    })
                  }
                />
              ) : null}
              <Button
                size="compact"
                tone="danger"
                disabled={isBusy || !canEdit}
                label={gt`Delete`}
                onPress={() => handleDelete(widget)}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

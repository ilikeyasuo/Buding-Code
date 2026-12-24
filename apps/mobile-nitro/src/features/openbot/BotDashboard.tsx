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
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { msg } from "gt-i18n";
import { Image, Text, TextInput, View } from "nitro-ui-renderer";
import { type MessageResolver, useMessages, useLocale } from "../../i18n/messages.ts";
import { openNewChatWithDraft } from "../../navigation/rootNavigation.ts";
import { openUrl } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { imageLoaderFor } from "../../ui/RemoteImage.tsx";
import { SegmentedControl } from "../../ui/SegmentedControl.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert } from "../../ui/uikit.ts";
import { WebView } from "../../ui/WebView.tsx";
import { waitForComposerDraftsLoaded } from "../../state/composerDrafts.ts";
import { beginNewChat, newChatDraftAtom, selectNewChatProject } from "../../state/newChat.ts";
import { queueComposerDraft } from "../thread/Composer.tsx";
import { reportOpenBotFailure } from "./openbotHelpers.ts";
import { OpenBotShareCardButton } from "./OpenBotShareCard.tsx";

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
  m: MessageResolver,
): string {
  if (minutes < 60) {
    return m(msg`Every ${{ minutes }}m`);
  }
  const hours = Math.round(minutes / 60);
  return m(msg`Every ${{ hours }}h`);
}

export function BotDashboard(props: Props) {
  const [tab, setTab] = useState<DashboardTab>("cards");
  const m = useMessages();
  return (
    <GroupedSection title={m(msg("Dashboard"))}>
      <View layout={{ gap: 10, padding: 16 }}>
        <SegmentedControl
          compact
          selected={tab}
          onSelect={setTab}
          options={[
            { value: "cards", label: m(msg("Cards")) },
            { value: "pages", label: m(msg("Pages")) },
            { value: "widgets", label: m(msg("Widgets")) },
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
    </GroupedSection>
  );
}

function Cards({ environmentId, bots, menu }: Props) {
  const m = useMessages();
  const locale = useLocale();
  const snapshot = useAtomValue(serverEnvironment.openbotDashboard({ environmentId, input: {} }));
  const allowed = useAtomValue(
    serverEnvironment.changeOpenBotDashboard.permissionAtom(environmentId),
  );
  const theme = useTheme();
  const change = async (input: OpenBotDashboardAction, card: OpenBotDashboardCard) => {
    if (
      input.type == "remove" &&
      !(await confirmAlert({
        title: m(msg("Remove card?")),
        message: card.title,
        confirmTitle: m(msg("Remove")),
        destructive: true,
      }))
    )
      return;
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.changeOpenBotDashboard, {
      environmentId,
      input,
    });
    reportOpenBotFailure(m(msg("Dashboard")), result, m);
  };
  const ask = async (bot: OpenBotBot, card: OpenBotDashboardCard) => {
    await waitForComposerDraftsLoaded();
    beginNewChat();
    selectNewChatProject(environmentId, bot.projectId);
    const draft = appAtomRegistry.get(newChatDraftAtom);
    if (!draft) return;
    queueComposerDraft({ environmentId, threadId: draft.threadId }, dashboardPrompt(card, m));
    openNewChatWithDraft();
  };

  if (AsyncResult.isFailure(snapshot))
    return <Text>{m(msg("Could not load the dashboard."))}</Text>;
  if (!AsyncResult.isSuccess(snapshot)) return <Text>{m(msg("Loading…"))}</Text>;
  const cards = snapshot.value.cards;
  if (!cards.length)
    return <Text>{m(msg("Ask a bot to add a number, note or chart to your dashboard."))}</Text>;
  return (
    <View layout={{ gap: 10 }}>
      <View layout={{ flexDirection: "row", justifyContent: "flex-end" }}>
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
        <View key={row[0]!.id} layout={{ flexDirection: "row", gap: 10 }}>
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
              <View
                key={card.id}
                layout={{ flex: 1, gap: 6, padding: 10 }}
                style={{ background: theme.screen, cornerRadius: 12 }}
              >
                <View layout={{ flexDirection: "row", alignItems: "center" }}>
                  <View layout={{ flex: 1 }}>
                    <Text fontWeight="medium" fontSize={14} color={theme.foreground}>
                      {card.title}
                    </Text>
                  </View>
                  {allowed ? actions() : null}
                </View>
                {body.kind == "stat" ? (
                  <View layout={{ gap: 2 }}>
                    <Text fontSize={23} fontWeight="semibold" color={theme.foreground}>
                      {body.value}
                    </Text>
                    {body.caption ? (
                      <Text fontSize={13} color={theme.secondary}>
                        {body.caption}
                      </Text>
                    ) : null}
                  </View>
                ) : body.kind == "numbers" ? (
                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 10 }}>
                    {body.items.map((item) => (
                      <View key={`${item.label}:${item.value}`} layout={{ gap: 2 }}>
                        <Text fontSize={20} fontWeight="semibold" color={theme.foreground}>
                          {item.value}
                        </Text>
                        <Text fontSize={12} color={theme.secondary}>
                          {item.label}
                        </Text>
                      </View>
                    ))}
                  </View>
                ) : body.kind == "text" ? (
                  <Text fontSize={15} color={theme.foreground}>
                    {body.text}
                  </Text>
                ) : (
                  <WebView
                    source={{
                      html: dashboardChart(
                        body.source,
                        card.title,
                        height,
                        locale,
                        theme.appearance == "dark",
                      ),
                    }}
                    layout={{ height }}
                    ephemeral
                    nested
                    scrollEnabled={false}
                  />
                )}
                <Text fontSize={12} color={card.refresh?.failure ? theme.danger : theme.secondary}>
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
  const m = useMessages();
  const theme = useTheme();
  const snapshot = useAtomValue(
    serverEnvironment.openbotDashboardPages({ environmentId, input: {} }),
  );
  const canEdit = useAtomValue(
    serverEnvironment.openbotDashboardPagesAction.permissionAtom(environmentId),
  );

  const [creating, setCreating] = useState(false);
  const [formKey, setFormKey] = useState(0);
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
      <Text color={theme.danger} fontSize={13}>
        {m(msg("Could not load dashboard pages."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshot)) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Loading pages…"))}
      </Text>
    );
  }

  const list = snapshot.value;
  const codeLabel = m(msg("Code"));
  const ownerOptions: ReadonlyArray<{ readonly id: string; readonly name: string }> = [
    ...(bots.some((bot) => bot.id === "code") ? [] : [{ id: "code", name: codeLabel }]),
    ...bots.map((bot) => ({ id: bot.id, name: bot.name })),
  ];
  const effectiveAgentId = ownerOptions.some((owner) => owner.id === selectedAgentId)
    ? selectedAgentId
    : (ownerOptions[0]?.id ?? "code");

  const dispatch = async (key: string, input: OpenBotDashboardPageAction) => {
    setBusyKey(key);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotDashboardPagesAction,
      { environmentId, input },
    );
    setBusyKey(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Dashboard pages")), result, m);
    }
    return result;
  };

  const readPage = async (pageId: string) => {
    setSelectedPageId(pageId);
    setReadingPageId(pageId);
    const seq = ++readSeq.current;
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotDashboardPagesAction,
      { environmentId, input: { _tag: "read", pageId } },
    );
    if (readSeq.current !== seq) return;
    setReadingPageId(null);
    if (result._tag === "Success" && result.value._tag === "page") {
      setLoadedPage(result.value.page);
    } else if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Dashboard pages")), result, m);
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
      setFormKey((k) => k + 1);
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

  const handleDelete = async (page: OpenBotDashboardPageSummary) => {
    const confirmed = await confirmAlert({
      title: m(msg("Delete page?")),
      message: page.title,
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    const result = await dispatch(`delete:${page.id}`, { _tag: "delete", pageId: page.id });
    if (result._tag === "Success" && selectedPageId === page.id) {
      setSelectedPageId(null);
      setLoadedPage(null);
    }
  };

  return (
    <View layout={{ gap: 10 }}>
      <Button
        compact
        tone="secondary"
        disabled={!canEdit}
        label={creating ? m(msg("Cancel")) : m(msg("New page"))}
        onPress={() => {
          setCreating((prev) => !prev);
          setFormKey((k) => k + 1);
        }}
      />

      {creating ? (
        <View
          key={`page-form-${formKey}`}
          layout={{ gap: 8, padding: 12 }}
          style={{ background: theme.subtle, cornerRadius: 10 }}
        >
          <Text color={theme.secondary} fontSize={12} fontWeight="medium">
            {m(msg("Owner"))}
          </Text>
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
            {ownerOptions.map((owner) => (
              <Button
                key={owner.id}
                compact
                tone={effectiveAgentId === owner.id ? "primary" : "secondary"}
                label={owner.name}
                onPress={() => setSelectedAgentId(owner.id)}
              />
            ))}
          </View>
          <TextInput
            defaultValue={newTitle}
            onTextChanged={(event) => setNewTitle(event.text)}
            placeholder={m(msg("Page title"))}
            layout={{ minHeight: 34 }}
          />
          <TextInput
            defaultValue={newBody}
            onTextChanged={(event) => setNewBody(event.text)}
            placeholder={m(msg("Markdown content"))}
            multiline
            layout={{ minHeight: 88 }}
          />
          <Button
            compact
            tone="primary"
            disabled={busyKey !== null || !canEdit || !newTitle.trim()}
            label={m(msg("Create page"))}
            onPress={() => void handleCreate()}
          />
        </View>
      ) : null}

      {list.pages.length === 0 ? (
        <Text color={theme.secondary} fontSize={13}>
          {m(msg("No dashboard pages saved yet."))}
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
            <View
              key={page.id}
              layout={{ gap: 8, padding: 12 }}
              style={{ background: theme.screen, cornerRadius: 12 }}
            >
              <Pressable onPress={() => handleTogglePage(page.id)} layout={{ gap: 6 }}>
                <View
                  layout={{
                    flexDirection: "row",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                  }}
                >
                  <View layout={{ flex: 1 }}>
                    <Text fontWeight="medium" fontSize={14} color={theme.foreground}>
                      {page.title}
                    </Text>
                  </View>
                  <Text fontSize={12} color={theme.primaryText}>
                    {isSelected ? m(msg("Hide")) : m(msg("Read"))}
                  </Text>
                </View>
                <View
                  layout={{ flexDirection: "row", flexWrap: "wrap", alignItems: "center", gap: 6 }}
                >
                  <Text fontSize={12} color={theme.secondary}>
                    {ownerName}
                  </Text>
                  {isMain ? (
                    <View
                      layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
                      style={{ background: theme.primary, cornerRadius: 10 }}
                    >
                      <Text fontSize={11} fontWeight="medium" color={theme.primaryForeground}>
                        {m(msg("Main"))}
                      </Text>
                    </View>
                  ) : null}
                  {isPublished ? (
                    <View
                      layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
                      style={{ background: theme.subtle, cornerRadius: 10 }}
                    >
                      <Text fontSize={11} fontWeight="medium" color={theme.foreground}>
                        {m(msg("Published"))}
                      </Text>
                    </View>
                  ) : null}
                  {page.protected ? (
                    <View
                      layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
                      style={{ background: theme.subtle, cornerRadius: 10 }}
                    >
                      <Text fontSize={11} fontWeight="medium" color={theme.secondary}>
                        {m(msg("Protected"))}
                      </Text>
                    </View>
                  ) : null}
                </View>
              </Pressable>

              {isSelected ? (
                <View layout={{ gap: 8 }}>
                  {readingPageId === page.id ? (
                    <Text fontSize={12} color={theme.secondary}>
                      {m(msg("Loading page…"))}
                    </Text>
                  ) : activePage ? (
                    <View
                      layout={{ padding: 10 }}
                      style={{ background: theme.subtle, cornerRadius: 8 }}
                    >
                      {activePage.markdown && activePage.markdown.trim().length > 0 ? (
                        <Text fontSize={13} color={theme.foreground}>
                          {activePage.markdown}
                        </Text>
                      ) : activePage.html ? (
                        <Text fontSize={12} color={theme.secondary}>
                          {m(msg("Custom HTML page (view on web or open published link)."))}
                        </Text>
                      ) : (
                        <Text fontSize={12} color={theme.secondary}>
                          {m(msg("This page has no content yet."))}
                        </Text>
                      )}
                    </View>
                  ) : (
                    <Text fontSize={12} color={theme.secondary}>
                      {m(msg("Could not read page content."))}
                    </Text>
                  )}

                  {publicUrl ? (
                    <View
                      layout={{
                        flexDirection: "row",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                      }}
                    >
                      <View layout={{ flex: 1 }}>
                        <Text fontSize={12} color={theme.primaryText} numberOfLines={1}>
                          {publicUrl}
                        </Text>
                      </View>
                      <Button
                        compact
                        tone="secondary"
                        label={m(msg("Open link"))}
                        onPress={() => openUrl(publicUrl)}
                      />
                    </View>
                  ) : null}

                  <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
                    <Button
                      compact
                      tone="secondary"
                      disabled={busyKey !== null || !canEdit || isMain}
                      label={m(msg("Set as main"))}
                      onPress={() =>
                        void dispatch(`setMain:${page.id}`, { _tag: "setMain", pageId: page.id })
                      }
                    />
                    <Button
                      compact
                      tone="secondary"
                      disabled={busyKey !== null || !canEdit || (!isPublished && !list.canPublish)}
                      label={isPublished ? m(msg("Unpublish")) : m(msg("Publish"))}
                      onPress={() => void handlePublishToggle(page, isPublished)}
                    />
                    <Button
                      compact
                      tone="danger"
                      disabled={busyKey !== null || !canEdit}
                      label={m(msg("Delete"))}
                      onPress={() => void handleDelete(page)}
                    />
                  </View>

                  {canEdit ? (
                    <View layout={{ gap: 8, paddingTop: 4 }}>
                      <View layout={{ gap: 4 }}>
                        <Text color={theme.secondary} fontSize={12}>
                          {m(msg("Page icon"))}
                        </Text>
                        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                          <Button
                            compact
                            tone={!page.icon ? "primary" : "secondary"}
                            disabled={busyKey !== null}
                            label={m(msg("None"))}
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
                              compact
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
                      <View layout={{ gap: 6 }}>
                        <Text color={theme.secondary} fontSize={12}>
                          {page.protected
                            ? m(msg("Password protection (enabled)"))
                            : m(msg("Password protection"))}
                        </Text>
                        <View layout={{ flexDirection: "row", alignItems: "center", gap: 6 }}>
                          <TextInput
                            defaultValue={pagePasswords[page.id] ?? ""}
                            placeholder={m(msg("Set page password"))}
                            onTextChanged={(event) =>
                              setPagePasswords((prev) => ({ ...prev, [page.id]: event.text }))
                            }
                            layout={{ flex: 1, minHeight: 34 }}
                          />
                          <Button
                            compact
                            tone="secondary"
                            disabled={busyKey !== null || !(pagePasswords[page.id] ?? "").trim()}
                            label={m(msg("Set"))}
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
                              compact
                              tone="danger"
                              disabled={busyKey !== null}
                              label={m(msg("Remove"))}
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
  design,
}: {
  readonly environmentId: EnvironmentId;
  readonly widgetId: string;
  readonly design: Extract<OpenBotCustomWidgetBody, { readonly layout: "design" }>["design"];
}) {
  const m = useMessages();
  const theme = useTheme();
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

  useEffect(() => {
    if (!pictureKey || !cacheKey) return;
    let cancelled = false;
    void runAtomCommand(appAtomRegistry, serverEnvironment.openbotWidgetsAction, {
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
  }, [cacheKey, environmentId, pictureKey, widgetId]);

  const pictureSwitcher =
    pictures.length > 1 ? (
      <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {pictures.map((entry) => (
          <Button
            key={entry.key}
            compact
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
      <View layout={{ gap: 6 }}>
        {pictureSwitcher}
        <Image
          image={imageLoaderFor(src)}
          resizeMode="contain"
          layout={{ width: "100%", height: 176 }}
          style={{ cornerRadius: 8 }}
        />
      </View>
    );
  }

  if (cacheKey && failedKey !== cacheKey) {
    return (
      <View layout={{ gap: 6 }}>
        {pictureSwitcher}
        <Text fontSize={12} color={theme.secondary}>
          {m(msg("Loading widget preview…"))}
        </Text>
      </View>
    );
  }

  const valueEntries = design.values ? Object.entries(design.values).slice(0, 4) : [];
  if (valueEntries.length > 0) {
    return (
      <View layout={{ gap: 4, padding: 8 }} style={{ background: theme.subtle, cornerRadius: 8 }}>
        {valueEntries.map(([key, val]) => (
          <View
            key={key}
            layout={{
              flexDirection: "row",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 8,
            }}
          >
            <Text fontSize={12} color={theme.secondary} numberOfLines={1} layout={{ flex: 1 }}>
              {key}
            </Text>
            <Text fontSize={12} fontWeight="medium" color={theme.foreground}>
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
    <Text fontSize={12} color={theme.secondary}>
      {m(msg("Custom design widget"))}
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
  const m = useMessages();
  const theme = useTheme();
  const snapshot = useAtomValue(serverEnvironment.openbotWidgets({ environmentId, input: {} }));
  const canEdit = useAtomValue(
    serverEnvironment.openbotWidgetsAction.permissionAtom(environmentId),
  );
  const [busyId, setBusyId] = useState<string | null>(null);

  if (AsyncResult.isFailure(snapshot)) {
    return (
      <Text color={theme.danger} fontSize={13}>
        {m(msg("Could not load widgets."))}
      </Text>
    );
  }
  if (!AsyncResult.isSuccess(snapshot)) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("Loading widgets…"))}
      </Text>
    );
  }

  const widgets = snapshot.value.widgets;
  const codeLabel = m(msg("Code"));

  const dispatch = async (widgetId: string, input: OpenBotCustomWidgetAction) => {
    setBusyId(widgetId);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.openbotWidgetsAction, {
      environmentId,
      input,
    });
    setBusyId(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Widgets")), result, m);
    }
    return result;
  };

  const handleRefresh = async (widget: OpenBotCustomWidget) => {
    const result = await dispatch(widget.id, { _tag: "refresh", widgetId: widget.id });
    if (result._tag === "Success" && result.value._tag === "refreshed") {
      const outcome = result.value.result;
      if (outcome._tag === "failed") {
        alert(m(msg("Widget refresh failed")), outcome.detail);
      }
    }
  };

  const handleDelete = async (widget: OpenBotCustomWidget) => {
    const confirmed = await confirmAlert({
      title: m(msg("Delete widget?")),
      message: widget.name,
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    await dispatch(widget.id, { _tag: "remove", widgetId: widget.id });
  };

  if (widgets.length === 0) {
    return (
      <Text color={theme.secondary} fontSize={13}>
        {m(msg("No Home Screen widgets created yet."))}
      </Text>
    );
  }

  return (
    <View layout={{ gap: 10 }}>
      {widgets.map((widget) => {
        const ownerName = resolveOwnerLabel(widget.agentId, bots, codeLabel);
        const isPaused = widget.refresh !== undefined && !widget.refresh.on;
        const refreshStatusText =
          widget.refresh === undefined
            ? m(msg("Manual refresh"))
            : widget.refresh.source === "command"
              ? formatRefreshCadence(widget.refresh.everyMinutes, m)
              : m(msg`Health · ${{ type: widget.refresh.health.type }}`);
        const refreshFailure =
          widget.refresh?.source === "command" ? widget.refresh.failure : undefined;
        const isBusy = busyId !== null;

        return (
          <View
            key={widget.id}
            layout={{ gap: 8, padding: 12 }}
            style={{ background: theme.screen, cornerRadius: 12 }}
          >
            <View
              layout={{
                flexDirection: "row",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
              }}
            >
              <View layout={{ flex: 1 }}>
                <Text fontWeight="medium" fontSize={14} color={theme.foreground}>
                  {widget.name}
                </Text>
              </View>
              {isPaused ? (
                <View
                  layout={{ paddingLeft: 8, paddingRight: 8, paddingTop: 2, paddingBottom: 2 }}
                  style={{ background: theme.subtle, cornerRadius: 10 }}
                >
                  <Text fontSize={11} fontWeight="medium" color={theme.secondary}>
                    {m(msg("Paused"))}
                  </Text>
                </View>
              ) : null}
            </View>

            <Text fontSize={12} color={refreshFailure ? theme.danger : theme.secondary}>
              {refreshFailure
                ? m(
                    msg`${{ ownerName }} · ${{ refreshStatusText }} · Refresh failed (${{ refreshFailure }})`,
                  )
                : `${ownerName} · ${refreshStatusText}`}
            </Text>

            {widget.body.layout === "number" ? (
              <View layout={{ gap: 2 }}>
                <Text fontSize={20} fontWeight="semibold" color={theme.foreground}>
                  {widget.body.value}
                </Text>
                {widget.body.caption ? (
                  <Text fontSize={12} color={theme.secondary}>
                    {widget.body.caption}
                  </Text>
                ) : null}
              </View>
            ) : widget.body.layout === "progress" ? (
              <Text fontSize={14} color={theme.foreground}>
                {`${widget.body.value} / ${widget.body.max}${widget.body.caption ? ` · ${widget.body.caption}` : ""}`}
              </Text>
            ) : widget.body.layout === "text" ? (
              <Text fontSize={14} color={theme.foreground} numberOfLines={3}>
                {widget.body.text}
              </Text>
            ) : widget.body.layout === "list" ? (
              <View layout={{ gap: 4 }}>
                {widget.body.items.slice(0, 3).map((item) => (
                  <Text key={`${item.label}:${item.value}`} fontSize={12} color={theme.foreground}>
                    {`${item.label}: ${item.value}`}
                  </Text>
                ))}
              </View>
            ) : (
              <DesignWidgetPreview
                environmentId={environmentId}
                widgetId={widget.id}
                design={widget.body.design}
              />
            )}

            <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
              <Button
                compact
                tone="secondary"
                disabled={isBusy || !canEdit}
                label={m(msg("Refresh"))}
                onPress={() => void handleRefresh(widget)}
              />
              {widget.refresh ? (
                <Button
                  compact
                  tone="secondary"
                  disabled={isBusy || !canEdit}
                  label={widget.refresh.on ? m(msg("Pause")) : m(msg("Resume"))}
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
                compact
                tone="danger"
                disabled={isBusy || !canEdit}
                label={m(msg("Delete"))}
                onPress={() => void handleDelete(widget)}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

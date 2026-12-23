import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { LIVE_VOICE_DOCUMENT, LIVE_VOICE_ORIGIN } from "@t3tools/client-runtime/voice-input";
import type { OpenBotBot, OpenBotChannel } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Haptics from "expo-haptics";
import { msg, useMessages } from "gt-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppState, Platform, Pressable, StyleSheet, useWindowDimensions, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";
import { WebView } from "react-native-webview";
import { scheduleOnRN } from "react-native-worklets";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { GlassSurface } from "../../components/ui/GlassSurface";
import { cn } from "../../lib/cn";
import { appAtomRegistry } from "../../state/atom-registry";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { environmentThreadShells } from "../../state/threads";
import { ChannelAvatar, MemberAvatar } from "../openbot/OpenBotAvatars";
import {
  activeVoiceCallAtom,
  loadVoiceCallTabPlace,
  openVoiceCallTarget,
  saveVoiceCallTabPlace,
  shownVoiceCallScopesAtom,
  voiceCallTabPlaceAtom,
  voiceCallWebViewHostedAtom,
  type ActiveVoiceCallSnapshot,
  type VoiceCallPhase,
} from "./voiceCallStore";

const TAB_WIDTH = 52;
const TAB_HEIGHT = 96;
const TAB_TUCK = 10;
const PANEL_MAX_WIDTH = 312;
const PANEL_MARGIN = 12;
const PANEL_GUESS_HEIGHT = 132;
const EDGE_TOP = 64;
const EDGE_BOTTOM = 120;
const OPEN_THRESHOLD = 0.35;
const FLING = 500;
const LONG_PRESS_MS = 350;
const LIFT_SCALE = 0.08;
const DROP_GLIDE = 0.1;
const SPRING = { damping: 28, stiffness: 340, mass: 0.9 } as const;
const FADE = { duration: 160, easing: Easing.out(Easing.quad) } as const;

const EMPTY_BOTS: ReadonlyArray<OpenBotBot> = [];
const NULL_THREAD_ATOM = Atom.make<EnvironmentThreadShell | null>(null).pipe(Atom.keepAlive);

function clamp(value: number, min: number, max: number): number {
  "worklet";
  return Math.min(max, Math.max(min, value));
}

function buildEdgeTabGestures(params: {
  readonly width: number;
  readonly minY: number;
  readonly maxY: number;
  readonly travel: number;
  readonly sideValue: SharedValue<number>;
  readonly tabX: SharedValue<number>;
  readonly tabY: SharedValue<number>;
  readonly reveal: SharedValue<number>;
  readonly lift: SharedValue<number>;
  readonly dragStartX: SharedValue<number>;
  readonly dragStartY: SharedValue<number>;
  readonly onLifted: () => void;
  readonly onDropped: (edge: number, fraction: number) => void;
  readonly onSettled: (open: boolean) => void;
}) {
  const {
    width,
    minY,
    maxY,
    travel,
    sideValue,
    tabX,
    tabY,
    reveal,
    lift,
    dragStartX,
    dragStartY,
    onLifted,
    onDropped,
    onSettled,
  } = params;

  const restX = (edge: number) => {
    "worklet";
    return edge === 1 ? width - TAB_WIDTH + TAB_TUCK : -TAB_TUCK;
  };
  const settle = (open: boolean, velocity: number) => {
    "worklet";
    reveal.set(withSpring(open ? 1 : 0, { ...SPRING, velocity }));
    scheduleOnRN(onSettled, open);
  };
  const glide = (target: number, velocity: number) => {
    "worklet";
    return withSpring(target, { ...SPRING, velocity });
  };

  const pan = () => Gesture.Pan();
  const tap = () => Gesture.Tap();

  const tabGesture = Gesture.Race(
    pan()
      .activateAfterLongPress(LONG_PRESS_MS)
      .onStart(() => {
        cancelAnimation(tabX);
        cancelAnimation(tabY);
        dragStartX.set(tabX.get());
        dragStartY.set(tabY.get());
        lift.set(withTiming(1, FADE));
        scheduleOnRN(onLifted);
      })
      .onUpdate((event) => {
        tabX.set(
          clamp(dragStartX.get() + event.translationX, -TAB_TUCK, width - TAB_WIDTH + TAB_TUCK),
        );
        tabY.set(clamp(dragStartY.get() + event.translationY, minY, maxY));
      })
      .onEnd((event) => {
        const center = tabX.get() + TAB_WIDTH / 2 + event.velocityX * DROP_GLIDE;
        const edge = center < width / 2 ? -1 : 1;
        const y = clamp(tabY.get() + event.velocityY * DROP_GLIDE, minY, maxY);
        sideValue.set(edge);
        tabX.set(glide(restX(edge), event.velocityX));
        tabY.set(glide(y, event.velocityY));
        scheduleOnRN(onDropped, edge, maxY > minY ? (y - minY) / (maxY - minY) : 0.5);
      })
      .onFinalize(() => {
        lift.set(withTiming(0, FADE));
      }),
    pan()
      .activeOffsetX([-10, 10])
      .failOffsetY([-12, 12])
      .onStart(() => {
        cancelAnimation(reveal);
      })
      .onUpdate((event) => {
        reveal.set(clamp((-event.translationX * sideValue.get()) / travel, 0, 1));
      })
      .onEnd((event) => {
        const speed = -event.velocityX * sideValue.get();
        settle(speed > FLING || (speed > -FLING && reveal.get() > OPEN_THRESHOLD), speed / travel);
      }),
    tap()
      .maxDuration(LONG_PRESS_MS)
      .maxDistance(8)
      .onEnd((_event, success) => {
        if (success) settle(true, 0);
      }),
  );

  const panelGesture = pan()
    .activeOffsetX([-12, 12])
    .failOffsetY([-14, 14])
    .onStart(() => {
      cancelAnimation(reveal);
    })
    .onUpdate((event) => {
      reveal.set(clamp(1 - (event.translationX * sideValue.get()) / travel, 0, 1));
    })
    .onEnd((event) => {
      const speed = event.velocityX * sideValue.get();
      settle(
        !(speed > FLING || (speed > -FLING && reveal.get() < 1 - OPEN_THRESHOLD)),
        -speed / travel,
      );
    });

  return { tabGesture, panelGesture };
}

function phaseLabel(
  phase: VoiceCallPhase,
  muted: boolean,
  m: ReturnType<typeof useMessages>,
): string {
  switch (phase) {
    case "starting":
      return m(msg("Connecting…"));
    case "failed":
      return m(msg("Call ended"));
    case "offline":
      return m(msg("Offline"));
    case "sending":
      return m(msg("Transcribing"));
    case "thinking":
      return m(msg("Thinking"));
    case "speaking":
      return m(msg("Speaking"));
    case "listening":
    case "choosing":
      return muted ? m(msg("Muted")) : m(msg("Listening"));
  }
}

function elapsedText(milliseconds: number): string {
  const total = Math.floor(milliseconds / 1_000);
  const hours = Math.floor(total / 3_600);
  const minutes = Math.floor((total % 3_600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, "0")}:${seconds}`
    : `${minutes}:${seconds}`;
}

export function useVoiceCallEdgeTabVisible(): boolean {
  const activeCall = useAtomValue(activeVoiceCallAtom);
  const shownScopes = useAtomValue(shownVoiceCallScopesAtom);
  return Boolean(
    activeCall &&
    activeCall.phase !== "choosing" &&
    activeCall.phase !== "failed" &&
    !shownScopes.includes(activeCall.scope),
  );
}

/**
 * Keeps the active GPT Live WebView alive at the app root while navigating between screens
 * and renders the floating edge tab whenever an active voice call's screen is not focused.
 */
export function VoiceCallEdgeTab() {
  const activeCall = useAtomValue(activeVoiceCallAtom);
  const shownScopes = useAtomValue(shownVoiceCallScopesAtom);
  const web = useRef<WebView<object>>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- register root WebView ownership so VoiceConversationBar does not mount a second live WebView
  useEffect(() => {
    appAtomRegistry.set(voiceCallWebViewHostedAtom, true);
    loadVoiceCallTabPlace();
    return () => {
      appAtomRegistry.set(voiceCallWebViewHostedAtom, false);
    };
  }, []);

  const visible = Boolean(
    activeCall &&
    activeCall.phase !== "choosing" &&
    activeCall.phase !== "failed" &&
    !shownScopes.includes(activeCall.scope),
  );

  const liveWebView =
    activeCall && activeCall.usesLive && activeCall.phase !== "failed" ? (
      <View className="absolute size-px" pointerEvents="none">
        <WebView<object>
          key={activeCall.scope}
          ref={web}
          source={{ html: LIVE_VOICE_DOCUMENT, baseUrl: LIVE_VOICE_ORIGIN }}
          allowsInlineMediaPlayback
          mediaPlaybackRequiresUserAction={false}
          originWhitelist={["*"]}
          onShouldStartLoadWithRequest={({ url }) =>
            url == LIVE_VOICE_ORIGIN || url == "about:blank"
          }
          onError={() => activeCall.live.fail()}
          onContentProcessDidTerminate={() => activeCall.live.fail()}
          onRenderProcessGone={() => activeCall.live.fail()}
          onMessage={({ nativeEvent }) => {
            activeCall.live.attach((message) =>
              web.current?.injectJavaScript(
                `window.postMessage(${JSON.stringify(message)}, "*");true;`,
              ),
            );
            void activeCall.live.receive(nativeEvent.data);
          }}
        />
      </View>
    ) : null;

  const pill = visible && activeCall ? <ActiveVoiceCallEdgeOverlay call={activeCall} /> : null;

  return (
    <>
      {activeCall ? <ActiveVoiceCallGuard call={activeCall} /> : null}
      {liveWebView}
      {pill && Platform.OS === "ios" ? <FullWindowOverlay>{pill}</FullWindowOverlay> : pill}
    </>
  );
}

function ActiveVoiceCallGuard({ call }: { readonly call: ActiveVoiceCallSnapshot }) {
  const online = useAtomValue(
    environmentPresentations.presentationAtom(call.environmentId),
    (env) => env?.connection.phase == "connected",
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- end a live voice call if the server drops or the app backgrounds while the originating screen is unmounted
  useEffect(() => {
    if (!online && call.usesLive) {
      call.live.end();
    }
  }, [online, call]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- release microphone when app enters background while call is hosted globally
  useEffect(() => {
    const sub = AppState.addEventListener("change", (next) => {
      if (next === "background" && call.phase !== "choosing") {
        call.end();
      }
    });
    return () => sub.remove();
  }, [call]);

  return null;
}

function useVoiceCallDisplay(call: ActiveVoiceCallSnapshot) {
  const m = useMessages();
  const target = call.target;
  const bots =
    AsyncResult.getOrElse(
      useAtomValue(
        serverEnvironment.openbotBotsLive({ environmentId: call.environmentId, input: {} }),
      ),
      () => null,
    )?.bots ?? EMPTY_BOTS;
  const channels = AsyncResult.getOrElse(
    useAtomValue(
      serverEnvironment.openbotChannelsLive({ environmentId: call.environmentId, input: {} }),
    ),
    () => null,
  )?.channels;
  const threadShell = useAtomValue(
    target?.kind === "thread"
      ? environmentThreadShells.threadShellAtom({
          environmentId: target.environmentId,
          threadId: target.threadId,
        })
      : NULL_THREAD_ATOM,
  );

  if (target?.kind === "channel") {
    const channel: OpenBotChannel | undefined = channels?.find(
      (entry) => entry.id === target.channelId,
    );
    return {
      name: channel ? `#${channel.name}` : m(msg("Channel")),
      channel,
      bot: null as OpenBotBot | null,
      bots,
    };
  }
  if (target?.kind === "bot") {
    const bot = bots.find((entry) => entry.id === target.botId) ?? null;
    return {
      name: bot?.name ?? m(msg("Bot")),
      channel: undefined as OpenBotChannel | undefined,
      bot,
      bots,
    };
  }
  return {
    name: threadShell?.title || m(msg("Voice call")),
    channel: undefined as OpenBotChannel | undefined,
    bot: null as OpenBotBot | null,
    bots,
  };
}

function ActiveVoiceCallEdgeOverlay({ call }: { readonly call: ActiveVoiceCallSnapshot }) {
  const m = useMessages();
  const display = useVoiceCallDisplay(call);
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const place = useAtomValue(voiceCallTabPlaceAtom);
  const side = place.side === "right" ? 1 : -1;
  const minY = insets.top + EDGE_TOP;
  const maxY = Math.max(minY, height - insets.bottom - EDGE_BOTTOM - TAB_HEIGHT);
  const panelWidth = Math.min(PANEL_MAX_WIDTH, width - PANEL_MARGIN * 2 - 16);
  const travel = panelWidth + PANEL_MARGIN;
  const panelTop = insets.top + 8;
  const panelBottom = height - insets.bottom - 16;

  const restX = (edge: number) => {
    "worklet";
    return edge === 1 ? width - TAB_WIDTH + TAB_TUCK : -TAB_TUCK;
  };
  const placeY = (fraction: number) => minY + fraction * (maxY - minY);

  const reveal = useSharedValue(0);
  const panelHeight = useSharedValue(PANEL_GUESS_HEIGHT);
  const sideValue = useSharedValue(side);
  const tabX = useSharedValue(restX(side));
  const tabY = useSharedValue(placeY(place.y));
  const lift = useSharedValue(0);
  const dragStartX = useSharedValue(0);
  const dragStartY = useSharedValue(0);
  const [expanded, setExpanded] = useState(false);
  const expandedRef = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- re-dock the floating edge tab when screen dimensions or persisted edge placement change
  useEffect(() => {
    if (!place.ready || lift.get() > 0) return;
    const edge = place.side === "right" ? 1 : -1;
    sideValue.set(edge);
    tabX.set(edge === 1 ? width - TAB_WIDTH + TAB_TUCK : -TAB_TUCK);
    tabY.set(minY + place.y * (maxY - minY));
  }, [place.ready, place.side, place.y, width, minY, maxY, lift, sideValue, tabX, tabY]);

  const lifted = useCallback(() => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
  }, []);

  const dropped = useCallback((edge: number, fraction: number) => {
    saveVoiceCallTabPlace(edge === 1 ? "right" : "left", fraction);
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, []);

  const settled = useCallback((open: boolean) => {
    if (expandedRef.current === open) return;
    expandedRef.current = open;
    setExpanded(open);
    void Haptics.selectionAsync();
  }, []);

  const moveTo = useCallback(
    (open: boolean) => {
      reveal.set(withSpring(open ? 1 : 0, SPRING));
      settled(open);
    },
    [reveal, settled],
  );

  /* oxlint-disable react/refs -- Gesture worklets only read SharedValues and invoke callbacks when native gesture events fire, never during render. */
  const { tabGesture, panelGesture } = useMemo(
    () =>
      buildEdgeTabGestures({
        width,
        minY,
        maxY,
        travel,
        sideValue,
        tabX,
        tabY,
        reveal,
        lift,
        dragStartX,
        dragStartY,
        onLifted: lifted,
        onDropped: dropped,
        onSettled: settled,
      }),
    [
      width,
      minY,
      maxY,
      travel,
      sideValue,
      tabX,
      tabY,
      reveal,
      lift,
      dragStartX,
      dragStartY,
      lifted,
      dropped,
      settled,
    ],
  );
  /* oxlint-enable react/refs */

  const tabContentStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: -sideValue.get() * (TAB_TUCK / 2) * (1 - lift.get()) }],
  }));

  const tabStyle = useAnimatedStyle(() => {
    const raised = lift.get();
    const hidden = reveal.get() * (1 - raised);
    return {
      opacity: 1 - hidden * 0.4,
      transform: [
        { translateX: tabX.get() + hidden * (TAB_WIDTH - TAB_TUCK + 8) * sideValue.get() },
        { translateY: clamp(tabY.get(), minY, maxY) },
        { scale: 1 + LIFT_SCALE * raised },
      ],
    };
  });

  const panelStyle = useAnimatedStyle(() => {
    const open = reveal.get();
    const measuredHeight = panelHeight.get();
    const center = clamp(tabY.get(), minY, maxY) + TAB_HEIGHT / 2;
    const top = clamp(
      center - measuredHeight / 2,
      panelTop,
      Math.max(panelTop, panelBottom - measuredHeight),
    );
    return {
      opacity: Math.min(1, open * 1.6),
      transform: [
        { translateY: top },
        { translateX: (1 - open) * travel * sideValue.get() },
        { scale: 0.94 + 0.06 * open },
      ],
    };
  });

  const phase = phaseLabel(call.phase, call.muted, m);
  const muteDisabled = call.phase === "sending" || call.phase === "starting";
  const close = () => moveTo(false);
  const returnToCall = () => {
    moveTo(false);
    openVoiceCallTarget(call.target);
  };

  const avatar = (size: number) =>
    display.channel ? (
      <ChannelAvatar
        environmentId={call.environmentId}
        channel={display.channel}
        bots={display.bots}
        size={size}
      />
    ) : display.bot ? (
      <MemberAvatar
        environmentId={call.environmentId}
        bots={display.bots}
        id={display.bot.id}
        name={display.bot.name}
        size={size}
      />
    ) : (
      <View
        className="items-center justify-center rounded-full bg-primary/15"
        style={{ width: size, height: size }}
      >
        <SymbolView
          name="waveform"
          size={Math.round(size * 0.5)}
          tintColorClassName="accent-primary"
        />
      </View>
    );

  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {expanded ? (
        <Pressable
          accessible={false}
          importantForAccessibility="no"
          style={StyleSheet.absoluteFill}
          onPress={close}
        />
      ) : null}

      <GestureDetector gesture={tabGesture}>
        <Animated.View
          collapsable={false}
          accessible
          accessibilityRole="button"
          accessibilityLabel={m(msg`${{ name: display.name }} · ${{ phase }}`)}
          accessibilityState={{ expanded }}
          accessibilityElementsHidden={expanded}
          importantForAccessibility={expanded ? "no-hide-descendants" : "auto"}
          style={[
            {
              position: "absolute",
              top: 0,
              left: 0,
              width: TAB_WIDTH,
              height: TAB_HEIGHT,
            },
            tabStyle,
          ]}
        >
          <GlassSurface
            style={{
              flex: 1,
              borderRadius: TAB_WIDTH / 2,
            }}
          >
            <Animated.View
              style={[
                { flex: 1, alignItems: "center", justifyContent: "center", gap: 10 },
                tabContentStyle,
              ]}
            >
              {avatar(30)}
              <View className="items-center gap-1">
                <View
                  className={cn("size-2 rounded-full", call.muted ? "bg-warning" : "bg-success")}
                />
                <SymbolView
                  name={call.muted ? "xmark" : "waveform"}
                  size={14}
                  tintColorClassName={call.muted ? "accent-warning" : "accent-foreground"}
                />
              </View>
            </Animated.View>
          </GlassSurface>
        </Animated.View>
      </GestureDetector>

      <GestureDetector gesture={panelGesture}>
        <Animated.View
          collapsable={false}
          pointerEvents={expanded ? "auto" : "none"}
          accessibilityViewIsModal={expanded}
          accessibilityElementsHidden={!expanded}
          importantForAccessibility={expanded ? "auto" : "no-hide-descendants"}
          onAccessibilityEscape={close}
          onLayout={(event) => panelHeight.set(event.nativeEvent.layout.height)}
          style={[
            {
              position: "absolute",
              top: 0,
              left: side === 1 ? width - PANEL_MARGIN - panelWidth : PANEL_MARGIN,
              width: panelWidth,
            },
            panelStyle,
          ]}
        >
          <GlassSurface style={{ borderRadius: 26 }}>
            <View className="gap-3 p-3.5">
              <View className="flex-row items-center gap-2.5">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={m(msg("Return to voice call"))}
                  onPress={returnToCall}
                  className="min-w-0 flex-1 flex-row items-center gap-3 active:opacity-70"
                >
                  {avatar(42)}
                  <View className="min-w-0 flex-1">
                    <Text className="font-t3-semibold text-sm text-foreground" numberOfLines={1}>
                      {display.name}
                    </Text>
                    <Text
                      numberOfLines={1}
                      accessibilityLiveRegion="polite"
                      className={cn(
                        "text-xs tabular-nums",
                        call.muted ? "text-warning" : "text-foreground-muted",
                      )}
                    >
                      {phase} · <Elapsed startedAt={call.startedAt} running={expanded} />
                    </Text>
                  </View>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={m(msg("Collapse voice call panel"))}
                  hitSlop={6}
                  onPress={close}
                  className="size-9 items-center justify-center rounded-full active:opacity-60"
                >
                  <SymbolView
                    name={side === 1 ? "chevron.right" : "chevron.left"}
                    size={16}
                    tintColorClassName="accent-foreground-muted"
                  />
                </Pressable>
              </View>

              <View className="flex-row gap-2">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={call.muted ? m(msg("Unmute")) : m(msg("Mute"))}
                  accessibilityState={{ selected: call.muted }}
                  disabled={muteDisabled}
                  onPress={call.toggleMute}
                  className={cn(
                    "h-11 flex-1 flex-row items-center justify-center gap-1.5 rounded-full active:opacity-80",
                    call.muted ? "bg-foreground" : "bg-surface-muted",
                    muteDisabled && "opacity-40",
                  )}
                >
                  <SymbolView
                    name="mic"
                    size={16}
                    tintColorClassName={call.muted ? "accent-screen" : "accent-foreground"}
                  />
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={m(msg("Open call"))}
                  onPress={returnToCall}
                  className="h-11 flex-1 flex-row items-center justify-center gap-1.5 rounded-full bg-surface-muted active:opacity-80"
                >
                  <SymbolView name="bubble.left" size={16} tintColorClassName="accent-foreground" />
                  <Text className="font-t3-semibold text-sm text-foreground">{m(msg("Open"))}</Text>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={m(msg("End call"))}
                  onPress={() => {
                    moveTo(false);
                    call.end();
                  }}
                  className="h-11 flex-1 flex-row items-center justify-center rounded-full bg-danger active:opacity-80"
                >
                  <SymbolView
                    name="xmark"
                    size={16}
                    tintColorClassName="accent-danger-foreground"
                  />
                </Pressable>
              </View>
            </View>
          </GlassSurface>
        </Animated.View>
      </GestureDetector>
    </View>
  );
}

function Elapsed({
  startedAt,
  running,
}: {
  readonly startedAt: number;
  readonly running: boolean;
}) {
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates the call duration clock once per second only while the expanded panel is visible
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [running]);
  return elapsedText(Math.max(0, now - startedAt));
}

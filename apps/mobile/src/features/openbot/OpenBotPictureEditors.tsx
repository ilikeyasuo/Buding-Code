import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_AVATAR_HUES,
  type OpenBotAvatarHue,
  type OpenBotAvatarImage,
  type OpenBotBot,
} from "@t3tools/contracts/openbot";
import type { OpenBotChannel, OpenBotChannelIcon } from "@t3tools/contracts/openbotChannels";
import { settlePromise, squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Schema from "effect/Schema";
import { Image } from "expo-image";
import { T, useGT } from "gt-react-native";
import { useState } from "react";
import { Linking, Modal, Pressable, StyleSheet, View } from "react-native";
import { Gesture, GestureDetector, GestureHandlerRootView } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import * as Dialog from "../../components/ui/Dialog";
import { cn } from "../../lib/cn";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsSection } from "../settings/components/SettingsSection";
import {
  CHANNEL_ICON_NAMES,
  ChannelAvatar,
  ChannelIconTile,
  hueBackground,
  MemberAvatar,
} from "./OpenBotAvatars";
import {
  computeOpenBotSquareCrop,
  cropOpenBotPicture,
  OpenBotCameraPermissionDeniedError,
  openBotCropDisplaySize,
  PICTURE_CROP_MAX_SCALE,
  pickOpenBotPictureSource,
  releaseOpenBotPictureSource,
  type OpenBotPictureSource,
  type OpenBotPictureSourceKind,
  type OpenBotSquareCrop,
} from "./openbotPicture";
import { reportOpenBotFailure } from "./openbotHelpers";

/** OpenBot's default channel color: a new icon starts blue. */
const DEFAULT_CHANNEL_ICON_HUE = 215;
const CROP_MARGIN = 20;
const CROP_SETTLE_SPRING = { damping: 34, stiffness: 320, mass: 1 } as const;
const ZOOM_STEP = 0.5;
const isCameraPermissionDeniedError = Schema.is(OpenBotCameraPermissionDeniedError);

async function runCropAttempt(work: () => Promise<void>, onFinally: () => void): Promise<void> {
  try {
    await work();
  } finally {
    onFinally();
  }
}

const createPinchGesture = () => Gesture.Pinch();
const createPanGesture = () => Gesture.Pan();
const combineSimultaneousGestures = (...gestures: Parameters<typeof Gesture.Simultaneous>) =>
  Gesture.Simultaneous(...gestures);

function clampWorklet(value: number, min: number, max: number): number {
  "worklet";
  return Math.min(Math.max(value, min), max);
}

function rubberBandClampWorklet(
  value: number,
  min: number,
  max: number,
  dimension: number,
): number {
  "worklet";
  if (value < min) {
    const overshoot = min - value;
    return min - (overshoot * dimension) / (overshoot + dimension * 2);
  }
  if (value > max) {
    const overshoot = value - max;
    return max + (overshoot * dimension) / (overshoot + dimension * 2);
  }
  return value;
}

function useHueNames(): Record<OpenBotAvatarHue, string> {
  const gt = useGT();
  return {
    0: gt`Red`,
    30: gt`Orange`,
    55: gt`Yellow`,
    100: gt`Lime`,
    150: gt`Green`,
    185: gt`Cyan`,
    215: gt`Blue`,
    245: gt`Indigo`,
    280: gt`Violet`,
    320: gt`Magenta`,
  };
}

function HueRow(props: {
  readonly selected: number | null;
  readonly disabled: boolean;
  readonly onPick: (hue: OpenBotAvatarHue) => void;
}) {
  const names = useHueNames();
  return (
    <View className="flex-row flex-wrap gap-2">
      {OPENBOT_AVATAR_HUES.map((hue) => (
        <Pressable
          key={hue}
          accessibilityRole="button"
          accessibilityLabel={names[hue]}
          accessibilityState={{ selected: props.selected === hue, disabled: props.disabled }}
          disabled={props.disabled}
          onPress={() => props.onPick(hue)}
          className={cn(
            "size-8 rounded-full border-2",
            props.selected === hue ? "border-primary" : "border-transparent",
          )}
          style={{ backgroundColor: hueBackground(hue) }}
        />
      ))}
    </View>
  );
}

function PictureCropStage(props: {
  readonly source: OpenBotPictureSource;
  readonly cornerRatio: number;
  readonly saving: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: (crop: OpenBotSquareCrop) => void;
}) {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const [frame, setFrame] = useState<{ width: number; height: number } | null>(null);
  const [zoomPercent, setZoomPercent] = useState(100);

  const side = frame
    ? Math.max(120, Math.floor(Math.min(frame.width, frame.height) - CROP_MARGIN * 2))
    : 0;
  const centerX = frame ? frame.width / 2 : 0;
  const centerY = frame ? frame.height / 2 : 0;
  const extent = frame ? frame.width + frame.height : 0;
  const cornerRadius = side * props.cornerRatio;
  const borderCurve = props.cornerRatio < 0.5 ? "continuous" : "circular";
  const shown = openBotCropDisplaySize(props.source, Math.max(1, side));

  const scale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const startScale = useSharedValue(1);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const focalOffsetX = useSharedValue(0);
  const focalOffsetY = useSharedValue(0);
  const pinching = useSharedValue(false);

  const bound = (length: number, atScale: number) => {
    "worklet";
    return Math.max(0, (length * atScale - side) / 2);
  };

  const settle = () => {
    "worklet";
    const target = clampWorklet(scale.get(), 1, PICTURE_CROP_MAX_SCALE);
    const boundX = bound(shown.width, target);
    const boundY = bound(shown.height, target);
    scale.set(withSpring(target, CROP_SETTLE_SPRING));
    tx.set(withSpring(clampWorklet(tx.get(), -boundX, boundX), CROP_SETTLE_SPRING));
    ty.set(withSpring(clampWorklet(ty.get(), -boundY, boundY), CROP_SETTLE_SPRING));
  };

  const stop = () => {
    "worklet";
    cancelAnimation(scale);
    cancelAnimation(tx);
    cancelAnimation(ty);
  };

  const pinch = createPinchGesture()
    .onStart((event) => {
      stop();
      pinching.set(true);
      startScale.set(scale.get());
      focalOffsetX.set(event.focalX - centerX - tx.get());
      focalOffsetY.set(event.focalY - centerY - ty.get());
    })
    .onUpdate((event) => {
      const next = rubberBandClampWorklet(
        startScale.get() * event.scale,
        1,
        PICTURE_CROP_MAX_SCALE,
        PICTURE_CROP_MAX_SCALE,
      );
      scale.set(next);
      const ratio = startScale.get() > 0 ? next / startScale.get() : 1;
      tx.set(event.focalX - centerX - focalOffsetX.get() * ratio);
      ty.set(event.focalY - centerY - focalOffsetY.get() * ratio);
    })
    .onEnd(() => {
      pinching.set(false);
      settle();
    });

  const pan = createPanGesture()
    .maxPointers(1)
    .onStart(() => {
      stop();
      startX.set(tx.get());
      startY.set(ty.get());
    })
    .onUpdate((event) => {
      if (pinching.get()) return;
      const boundX = bound(shown.width, scale.get());
      const boundY = bound(shown.height, scale.get());
      tx.set(rubberBandClampWorklet(startX.get() + event.translationX, -boundX, boundX, side));
      ty.set(rubberBandClampWorklet(startY.get() + event.translationY, -boundY, boundY, side));
    })
    .onEnd(() => {
      if (!pinching.get()) settle();
    });

  const pictureStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.get() }, { translateY: ty.get() }, { scale: scale.get() }],
  }));

  const stepZoom = (delta: number) => {
    const nextScale = Math.min(PICTURE_CROP_MAX_SCALE, Math.max(1, scale.get() + delta));
    const boundX = Math.max(0, (shown.width * nextScale - side) / 2);
    const boundY = Math.max(0, (shown.height * nextScale - side) / 2);
    scale.set(withSpring(nextScale, CROP_SETTLE_SPRING));
    tx.set(withSpring(Math.min(boundX, Math.max(-boundX, tx.get())), CROP_SETTLE_SPRING));
    ty.set(withSpring(Math.min(boundY, Math.max(-boundY, ty.get())), CROP_SETTLE_SPRING));
    setZoomPercent(Math.round(nextScale * 100));
  };

  const resetTransform = () => {
    scale.set(withSpring(1, CROP_SETTLE_SPRING));
    tx.set(withSpring(0, CROP_SETTLE_SPRING));
    ty.set(withSpring(0, CROP_SETTLE_SPRING));
    setZoomPercent(100);
  };

  const confirm = () => {
    if (side <= 0 || props.saving) return;
    const crop = computeOpenBotSquareCrop(props.source, side, scale.get(), tx.get(), ty.get());
    props.onConfirm(crop);
  };

  return (
    <GestureHandlerRootView className="flex-1 bg-sheet">
      <View
        className="flex-row items-center justify-between border-b border-border px-4 pb-3"
        style={{ paddingTop: Math.max(insets.top, 14) }}
      >
        <Button
          size="compact"
          tone="text"
          label={gt`Cancel`}
          disabled={props.saving}
          onPress={props.onCancel}
        />
        <Text className="font-t3-semibold text-base text-foreground">
          <T>Move and scale</T>
        </Text>
        <Button
          size="compact"
          tone="primary"
          label={props.saving ? gt`Saving…` : gt`Choose`}
          disabled={props.saving || side <= 0}
          onPress={confirm}
        />
      </View>

      <View
        className="flex-1 overflow-hidden bg-black"
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;
          setFrame({ width, height });
        }}
      >
        {frame && side > 0 ? (
          <GestureDetector gesture={combineSimultaneousGestures(pinch, pan)}>
            <View
              style={StyleSheet.absoluteFill}
              collapsable={false}
              accessible
              accessibilityRole="image"
              accessibilityLabel={gt`Crop photo`}
              accessibilityHint={gt`Drag to move and pinch to zoom.`}
            >
              <Animated.View
                style={[
                  {
                    position: "absolute",
                    left: centerX - shown.width / 2,
                    top: centerY - shown.height / 2,
                    width: shown.width,
                    height: shown.height,
                  },
                  pictureStyle,
                ]}
              >
                <Image
                  source={props.source.uri}
                  contentFit="fill"
                  transition={0}
                  accessible={false}
                  style={StyleSheet.absoluteFill}
                />
              </Animated.View>
              <View
                pointerEvents="none"
                style={{
                  position: "absolute",
                  left: centerX - side / 2 - extent,
                  top: centerY - side / 2 - extent,
                  width: side + extent * 2,
                  height: side + extent * 2,
                  borderCurve,
                  borderRadius: cornerRadius + extent,
                  borderWidth: extent,
                  borderColor: "rgba(0, 0, 0, 0.62)",
                }}
              />
              <View
                pointerEvents="none"
                style={{
                  position: "absolute",
                  left: centerX - side / 2,
                  top: centerY - side / 2,
                  width: side,
                  height: side,
                  borderCurve,
                  borderRadius: cornerRadius,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: "rgba(255, 255, 255, 0.75)",
                }}
              />
            </View>
          </GestureDetector>
        ) : null}
      </View>

      <View
        className="flex-row items-center justify-center gap-3 border-t border-border bg-sheet px-4 pt-3"
        style={{ paddingBottom: Math.max(insets.bottom, 16) }}
      >
        <Button
          size="compact"
          tone="secondary"
          label={gt`Zoom out`}
          disabled={props.saving}
          onPress={() => stepZoom(-ZOOM_STEP)}
        />
        <Button
          size="compact"
          tone="text"
          label={zoomPercent === 100 ? gt`Reset` : `${(zoomPercent / 100).toFixed(1)}×`}
          disabled={props.saving}
          onPress={resetTransform}
        />
        <Button
          size="compact"
          tone="secondary"
          label={gt`Zoom in`}
          disabled={props.saving}
          onPress={() => stepZoom(ZOOM_STEP)}
        />
      </View>
    </GestureHandlerRootView>
  );
}

function usePictureCropFlow(props: {
  readonly failureTitle: string;
  readonly onCropped: (image: OpenBotAvatarImage) => Promise<void>;
}) {
  const gt = useGT();
  const [source, setSource] = useState<OpenBotPictureSource | null>(null);
  const [cropping, setCropping] = useState(false);

  const pickFrom = async (kind: OpenBotPictureSourceKind) => {
    const picked = await settlePromise(() => pickOpenBotPictureSource(kind));
    if (AsyncResult.isSuccess(picked)) {
      if (picked.value) setSource(picked.value);
      return;
    }
    const error = squashAtomCommandFailure(picked);
    if (isCameraPermissionDeniedError(error)) {
      void Dialog.confirm({
        title: gt`Camera access needed`,
        message: gt`Allow camera access in Settings to take a photo.`,
        confirmText: gt`Open Settings`,
        onConfirm: () => void Linking.openSettings(),
      });
      return;
    }
    Dialog.alert(props.failureTitle);
  };

  const openPicker = () => {
    void Dialog.choose(gt`Choose photo`, [
      { text: gt`Take photo`, onPress: () => void pickFrom("camera") },
      { text: gt`Choose from library`, onPress: () => void pickFrom("library") },
    ]);
  };

  const cancelCrop = () => {
    if (cropping) return;
    if (source) void releaseOpenBotPictureSource(source);
    setSource(null);
  };

  const confirmCrop = async (crop: OpenBotSquareCrop) => {
    if (!source || cropping) return;
    const current = source;
    setCropping(true);
    await runCropAttempt(
      async () => {
        const cropped = await settlePromise(() => cropOpenBotPicture(current, crop));
        if (AsyncResult.isFailure(cropped) || !cropped.value) {
          Dialog.alert(props.failureTitle);
          return;
        }
        setSource(null);
        await props.onCropped(cropped.value);
      },
      () => {
        setCropping(false);
        void releaseOpenBotPictureSource(current);
      },
    );
  };

  return { source, cropping, openPicker, cancelCrop, confirmCrop };
}

/** OpenBot's bot picture: an uploaded image, else the initial on a color the person picks. */
export function BotPictureSection(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}) {
  const gt = useGT();
  const { environmentId, bot } = props;
  const update = useAtomCommand(serverEnvironment.updateOpenBotBot, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const failure = gt`Could not change the bot's picture.`;
  const change = async (patch: {
    readonly avatarImage?: OpenBotAvatarImage | null;
    readonly avatarHue?: OpenBotAvatarHue | null;
  }) => {
    setBusy(true);
    const result = await update({ environmentId, input: { botId: bot.id, ...patch } }).finally(() =>
      setBusy(false),
    );
    reportOpenBotFailure(failure, result);
  };
  const flow = usePictureCropFlow({
    failureTitle: failure,
    onCropped: (image) => change({ avatarImage: image }),
  });

  return (
    <SettingsSection title={gt`Bot picture`}>
      <View className="gap-3 px-4 py-3">
        <View className="flex-row items-center gap-3">
          <MemberAvatar
            environmentId={environmentId}
            bots={[bot]}
            id={bot.id}
            name={bot.name}
            size={56}
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="secondary"
              label={bot.avatarUrl ? gt`Change image` : gt`Upload image`}
              disabled={busy || flow.cropping}
              onPress={flow.openPicker}
            />
            {bot.avatarUrl ? (
              <Button
                size="compact"
                tone="text"
                label={gt`Remove`}
                disabled={busy || flow.cropping}
                onPress={() => void change({ avatarImage: null })}
              />
            ) : null}
          </View>
        </View>
        <View className="flex-row items-center justify-between">
          <Text className="text-xs text-foreground-muted">
            <T>Bot color</T>
          </Text>
          {bot.avatarHue !== null ? (
            <Button
              size="compact"
              tone="text"
              label={gt`Pick a color automatically`}
              disabled={busy}
              onPress={() => void change({ avatarHue: null })}
            />
          ) : null}
        </View>
        <HueRow
          selected={bot.avatarHue}
          disabled={busy}
          onPick={(hue) => void change({ avatarHue: hue })}
        />
      </View>
      <Modal
        visible={flow.source !== null}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={flow.cancelCrop}
      >
        {flow.source ? (
          <PictureCropStage
            source={flow.source}
            cornerRatio={0.5}
            saving={flow.cropping}
            onCancel={flow.cancelCrop}
            onConfirm={(crop) => void flow.confirmCrop(crop)}
          />
        ) : null}
      </Modal>
    </SettingsSection>
  );
}

/** The channel's picture: an uploaded image, an icon on a color, or its members' faces. */
export function ChannelPictureSection(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const gt = useGT();
  const { environmentId, channel } = props;
  const setImage = useAtomCommand(serverEnvironment.setOpenBotChannelImage, {
    reportFailure: false,
  });
  const save = useAtomCommand(serverEnvironment.saveOpenBotChannel, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const failure = gt`Could not change the channel picture.`;
  const hasImage = Boolean(channel.imageUrl);
  const icon = channel.icon && CHANNEL_ICON_NAMES.includes(channel.icon.name) ? channel.icon : null;
  const chosen = hasImage ? null : icon;
  const hue = icon?.hue ?? DEFAULT_CHANNEL_ICON_HUE;

  const run = async (action: () => Promise<unknown>) => {
    setBusy(true);
    await action().finally(() => setBusy(false));
  };
  const changeImage = async (image: OpenBotAvatarImage | null) => {
    const result = await setImage({ environmentId, input: { channelId: channel.id, image } });
    return !reportOpenBotFailure(failure, result) && result._tag === "Success";
  };
  const changeIcon = async (next: OpenBotChannelIcon | null) => {
    const result = await save({
      environmentId,
      input: {
        channelId: channel.id,
        draft: {
          name: channel.name,
          title: channel.title,
          instructions: channel.instructions,
          members: channel.members,
          leadAgentId: channel.leadAgentId,
          ...(channel.isolated === undefined ? {} : { isolated: channel.isolated }),
          ...(channel.browser === undefined ? {} : { browser: channel.browser }),
          icon: next,
        },
      },
    });
    if (reportOpenBotFailure(failure, result) || result._tag !== "Success") return;
    if (hasImage) await changeImage(null);
  };
  const flow = usePictureCropFlow({
    failureTitle: failure,
    onCropped: (image) => run(() => changeImage(image)),
  });

  return (
    <SettingsSection title={gt`Channel picture`}>
      <View className="gap-3 px-4 py-3">
        <View className="flex-row items-center gap-3">
          <ChannelAvatar
            environmentId={environmentId}
            channel={channel}
            bots={props.bots}
            size={56}
          />
          <View className="flex-row flex-wrap gap-2">
            <Button
              size="compact"
              tone="secondary"
              label={hasImage ? gt`Change image` : gt`Upload image`}
              disabled={busy || flow.cropping}
              onPress={flow.openPicker}
            />
            {hasImage || icon ? (
              <Button
                size="compact"
                tone="text"
                label={gt`Show member faces`}
                disabled={busy || flow.cropping}
                onPress={() =>
                  void run(async () => {
                    if (icon) await changeIcon(null);
                    else await changeImage(null);
                  })
                }
              />
            ) : null}
          </View>
        </View>
        <Text className="text-xs text-foreground-muted">
          <T>Icon</T>
        </Text>
        <View className="flex-row flex-wrap gap-1.5">
          {CHANNEL_ICON_NAMES.map((name) => (
            <Pressable
              key={name}
              accessibilityRole="button"
              accessibilityState={{ selected: chosen?.name === name, disabled: busy }}
              disabled={busy}
              onPress={() => void run(() => changeIcon({ name, hue }))}
              className={cn(
                "rounded-xl border-2 p-0.5",
                chosen?.name === name ? "border-primary" : "border-transparent",
              )}
            >
              <ChannelIconTile name={name} hue={hue} size={36} />
            </Pressable>
          ))}
        </View>
        <Text className="text-xs text-foreground-muted">
          <T>Color</T>
        </Text>
        <HueRow
          selected={chosen?.hue ?? null}
          disabled={busy}
          onPick={(option) =>
            void run(() => changeIcon({ name: icon?.name ?? "star", hue: option }))
          }
        />
        {busy ? (
          <View className="flex-row items-center gap-1.5">
            <SymbolView name="clock" size={12} tintColorClassName="accent-foreground-muted" />
            <Text className="text-xs text-foreground-muted">
              <T>Saving…</T>
            </Text>
          </View>
        ) : null}
      </View>
      <Modal
        visible={flow.source !== null}
        animationType="slide"
        presentationStyle="fullScreen"
        onRequestClose={flow.cancelCrop}
      >
        {flow.source ? (
          <PictureCropStage
            source={flow.source}
            cornerRatio={0.28}
            saving={flow.cropping}
            onCancel={flow.cancelCrop}
            onConfirm={(crop) => void flow.confirmCrop(crop)}
          />
        ) : null}
      </Modal>
    </SettingsSection>
  );
}

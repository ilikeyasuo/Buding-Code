import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  runAtomCommand,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  OPENBOT_AVATAR_HUES,
  type OpenBotAvatarHue,
  type OpenBotAvatarImage,
  type OpenBotBot,
} from "@t3tools/contracts/openbot";
import type { OpenBotChannel, OpenBotChannelIcon } from "@t3tools/contracts/openbotChannels";
import { T3UIKit } from "app-t3uikit";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { useMemo, useRef, useState } from "react";
import {
  GestureRecognizerState,
  Image,
  PanGestureRecognizer,
  renderRoot,
  Text,
  View,
  ViewController,
} from "nitro-ui-renderer";
import { ImageLoader } from "nitro-ui-renderer/hybrids";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { t3Platform } from "../../platform/native.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { alert, chooseOption, showCameraError } from "../../ui/uikit.ts";
import {
  CHANNEL_ICON_NAMES,
  ChannelAvatar,
  ChannelIconTile,
  hueBackground,
  MemberAvatar,
} from "./OpenBotAvatars.tsx";
import {
  clampOpenBotCropOffset,
  computeOpenBotSquareCrop,
  cropOpenBotPicture,
  openBotCropDisplaySize,
  PICTURE_CROP_MAX_SCALE,
  pickOpenBotPictureSource,
  releaseOpenBotPictureSource,
  type OpenBotPictureSource,
  type OpenBotPictureSourceKind,
  type OpenBotSquareCrop,
} from "./openbotPicture.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

/** OpenBot's default channel color: a new icon starts blue. */
const DEFAULT_CHANNEL_ICON_HUE = 215;
const SECTION = { gap: 12, paddingLeft: 18, paddingRight: 18, paddingTop: 12, paddingBottom: 12 };
const CROP_VIEWPORT_SIDE = 280;
const CROP_MASK_EXTENT = 160;
const ZOOM_STEP = 0.5;

interface PictureCropSheetState {
  readonly session: number;
  readonly source: OpenBotPictureSource;
  readonly cornerRatio: number;
  readonly resolve: (crop: OpenBotSquareCrop | null) => void;
}

const cropSheetAtom = Atom.make<PictureCropSheetState | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:openbot:picture-crop-sheet"),
);
const cropTransformAtom = Atom.make<{
  readonly scale: number;
  readonly tx: number;
  readonly ty: number;
}>({ scale: 1, tx: 0, ty: 0 }).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:openbot:picture-crop-transform"),
);

let cropController: ViewController | undefined;
let cropUIKit: T3UIKit | undefined;
let cropSession = 0;

function uikit(): T3UIKit {
  return (cropUIKit ??= new T3UIKit());
}

function currentCropFor(source: OpenBotPictureSource): OpenBotSquareCrop {
  const { scale, tx, ty } = appAtomRegistry.get(cropTransformAtom);
  return computeOpenBotSquareCrop(source, CROP_VIEWPORT_SIDE, scale, tx, ty);
}

function finishCropSheet(session: number, crop: OpenBotSquareCrop | null, dismissNative: boolean) {
  const active = appAtomRegistry.get(cropSheetAtom);
  if (!active || active.session !== session) return;
  appAtomRegistry.set(cropSheetAtom, null);
  if (dismissNative) uikit().dismissSheet();
  active.resolve(crop);
}

function PictureCropSheetContent(props: { readonly state: PictureCropSheetState }) {
  const m = useMessages();
  const theme = useTheme();
  const { state } = props;
  const side = CROP_VIEWPORT_SIDE;
  const cornerRadius = side * state.cornerRatio;
  const shown = openBotCropDisplaySize(state.source, side);
  const transform = useAtomValue(cropTransformAtom);
  const panStartRef = useRef({ tx: 0, ty: 0 });

  const imageLoader = useMemo(
    () =>
      new ImageLoader(() => t3Platform().readCacheFileBytes(state.source.path), {
        allowCaching: true,
      }),
    [state.source.path],
  );

  const gestureRecognizers = useMemo(() => {
    const pan = new PanGestureRecognizer();
    pan.minimumNumberOfTouches = 1;
    pan.maximumNumberOfTouches = 1;
    pan.onPan = (recognizer, view) => {
      switch (recognizer.state) {
        case GestureRecognizerState.Began: {
          const current = appAtomRegistry.get(cropTransformAtom);
          panStartRef.current = { tx: current.tx, ty: current.ty };
          break;
        }
        case GestureRecognizerState.Changed:
        case GestureRecognizerState.Ended: {
          const delta = recognizer.translation(view);
          const current = appAtomRegistry.get(cropTransformAtom);
          const next = clampOpenBotCropOffset(
            state.source,
            CROP_VIEWPORT_SIDE,
            current.scale,
            panStartRef.current.tx + delta.x,
            panStartRef.current.ty + delta.y,
          );
          appAtomRegistry.set(cropTransformAtom, next);
          break;
        }
        default:
          break;
      }
    };
    return [pan];
  }, [state.source]);

  const stepZoom = (delta: number) => {
    const current = appAtomRegistry.get(cropTransformAtom);
    const next = clampOpenBotCropOffset(
      state.source,
      CROP_VIEWPORT_SIDE,
      current.scale + delta,
      current.tx,
      current.ty,
    );
    appAtomRegistry.set(cropTransformAtom, next);
  };

  const resetTransform = () => {
    appAtomRegistry.set(cropTransformAtom, { scale: 1, tx: 0, ty: 0 });
  };

  return (
    <View
      layout={{
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        gap: 20,
        paddingLeft: 20,
        paddingRight: 20,
        paddingTop: 20,
        paddingBottom: 24,
      }}
      style={{ background: theme.sheet }}
    >
      <Text fontSize={13} color={theme.secondary}>
        {m(msg("Drag to move and use zoom controls to frame."))}
      </Text>

      <View
        gestureRecognizers={gestureRecognizers}
        layout={{ width: side, height: side, overflow: "hidden" }}
        style={{ background: "#000000", cornerRadius: 16 }}
      >
        <View
          isUserInteractionEnabled={false}
          layout={{
            position: "absolute",
            left: (side - shown.width) / 2,
            top: (side - shown.height) / 2,
            width: shown.width,
            height: shown.height,
          }}
          style={{
            translateX: transform.tx,
            translateY: transform.ty,
            scale: transform.scale,
          }}
        >
          <Image
            image={imageLoader}
            resizeMode="cover"
            layout={{ width: shown.width, height: shown.height }}
          />
        </View>

        <View
          isUserInteractionEnabled={false}
          layout={{
            position: "absolute",
            left: -CROP_MASK_EXTENT,
            top: -CROP_MASK_EXTENT,
            width: side + CROP_MASK_EXTENT * 2,
            height: side + CROP_MASK_EXTENT * 2,
            borderWidth: CROP_MASK_EXTENT,
          }}
          style={{
            cornerRadius: cornerRadius + CROP_MASK_EXTENT,
            borderColor: "rgba(0, 0, 0, 0.62)",
          }}
        />
        <View
          isUserInteractionEnabled={false}
          layout={{
            position: "absolute",
            left: 0,
            top: 0,
            width: side,
            height: side,
            borderWidth: 1,
          }}
          style={{
            cornerRadius,
            borderColor: "rgba(255, 255, 255, 0.78)",
          }}
        />
      </View>

      <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Button
          compact
          tone="secondary"
          label={m(msg("Zoom out"))}
          disabled={transform.scale <= 1}
          onPress={() => stepZoom(-ZOOM_STEP)}
        />
        <Button
          compact
          tone="text"
          label={transform.scale === 1 ? m(msg("Reset")) : `${transform.scale.toFixed(1)}×`}
          onPress={resetTransform}
        />
        <Button
          compact
          tone="secondary"
          label={m(msg("Zoom in"))}
          disabled={transform.scale >= PICTURE_CROP_MAX_SCALE}
          onPress={() => stepZoom(ZOOM_STEP)}
        />
      </View>

      <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
        <Button
          compact
          tone="text"
          label={m(msg("Cancel"))}
          onPress={() => finishCropSheet(state.session, null, true)}
        />
        <Button
          compact
          tone="primary"
          label={m(msg("Choose"))}
          onPress={() => finishCropSheet(state.session, currentCropFor(state.source), true)}
        />
      </View>
    </View>
  );
}

function PictureCropSheetHost() {
  const state = useAtomValue(cropSheetAtom);
  if (!state) return null;
  return <PictureCropSheetContent key={state.session} state={state} />;
}

function requestPictureCrop(
  source: OpenBotPictureSource,
  cornerRatio: number,
): Promise<OpenBotSquareCrop | null> {
  return new Promise((resolve) => {
    const previous = appAtomRegistry.get(cropSheetAtom);
    if (previous) {
      finishCropSheet(previous.session, null, false);
    }
    const session = ++cropSession;
    appAtomRegistry.set(cropTransformAtom, { scale: 1, tx: 0, ty: 0 });
    appAtomRegistry.set(cropSheetAtom, { session, source, cornerRatio, resolve });
    if (cropController === undefined) {
      cropController = new ViewController();
      renderRoot(
        <RegistryContext.Provider value={appAtomRegistry}>
          <PictureCropSheetHost />
        </RegistryContext.Provider>,
        cropController,
      );
    }
    uikit().presentSheet(
      cropController,
      mNow(msg("Move and scale")),
      "",
      () => {},
      () => finishCropSheet(session, null, false),
      () => finishCropSheet(session, currentCropFor(source), false),
    );
  });
}

function HueRow(props: {
  readonly selected: number | null;
  readonly disabled: boolean;
  readonly onPick: (hue: OpenBotAvatarHue) => void;
}) {
  const theme = useTheme();
  return (
    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
      {OPENBOT_AVATAR_HUES.map((hue) => (
        <Pressable
          key={hue}
          onPress={() => {
            if (!props.disabled) props.onPick(hue);
          }}
        >
          <View
            layout={{ width: 32, height: 32, borderWidth: 2 }}
            style={{
              background: hueBackground(hue),
              cornerRadius: 16,
              borderColor: props.selected === hue ? theme.primary : "transparent",
            }}
          />
        </Pressable>
      ))}
    </View>
  );
}

function Label(props: { readonly children: string }) {
  const theme = useTheme();
  return (
    <Text fontSize={12} color={theme.secondary}>
      {props.children}
    </Text>
  );
}

/** Prompts camera vs library, opens interactive square/circular cropper, and returns cropped JPEG. */
async function choosePicture(
  failureTitle: string,
  cornerRatio: number,
): Promise<OpenBotAvatarImage | null> {
  const index = await chooseOption(mNow(msg("Choose photo")), [
    { title: mNow(msg("Take photo")), selected: false },
    { title: mNow(msg("Choose from library")), selected: false },
  ]);
  const kind: OpenBotPictureSourceKind | null =
    index === 0 ? "camera" : index === 1 ? "library" : null;
  if (kind === null) return null;

  const picked = await settlePromise(() => pickOpenBotPictureSource(kind));
  if (AsyncResult.isFailure(picked)) {
    const error = squashAtomCommandFailure(picked);
    if (kind === "camera") {
      await showCameraError(failureTitle, error);
    } else {
      alert(failureTitle, "");
    }
    return null;
  }
  const source = picked.value;
  if (!source) return null;

  const crop = await requestPictureCrop(source, cornerRatio);
  if (!crop) {
    releaseOpenBotPictureSource(source);
    return null;
  }
  const cropped = await settlePromise(() => cropOpenBotPicture(source, crop));
  if (AsyncResult.isSuccess(cropped)) return cropped.value;
  alert(failureTitle, "");
  return null;
}

/** OpenBot's bot picture: an uploaded image, else the initial on a color the person picks. */
export function BotPictureSection(props: {
  readonly environmentId: EnvironmentId;
  readonly bot: OpenBotBot;
}) {
  const m = useMessages();
  const { environmentId, bot } = props;
  const [busy, setBusy] = useState(false);
  const failure = m(msg("Could not change the bot's picture."));
  const change = async (patch: {
    readonly avatarImage?: OpenBotAvatarImage | null;
    readonly avatarHue?: OpenBotAvatarHue | null;
  }) => {
    setBusy(true);
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.updateOpenBotBot, {
      environmentId,
      input: { botId: bot.id, ...patch },
    }).finally(() => setBusy(false));
    reportOpenBotFailure(failure, result, m);
  };
  const upload = async () => {
    const image = await choosePicture(failure, 0.5);
    if (image) await change({ avatarImage: image });
  };
  return (
    <GroupedSection title={m(msg("Bot picture"))}>
      <View layout={SECTION}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <MemberAvatar
            environmentId={environmentId}
            bots={[bot]}
            id={bot.id}
            name={bot.name}
            size={56}
          />
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              compact
              tone="secondary"
              label={bot.avatarUrl ? m(msg("Change image")) : m(msg("Upload image"))}
              disabled={busy}
              onPress={() => void upload()}
            />
            {bot.avatarUrl ? (
              <Button
                compact
                tone="text"
                label={m(msg("Remove"))}
                disabled={busy}
                onPress={() => void change({ avatarImage: null })}
              />
            ) : null}
          </View>
        </View>
        <View
          layout={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}
        >
          <Label>{m(msg("Bot color"))}</Label>
          {bot.avatarHue !== null ? (
            <Button
              compact
              tone="text"
              label={m(msg("Pick a color automatically"))}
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
    </GroupedSection>
  );
}

/** The channel's picture: an uploaded image, an icon on a color, or its members' faces. */
export function ChannelPictureSection(props: {
  readonly environmentId: EnvironmentId;
  readonly channel: OpenBotChannel;
  readonly bots: ReadonlyArray<OpenBotBot>;
}) {
  const m = useMessages();
  const theme = useTheme();
  const { environmentId, channel } = props;
  const [busy, setBusy] = useState(false);
  const failure = m(msg("Could not change the channel picture."));
  const hasImage = Boolean(channel.imageUrl);
  const icon = channel.icon && CHANNEL_ICON_NAMES.includes(channel.icon.name) ? channel.icon : null;
  const chosen = hasImage ? null : icon;
  const hue = icon?.hue ?? DEFAULT_CHANNEL_ICON_HUE;

  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    await action().finally(() => setBusy(false));
  };
  const changeImage = async (image: OpenBotAvatarImage | null) => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.setOpenBotChannelImage, {
      environmentId,
      input: { channelId: channel.id, image },
    });
    return !reportOpenBotFailure(failure, result, m) && result._tag === "Success";
  };
  const changeIcon = async (next: OpenBotChannelIcon | null) => {
    const result = await runAtomCommand(appAtomRegistry, serverEnvironment.saveOpenBotChannel, {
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
    if (reportOpenBotFailure(failure, result, m) || result._tag !== "Success") return;
    if (hasImage) await changeImage(null);
  };
  const upload = async () => {
    const image = await choosePicture(failure, 0.28);
    if (image) await changeImage(image);
  };

  return (
    <GroupedSection title={m(msg("Channel picture"))}>
      <View layout={SECTION}>
        <View layout={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <ChannelAvatar
            environmentId={environmentId}
            channel={channel}
            bots={props.bots}
            size={56}
          />
          <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8 }}>
            <Button
              compact
              tone="secondary"
              label={hasImage ? m(msg("Change image")) : m(msg("Upload image"))}
              disabled={busy}
              onPress={() => void run(upload)}
            />
            {hasImage || icon ? (
              <Button
                compact
                tone="text"
                label={m(msg("Show member faces"))}
                disabled={busy}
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
        <Label>{m(msg("Icon"))}</Label>
        <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
          {CHANNEL_ICON_NAMES.map((name) => (
            <Pressable key={name} onPress={() => void run(() => changeIcon({ name, hue }))}>
              <View
                layout={{ padding: 2, borderWidth: 2 }}
                style={{
                  cornerRadius: 12,
                  borderColor: chosen?.name === name ? theme.primary : "transparent",
                }}
              >
                <ChannelIconTile name={name} hue={hue} size={36} />
              </View>
            </Pressable>
          ))}
        </View>
        <Label>{m(msg("Color"))}</Label>
        <HueRow
          selected={chosen?.hue ?? null}
          disabled={busy}
          onPick={(option) =>
            void run(() => changeIcon({ name: icon?.name ?? "star", hue: option }))
          }
        />
        {busy ? <Label>{m(msg("Saving…"))}</Label> : null}
      </View>
    </GroupedSection>
  );
}

import type { OpenBotAvatarHue } from "@t3tools/contracts/openbot";
import { avatarIndex, memberHue } from "./openbotChannelPresentation.ts";
import layers from "./openbotAvatarLayers.json" with { type: "json" };

// Resting frames from @norbert_bodziony/bloub 0.7.0 (see openbotAvatarLayers.LICENSE).
// The indexed PNG header ends on a base64 boundary, so all ten tints share each body.
const shapes = [
  "cercle",
  "galet",
  "squircle",
  "capsule",
  "triangle",
  "hexagone",
  "nuage",
  "goutte",
  "carre",
  "losange",
  "pentagone",
] as const;
const supported = shapes.filter((name) => name !== "goutte");
const prefix = "data:image/png;base64,";

export function openBotAvatar(seed: string, hue?: OpenBotAvatarHue | null) {
  const shape = shapes[avatarIndex(`${seed}:shape`, shapes.length)]!;
  // Keep existing seeds stable when replacing the retired teardrop silhouette.
  const body =
    shape === "goutte"
      ? supported[avatarIndex(`${seed}:shape:replacement`, supported.length)]!
      : shape;
  const expression = avatarIndex(`${seed}:expression`, layers.faces.length);
  return {
    body: prefix + layers.palettes[hue ?? memberHue(seed)] + layers.bodies[body],
    eyes: prefix + layers.faces[expression],
  };
}

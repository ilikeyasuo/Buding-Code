import { addIcon, type Plugin, removeIcon, setIcon } from "obsidian";

type IconShape = readonly [tag: string, attributes: Readonly<Record<string, string>>];

export const CHAT_ICON = "openbot-chat";

const icons: Readonly<Record<string, readonly IconShape[]>> = {
  [CHAT_ICON]: [
    [
      "path",
      {
        "data-icon-motion": "fan",
        d: "M4.5 2.5h7A2.5 2.5 0 0 1 14 5v4a2.5 2.5 0 0 1-2.5 2.5h-6L2 14V5a2.5 2.5 0 0 1 2.5-2.5Z",
      },
    ],
    ["path", { "data-icon-motion": "copy", d: "M17.5 7.5V18L14 15.5H8" }],
  ],
  "openbot-copy": [
    [
      "path",
      {
        "data-icon-motion": "fan",
        d: "M4 13H3.75A1.75 1.75 0 0 1 2 11.25V5a3 3 0 0 1 3-3h6.25A1.75 1.75 0 0 1 13 3.75V4",
      },
    ],
    ["rect", { "data-icon-motion": "copy", x: "6", y: "6", width: "12", height: "12", rx: "3" }],
  ],
  "openbot-refresh": [
    [
      "path",
      {
        "data-icon-motion": "turn",
        d: "M2.5 8A7.75 7.75 0 0 1 17 6.5l.5 1.25M13 7.75h4.5v-4.5M17.5 12A7.75 7.75 0 0 1 3 13.5l-.5-1.25M7 12.25H2.5v4.5",
      },
    ],
  ],
  "openbot-sign-out": [
    ["path", { d: "M9 2.5H5.5a3 3 0 0 0-3 3v9a3 3 0 0 0 3 3H9" }],
    ["path", { "data-icon-motion": "right", d: "M8 10h10m-4-4 4 4-4 4" }],
  ],
  "openbot-remove": [
    ["path", { "data-icon-motion": "shrink", d: "M4.5 4.5l11 11" }],
    ["path", { "data-icon-motion": "shrink", d: "M15.5 4.5l-11 11" }],
  ],
  "openbot-send": [["path", { "data-icon-motion": "up", d: "M10 17V3m-6 6 6-6 6 6" }]],
  "openbot-sending": [
    [
      "circle",
      {
        "data-icon-motion": "hop",
        cx: "4",
        cy: "10",
        r: "1.6",
        fill: "currentColor",
        stroke: "none",
      },
    ],
    [
      "circle",
      {
        "data-icon-motion": "hop",
        cx: "10",
        cy: "10",
        r: "1.6",
        fill: "currentColor",
        stroke: "none",
      },
    ],
    [
      "circle",
      {
        "data-icon-motion": "hop",
        cx: "16",
        cy: "10",
        r: "1.6",
        fill: "currentColor",
        stroke: "none",
      },
    ],
  ],
};

export type IconId =
  | typeof CHAT_ICON
  | "openbot-copy"
  | "openbot-refresh"
  | "openbot-sign-out"
  | "openbot-remove"
  | "openbot-send"
  | "openbot-sending";

export function registerIcons(plugin: Plugin): void {
  const ns = "http://www.w3.org/2000/svg";
  for (const [id, shapes] of Object.entries(icons)) {
    const group = document.createElementNS(ns, "g");
    group.setAttribute("transform", "scale(5)");
    group.setAttribute("fill", "none");
    group.setAttribute("stroke", "currentColor");
    group.setAttribute("stroke-width", "1.65");
    group.setAttribute("stroke-linecap", "round");
    group.setAttribute("stroke-linejoin", "round");
    for (const [tag, attributes] of shapes) {
      const shape = document.createElementNS(ns, tag);
      for (const [key, value] of Object.entries(attributes)) shape.setAttribute(key, value);
      group.append(shape);
    }
    addIcon(id, group.outerHTML);
    plugin.register(() => removeIcon(id));
  }
}

export function iconButton(
  parent: HTMLElement,
  icon: IconId,
  label: string,
  click: () => void,
): HTMLButtonElement {
  const button = parent.createEl("button", {
    cls: "clickable-icon",
    attr: { type: "button", "aria-label": label, title: label },
  });
  setIcon(button, icon);
  button.onclick = click;
  return button;
}

export function select(
  parent: HTMLElement,
  label: string,
  change: (id: string) => void,
): HTMLSelectElement {
  const input = parent.createEl("select", { cls: "dropdown", attr: { "aria-label": label } });
  input.onchange = () => change(input.value);
  return input;
}

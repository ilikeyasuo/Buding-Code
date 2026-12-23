import { useEffect } from "react";

import { useOwnerWindow } from "../../../lib/ownerWindow";

export function keptSpaces(line: string): string {
  return line
    .replace(/\t/gu, "\u00a0".repeat(4))
    .replace(/^ +| (?= )/gu, (spaces) => "\u00a0".repeat(spaces.length));
}

const KEPT_TAGS = new Set([
  "a",
  "b",
  "blockquote",
  "br",
  "code",
  "del",
  "em",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "hr",
  "i",
  "li",
  "ol",
  "p",
  "pre",
  "s",
  "strong",
  "sub",
  "sup",
  "table",
  "tbody",
  "td",
  "tfoot",
  "th",
  "thead",
  "tr",
  "u",
  "ul",
]);

const SKIPPED_TAGS = new Set([
  "audio",
  "canvas",
  "iframe",
  "img",
  "input",
  "noscript",
  "object",
  "script",
  "select",
  "style",
  "svg",
  "template",
  "textarea",
  "video",
]);

const EMPTY_KEPT_TAGS = new Set(["hr", "td", "th"]);
const BLOCK_DISPLAY = /^(block|flex|grid|flow-root|list-item|table|table-.+)$/u;
const PRESERVED_LINES = /^(pre|pre-wrap|pre-line|break-spaces)$/u;
const PRESERVED_SPACES = /^(pre|pre-wrap|break-spaces)$/u;
const SAFE_LINK = /^(https?|mailto):/iu;

function targetElement(target: EventTarget | null): Element | null {
  if (!target || typeof target !== "object") return null;
  if ("nodeType" in target) {
    const node = target as Node;
    if (node.nodeType === 1) return node as Element;
    return node.parentElement;
  }
  return null;
}

function isTextField(target: EventTarget | null): boolean {
  return Boolean(targetElement(target)?.closest("input, textarea, select"));
}

function isEditable(target: EventTarget | null): boolean {
  const element = targetElement(target);
  return (
    element !== null && "isContentEditable" in element && (element as HTMLElement).isContentEditable
  );
}

function keptElement(source: Element, doc: Document): HTMLElement {
  const element = doc.createElement(source.localName);
  const href = source.localName === "a" ? source.getAttribute("href") : null;
  if (href && SAFE_LINK.test(href)) element.setAttribute("href", href);
  for (const name of ["colspan", "rowspan", "start"]) {
    const value = source.getAttribute(name);
    if (value) element.setAttribute(name, value);
  }
  return element;
}

function copyText(node: Text, parent: Node, range: Range, win: Window, doc: Document): void {
  const owner = node.parentElement;
  if (!owner) return;
  const style = win.getComputedStyle(owner);
  if (style.userSelect === "none" || style.visibility !== "visible") return;
  const start = node === range.startContainer ? range.startOffset : 0;
  const end = node === range.endContainer ? range.endOffset : node.data.length;
  const value = node.data.slice(start, end);
  if (!value) return;
  if (owner.closest("pre") || !PRESERVED_LINES.test(style.whiteSpace)) {
    parent.appendChild(doc.createTextNode(value));
    return;
  }
  const spaces = PRESERVED_SPACES.test(style.whiteSpace);
  value.split("\n").forEach((line, index) => {
    if (index > 0) parent.appendChild(doc.createElement("br"));
    if (line) parent.appendChild(doc.createTextNode(spaces ? keptSpaces(line) : line));
  });
}

function copyElement(
  element: Element,
  parent: Node,
  range: Range,
  win: Window,
  doc: Document,
): void {
  const tag = element.localName;
  if (SKIPPED_TAGS.has(tag) || element.getAttribute("aria-hidden") === "true") return;
  const style = win.getComputedStyle(element);
  if (style.display === "none") return;
  if (style.visibility !== "visible") {
    copyChildren(element, parent, range, null, win, doc);
    return;
  }
  if (tag === "br") {
    parent.appendChild(doc.createElement("br"));
    return;
  }
  if (element.classList.contains("katex")) {
    const tex = element.querySelector(".katex-mathml annotation")?.textContent;
    const display = element.parentElement?.classList.contains("katex-display") === true;
    if (tex) parent.appendChild(doc.createTextNode(display ? `$$${tex}$$` : `$${tex}$`));
    return;
  }
  if (!KEPT_TAGS.has(tag) && element.parentElement?.closest("pre")) {
    const line = BLOCK_DISPLAY.test(style.display) && element.parentElement.matches("pre, code");
    if (line && parent.hasChildNodes()) parent.appendChild(doc.createTextNode("\n"));
    copyChildren(element, parent, range, null, win, doc);
    return;
  }
  const copy = KEPT_TAGS.has(tag)
    ? keptElement(element, doc)
    : BLOCK_DISPLAY.test(style.display)
      ? doc.createElement("div")
      : null;
  copyChildren(element, copy ?? parent, range, null, win, doc);
  if (copy && (copy.hasChildNodes() || EMPTY_KEPT_TAGS.has(tag))) parent.appendChild(copy);
}

function copyChildren(
  element: Element,
  parent: Node,
  range: Range,
  onlyText: Text | null,
  win: Window,
  doc: Document,
): void {
  if (onlyText) {
    copyText(onlyText, parent, range, win, doc);
    return;
  }
  for (const child of element.childNodes) {
    if (!range.intersectsNode(child)) continue;
    if (child.nodeType === 3) copyText(child as Text, parent, range, win, doc);
    else if (child.nodeType === 1) copyElement(child as Element, parent, range, win, doc);
  }
}

export function serializeSelectionRangeToHtml(range: Range, win: Window = window): string {
  const doc = range.commonAncestorContainer.ownerDocument ?? win.document;
  const common = range.commonAncestorContainer;
  const root = common.nodeType === 1 ? (common as Element) : common.parentElement;
  const fragment = doc.createDocumentFragment();
  if (!root) return "";
  copyChildren(root, fragment, range, common.nodeType === 3 ? (common as Text) : null, win, doc);
  let wrapped: Node = fragment;
  for (
    let ancestor: Element | null = root;
    ancestor && ancestor !== doc.body;
    ancestor = ancestor.parentElement
  ) {
    const tag = ancestor.localName;
    if (!KEPT_TAGS.has(tag)) continue;
    const element = keptElement(ancestor, doc);
    element.append(wrapped);
    wrapped = element;
  }
  const container = doc.createElement("div");
  container.append(wrapped);
  return container.innerHTML;
}

const installedCounts = new WeakMap<
  Window,
  { count: number; handler: (event: ClipboardEvent) => void }
>();

export function installSelectionCopy(targetWindow: Window = window): () => void {
  const existing = installedCounts.get(targetWindow);
  if (existing) {
    existing.count += 1;
    return () => {
      existing.count -= 1;
      if (existing.count <= 0) {
        for (const type of ["copy", "cut"] as const) {
          targetWindow.removeEventListener(type, existing.handler);
        }
        installedCounts.delete(targetWindow);
      }
    };
  }

  const handler = (event: ClipboardEvent) => {
    if (!event.clipboardData || isTextField(event.target)) return;
    const cut = event.type === "cut";
    if (cut && !isEditable(event.target)) return;
    const selection = targetWindow.getSelection();
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return;
    const handled = event.defaultPrevented;
    if (handled && !event.clipboardData.getData("text/html").includes("katex-mathml")) return;
    const native = selection.toString().replace(/\u00a0/gu, " ");
    const text = isEditable(event.target) ? native : native.replace(/^\s*\n|\n\s*$/gu, "");
    if (!text) return;
    let html = "";
    for (let index = 0; index < selection.rangeCount; index += 1) {
      html += serializeSelectionRangeToHtml(selection.getRangeAt(index), targetWindow);
    }
    if (!handled) event.clipboardData.setData("text/plain", text);
    event.clipboardData.setData("text/html", html);
    event.preventDefault();
    if (cut) targetWindow.document.execCommand("delete", false);
  };

  for (const type of ["copy", "cut"] as const) {
    targetWindow.addEventListener(type, handler);
  }
  installedCounts.set(targetWindow, { count: 1, handler });

  return () => {
    const entry = installedCounts.get(targetWindow);
    if (!entry) return;
    entry.count -= 1;
    if (entry.count <= 0) {
      for (const type of ["copy", "cut"] as const) {
        targetWindow.removeEventListener(type, entry.handler);
      }
      installedCounts.delete(targetWindow);
    }
  };
}

export function useSelectionCopy(enabled = true): void {
  const ownerWindow = useOwnerWindow();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers copy/cut listener on ownerWindow while mounted
  useEffect(() => {
    if (!enabled) return;
    return installSelectionCopy(ownerWindow);
  }, [enabled, ownerWindow]);
}

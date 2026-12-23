interface DomElementInfo {
  cls?: string | string[];
  text?: string | DocumentFragment;
  attr?: Record<string, string | number | boolean | null>;
  title?: string;
  value?: string;
}

interface HTMLElement {
  readonly win: Window;
  readonly doc: Document;
  addClass(...classes: string[]): void;
  removeClass(...classes: string[]): void;
  toggleClass(classes: string | string[], value: boolean): void;
  empty(): void;
  setText(val: string | DocumentFragment): void;
  createDiv(o?: DomElementInfo | string): HTMLDivElement;
  createSpan(o?: DomElementInfo | string): HTMLSpanElement;
  createEl<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    o?: DomElementInfo | string,
  ): HTMLElementTagNameMap[K];
}

declare module "obsidian" {
  export interface PluginManifest {
    id: string;
    name: string;
    version: string;
    minAppVersion: string;
    description: string;
    author: string;
    authorUrl?: string;
    isDesktopOnly?: boolean;
  }

  export interface SecretStorage {
    getSecret(id: string): string | null;
    setSecret(id: string, secret: string): void;
  }

  export interface TFile {
    name: string;
    basename: string;
    extension: string;
    path: string;
  }

  export interface Editor {
    somethingSelected(): boolean;
    getSelection(): string;
    getValue(): string;
  }

  export interface MarkdownFileInfo {
    file: TFile | null;
  }

  export class Component {
    register(cb: () => unknown): void;
    registerDomEvent<K extends keyof WindowEventMap>(
      el: Window,
      type: K,
      callback: (this: HTMLElement, ev: WindowEventMap[K]) => unknown,
      options?: boolean | AddEventListenerOptions,
    ): void;
    registerDomEvent<K extends keyof DocumentEventMap>(
      el: Document,
      type: K,
      callback: (this: HTMLElement, ev: DocumentEventMap[K]) => unknown,
      options?: boolean | AddEventListenerOptions,
    ): void;
    registerDomEvent<K extends keyof HTMLElementEventMap>(
      el: HTMLElement,
      type: K,
      callback: (this: HTMLElement, ev: HTMLElementEventMap[K]) => unknown,
      options?: boolean | AddEventListenerOptions,
    ): void;
  }

  export class View extends Component {
    app: App;
    containerEl: HTMLElement;
    leaf: WorkspaceLeaf;
    constructor(leaf: WorkspaceLeaf);
    getViewType(): string;
    getDisplayText(): string;
    getIcon(): string;
  }

  export class ItemView extends View {
    contentEl: HTMLElement;
    protected onOpen(): Promise<void>;
    protected onClose(): Promise<void>;
  }

  export class MarkdownView extends ItemView {
    editor: Editor;
    file: TFile | null;
    getMode(): "source" | "preview";
    getViewData(): string;
  }

  export class WorkspaceLeaf {
    view: View;
  }

  export interface Workspace {
    getLeavesOfType(type: string): WorkspaceLeaf[];
    ensureSideLeaf(
      type: string,
      side: "left" | "right",
      options?: { active?: boolean; reveal?: boolean; split?: boolean },
    ): Promise<WorkspaceLeaf>;
    getActiveViewOfType<T extends View>(type: new (...args: never[]) => T): T | null;
    getMostRecentLeaf(): WorkspaceLeaf | null;
    getActiveFile(): TFile | null;
  }

  export interface App {
    workspace: Workspace;
    secretStorage: SecretStorage;
    loadLocalStorage(key: string): unknown;
    saveLocalStorage(key: string, data: unknown): void;
  }

  export interface Command {
    id: string;
    name: string;
    callback?: () => unknown;
    editorCheckCallback?: (
      checking: boolean,
      editor: Editor,
      ctx: MarkdownView | MarkdownFileInfo,
    ) => boolean | void;
  }

  export class Plugin extends Component {
    app: App;
    manifest: PluginManifest;
    constructor(app: App, manifest: PluginManifest);
    onload(): Promise<void> | void;
    onunload(): void;
    addSettingTab(settingTab: PluginSettingTab): void;
    registerView(type: string, viewCreator: (leaf: WorkspaceLeaf) => View): void;
    addRibbonIcon(icon: string, title: string, callback: (evt: MouseEvent) => unknown): HTMLElement;
    addCommand(command: Command): Command;
  }

  export class PluginSettingTab {
    app: App;
    plugin: Plugin;
    containerEl: HTMLElement;
    icon?: string;
    constructor(app: App, plugin: Plugin);
    display(): void;
    hide(): void;
  }

  export class ToggleComponent {
    setValue(on: boolean): this;
    onChange(callback: (value: boolean) => unknown): this;
  }

  export class Setting {
    constructor(containerEl: HTMLElement);
    setName(name: string | DocumentFragment): this;
    setDesc(desc: string | DocumentFragment): this;
    addToggle(cb: (component: ToggleComponent) => unknown): this;
  }

  export class Notice {
    constructor(message: string | DocumentFragment, duration?: number);
    hide(): void;
  }

  export const Platform: {
    readonly isDesktop: boolean;
    readonly isMobile: boolean;
    readonly isDesktopApp: boolean;
    readonly isMobileApp: boolean;
    readonly isIosApp: boolean;
    readonly isAndroidApp: boolean;
    readonly isMacOS: boolean;
    readonly isWin: boolean;
    readonly isLinux: boolean;
  };

  export interface RequestUrlParam {
    url: string;
    method?: string;
    contentType?: string;
    body?: string | ArrayBuffer;
    headers?: Record<string, string>;
    throw?: boolean;
  }

  export interface RequestUrlResponse {
    status: number;
    headers: Record<string, string>;
    arrayBuffer: ArrayBuffer;
    json: unknown;
    text: string;
  }

  export function requestUrl(request: RequestUrlParam | string): Promise<RequestUrlResponse>;
  export function addIcon(iconId: string, svgContent: string): void;
  export function removeIcon(iconId: string): void;
  export function setIcon(parent: HTMLElement, iconId: string): void;
  export function getLanguage(): string;
}

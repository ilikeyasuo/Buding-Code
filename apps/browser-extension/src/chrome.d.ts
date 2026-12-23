declare namespace chrome {
  export namespace storage {
    type StoredValue =
      | string
      | number
      | boolean
      | null
      | readonly StoredValue[]
      | { readonly [key: string]: StoredValue };
    interface StorageArea {
      get(keys: string | string[] | null): Promise<{ [key: string]: StoredValue }>;
      set(items: { [key: string]: StoredValue }): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    }
    const local: StorageArea;
    interface StorageChange {
      oldValue?: StoredValue;
      newValue?: StoredValue;
    }
    const onChanged: {
      addListener(
        listener: (changes: { [key: string]: StorageChange }, area: string) => void,
      ): void;
      removeListener(
        listener: (changes: { [key: string]: StorageChange }, area: string) => void,
      ): void;
    };
  }
  export namespace permissions {
    interface Permissions {
      origins?: string[];
      permissions?: string[];
    }
    function contains(permissions: Permissions): Promise<boolean>;
    function request(permissions: Permissions): Promise<boolean>;
    function remove(permissions: Permissions): Promise<boolean>;
  }
  export namespace sidePanel {
    function setPanelBehavior(behavior: { openPanelOnActionClick: boolean }): Promise<void>;
    function open(options: { tabId: number } | { windowId: number }): Promise<void>;
    function setOptions(options: {
      tabId?: number;
      path?: string;
      enabled?: boolean;
    }): Promise<void>;
    function getOptions(options: { tabId?: number }): Promise<{ enabled?: boolean; path?: string }>;
  }
  export namespace runtime {
    const id: string;
    function getURL(path: string): string;
    function reload(): void;
    interface ContentScriptEntry {
      matches: string[];
      js?: string[];
      css?: string[];
    }
    function getManifest(): {
      version: string;
      name: string;
      content_scripts?: ContentScriptEntry[];
    };
    interface MessageSender {
      tab?: tabs.Tab;
      url?: string;
      origin?: string;
    }
    interface Port {
      readonly name: string;
      readonly sender?: MessageSender;
      postMessage(message: unknown): void;
      disconnect(): void;
      readonly onMessage: {
        addListener(listener: (message: unknown) => void): void;
        removeListener(listener: (message: unknown) => void): void;
      };
      readonly onDisconnect: {
        addListener(listener: () => void): void;
        removeListener(listener: () => void): void;
      };
    }
    function connect(connectInfo?: { name?: string }): Port;
    const onConnect: {
      addListener(listener: (port: Port) => void): void;
      removeListener(listener: (port: Port) => void): void;
    };
    interface ExtensionContext {
      contextType: string;
      documentUrl?: string;
    }
    function getContexts(filter: {
      contextTypes?: string[];
      documentUrls?: string[];
    }): Promise<ExtensionContext[]>;
    function sendMessage(message: object): Promise<unknown>;
    type MessageListener = (
      message: unknown,
      sender: MessageSender,
      sendResponse: (response: object) => void,
    ) => boolean | undefined;
    const onMessage: {
      addListener(listener: MessageListener): void;
      removeListener(listener: MessageListener): void;
    };
    const onMessageExternal: {
      addListener(listener: MessageListener): void;
      removeListener(listener: MessageListener): void;
    };
    const onStartup: { addListener(listener: () => void): void };
    const onInstalled: {
      addListener(listener: (details: { reason: string; previousVersion?: string }) => void): void;
    };
    const onUpdateAvailable: {
      addListener(listener: (details: { version: string }) => void): void;
    };
  }
  export namespace scripting {
    interface InjectionTarget {
      tabId: number;
    }
    function insertCSS(injection: { target: InjectionTarget; files: string[] }): Promise<void>;
    function executeScript(injection: {
      target: InjectionTarget;
      files: string[];
    }): Promise<unknown[]>;
  }
  export namespace alarms {
    interface Alarm {
      name: string;
    }
    function create(
      name: string,
      info: { when?: number; delayInMinutes?: number; periodInMinutes?: number },
    ): Promise<void>;
    function clear(name: string): Promise<boolean>;
    const onAlarm: { addListener(listener: (alarm: Alarm) => void): void };
  }
  export namespace notifications {
    function create(
      id: string,
      options: {
        type: "basic";
        iconUrl: string;
        title: string;
        message: string;
        requireInteraction?: boolean;
      },
    ): Promise<string>;
    function clear(id: string): Promise<boolean>;
    const onClicked: { addListener(listener: (id: string) => void): void };
  }
  export namespace action {
    function setBadgeText(details: { text: string }): Promise<void>;
    function setBadgeBackgroundColor(details: { color: string }): Promise<void>;
    function setIcon(details: {
      path?: string | Record<number, string>;
      tabId?: number;
    }): Promise<void>;
    const onClicked: {
      addListener(listener: (tab: tabs.Tab) => void): void;
      removeListener(listener: (tab: tabs.Tab) => void): void;
    };
  }
  export namespace windows {
    const WINDOW_ID_NONE: number;
    type WindowType = "normal" | "popup" | "panel" | "app" | "devtools";
    interface Filter {
      windowTypes?: WindowType[];
      populate?: boolean;
    }
    interface Window {
      id?: number;
      focused: boolean;
      type?: WindowType;
      tabs?: tabs.Tab[];
    }
    function get(windowId: number, queryOptions?: Filter): Promise<Window>;
    function getAll(queryOptions?: Filter): Promise<Window[]>;
    function getCurrent(): Promise<Window>;
    function getLastFocused(queryOptions?: Filter): Promise<Window>;
    function update(windowId: number, properties: { focused?: boolean }): Promise<Window>;
    function create(createData: {
      url?: string;
      type?: "normal" | "popup" | "panel";
      focused?: boolean;
      width?: number;
      height?: number;
    }): Promise<Window>;
    const onCreated: {
      addListener(listener: (window: Window) => void, filters?: Filter): void;
      removeListener(listener: (window: Window) => void): void;
    };
    const onRemoved: {
      addListener(listener: (windowId: number) => void, filters?: Filter): void;
      removeListener(listener: (windowId: number) => void): void;
    };
    const onFocusChanged: {
      addListener(listener: (windowId: number) => void, filters?: Filter): void;
      removeListener(listener: (windowId: number) => void): void;
    };
  }
  export namespace offscreen {
    type Reason = "USER_MEDIA" | "AUDIO_PLAYBACK" | "DOM_PARSER" | "CLIPBOARD" | "WEB_RTC";
    function createDocument(parameters: {
      url: string;
      reasons: Reason[];
      justification: string;
    }): Promise<void>;
    function closeDocument(): Promise<void>;
    const hasDocument: (() => Promise<boolean>) | undefined;
  }
  export namespace tabs {
    interface Tab {
      id?: number;
      url?: string;
      title?: string;
      active: boolean;
      windowId: number;
      groupId: number;
      status?: string;
      lastAccessed?: number;
      discarded?: boolean;
    }
    function getCurrent(): Promise<Tab | undefined>;
    function create(properties: { url: string; windowId?: number; active?: boolean }): Promise<Tab>;
    function get(tabId: number): Promise<Tab>;
    function query(filter: {
      url?: string[];
      groupId?: number;
      active?: boolean;
      lastFocusedWindow?: boolean;
      currentWindow?: boolean;
    }): Promise<Tab[]>;
    function update(
      tabId: number,
      properties: { url?: string; active?: boolean },
    ): Promise<Tab | undefined>;
    function remove(tabId: number): Promise<void>;
    function goBack(tabId: number): Promise<void>;
    function goForward(tabId: number): Promise<void>;
    function reload(tabId: number): Promise<void>;
    function group(options: {
      tabIds: number[];
      groupId?: number;
      createProperties?: { windowId: number };
    }): Promise<number>;
    interface TabChange {
      url?: string;
      title?: string;
      groupId?: number;
      status?: string;
    }
    type TabUpdatedListener = (tabId: number, change: TabChange, tab: Tab) => void;
    const onCreated: {
      addListener(listener: (tab: Tab) => void): void;
      removeListener(listener: (tab: Tab) => void): void;
    };
    const onAttached: {
      addListener(
        listener: (tabId: number, attachInfo: { newWindowId: number; newPosition: number }) => void,
      ): void;
      removeListener(
        listener: (tabId: number, attachInfo: { newWindowId: number; newPosition: number }) => void,
      ): void;
    };
    const onUpdated: {
      addListener(listener: TabUpdatedListener): void;
      removeListener(listener: TabUpdatedListener): void;
    };
    const onRemoved: {
      addListener(listener: (tabId: number) => void): void;
      removeListener(listener: (tabId: number) => void): void;
    };
    const onActivated: {
      addListener(listener: (info: { tabId: number; windowId: number }) => void): void;
    };
  }
  export namespace tabGroups {
    const TAB_GROUP_ID_NONE: number;
    interface TabGroup {
      id: number;
      title?: string;
      windowId: number;
    }
    type Color =
      | "grey"
      | "blue"
      | "red"
      | "yellow"
      | "green"
      | "pink"
      | "purple"
      | "cyan"
      | "orange";
    function get(groupId: number): Promise<TabGroup>;
    function query(filter: { title?: string; windowId?: number }): Promise<TabGroup[]>;
    function update(
      groupId: number,
      properties: { title?: string; color?: Color },
    ): Promise<TabGroup | undefined>;
  }
  namespace _debugger {
    interface Debuggee {
      tabId: number;
      sessionId?: string;
    }
    function attach(target: Debuggee, version: string): Promise<void>;
    function detach(target: Debuggee): Promise<void>;
    type ParamValue =
      | string
      | number
      | boolean
      | null
      | ParamValue[]
      | { readonly [key: string]: ParamValue };
    type Params = { readonly [key: string]: ParamValue };
    function sendCommand(target: Debuggee, method: string, params?: Params): Promise<unknown>;
    const onDetach: {
      addListener(listener: (source: { tabId?: number }, reason: string) => void): void;
    };
    type EventListener = (source: Partial<Debuggee>, method: string, params?: unknown) => void;
    const onEvent: {
      addListener(listener: EventListener): void;
      removeListener(listener: EventListener): void;
    };
  }
  export { _debugger as debugger };
  export namespace downloads {
    interface DownloadItem {
      id: number;
      url: string;
      finalUrl: string;
      referrer: string;
      filename: string;
    }
    function cancel(downloadId: number): Promise<void>;
    const onDeterminingFilename: {
      addListener(listener: (item: DownloadItem, suggest: () => void) => boolean | undefined): void;
      removeListener(
        listener: (item: DownloadItem, suggest: () => void) => boolean | undefined,
      ): void;
    };
  }
}

declare var openbotRefs: Map<string, WeakRef<Element>> | undefined;
declare var openbotOverlayHost: HTMLElement | undefined;
declare var openbotControlQueue: Array<"take" | "release"> | undefined;
declare var openbotControlWake: (() => void) | undefined;
declare var openbotControlListening: boolean | undefined;
declare var openbotAgentPress: { x: number; y: number; until: number } | undefined;
declare const __OPENBOT_X_NOTES__: boolean;

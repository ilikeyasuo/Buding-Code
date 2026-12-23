import type { App } from "obsidian";
import { activeServer, type SavedServer, type Session } from "./account.ts";
import { Chat } from "./chat.ts";
import {
  type ClientAgentSummary,
  type Connection,
  connectServer,
  PanelError,
} from "./connection.ts";
import { iconButton, select } from "./controls.ts";
import type { NoteContext } from "./note.ts";
import { t } from "./text.ts";

const ADD_SERVER_VALUE = "__openbot_add_server__";

export interface ServerPanelCallbacks {
  readonly onSelectServer: (serverId: string) => void;
  readonly onAddServer: () => void;
  readonly onSignOut: (serverId: string) => void;
}

export class ServerPanel {
  private readonly status: HTMLElement;
  private readonly serverSelect: HTMLSelectElement;
  private readonly agentSelect: HTMLSelectElement;
  private readonly logout: HTMLButtonElement;
  private readonly body: HTMLElement;
  private session: Session;
  private host: SavedServer | null = null;
  private connection: Connection | null = null;
  private agents: ClientAgentSummary[] = [];
  private chat: Chat | null = null;
  private pendingNote: NoteContext | null = null;
  private readonly app: App;
  private readonly callbacks: ServerPanelCallbacks;
  private agentRequest = 0;

  constructor(app: App, root: HTMLElement, session: Session, callbacks: ServerPanelCallbacks) {
    this.app = app;
    this.callbacks = callbacks;
    this.session = session;
    const header = root.createDiv({ cls: "openbot-row" });
    this.serverSelect = select(header, t("app.page.serverFallback"), (id) => {
      if (id === ADD_SERVER_VALUE) {
        this.serverSelect.value = this.host?.id ?? "";
        this.callbacks.onAddServer();
        return;
      }
      const next = this.session.servers.find((entry) => entry.id === id);
      if (next && next.id !== this.host?.id) {
        this.callbacks.onSelectServer(next.id);
        this.switchHost(next);
      }
    });
    iconButton(header, "openbot-refresh", t("webClient.notice.refreshHosts"), () =>
      this.refreshCurrentServer(),
    );
    this.logout = iconButton(header, "openbot-sign-out", t("account.menu.signOut"), () => {
      const current = this.host ?? activeServer(this.session);
      this.callbacks.onSignOut(current.id);
    });
    this.agentSelect = select(root, t("chat.message.agentFallback"), (id) => this.openAgent(id));
    this.agentSelect.hidden = true;
    this.status = root.createDiv({ cls: "openbot-status", attr: { role: "status" } });
    this.body = root.createDiv({ cls: "openbot-chat" });
    this.renderServers();
    this.switchHost(activeServer(this.session));
  }

  updateSession(session: Session): void {
    this.session = session;
    this.renderServers();
    const target = activeServer(session);
    if (
      !this.host ||
      this.host.id !== target.id ||
      this.host.serverUrl !== target.serverUrl ||
      this.host.authToken !== target.authToken
    ) {
      this.switchHost(target);
    }
  }

  attach(note: NoteContext | null): void {
    if (this.chat) this.chat.attach(note);
    else this.pendingNote = note;
  }

  resume(): void {
    this.connection?.networkRestored();
    if (this.connection?.ready) void this.loadAgents(this.connection, true);
  }

  async close(): Promise<void> {
    this.pendingNote = null;
    await this.disconnect();
  }

  private renderServers(): void {
    const current = activeServer(this.session);
    this.serverSelect.empty();
    for (const server of this.session.servers) {
      this.serverSelect.createEl("option", { value: server.id, text: server.name });
    }
    this.serverSelect.createEl("option", {
      value: ADD_SERVER_VALUE,
      text: t("extension.obsidian.addServer"),
    });
    this.serverSelect.value = current.id;
    this.logout.title = `${t("account.menu.signOut")} · ${current.name}\n${current.serverUrl}`;
  }

  private refreshCurrentServer(): void {
    if (!this.host) {
      this.switchHost(activeServer(this.session));
      return;
    }
    if (this.connection?.ready) {
      void this.loadAgents(this.connection, true);
    } else if (this.connection) {
      void this.connect(this.connection);
    } else {
      this.switchHost(this.host);
    }
  }

  private async disconnect(): Promise<void> {
    const connection = this.connection;
    this.connection = null;
    if (this.host) this.pendingNote = null;
    this.host = null;
    this.agents = [];
    this.chat?.close();
    this.chat = null;
    this.body.empty();
    this.agentSelect.empty();
    this.agentSelect.hidden = true;
    await connection?.close().catch(() => undefined);
  }

  private switchHost(host: SavedServer): void {
    void this.disconnect();
    this.host = host;
    this.serverSelect.value = host.id;
    this.logout.title = `${t("account.menu.signOut")} · ${host.name}\n${host.serverUrl}`;
    const connection = connectServer(host, {
      expired: () => {
        if (connection === this.connection) {
          this.failure(t("extension.obsidian.authFailed"), () => this.callbacks.onSignOut(host.id));
        }
      },
      offline: () => {
        if (connection !== this.connection) return;
        this.chat?.updateSend();
        this.failure(
          t("server.install.offline", { name: host.name }),
          () => void this.connect(connection),
        );
      },
      resync: () => {
        if (connection === this.connection) void this.loadAgents(connection, true);
      },
      event: (event) => {
        if (connection !== this.connection) return;
        if (event.type === "agents-changed") this.showAgents(event.agents);
        else this.chat?.event(event);
      },
    });
    this.connection = connection;
    void this.connect(connection);
  }

  private async connect(connection: Connection): Promise<void> {
    if (!this.host || connection !== this.connection || connection.connecting) return;
    this.status.setText(t("server.connection.connecting", { name: this.host.name }));
    try {
      await connection.connect();
      if (connection === this.connection) await this.loadAgents(connection, true);
    } catch (error) {
      if (connection !== this.connection) return;
      this.failure(
        error instanceof PanelError ? error.message : t("webClient.error.requestFailed"),
        () => void this.connect(connection),
      );
    }
  }

  private async loadAgents(connection: Connection, refresh = false): Promise<void> {
    if (refresh) void this.chat?.refresh();
    const request = ++this.agentRequest;
    try {
      const agents = await connection.agents();
      if (connection !== this.connection || !connection.ready || request !== this.agentRequest) {
        return;
      }
      this.showAgents(agents);
    } catch {
      if (connection === this.connection && connection.ready && request === this.agentRequest) {
        this.failure(
          t("webClient.error.requestFailed"),
          () => void this.loadAgents(connection, true),
        );
      }
    }
  }

  private showAgents(agents: ClientAgentSummary[]): void {
    ++this.agentRequest;
    this.status.empty();
    this.agents = agents;
    this.agentSelect.empty();
    this.agentSelect.hidden = !agents.length;
    this.agentSelect.createEl("option", {
      text: t("settings.agentSelect.placeholder"),
      value: "",
    }).disabled = true;
    for (const agent of agents) {
      this.agentSelect.createEl("option", { text: agent.name, value: agent.id });
    }
    const current = agents.find((agent) => agent.id === this.chat?.agent.id);
    const selected = current ?? (agents.length === 1 ? (agents[0] ?? null) : null);
    this.agentSelect.value = selected?.id ?? "";
    if (current) this.chat?.updateAgent(current);
    else this.openAgent(this.agentSelect.value);
    if (!agents.length) this.status.setText(t("settings.agentDock.agents.empty"));
  }

  private openAgent(id: string): void {
    if (this.chat?.agent.id === id) return;
    this.chat?.close();
    this.chat = null;
    this.body.empty();
    const agent = this.agents.find((entry) => entry.id === id);
    if (!this.connection || !agent) return;
    this.chat = new Chat(this.app, this.body, this.connection, agent);
    if (this.pendingNote) this.chat.attach(this.pendingNote);
    this.pendingNote = null;
  }

  private failure(message: string, retry: () => void): void {
    this.status.setText(message);
    this.status.createEl("button", { text: t("common.retry") }).onclick = retry;
  }
}

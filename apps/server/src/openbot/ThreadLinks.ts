import type * as NodeSqlite from "node:sqlite";

export interface ThreadLink {
  readonly openbotThreadId: string;
  readonly t3ThreadId: string;
  readonly agentId: string;
}

const SCHEMA = `CREATE TABLE IF NOT EXISTS t3_thread_links (
  openbot_thread_id TEXT PRIMARY KEY,
  t3_thread_id TEXT NOT NULL,
  agent_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS t3_thread_links_t3 ON t3_thread_links(t3_thread_id);
CREATE TABLE IF NOT EXISTS t3_retired_threads (
  openbot_thread_id TEXT NOT NULL,
  t3_thread_id TEXT NOT NULL,
  PRIMARY KEY (openbot_thread_id, t3_thread_id)
);
CREATE TABLE IF NOT EXISTS t3_thread_generations (
  openbot_thread_id TEXT PRIMARY KEY,
  generation INTEGER NOT NULL
)`;

const linkOf = (row: Record<string, unknown>): ThreadLink => ({
  openbotThreadId: String(row.openbot_thread_id),
  t3ThreadId: String(row.t3_thread_id),
  agentId: String(row.agent_id),
});

/** Which T3 thread runs each OpenBot execution thread: a bot's thread in one channel. */
export class ThreadLinks {
  readonly #connection: NodeSqlite.DatabaseSync;

  constructor(connection: NodeSqlite.DatabaseSync) {
    connection.exec(SCHEMA);
    this.#connection = connection;
  }

  get(openbotThreadId: string): ThreadLink | undefined {
    const row = this.#connection
      .prepare("SELECT * FROM t3_thread_links WHERE openbot_thread_id = ?")
      .get(openbotThreadId);
    return row ? linkOf(row) : undefined;
  }

  byT3Thread(t3ThreadId: string): ThreadLink | undefined {
    const row = this.#connection
      .prepare("SELECT * FROM t3_thread_links WHERE t3_thread_id = ?")
      .get(t3ThreadId);
    return row ? linkOf(row) : undefined;
  }

  all(): ThreadLink[] {
    return this.#connection.prepare("SELECT * FROM t3_thread_links").all().map(linkOf);
  }

  /** How many times this OpenBot thread was started over; each start-over gets a new T3 thread. */
  generation(openbotThreadId: string): number {
    const row = this.#connection
      .prepare("SELECT generation FROM t3_thread_generations WHERE openbot_thread_id = ?")
      .get(openbotThreadId);
    return row ? Number(row.generation) : 0;
  }

  /** Ends the T3 thread's run of this OpenBot thread; its next turn starts a new T3 thread. */
  retire(openbotThreadId: string): void {
    this.#connection
      .prepare(
        `INSERT OR IGNORE INTO t3_retired_threads (openbot_thread_id, t3_thread_id)
       SELECT openbot_thread_id, t3_thread_id FROM t3_thread_links WHERE openbot_thread_id = ?`,
      )
      .run(openbotThreadId);
    this.#connection
      .prepare("DELETE FROM t3_thread_links WHERE openbot_thread_id = ?")
      .run(openbotThreadId);
    this.#connection
      .prepare(
        `INSERT INTO t3_thread_generations (openbot_thread_id, generation) VALUES (?, 1)
         ON CONFLICT(openbot_thread_id) DO UPDATE SET generation = generation + 1`,
      )
      .run(openbotThreadId);
  }

  put(link: ThreadLink): void {
    this.#connection
      .prepare(
        "INSERT OR REPLACE INTO t3_thread_links (openbot_thread_id, t3_thread_id, agent_id) VALUES (?, ?, ?)",
      )
      .run(link.openbotThreadId, link.t3ThreadId, link.agentId);
  }

  workThreads(openbotThreadId: string): string[] {
    return this.#connection
      .prepare(
        `SELECT t3_thread_id FROM t3_retired_threads WHERE openbot_thread_id = ?
       UNION ALL SELECT t3_thread_id FROM t3_thread_links WHERE openbot_thread_id = ?`,
      )
      .all(openbotThreadId, openbotThreadId)
      .map((row) => String(row.t3_thread_id));
  }

  forget(openbotThreadId: string, keepChannel: boolean): void {
    if (keepChannel) this.retire(openbotThreadId);
    else {
      this.#connection
        .prepare("DELETE FROM t3_thread_links WHERE openbot_thread_id = ?")
        .run(openbotThreadId);
      this.#connection
        .prepare("DELETE FROM t3_thread_generations WHERE openbot_thread_id = ?")
        .run(openbotThreadId);
    }
    this.#connection
      .prepare("DELETE FROM t3_retired_threads WHERE openbot_thread_id = ?")
      .run(openbotThreadId);
  }
}

import {
  type ChannelRoutine,
  type ChannelRoutineRun,
  type ChannelRoutineRunStatus,
  type ChannelRoutineToolPort,
  type ChannelService,
  type CreateChannelRoutineInput,
  type DueRoutine,
  type OpenBotDatabase,
  type ReceivedWebhookEvent,
  type WebhookReceiveResult,
  type OwnedRoutine,
  type OwnedRoutineRun,
  ROUTINE_TABLES,
  RoutineStore,
  type UpdateChannelRoutineInput,
  channelRunStatusForTasks,
  collapseMissedOccurrences,
  quietRoutineRun,
} from "@t3tools/openbot-vendor";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";

const toChannelRoutine = ({ ownerId, ...fields }: OwnedRoutine): ChannelRoutine => ({
  ...fields,
  channelId: ownerId,
});

const toChannelRun = ({
  ownerId,
  handleId,
  status,
  ...fields
}: OwnedRoutineRun): ChannelRoutineRun => {
  if (status == "interrupted") {
    throw new Error("The stored channel routine run status is invalid.");
  }
  return { ...fields, channelId: ownerId, requestMessageId: handleId, status };
};

const runSource = ({
  id,
  channelId,
  name,
  instruction,
}: Pick<ChannelRoutine, "id" | "channelId" | "name" | "instruction">) => ({
  id,
  ownerId: channelId,
  name,
  instruction,
});

interface DueChannelRoutine {
  readonly routine: ChannelRoutine;
  readonly triggerId: string;
  readonly nextRunAt: string;
  readonly schedule: DueRoutine["schedule"];
}

/** Channel routines and their runs, kept in `openbot.sqlite` through the vendored `RoutineStore`. */
export class ChannelRoutineStore extends RoutineStore {
  constructor(database: OpenBotDatabase) {
    super(database, ROUTINE_TABLES.channel);
  }

  list(channelId: string): ChannelRoutine[] {
    return this.listRoutines(channelId).map(toChannelRoutine);
  }

  get(channelId: string, routineId: string): ChannelRoutine | null {
    const routine = this.getRoutine(channelId, routineId);
    return routine ? toChannelRoutine(routine) : null;
  }

  create(
    input: CreateChannelRoutineInput,
    now = DateTime.toDateUtc(DateTime.nowUnsafe()),
  ): ChannelRoutine {
    const { channelId, ...fields } = input;
    return toChannelRoutine(this.createRoutine(channelId, fields, now));
  }

  update(
    input: UpdateChannelRoutineInput,
    now = DateTime.toDateUtc(DateTime.nowUnsafe()),
  ): ChannelRoutine {
    const { channelId, ...fields } = input;
    return toChannelRoutine(this.updateRoutine(channelId, fields, now));
  }

  listRuns(
    channelId: string,
    routineId: string,
    limit = 50,
    withSkipped = false,
  ): ChannelRoutineRun[] {
    return this.listRunRows(channelId, routineId, limit, withSkipped).map(toChannelRun);
  }

  receiveWebhook(
    channelId: string,
    routineId: string,
    event: ReceivedWebhookEvent,
  ): WebhookReceiveResult<ChannelRoutineRun> {
    const result = this.receiveWebhookRow(channelId, routineId, event);
    return result.kind == "started" ? { kind: "started", run: toChannelRun(result.run) } : result;
  }

  pendingRuns(): ChannelRoutineRun[] {
    return this.queuedRunRows().map(toChannelRun);
  }

  activeRuns(channelId: string, routineId: string): ChannelRoutineRun[] {
    return this.activeRunRows(channelId, routineId).map(toChannelRun);
  }

  due(
    now = DateTime.toDateUtc(DateTime.nowUnsafe()),
    excludedChannelIds: ReadonlySet<string> = new Set(),
  ): DueChannelRoutine[] {
    return this.dueRoutines(now, excludedChannelIds).map((entry) => ({
      routine: toChannelRoutine(entry.routine),
      triggerId: entry.triggerId,
      nextRunAt: entry.nextRunAt,
      schedule: entry.schedule,
    }));
  }

  createRun(
    routine: Pick<ChannelRoutine, "id" | "channelId" | "name" | "instruction">,
    triggerId: string | null,
    start: "scheduled" | "test",
    scheduledFor: string,
  ): ChannelRoutineRun {
    return toChannelRun(this.createRunRow(runSource(routine), triggerId, start, scheduledFor));
  }

  skipOccurrences(
    { channelId, ...fields }: ChannelRoutine,
    due: Date,
    scheduledFor: Date,
    nextRunAt: Date,
    reason: string,
  ): void {
    this.skipOccurrenceRow({ ...fields, ownerId: channelId }, due, scheduledFor, nextRunAt, reason);
  }

  attachRequest(runId: string, requestMessageId: string): ChannelRoutineRun {
    return toChannelRun(this.attachHandleRow(runId, requestMessageId));
  }

  updateRunStatus(
    runId: string,
    status: ChannelRoutineRunStatus,
    error: string | null = null,
  ): ChannelRoutineRun {
    return toChannelRun(this.updateRunRow(runId, status, error));
  }

  openRuns(channelId: string): ChannelRoutineRun[] {
    return this.openRunRows(channelId).map(toChannelRun);
  }

  failedRunsForRequests(
    channelId: string,
    requestMessageIds: readonly string[],
  ): ChannelRoutineRun[] {
    return this.failedRunRowsForHandles(channelId, requestMessageIds).map(toChannelRun);
  }

  channelsWithOpenRuns(): string[] {
    return this.ownersWithOpenRuns();
  }

  runForRequest(requestMessageId: string): ChannelRoutineRun | null {
    const run = this.runForHandleRow(requestMessageId);
    return run ? toChannelRun(run) : null;
  }
}

export class ChannelRoutineError extends Schema.TaggedError<ChannelRoutineError>()(
  "ChannelRoutineError",
  { cause: Schema.Defect() },
) {}

const step = <A>(run: () => A) =>
  Effect.try({ try: run, catch: (cause) => new ChannelRoutineError({ cause }) });

export interface ChannelRoutineHost {
  readonly service: () => ChannelService;
  readonly usageLimited: (channelId: string) => boolean;
  readonly changed: (channelId: string) => void;
  readonly logError: (message: string, error: unknown) => void;
  readonly randomUuid: () => string;
}

/** Schedules, runs, and reconciles a channel's routines on top of T3's `Scheduler`. */
export class ChannelRoutines {
  readonly #store: ChannelRoutineStore;
  readonly #host: ChannelRoutineHost;

  constructor(database: OpenBotDatabase, host: ChannelRoutineHost) {
    this.#store = new ChannelRoutineStore(database);
    this.#host = host;
  }

  timezone(): string {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  }

  get records() {
    return this.#store;
  }

  readonly deliverWebhook = Effect.fn("ChannelRoutines.deliverWebhook")(function* (
    this: ChannelRoutines,
    channelId: string,
    routineId: string,
    event: ReceivedWebhookEvent,
  ) {
    const channels = this.#host.service().store;
    if (!channels.exists(channelId) || channels.archivedIds().has(channelId))
      return { kind: "unavailable" } as const;
    const result = yield* step(() => this.#store.receiveWebhook(channelId, routineId, event));
    if (result.kind == "ignored") this.#host.changed(channelId);
    if (result.kind != "started") return result;
    const { run } = result;
    if (
      this.#store.getRecord(channelId, routineId)?.limitPolicy == "skip" &&
      this.#host.usageLimited(channelId)
    ) {
      yield* step(() => this.#settle(run, { status: "cancelled", error: null }));
    } else {
      const request = yield* step(() => this.#store.attachRequest(run.id, this.#host.randomUuid()));
      yield* this.#issue(request);
    }
    this.#host.changed(channelId);
    return result;
  }, Effect.uninterruptible);

  get toolPort(): ChannelRoutineToolPort {
    return {
      list: (channelId) => this.list(channelId),
      create: (input) => this.create(input),
      update: (input) => this.update(input),
      delete: (input) => this.delete(input.channelId, input.routineId),
      timezone: () => this.timezone(),
    };
  }

  list(channelId: string): ChannelRoutine[] {
    return this.#store.list(this.#requireChannel(channelId));
  }

  listRuns(channelId: string, routineId: string, limit = 50): ChannelRoutineRun[] {
    return this.#store.listRuns(this.#requireChannel(channelId), routineId, limit);
  }

  create(input: CreateChannelRoutineInput): ChannelRoutine {
    const channelId = this.#requireChannel(input.channelId);
    const routine = this.#store.create({ ...input, channelId });
    this.#host.changed(channelId);
    return routine;
  }

  update(input: UpdateChannelRoutineInput): ChannelRoutine {
    const channelId = this.#requireChannel(input.channelId);
    const routine = this.#store.update({ ...input, channelId });
    this.#host.changed(channelId);
    return routine;
  }

  delete(channelId: string, routineId: string, webhook = false): void {
    if (!webhook && this.#store.getRecord(channelId, routineId)?.trigger.kind == "webhook")
      throw new Error("Manage webhook routines in webhook settings.");
    const knownChannelId = this.#requireChannel(channelId);
    this.#host
      .service()
      .withdrawRequests(
        knownChannelId,
        new Set(
          this.#store
            .activeRuns(knownChannelId, routineId)
            .flatMap((run) => run.requestMessageId ?? []),
        ),
      );
    this.#store.delete(knownChannelId, routineId);
    this.#host.changed(knownChannelId);
  }

  quietRun(requestMessageId: string): boolean {
    const run = this.#store.runForRequest(requestMessageId);
    return run !== null && quietRoutineRun(run);
  }

  skipAtLimit(channelId: string, requestMessageId: string): boolean {
    const run = this.#store
      .openRuns(channelId)
      .find((item) => item.requestMessageId === requestMessageId);
    if (!run || this.#store.getRecord(channelId, run.routineId)?.limitPolicy !== "skip")
      return false;
    this.#settle(run, { status: "cancelled", error: null });
    this.#host.changed(channelId);
    return true;
  }

  skipMissed(now: Date): void {
    this.#store.skipMissed(now);
  }

  readonly test = Effect.fn("ChannelRoutines.test")(function* (
    this: ChannelRoutines,
    channelId: string,
    routineId: string,
    webhook = false,
  ) {
    const routine = yield* step(() => {
      const knownChannelId = this.#requireChannel(channelId);
      const stored = this.#store.getRecord(knownChannelId, routineId);
      if (!stored || (!webhook && stored.trigger.kind == "webhook"))
        throw new Error(`No routine ${routineId} in channel ${knownChannelId}.`);
      return { ...stored, channelId };
    });
    const now = DateTime.formatIso(yield* DateTime.now);
    const run =
      routine.limitPolicy === "skip" && this.#host.usageLimited(channelId)
        ? yield* step(() =>
            this.#store.updateRunStatus(
              this.#store.createRun(routine, null, "test", now).id,
              "cancelled",
            ),
          )
        : yield* this.#fire(routine, null, now);
    this.#host.changed(routine.channelId);
    return run;
  }, Effect.uninterruptible);

  readonly processDue = Effect.fn("ChannelRoutines.processDue")(function* (
    this: ChannelRoutines,
    now?: Date,
  ) {
    const instant = now ?? DateTime.toDateUtc(yield* DateTime.now);
    const service = this.#host.service();
    const excluded = service.store.archivedIds();
    const changed = new Set<string>();
    yield* Effect.gen({ self: this }, function* () {
      const dueList = yield* step(() => this.#store.due(instant, excluded));
      for (const due of dueList) {
        if (excluded.has(due.routine.channelId)) continue;
        const fire = yield* step(() => {
          const current = this.#store.get(due.routine.channelId, due.routine.id);
          if (
            !current?.active ||
            current.trigger.id != due.triggerId ||
            current.trigger.nextRunAt != due.nextRunAt
          ) {
            return null;
          }
          changed.add(due.routine.channelId);
          if (due.schedule.kind == "once") {
            this.#store.completeTrigger(due.routine.id, due.triggerId, instant);
            return this.#skipReason(current)
              ? null
              : { routine: current, scheduledFor: due.nextRunAt };
          }
          const dueAt = DateTime.toDateUtc(DateTime.makeUnsafe(due.nextRunAt));
          const occurrence = collapseMissedOccurrences(
            current.trigger.schedule,
            current.timezone,
            dueAt,
            instant,
          );
          const skipReason = this.#skipReason(current);
          if (skipReason) {
            this.#store.skipOccurrences(
              current,
              dueAt,
              occurrence.scheduledFor,
              occurrence.nextRunAt,
              skipReason,
            );
            return null;
          }
          this.#store.advanceTrigger(
            due.routine.id,
            due.triggerId,
            occurrence.nextRunAt.toISOString(),
          );
          return { routine: current, scheduledFor: occurrence.scheduledFor.toISOString() };
        });
        if (!fire) continue;
        yield* this.#fire(fire.routine, due.triggerId, fire.scheduledFor);
      }
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          for (const channelId of changed) this.#host.changed(channelId);
        }),
      ),
    );
  });

  readonly resumePendingRuns = Effect.fn("ChannelRoutines.resumePendingRuns")(function* (
    this: ChannelRoutines,
  ) {
    const service = this.#host.service();
    const excluded = service.store.archivedIds();
    const pending = yield* step(() => this.#store.pendingRuns());
    for (const run of pending) {
      if (excluded.has(run.channelId) || !service.store.exists(run.channelId)) {
        yield* step(() => this.#settle(run, { status: "cancelled", error: null }));
        continue;
      }
      const request = yield* step(() =>
        run.requestMessageId ? run : this.#store.attachRequest(run.id, this.#host.randomUuid()),
      );
      yield* this.#issue(request);
    }
  });

  reconcile(channelId: string): void {
    try {
      const service = this.#host.service();
      const exists = service.store.exists(channelId);
      const tasks = exists ? service.store.tasks(channelId) : [];
      const assignments = exists ? service.store.assignments(channelId) : [];
      const live = [
        ...new Set(
          tasks
            .filter((task) => task.state != "completed" && task.state != "cancelled")
            .map((task) => task.requestMessageId),
        ),
      ];
      let changed = false;
      for (const run of [
        ...this.#store.openRuns(channelId),
        ...this.#store.failedRunsForRequests(channelId, live),
      ]) {
        if (!run.requestMessageId) continue;
        if (exists && !service.committed(this.#actor(run).id, this.#operationId(run))) continue;
        const requestId = run.requestMessageId;
        const owned = tasks.filter((task) => task.requestMessageId == requestId);
        const hasAssignment = assignments.some(
          (assignment) =>
            owned.some((task) => task.id == assignment.taskId) &&
            (assignment.state == "queued" ||
              assignment.state == "starting" ||
              assignment.state == "running"),
        );
        changed = this.#settle(run, channelRunStatusForTasks(owned, hasAssignment)) || changed;
      }
      if (changed) this.#host.changed(channelId);
    } catch (error) {
      this.#host.logError(`Channel ${channelId} could not reconcile its routines.`, error);
    }
  }

  reconcileAll(): void {
    for (const channelId of this.#store.channelsWithOpenRuns()) this.reconcile(channelId);
  }

  #skipReason(routine: ChannelRoutine): string | null {
    if (this.#hasLiveRun(routine.channelId, routine.id))
      return "Skipped: the last run had not finished";
    if (routine.limitPolicy === "skip" && this.#host.usageLimited(routine.channelId)) {
      return "Skipped: usage limit reached";
    }
    return null;
  }

  #hasLiveRun(channelId: string, routineId: string): boolean {
    const requests = new Set(
      this.#store.activeRuns(channelId, routineId).flatMap((run) => run.requestMessageId ?? []),
    );
    if (requests.size == 0) return false;
    return this.#host
      .service()
      .store.tasks(channelId)
      .some(
        (task) =>
          requests.has(task.requestMessageId) &&
          task.state != "completed" &&
          task.state != "cancelled",
      );
  }

  readonly #fire = Effect.fn("ChannelRoutines.fire")(function* (
    this: ChannelRoutines,
    routine: Pick<ChannelRoutine, "id" | "channelId" | "name" | "instruction">,
    triggerId: string | null,
    scheduledFor: string,
  ) {
    const run = yield* step(() => {
      const created = this.#store.createRun(
        routine,
        triggerId,
        triggerId ? "scheduled" : "test",
        scheduledFor,
      );
      return created.requestMessageId
        ? created
        : this.#store.attachRequest(created.id, this.#host.randomUuid());
    });
    return yield* this.#issue(run);
  }, Effect.uninterruptible);

  readonly #issue = Effect.fn("ChannelRoutines.issue")(function* (
    this: ChannelRoutines,
    run: ChannelRoutineRun,
  ) {
    const requestMessageId = run.requestMessageId;
    if (!requestMessageId) {
      return yield* new ChannelRoutineError({
        cause: new Error("The routine run has no request message."),
      });
    }
    const service = this.#host.service();
    const issued = yield* Effect.result(
      service
        .command(
          {
            type: "request",
            operationId: this.#operationId(run),
            channelId: run.channelId,
            text: run.instruction,
            recipientAgentId: null,
            requestMessageId,
            origin: {
              kind: "routine",
              routineId: run.routineId,
              routineName: run.routineName,
              runId: run.id,
            },
          },
          this.#actor(run),
          (queued) => (this.#store.getRecord(run.channelId, run.routineId) ? queued : null),
        )
        .pipe(Effect.mapError((error) => new ChannelRoutineError({ cause: error.cause }))),
    );
    if (!this.#store.getRecord(run.channelId, run.routineId)) {
      yield* step(() => {
        service.withdrawRequests(run.channelId, new Set([requestMessageId]));
        this.#host.changed(run.channelId);
      });
      return run;
    }
    if (Result.isFailure(issued)) {
      const cause = issued.failure.cause;
      return yield* step(() => {
        this.#settle(run, {
          status: "failed",
          error: cause instanceof Error ? cause.message : String(cause),
        });
        this.#host.logError(
          `Channel ${run.channelId} routine ${run.routineId} failed to fire.`,
          cause,
        );
        return this.#store.runForRequest(requestMessageId) ?? run;
      });
    }
    return run;
  }, Effect.uninterruptible);

  #actor(run: ChannelRoutineRun): { id: string; name: string } {
    return { id: `routine:${run.routineId}`, name: run.routineName };
  }

  #operationId(run: ChannelRoutineRun): string {
    return `channel-routine-run:${run.id}`;
  }

  #settle(
    run: ChannelRoutineRun,
    next: { readonly status: ChannelRoutineRunStatus; readonly error: string | null },
  ): boolean {
    if (run.status == next.status && run.error == next.error) return false;
    this.#store.updateRunStatus(run.id, next.status, next.error);
    return true;
  }

  #requireChannel(channelId: string): string {
    if (!this.#host.service().store.exists(channelId)) {
      throw new Error(`No channel ${channelId}.`);
    }
    return channelId;
  }
}

import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotRoutineResultConnectionOption,
  OpenBotRoutineResultDelivery,
  OpenBotRoutineResultDeliveryReason,
  OpenBotRoutineResultDeliveryStatus,
  OpenBotRoutineResultDestination,
  OpenBotRoutineResultDestinationInput,
} from "@t3tools/contracts/openbotRoutineResults";
import { T, useGT, Var } from "gt-react";
import { RotateCwIcon, SendIcon, Trash2Icon } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { reportChannelFailure } from "./ChannelDialog";

const NONE_DESTINATION = "__none__";

interface DestinationEntry {
  readonly key: string;
  readonly input: OpenBotRoutineResultDestinationInput;
  readonly connectionName: string;
  readonly platform: string;
  readonly available: boolean;
}

function destinationKey(choice: {
  readonly connectionId: string;
  readonly placeId: string;
}): string {
  return `${encodeURIComponent(choice.connectionId)}/${encodeURIComponent(choice.placeId)}`;
}

function buildDestinationEntries(
  options: ReadonlyArray<OpenBotRoutineResultConnectionOption>,
  saved: OpenBotRoutineResultDestination | null,
): DestinationEntry[] {
  const offered: DestinationEntry[] = options.flatMap((connection) =>
    connection.places.map((place) => ({
      key: destinationKey({ connectionId: connection.connectionId, placeId: place.id }),
      input: {
        connectionId: connection.connectionId,
        placeId: place.id,
        placeName: place.name,
      },
      connectionName: connection.connectionName,
      platform: connection.platform,
      available: true,
    })),
  );
  if (!saved || offered.some((entry) => entry.key === destinationKey(saved))) {
    return offered;
  }
  return [
    ...offered,
    {
      key: destinationKey(saved),
      input: {
        connectionId: saved.connectionId,
        placeId: saved.placeId,
        placeName: saved.placeName,
      },
      connectionName: saved.connectionName,
      platform: saved.platform,
      available: false,
    },
  ];
}

export function RoutineResultDestinationField(props: {
  readonly environmentId: EnvironmentId;
  readonly agentId: string;
  readonly routineId: string;
  readonly disabled?: boolean | undefined;
  readonly onSavedChange?:
    | ((destination: OpenBotRoutineResultDestination | null) => void)
    | undefined;
}) {
  const gt = useGT();
  const fieldId = useId();
  const toggleId = useId();
  const { environmentId, agentId, routineId } = props;
  const notifySavedChange = useStableCallback(
    (destination: OpenBotRoutineResultDestination | null) => {
      props.onSavedChange?.(destination);
    },
  );
  const runAction = useAtomCommand(serverEnvironment.openbotRoutineResultsAction, {
    reportFailure: false,
  });
  const requestKey = `${environmentId}:${agentId}:${routineId}`;
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly failed: boolean;
    readonly options: ReadonlyArray<OpenBotRoutineResultConnectionOption>;
    readonly saved: OpenBotRoutineResultDestination | null;
  }>({ key: "", failed: false, options: [], saved: null });
  const [saving, setSaving] = useState(false);

  const fetchCurrent = async () => {
    const [optionsResult, destinationResult] = await Promise.all([
      runAction({ environmentId, input: { _tag: "options" } }),
      runAction({
        environmentId,
        input: { _tag: "destination", agentId, routineId },
      }),
    ]);
    if (
      optionsResult._tag === "Success" &&
      optionsResult.value._tag === "options" &&
      destinationResult._tag === "Success" &&
      destinationResult.value._tag === "destination"
    ) {
      return {
        failed: false,
        options: optionsResult.value.connections,
        saved: destinationResult.value.destination,
      };
    }
    return { failed: true, options: [] as const, saved: null };
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads available messaging destinations and the routine's saved result destination from the host
  useEffect(() => {
    let active = true;
    void Promise.all([
      runAction({ environmentId, input: { _tag: "options" } }),
      runAction({
        environmentId,
        input: { _tag: "destination", agentId, routineId },
      }),
    ]).then(([optionsResult, destinationResult]) => {
      if (!active) return;
      if (
        optionsResult._tag === "Success" &&
        optionsResult.value._tag === "options" &&
        destinationResult._tag === "Success" &&
        destinationResult.value._tag === "destination"
      ) {
        setLoaded({
          key: requestKey,
          failed: false,
          options: optionsResult.value.connections,
          saved: destinationResult.value.destination,
        });
        notifySavedChange(destinationResult.value.destination);
      } else {
        setLoaded({ key: requestKey, failed: true, options: [], saved: null });
      }
    });
    return () => {
      active = false;
    };
  }, [environmentId, agentId, routineId, requestKey, runAction, notifySavedChange]);

  const loading = loaded.key !== requestKey;
  const loadFailed = !loading && loaded.failed;
  const options = loading ? [] : loaded.options;
  const saved = loading ? null : loaded.saved;

  const retryLoad = async () => {
    setLoaded((current) => ({ ...current, key: "", failed: false }));
    const next = await fetchCurrent();
    setLoaded({ key: requestKey, ...next });
    if (!next.failed) notifySavedChange(next.saved);
  };

  const entries = buildDestinationEntries(options, saved);
  const selectedKey = saved ? destinationKey(saved) : NONE_DESTINATION;
  const failedConnections = options.filter((connection) => connection.placesFailed);

  const labelForKey = (key: string) => {
    if (key === NONE_DESTINATION) return gt`Only this chat`;
    const entry = entries.find((candidate) => candidate.key === key);
    if (!entry) return gt`Only this chat`;
    const placeLabel = `${entry.connectionName} · ${entry.input.placeName}`;
    return entry.available ? placeLabel : gt`${{ place: placeLabel }} (off)`;
  };

  const persistDestination = async (next: OpenBotRoutineResultDestinationInput | null) => {
    if (props.disabled || saving) return;
    setSaving(true);
    const result = await runAction({
      environmentId,
      input: {
        _tag: "setDestination",
        agentId,
        routineId,
        destination: next,
      },
    }).finally(() => setSaving(false));
    if (result._tag !== "Success" || result.value._tag !== "destination") {
      reportChannelFailure(gt`Could not update the routine result destination.`, result);
      return;
    }
    const nextDestination = result.value.destination;
    setLoaded((current) => ({ ...current, saved: nextDestination }));
    notifySavedChange(nextDestination);
  };

  if (loading) {
    return (
      <p className="text-xs text-muted-foreground" role="status">
        <T>Loading result destinations…</T>
      </p>
    );
  }

  if (loadFailed) {
    return (
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span role="alert">
          <T>Could not load the messaging places.</T>
        </span>
        <Button type="button" size="xs" variant="outline" onClick={() => void retryLoad()}>
          <T>Retry</T>
        </Button>
      </div>
    );
  }

  const firstAvailable = entries.find((entry) => entry.available) ?? null;

  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={fieldId}>
          <T>Send answers to</T>
        </Label>
        {saved !== null ? (
          <div className="flex items-center gap-1.5">
            <Switch
              id={toggleId}
              aria-label={gt`Deliver routine results externally`}
              checked
              disabled={props.disabled || saving}
              onCheckedChange={(checked) => {
                if (!checked) void persistDestination(null);
              }}
            />
            <Button
              type="button"
              size="icon-xs"
              variant="ghost"
              disabled={props.disabled || saving}
              aria-label={gt`Remove result destination`}
              onClick={() => void persistDestination(null)}
            >
              <Trash2Icon aria-hidden />
            </Button>
          </div>
        ) : firstAvailable ? (
          <Switch
            id={toggleId}
            aria-label={gt`Deliver routine results externally`}
            checked={false}
            disabled={props.disabled || saving}
            onCheckedChange={(checked) => {
              if (checked) void persistDestination(firstAvailable.input);
            }}
          />
        ) : null}
      </div>
      <Select
        value={selectedKey}
        disabled={props.disabled || saving}
        onValueChange={(value) => {
          if (!value || value === selectedKey) return;
          if (value === NONE_DESTINATION) {
            void persistDestination(null);
            return;
          }
          const matched = entries.find((candidate) => candidate.key === value);
          if (matched) void persistDestination(matched.input);
        }}
      >
        <SelectTrigger id={fieldId} size="sm" aria-label={gt`Send answers to`}>
          <SelectValue>{(value: string) => labelForKey(value)}</SelectValue>
        </SelectTrigger>
        <SelectPopup align="start" alignItemWithTrigger={false}>
          <SelectItem value={NONE_DESTINATION}>{gt`Only this chat`}</SelectItem>
          {entries.map((entry) => (
            <SelectItem key={entry.key} value={entry.key}>
              {labelForKey(entry.key)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
      {entries.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>
            Connect Telegram, Discord, Slack, or WhatsApp in Integrations to deliver routine answers
            outside this chat.
          </T>
        </p>
      ) : null}
      {failedConnections.map((connection) => (
        <p key={connection.connectionId} className="text-xs text-muted-foreground">
          <T>
            Could not load the places of <Var>{connection.connectionName}</Var>.
          </T>
        </p>
      ))}
    </div>
  );
}

export function RoutineResultDestinationSection(props: {
  readonly environmentId: EnvironmentId;
  readonly agentId: string;
  readonly routineId: string;
  readonly disabled?: boolean | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<OpenBotRoutineResultDestination | null | undefined>(undefined);

  return (
    <details
      className="text-xs"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary className="flex cursor-pointer items-center gap-1.5 font-medium">
        <SendIcon aria-hidden className="size-3 text-muted-foreground" />
        <span>
          <T>Result destinations</T>
        </span>
        {saved !== undefined ? (
          <Badge size="sm" variant={saved ? "secondary" : "outline"}>
            {saved ? `${saved.connectionName} · ${saved.placeName}` : <T>Only this chat</T>}
          </Badge>
        ) : null}
      </summary>
      {open ? (
        <div className="mt-2 rounded-lg bg-muted/40 p-3">
          <RoutineResultDestinationField
            environmentId={props.environmentId}
            agentId={props.agentId}
            routineId={props.routineId}
            disabled={props.disabled}
            onSavedChange={setSaved}
          />
        </div>
      ) : null}
    </details>
  );
}

function useDeliveryStatusLabel() {
  const gt = useGT();
  return (status: OpenBotRoutineResultDeliveryStatus, place: string) => {
    switch (status) {
      case "pending":
        return gt`Waiting to send to ${{ place }}`;
      case "sending":
        return gt`Sending to ${{ place }}`;
      case "sent":
        return gt`Sent to ${{ place }}`;
      case "failed":
        return gt`Not sent to ${{ place }}`;
      case "uncertain":
        return gt`May be incomplete in ${{ place }}`;
    }
  };
}

function useDeliveryReasonLabel() {
  const gt = useGT();
  return (reason: OpenBotRoutineResultDeliveryReason) => {
    switch (reason) {
      case "expired":
        return gt`the connection was off for a day`;
      case "connection-gone":
        return gt`the connection is off or removed`;
      case "refused":
        return gt`cannot post in this place`;
      case "send-failed":
        return gt`the platform did not accept it`;
      case "restart":
        return gt`the server stopped during the send`;
      case "stopped":
        return gt`sending to this place was turned off`;
    }
  };
}

export function useRoutineDeliveries(props: {
  readonly enabled: boolean;
  readonly environmentId: EnvironmentId;
  readonly agentId: string | null;
  readonly routineId: string;
}) {
  const gt = useGT();
  const { enabled, environmentId, agentId, routineId } = props;
  const runAction = useAtomCommand(serverEnvironment.openbotRoutineResultsAction, {
    reportFailure: false,
  });
  const deliveryKey = enabled && agentId ? `${environmentId}:${agentId}:${routineId}` : "";
  const [loaded, setLoaded] = useState<{
    readonly key: string;
    readonly items: ReadonlyArray<OpenBotRoutineResultDelivery>;
  }>({ key: "", items: [] });
  const [resendingRunId, setResendingRunId] = useState<string | null>(null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads delivery statuses for recent runs of a bot routine
  useEffect(() => {
    if (!enabled || !agentId) return;
    let active = true;
    void runAction({
      environmentId,
      input: { _tag: "deliveries", agentId, routineId },
    }).then((result) => {
      if (!active) return;
      if (result._tag === "Success" && result.value._tag === "deliveries") {
        setLoaded({ key: deliveryKey, items: result.value.deliveries });
      }
    });
    return () => {
      active = false;
    };
  }, [enabled, environmentId, agentId, routineId, deliveryKey, runAction]);

  const resend = async (runId: string) => {
    if (!enabled || !agentId || resendingRunId !== null) return;
    setResendingRunId(runId);
    const result = await runAction({
      environmentId,
      input: { _tag: "resend", agentId, runId },
    }).finally(() => setResendingRunId(null));
    if (result._tag !== "Success") {
      reportChannelFailure(gt`Could not send the answer again.`, result);
      return;
    }
    const refreshed = await runAction({
      environmentId,
      input: { _tag: "deliveries", agentId, routineId },
    });
    if (refreshed._tag === "Success" && refreshed.value._tag === "deliveries") {
      setLoaded({ key: deliveryKey, items: refreshed.value.deliveries });
    }
  };

  const visibleDeliveries = deliveryKey !== "" && loaded.key === deliveryKey ? loaded.items : [];

  return {
    byRunId: new Map(visibleDeliveries.map((delivery) => [delivery.runId, delivery])),
    resendingRunId,
    resend,
  };
}

export function RoutineDeliveryRow(props: {
  readonly delivery: OpenBotRoutineResultDelivery;
  readonly resending: boolean;
  readonly onResend: (runId: string) => void;
}) {
  const statusLabel = useDeliveryStatusLabel();
  const reasonLabel = useDeliveryReasonLabel();
  const { delivery } = props;
  const statusText = statusLabel(delivery.status, delivery.destination.placeName);
  const text = delivery.reason ? `${statusText}: ${reasonLabel(delivery.reason)}` : statusText;
  const canResend = delivery.status === "failed" || delivery.status === "uncertain";

  return (
    <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
      <span className={delivery.status === "failed" ? "text-destructive" : undefined}>{text}</span>
      {canResend ? (
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={props.resending}
          onClick={() => props.onResend(delivery.runId)}
        >
          <RotateCwIcon aria-hidden />
          {props.resending ? <T>Sending…</T> : <T>Send again</T>}
        </Button>
      ) : null}
    </div>
  );
}

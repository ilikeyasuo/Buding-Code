import { T, useGT } from "gt-react";
import { HeartPulseIcon } from "lucide-react";
import { useState } from "react";

import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { OpenBotChatCard } from "./OpenBotChatCard";

const HEALTH_TYPE_LABELS: Readonly<Record<string, string>> = {
  steps: "Steps",
  distance: "Distance",
  activeEnergy: "Active energy",
  heartRate: "Heart rate",
  restingHeartRate: "Resting heart rate",
  heartRateVariability: "Heart rate variability",
  sleep: "Sleep",
  workouts: "Workouts",
  weight: "Weight",
  bodyFat: "Body fat",
  water: "Water",
  caffeine: "Caffeine",
  dietaryEnergy: "Dietary energy",
  protein: "Protein",
  carbohydrates: "Carbohydrates",
  fat: "Fat",
  mindfulMinutes: "Mindful minutes",
};

export interface OpenBotHealthRequestCardData {
  readonly kind: "health-request";
  readonly requestId?: string | undefined;
  readonly title?: string | undefined;
  readonly action: string;
  readonly types: ReadonlyArray<string>;
  readonly status?: string | undefined;
  readonly outcome?: string | undefined;
  readonly error?: string | undefined;
}

export interface HealthRequestCardProps {
  readonly data: OpenBotHealthRequestCardData;
  readonly busy?: boolean | undefined;
  readonly onDecline?: (() => Promise<void> | void) | undefined;
  readonly onReply?: ((replyText: string) => Promise<boolean> | boolean) | undefined;
}

export function formatHealthTypeLabel(type: string): string {
  // Per global rule: unknown enum values display their raw text without fallback.
  return HEALTH_TYPE_LABELS[type] ?? type;
}

export function HealthRequestCard({
  data,
  busy = false,
  onDecline,
  onReply,
}: HealthRequestCardProps) {
  const gt = useGT();
  const [declining, setDeclining] = useState(false);
  const [declinedLocal, setDeclinedLocal] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const effectiveStatus = declinedLocal ? "declined" : data.status;
  const isRead = data.action === "read";
  const isPending = effectiveStatus === "pending";
  const formattedTypes = data.types.map(formatHealthTypeLabel);

  const handleDecline = async () => {
    if (busy || declining || !isPending) return;
    setDeclining(true);
    setLocalError(null);
    let ok = true;
    if (onDecline) {
      await Promise.resolve(onDecline()).catch((cause: unknown) => {
        ok = false;
        setLocalError(cause instanceof Error ? cause.message : gt`Failed to decline request.`);
      });
    } else if (onReply) {
      const sent = await Promise.resolve(
        onReply(
          `Declined health ${data.action} request${data.requestId ? ` (${data.requestId})` : ""}.`,
        ),
      ).catch(() => false);
      if (!sent) {
        ok = false;
        setLocalError(gt`Failed to send decline.`);
      }
    }
    setDeclining(false);
    if (ok) setDeclinedLocal(true);
  };

  const statusObj =
    localError || data.error
      ? ({ kind: "error", text: localError ?? data.error ?? "" } as const)
      : busy || declining
        ? ({ kind: "busy", text: gt`Updating…` } as const)
        : data.outcome
          ? ({ kind: "done", text: data.outcome } as const)
          : effectiveStatus === "declined"
            ? ({ kind: "note", text: gt`Declined` } as const)
            : undefined;

  const badgeVariant =
    effectiveStatus === "submitted" || effectiveStatus === "completed"
      ? "success"
      : effectiveStatus === "declined" || effectiveStatus === "expired"
        ? "secondary"
        : effectiveStatus === "error"
          ? "error"
          : "info";

  return (
    <OpenBotChatCard
      icon={<HeartPulseIcon className="size-4" />}
      eyebrow={<T>Health data</T>}
      title={data.title ?? ""}
      subtitle={formattedTypes.length > 0 ? formattedTypes.join(", ") : undefined}
      headerActions={
        effectiveStatus ? (
          <Badge size="sm" variant={badgeVariant}>
            {effectiveStatus}
          </Badge>
        ) : undefined
      }
      status={statusObj}
    >
      {formattedTypes.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {formattedTypes.map((label) => (
            <Badge key={label} size="sm" variant="outline">
              {label}
            </Badge>
          ))}
        </div>
      ) : null}

      {isPending ? (
        <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
          <p className="text-xs text-muted-foreground">
            {isRead ? (
              <T>Approve this health read request on your paired phone.</T>
            ) : data.action === "write" ? (
              <T>Approve saving these health entries on your paired phone.</T>
            ) : (
              data.action
            )}
          </p>
          {onDecline || onReply ? (
            <Button
              type="button"
              size="xs"
              variant="secondary"
              disabled={busy || declining}
              onClick={() => void handleDecline()}
            >
              {isRead ? <T>Decline</T> : <T>Decline save</T>}
            </Button>
          ) : null}
        </div>
      ) : null}
    </OpenBotChatCard>
  );
}

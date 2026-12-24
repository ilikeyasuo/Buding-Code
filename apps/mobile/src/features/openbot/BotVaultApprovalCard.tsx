import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotVaultItemSummary,
  OpenBotVaultSecretRequest,
} from "@t3tools/contracts/openbotVault";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useMessages } from "gt-react-native";
import { useState } from "react";
import { TextInput, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { reportOpenBotFailure } from "./openbotHelpers";

interface SecretRequestDraft {
  readonly itemId: string;
  readonly manualUsername: string;
  readonly manualSecret: string;
  readonly saveToVault: boolean;
}

const titleOf = (item: OpenBotVaultItemSummary): string => {
  switch (item.kind) {
    case "login":
      return item.website;
    case "card":
      return item.label || item.nameOnCard || `•••• ${item.last4}`;
    case "contact":
      return item.label || item.fullName || item.email;
    case "apiKey":
      return item.name;
  }
};

const matchingItemsForRequest = (
  request: OpenBotVaultSecretRequest,
  items: readonly OpenBotVaultItemSummary[],
): readonly OpenBotVaultItemSummary[] => {
  switch (request.kind) {
    case "login":
      return items.filter((item) => item.kind === "login");
    case "card":
      return items.filter((item) => item.kind === "card");
    case "apiKey":
      return items.filter((item) => item.kind === "apiKey");
    case "vaultItem":
      return items;
  }
};

export function BotVaultApprovalCard({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const m = useMessages();
  const snapshotResult = useAtomValue(serverEnvironment.openbotVault({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotVaultAction.permissionAtom(environmentId),
  );
  const runAction = useAtomCommand(serverEnvironment.openbotVaultAction, {
    label: "vault secret request",
    // The failure cause holds the command payload; keep manual secrets out of the console.
    reportFailure: false,
    reportDefect: false,
  });
  const [drafts, setDrafts] = useState<Record<string, SecretRequestDraft>>({});
  const [submittingId, setSubmittingId] = useState<string | null>(null);

  if (!AsyncResult.isSuccess(snapshotResult)) return null;

  const snapshot = snapshotResult.value;
  const pending = snapshot.pendingSecretRequests.filter((request) => request.status === "pending");
  if (pending.length === 0) return null;

  const draftFor = (req: OpenBotVaultSecretRequest): SecretRequestDraft =>
    drafts[req.id] ?? {
      itemId: req.itemId ?? "",
      manualUsername: "",
      manualSecret: "",
      saveToVault: false,
    };

  const updateDraft = (req: OpenBotVaultSecretRequest, patch: Partial<SecretRequestDraft>) => {
    setDrafts((current) => {
      const base = current[req.id] ?? {
        itemId: req.itemId ?? "",
        manualUsername: "",
        manualSecret: "",
        saveToVault: false,
      };
      return { ...current, [req.id]: { ...base, ...patch } };
    });
  };

  const respond = async (req: OpenBotVaultSecretRequest, approved: boolean) => {
    const reqDraft = draftFor(req);
    setSubmittingId(req.id);
    const result = await runAction({
      environmentId,
      input: approved
        ? {
            _tag: "respondSecretRequest",
            requestId: req.id,
            approved: true,
            ...(reqDraft.itemId ? { itemId: reqDraft.itemId } : {}),
            ...(!reqDraft.itemId && reqDraft.manualSecret
              ? { manualSecret: reqDraft.manualSecret }
              : {}),
            ...(!reqDraft.itemId && reqDraft.manualUsername
              ? { manualUsername: reqDraft.manualUsername }
              : {}),
            ...(!reqDraft.itemId && reqDraft.saveToVault ? { saveToVault: true } : {}),
          }
        : {
            _tag: "respondSecretRequest",
            requestId: req.id,
            approved: false,
          },
    });
    setSubmittingId(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Vault")), result);
      return;
    }
    setDrafts((current) => {
      const next = { ...current };
      delete next[req.id];
      return next;
    });
  };

  return (
    <View className="mx-4 my-2 gap-2.5 rounded-xl border border-border bg-card p-3">
      <View className="gap-0.5">
        <Text className="text-sm font-semibold text-foreground">
          {pending.length > 1
            ? `${m(msg("Vault approval requested"))} (${pending.length})`
            : m(msg("Vault approval requested"))}
        </Text>
        <Text className="text-xs text-foreground-muted">
          {m(msg("Filled directly into the browser without exposing plaintext to the bot."))}
        </Text>
      </View>

      {pending.map((req) => {
        const reqDraft = draftFor(req);
        const matching = matchingItemsForRequest(req, snapshot.items);
        const hasSelectedItem = matching.some((item) => item.id === reqDraft.itemId);
        const useManual = req.kind !== "card" && !hasSelectedItem;
        const busy = submittingId !== null;
        const canApprove =
          canManage &&
          !busy &&
          (hasSelectedItem || (req.kind !== "card" && reqDraft.manualSecret.trim().length > 0));

        return (
          <View key={req.id} className="gap-2 border-t border-border pt-2">
            <View className="gap-0.5">
              <Text className="text-sm font-medium text-foreground">
                {req.label} · {req.kind} · {req.agentId}
              </Text>
              {req.website ? (
                <Text className="text-xs text-foreground-muted">{req.website}</Text>
              ) : null}
              {req.reason ? (
                <Text className="text-xs text-foreground-muted">{req.reason}</Text>
              ) : null}
              {req.fields.length > 0 ? (
                <Text className="text-xs text-foreground-muted">
                  {m(msg("Fields:"))} {req.fields.join(", ")}
                </Text>
              ) : null}
            </View>

            {matching.length > 0 ? (
              <View className="flex-row flex-wrap gap-1.5">
                {req.kind !== "card" ? (
                  <Button
                    size="compact"
                    tone={!hasSelectedItem ? "primary" : "secondary"}
                    label={m(msg("One-time"))}
                    disabled={!canManage || busy}
                    onPress={() => updateDraft(req, { itemId: "" })}
                  />
                ) : null}
                {matching.map((item) => (
                  <Button
                    key={item.id}
                    size="compact"
                    tone={reqDraft.itemId === item.id ? "primary" : "secondary"}
                    label={titleOf(item)}
                    disabled={!canManage || busy}
                    onPress={() => updateDraft(req, { itemId: item.id })}
                  />
                ))}
              </View>
            ) : req.kind === "card" ? (
              <Text className="text-xs text-foreground-muted">
                {m(
                  msg("No saved cards are in Vault yet. Add a card in Vault settings to approve."),
                )}
              </Text>
            ) : null}

            {useManual ? (
              <View className="gap-2">
                {req.kind === "login" ? (
                  <TextInput
                    editable={canManage && !busy}
                    className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                    value={reqDraft.manualUsername}
                    onChangeText={(text) => updateDraft(req, { manualUsername: text })}
                    placeholder={m(msg("Username or email (optional)"))}
                  />
                ) : null}
                <TextInput
                  editable={canManage && !busy}
                  className="rounded-lg border border-border px-3 py-2 text-sm text-foreground"
                  value={reqDraft.manualSecret}
                  onChangeText={(text) => updateDraft(req, { manualSecret: text })}
                  secureTextEntry
                  placeholder={
                    req.kind === "login"
                      ? m(msg("One-time password"))
                      : m(msg("One-time secret value"))
                  }
                />
                <Button
                  size="compact"
                  tone={reqDraft.saveToVault ? "primary" : "secondary"}
                  disabled={!canManage || busy}
                  label={
                    reqDraft.saveToVault
                      ? m(msg("Save to Vault: On"))
                      : m(msg("Save to Vault: Off"))
                  }
                  onPress={() => updateDraft(req, { saveToVault: !reqDraft.saveToVault })}
                />
              </View>
            ) : null}

            <View className="flex-row justify-end gap-2">
              <Button
                size="compact"
                tone="danger"
                label={m(msg("Deny"))}
                disabled={!canManage || busy}
                onPress={() => void respond(req, false)}
              />
              <Button
                size="compact"
                tone="primary"
                label={m(msg("Approve & Fill"))}
                disabled={!canApprove}
                onPress={() => void respond(req, true)}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

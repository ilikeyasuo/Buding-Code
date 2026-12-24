import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  OpenBotVaultItemSummary,
  OpenBotVaultSecretRequest,
} from "@t3tools/contracts/openbotVault";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { Text, TextInput, View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Button } from "../../ui/Button.tsx";
import { useTheme } from "../../ui/theme.ts";
import { reportOpenBotFailure } from "./openbotHelpers.ts";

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
  const theme = useTheme();
  const snapshotResult = useAtomValue(serverEnvironment.openbotVault({ environmentId, input: {} }));
  const canManage = useAtomValue(
    serverEnvironment.openbotVaultAction.permissionAtom(environmentId),
  );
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
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.openbotVaultAction,
      {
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
      },
      {
        label: "vault secret request",
        // The failure cause holds the command payload; keep manual secrets out of the console.
        reportFailure: false,
        reportDefect: false,
      },
    );
    setSubmittingId(null);
    if (result._tag !== "Success") {
      reportOpenBotFailure(m(msg("Vault")), result, m);
      return;
    }
    setDrafts((current) => {
      const next = { ...current };
      delete next[req.id];
      return next;
    });
  };

  return (
    <View
      layout={{
        marginLeft: 16,
        marginRight: 16,
        marginTop: 8,
        marginBottom: 8,
        padding: 12,
        gap: 10,
        borderWidth: 1,
      }}
      style={{
        background: theme.card,
        borderColor: theme.border,
        cornerRadius: 12,
      }}
    >
      <View layout={{ gap: 2 }}>
        <Text fontSize={14} fontWeight="semibold" color={theme.foreground}>
          {pending.length > 1
            ? `${m(msg("Vault approval requested"))} (${pending.length})`
            : m(msg("Vault approval requested"))}
        </Text>
        <Text fontSize={12} color={theme.secondary}>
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
          <View key={req.id} layout={{ gap: 8 }}>
            <View layout={{ gap: 2 }}>
              <Text fontSize={13} fontWeight="medium" color={theme.foreground}>
                {`${req.label} · ${req.kind} · ${req.agentId}`}
              </Text>
              {req.website ? (
                <Text fontSize={12} color={theme.secondary}>
                  {req.website}
                </Text>
              ) : null}
              {req.reason ? (
                <Text fontSize={12} color={theme.secondary}>
                  {req.reason}
                </Text>
              ) : null}
              {req.fields.length > 0 ? (
                <Text fontSize={12} color={theme.secondary}>
                  {`${m(msg("Fields:"))} ${req.fields.join(", ")}`}
                </Text>
              ) : null}
            </View>

            {matching.length > 0 ? (
              <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                {req.kind !== "card" ? (
                  <Button
                    compact
                    tone={!hasSelectedItem ? "primary" : "secondary"}
                    label={m(msg("One-time"))}
                    disabled={!canManage || busy}
                    onPress={() => updateDraft(req, { itemId: "" })}
                  />
                ) : null}
                {matching.map((item) => (
                  <Button
                    key={item.id}
                    compact
                    tone={reqDraft.itemId === item.id ? "primary" : "secondary"}
                    label={titleOf(item)}
                    disabled={!canManage || busy}
                    onPress={() => updateDraft(req, { itemId: item.id })}
                  />
                ))}
              </View>
            ) : req.kind === "card" ? (
              <Text fontSize={12} color={theme.secondary}>
                {m(
                  msg("No saved cards are in Vault yet. Add a card in Vault settings to approve."),
                )}
              </Text>
            ) : null}

            {useManual ? (
              <View layout={{ gap: 6 }}>
                {req.kind === "login" ? (
                  <TextInput
                    defaultValue={reqDraft.manualUsername}
                    onTextChanged={(event) => updateDraft(req, { manualUsername: event.text })}
                    placeholder={m(msg("Username or email (optional)"))}
                    layout={{ minHeight: 34 }}
                  />
                ) : null}
                <TextInput
                  defaultValue={reqDraft.manualSecret}
                  onTextChanged={(event) => updateDraft(req, { manualSecret: event.text })}
                  placeholder={
                    req.kind === "login"
                      ? m(msg("One-time password"))
                      : m(msg("One-time secret value"))
                  }
                  layout={{ minHeight: 34 }}
                />
                <Button
                  compact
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

            <View layout={{ flexDirection: "row", justifyContent: "flex-end", gap: 8 }}>
              <Button
                compact
                tone="danger"
                label={m(msg("Deny"))}
                disabled={!canManage || busy}
                onPress={() => void respond(req, false)}
              />
              <Button
                compact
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

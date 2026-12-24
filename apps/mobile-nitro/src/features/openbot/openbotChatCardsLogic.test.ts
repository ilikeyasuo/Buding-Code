import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { parseOpenBotMessageCards } from "@t3tools/shared/openbotChatCards";
import { describe, expect, it } from "vite-plus/test";

import {
  describeNearPaymentRecord,
  displayMcpAddress,
  nearTransactionUrl,
  resolveCreditsHoldPrimaryAction,
  resolveMcpSignInTarget,
  safeExternalHttpUrl,
} from "./openbotChatCardsLogic.ts";

const ENV_ID = EnvironmentId.make("env-local");

describe("openbotChatCardsLogic (mobile-nitro)", () => {
  it("parses and evaluates credits-hold cards for balance, own credits, and agentsOff", () => {
    const markdown = [
      "Hold on:",
      "```openbot-card",
      JSON.stringify({
        kind: "credits-hold",
        reason: "balance",
        cost: 25,
        balance: 10,
        own: 40,
        images: 2,
      }),
      "```",
    ].join("\n");
    const parsed = parseOpenBotMessageCards(markdown);
    expect(parsed.cards).toHaveLength(1);
    const card = parsed.cards[0];
    expect(card?.kind).toBe("credits-hold");
    if (card?.kind === "credits-hold") {
      expect(resolveCreditsHoldPrimaryAction(card)).toBe("use-own");
      expect(resolveCreditsHoldPrimaryAction({ ...card, own: 5 })).toBe("buy-credits");
      expect(
        resolveCreditsHoldPrimaryAction({
          kind: "credits-hold",
          reason: "agentsOff",
          cost: 10,
          canEnable: true,
        }),
      ).toBe("turn-on");
      expect(
        resolveCreditsHoldPrimaryAction({
          kind: "credits-hold",
          reason: "agentsOff",
          cost: 10,
          canEnable: false,
        }),
      ).toBe("none");
    }
  });

  it("parses and resolves mcp-sign-in cards with safe external URLs and extensions fallback", () => {
    const markdown = [
      "Sign in needed:",
      "```openbot-card",
      JSON.stringify({
        kind: "mcp-sign-in",
        mcpServerId: "srv-1",
        name: "Linear MCP",
        url: "https://mcp.linear.app/sse?token=secret",
        signInUrl: "https://linear.app/oauth/authorize?client=1",
        signedIn: false,
        note: "Authorize Linear to read issues.",
      }),
      "```",
    ].join("\n");
    const parsed = parseOpenBotMessageCards(markdown);
    expect(parsed.cards).toHaveLength(1);
    const card = parsed.cards[0];
    expect(card?.kind).toBe("mcp-sign-in");
    if (card?.kind === "mcp-sign-in") {
      expect(displayMcpAddress(card.url)).toBe("https://mcp.linear.app/sse");
      expect(resolveMcpSignInTarget(ENV_ID, card)).toBe(
        "https://linear.app/oauth/authorize?client=1",
      );
      expect(resolveMcpSignInTarget(ENV_ID, { ...card, signInUrl: "javascript:alert(1)" })).toBe(
        "openbot://sections/env-local/extensions",
      );
      expect(safeExternalHttpUrl("ftp://example.com")).toBeNull();
    }
  });

  it("parses and describes near-payment-record cards across paid, sending, and failed states", () => {
    const markdown = [
      "Receipt:",
      "```openbot-card",
      JSON.stringify({
        kind: "near-payment-record",
        state: "paid",
        amount: "1.25",
        symbol: "NEAR",
        domain: "api.example.com",
        reason: "API quota top-up",
        automatic: true,
        transactionHash: "9xAbC123",
      }),
      "```",
    ].join("\n");
    const parsed = parseOpenBotMessageCards(markdown);
    expect(parsed.cards).toHaveLength(1);
    const card = parsed.cards[0];
    expect(card?.kind).toBe("near-payment-record");
    if (card?.kind === "near-payment-record") {
      expect(describeNearPaymentRecord(card)).toEqual({
        formattedAmount: "1.25 NEAR",
        transactionUrl: nearTransactionUrl("9xAbC123"),
        subtitle: "api.example.com · API quota top-up",
        danger: false,
      });
      expect(describeNearPaymentRecord({ ...card, state: "failed" })).toEqual({
        formattedAmount: "1.25 NEAR",
        transactionUrl: null,
        subtitle: "api.example.com · API quota top-up",
        danger: true,
      });
    }
  });
});

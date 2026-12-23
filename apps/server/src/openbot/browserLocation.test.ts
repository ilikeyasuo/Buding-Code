import { describe, expect, it, vi } from "vite-plus/test";

import {
  BrowserLocationRequests,
  EVERY_LOCATION_OWNER,
  alwaysLocationKey,
  locationOrigin,
  locationOwner,
} from "./browserLocation.ts";

describe("browserLocation", () => {
  it("derives location owners and HTTP(S) origins", () => {
    expect(locationOwner({ ownerAgentId: "bot-1", ownerThreadId: "t-1" })).toBe("agent:bot-1");
    expect(locationOwner({ ownerAgentId: null, ownerThreadId: "t-1" })).toBe("thread:t-1");
    expect(locationOwner({ ownerAgentId: null, ownerThreadId: null })).toBeNull();

    expect(locationOrigin("https://maps.example.com/place?q=1")).toBe("https://maps.example.com");
    expect(locationOrigin("http://localhost:3000/test")).toBe("http://localhost:3000");
    expect(locationOrigin("about:blank")).toBeNull();
    expect(locationOrigin("file:///tmp/index.html")).toBeNull();
    expect(locationOrigin("not-a-url")).toBeNull();
    expect(alwaysLocationKey("agent:bot-1", "https://maps.example.com")).toBe(
      "agent:bot-1\nhttps://maps.example.com",
    );
  });

  it("coalesces concurrent requests for the same origin and caches single-origin decisions", () => {
    const changed = vi.fn();
    const requests = new BrowserLocationRequests(changed);
    const answers: boolean[] = [];

    requests.ask("tab-1", "agent:a1", "https://maps.example.com", (granted) =>
      answers.push(granted),
    );
    const req = requests.request("tab-1");
    expect(req).toMatchObject({
      origin: "https://maps.example.com",
      permission: "geolocation",
    });
    expect(changed).toHaveBeenCalledTimes(1);

    // Second ask for same origin joins the pending request without creating a new one.
    requests.ask("tab-1", "agent:a1", "https://maps.example.com", (granted) =>
      answers.push(granted),
    );
    expect(requests.request("tab-1")?.id).toBe(req!.id);
    expect(changed).toHaveBeenCalledTimes(1);

    expect(requests.pendingOrigin("tab-1", req!.id)).toBe("https://maps.example.com");
    expect(requests.decide("tab-1", req!.id, true)).toBe(true);
    expect(answers).toEqual([true, true]);
    expect(requests.request("tab-1")).toBeUndefined();
    expect(requests.allowed("tab-1", "agent:a1", "https://maps.example.com")).toBe(true);

    // Subsequent ask for the same origin resolves synchronously from the cached decision.
    requests.ask("tab-1", "agent:a1", "https://maps.example.com", (granted) =>
      answers.push(granted),
    );
    expect(answers).toEqual([true, true, true]);
  });

  it("propagates always-allow decisions across tabs of the matching owner and clears prior denials", () => {
    const changed = vi.fn();
    const requests = new BrowserLocationRequests(changed);
    const results: Array<{ tab: string; granted: boolean }> = [];

    // Deny tab-2 first for the origin.
    requests.ask("tab-2", "agent:a1", "https://weather.example.com", (granted) =>
      results.push({ tab: "tab-2-first", granted }),
    );
    const req2 = requests.request("tab-2")!;
    requests.decide("tab-2", req2.id, false);
    expect(requests.allowed("tab-2", "agent:a1", "https://weather.example.com")).toBe(false);

    // Open pending requests on tab-1 (same owner), tab-3 (same owner), and tab-4 (other owner).
    requests.ask("tab-1", "agent:a1", "https://weather.example.com", (granted) =>
      results.push({ tab: "tab-1", granted }),
    );
    requests.ask("tab-3", "agent:a1", "https://weather.example.com", (granted) =>
      results.push({ tab: "tab-3", granted }),
    );
    requests.ask("tab-4", "agent:other", "https://weather.example.com", (granted) =>
      results.push({ tab: "tab-4", granted }),
    );

    const req1 = requests.request("tab-1")!;
    expect(requests.decide("tab-1", req1.id, true, "agent:a1")).toBe(true);
    expect(results).toEqual([
      { tab: "tab-2-first", granted: false },
      { tab: "tab-1", granted: true },
      { tab: "tab-3", granted: true },
    ]);
    // Prior denial on tab-2 is cleared so always-allow applies.
    expect(requests.allowed("tab-2", "agent:a1", "https://weather.example.com")).toBe(true);
    // Other owner stays pending until decided with EVERY_LOCATION_OWNER.
    expect(requests.request("tab-4")).toBeDefined();
    expect(
      requests.decide("tab-4", requests.request("tab-4")!.id, true, EVERY_LOCATION_OWNER),
    ).toBe(true);
    expect(requests.allowed("tab-5", "agent:new", "https://weather.example.com")).toBe(true);
    requests.clear();
  });

  it("drops decisions on cross-origin navigation, forgets closed tabs, and denies on timeout", async () => {
    const changed = vi.fn();
    const requests = new BrowserLocationRequests(changed, 25);

    const allowedAnswers: boolean[] = [];
    requests.ask("tab-1", "agent:a1", "https://a.example.com", (granted) =>
      allowedAnswers.push(granted),
    );
    requests.decide("tab-1", requests.request("tab-1")!.id, true);
    expect(requests.navigated("tab-1", "https://a.example.com")).toBe(false);
    expect(requests.navigated("tab-1", "https://b.example.com")).toBe(true);
    expect(requests.allowed("tab-1", "agent:a1", "https://a.example.com")).toBe(false);

    // Forget settles pending request with false.
    const forgotten: boolean[] = [];
    requests.ask("tab-2", "agent:a1", "https://b.example.com", (granted) =>
      forgotten.push(granted),
    );
    requests.forget("tab-2");
    expect(forgotten).toEqual([false]);

    // Timeout settles unanswered request with false.
    const timedOut = await new Promise<boolean>((resolve) => {
      requests.ask("tab-3", "agent:a1", "https://slow.example.com", resolve);
    });
    expect(timedOut).toBe(false);
    expect(requests.request("tab-3")).toBeUndefined();
    expect(requests.allowed("tab-3", "agent:a1", "https://slow.example.com")).toBe(false);
  });
});

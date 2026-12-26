import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProviderUsageLimits } from "@t3tools/contracts/providerUsageLimits";
import type { ServerProvider } from "@t3tools/contracts/server";
import { UsageLimitSourceId } from "@t3tools/contracts/usageLimitSourceId";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { codexRateLimitsToLimits } from "../../provider/codexUsageLimits.ts";
import {
  alertableWindows,
  decideUsageAlerts,
  decideWindow,
  usageReadings,
  type UsageReading,
  type WindowState,
} from "./usageAlertsLogic.ts";

const HOUR = 60 * 60 * 1000;
const now = Date.parse("2026-11-27T12:00:00.000Z");
const iso = (ms: number) => DateTime.formatIso(DateTime.makeUnsafe(ms));
const firstReset = iso(now + 5 * HOUR);
const secondReset = iso(now + 10 * HOUR);

describe("decideWindow", () => {
  // Each step feeds the state the step before kept, as the service does across refreshes.
  const steps: ReadonlyArray<{
    readonly name: string;
    readonly usedPercent: number;
    readonly resetsAt: string | null;
    readonly at: number;
    readonly crossed: number | null;
  }> = [
    { name: "below the threshold", usedPercent: 79, resetsAt: firstReset, at: now, crossed: null },
    { name: "crosses once", usedPercent: 81, resetsAt: firstReset, at: now, crossed: 80 },
    { name: "stays above", usedPercent: 85, resetsAt: firstReset, at: now, crossed: null },
    {
      name: "reset time jitters inside the window",
      usedPercent: 86,
      resetsAt: iso(now + 5 * HOUR + 1000),
      at: now,
      crossed: null,
    },
    {
      name: "new window, still above: tells again",
      usedPercent: 82,
      resetsAt: secondReset,
      at: now + 6 * HOUR,
      crossed: 80,
    },
    {
      name: "drops under the threshold",
      usedPercent: 3,
      resetsAt: secondReset,
      at: now + 6 * HOUR,
      crossed: null,
    },
    {
      name: "recrosses after the drop",
      usedPercent: 90,
      resetsAt: secondReset,
      at: now + 7 * HOUR,
      crossed: 80,
    },
  ];

  it("tells each crossing once per window period", () => {
    let stored: WindowState | undefined;
    const seen = steps.map((step) => {
      const result = decideWindow({
        usedPercent: step.usedPercent,
        resetsAt: step.resetsAt,
        percents: [80],
        stored,
        now: step.at,
      });
      stored = result.kept;
      return { name: step.name, crossed: result.crossed };
    });
    expect(seen).toEqual(steps.map(({ name, crossed }) => ({ name, crossed })));
  });

  it("tells the highest of several thresholds crossed in one step, and the rest stay told", () => {
    const jump = decideWindow({
      usedPercent: 96,
      resetsAt: firstReset,
      percents: [50, 80, 95],
      stored: undefined,
      now,
    });
    expect(jump).toEqual({ crossed: 95, kept: { resetsAt: firstReset, told: [50, 80, 95] } });
    expect(
      decideWindow({
        usedPercent: 100,
        resetsAt: firstReset,
        percents: [50, 80, 95, 100],
        stored: jump.kept,
        now,
      }).crossed,
    ).toBe(100);
  });

  it("starts a window without a reset time over only when usage falls back", () => {
    const first = decideWindow({
      usedPercent: 85,
      resetsAt: null,
      percents: [80],
      stored: undefined,
      now,
    });
    expect(first.crossed).toBe(80);
    const later = decideWindow({
      usedPercent: 88,
      resetsAt: null,
      percents: [80],
      stored: first.kept,
      now: now + 1000 * HOUR,
    });
    expect(later.crossed).toBeNull();
  });
});

const window = (id: string, usedPercent: number, resetsAt = firstReset) => ({
  id,
  kind: "weekly" as const,
  label: id,
  usedPercent,
  resetsAt,
});

describe("alertableWindows", () => {
  it("skips a seat-based Codex account's spent credit cap while its plan windows exist", () => {
    // The same reading codexUsageLimits.test.ts keeps usable for turns.
    const limits = codexRateLimitsToLimits({
      checkedAt: iso(now),
      snapshot: {
        limitId: "codex",
        planType: "team",
        rateLimitReachedType: null,
        primary: { usedPercent: 0, resetsAt: now / 1000 + 3600, windowDurationMins: 300 },
        secondary: { usedPercent: 14, resetsAt: now / 1000 + 86_400, windowDurationMins: 10080 },
        individualLimit: { remainingPercent: 0, resetsAt: now / 1000 + 30 * 86_400 },
      },
    });
    expect(limits.windows.some((w) => w.id === "individual" && w.usedPercent === 100)).toBe(true);
    expect(alertableWindows("codex", limits.windows, now).map((w) => w.id)).toEqual([
      "primary",
      "secondary",
    ]);
  });

  it("keeps a Codex credit cap that is the only limit, and other drivers' windows of that id", () => {
    const individual = [window("individual", 90)];
    expect(alertableWindows("codex", individual, now)).toEqual(individual);
    const claude = [window("primary", 10), window("individual", 90)];
    expect(alertableWindows("claudeAgent", claude, now)).toEqual(claude);
  });

  it("skips a window whose reset has passed", () => {
    expect(alertableWindows("claudeAgent", [window("weekly", 95, iso(now - 1000))], now)).toEqual(
      [],
    );
  });
});

const provider = (
  instanceId: string,
  driver: string,
  usageLimits: ServerProviderUsageLimits | undefined,
  email?: string,
): ServerProvider => ({
  instanceId: ProviderInstanceId.make(instanceId),
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: null,
  status: "ready",
  auth: email === undefined ? { status: "authenticated" } : { status: "authenticated", email },
  checkedAt: iso(now),
  models: [],
  slashCommands: [],
  skills: [],
  ...(usageLimits === undefined ? {} : { usageLimits }),
});

describe("usageReadings", () => {
  it("names an account by its login, without keeping the login, and skips unread ones", () => {
    const limits = { checkedAt: iso(now), windows: [window("weekly", 50)] };
    const readings = usageReadings(
      [
        provider("claude", "claudeAgent", limits, "me@example.com"),
        provider("codex", "codex", limits),
        provider("cursor", "cursor", {
          ...limits,
          unavailable: { reason: "probeFailed" },
        }),
      ],
      [
        {
          id: UsageLimitSourceId.make("hub"),
          kind: "cliproxy",
          label: "Hub",
          checkedAt: iso(now),
          accounts: [
            {
              id: "claude-me.json",
              driver: ProviderDriverKind.make("claudeAgent"),
              email: "me@example.com",
              usageLimits: limits,
            },
          ],
        },
      ],
    );
    expect(readings.map((reading) => reading.accountKey)).toEqual([
      readings[0]!.accountKey,
      "instance:codex",
      readings[0]!.accountKey,
    ]);
    expect(readings[0]!.accountKey).toMatch(/^account:[0-9a-f]{32}$/);
  });

  const withAuth = (base: ServerProvider, auth: Partial<ServerProvider["auth"]>) => ({
    ...base,
    auth: { ...base.auth, ...auth },
  });

  it("keys a native workspace apart from the same login's other workspace, as the hub does", () => {
    const limits = { checkedAt: iso(now), windows: [window("primary", 50)] };
    const codex = provider("codex", "codex", limits, "me@example.com");
    const readings = usageReadings(
      [
        withAuth(codex, { workspaceId: "personal" }),
        withAuth(
          { ...codex, instanceId: ProviderInstanceId.make("codex-team") },
          { workspaceId: "team" },
        ),
      ],
      [
        {
          id: UsageLimitSourceId.make("hub"),
          kind: "cliproxy",
          label: "Hub",
          checkedAt: iso(now),
          accounts: [
            {
              id: "codex-team.json",
              driver: ProviderDriverKind.make("codex"),
              email: "me@example.com",
              workspaceId: "team",
              usageLimits: limits,
            },
          ],
        },
      ],
    );
    const [personal, team, hub] = readings.map((reading) => reading.accountKey);
    expect(personal).not.toBe(team);
    expect(hub).toBe(team);
  });

  it("keys an e-mail-less account by its credential fingerprint, one-way", () => {
    const fingerprint = "f".repeat(64);
    const limits = (credentialFingerprint: string) => ({
      checkedAt: iso(now),
      windows: [window("go_weekly", 50)],
      credentialFingerprint,
    });
    const readings = usageReadings(
      [
        provider("go", "opencode", limits(fingerprint)),
        provider("go-copy", "opencode", limits(fingerprint)),
        provider("go-other", "opencode", limits("e".repeat(64))),
      ],
      [],
    );
    const [first, copy, other] = readings.map((reading) => reading.accountKey);
    expect(first).toMatch(/^account:[0-9a-f]{32}$/);
    expect(first).not.toContain(fingerprint.slice(0, 32));
    expect(copy).toBe(first);
    expect(other).not.toBe(first);
  });
});

describe("decideUsageAlerts", () => {
  const reading = (
    accountKey: string,
    usedPercent: number,
    checkedAt = iso(now),
  ): UsageReading => ({
    accountKey,
    accountLabel: "Claude",
    driver: "claudeAgent",
    checkedAt,
    windows: [{ id: "weekly", label: "Weekly", usedPercent, resetsAt: firstReset }],
  });

  it("tells an account window read by two straddling sources once, from the freshest", () => {
    let stored: ReadonlyMap<string, WindowState> = new Map();
    const alerts = [1, 2, 3].flatMap(() => {
      const result = decideUsageAlerts({
        readings: [reading("a", 85, iso(now - 60_000)), reading("a", 79)],
        percents: [80],
        stored,
        now,
      });
      stored = new Map([
        ...stored,
        ...result.changed.map(
          (change) => [`${change.accountKey}\u0000${change.windowId}`, change.state] as const,
        ),
      ]);
      return result.alerts;
    });
    expect(alerts).toEqual([]);
    const fresherAbove = decideUsageAlerts({
      readings: [reading("a", 79, iso(now - 60_000)), reading("a", 85)],
      percents: [80],
      stored,
      now,
    });
    expect(fresherAbove.alerts.map((alert) => alert.title)).toEqual([
      "Claude: Weekly limit at 85%",
    ]);
  });

  it("tells one account read twice once, and each account on its own", () => {
    const first = decideUsageAlerts({
      readings: [reading("a", 82), reading("a", 82), reading("b", 90)],
      percents: [80],
      stored: new Map(),
      now,
    });
    expect(first.alerts).toEqual([
      {
        accountKey: "a",
        windowId: "weekly",
        title: "Claude: Weekly limit at 82%",
        body: "You have used 82% of the Weekly limit, past your 80% alert. It resets in 5h.",
      },
      expect.objectContaining({ accountKey: "b" }),
    ]);
    expect(first.changed.map(({ accountKey }) => accountKey)).toEqual(["a", "b"]);
  });
});

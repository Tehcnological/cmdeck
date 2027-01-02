import { applyUsageLimitsUpdate } from "@t3tools/provider-core/server/usageLimits";
import { paceOf, paceRemainingPercent } from "@t3tools/shared/usageLimits";
import { describe, expect, it } from "vite-plus/test";

import {
  claudeRateLimitEventToUpdate,
  claudeUsageFetchError,
  claudeUsageResponseToLimits,
} from "./claudeUsageLimits.ts";

const checkedAt = "2026-07-18T10:00:00.000Z";
const noNames = { overageIncluded: undefined } as const;

describe("claudeUsageResponseToLimits", () => {
  it("says why limits are missing when Claude Code could not fetch them", () => {
    const { limits } = claudeUsageResponseToLimits({
      checkedAt,
      response: { rate_limits_available: true, rate_limits: null },
    });
    expect(limits.unavailable).toEqual({
      reason: "probeFailed",
      code: "claude.fetchFailed",
      message: "Claude Code could not fetch usage from Anthropic. It retries on the next refresh.",
    });
  });

  // regression: #245 cmd2 saw only the generic message, never the endpoint's error
  it("names the error Claude Code logged for the failed fetch", () => {
    const fetchError = "Failed to load usage data: Request failed with status code 429";
    const { limits } = claudeUsageResponseToLimits({
      checkedAt,
      response: { rate_limits_available: true, rate_limits: null },
      fetchError,
    });
    expect(limits.unavailable).toEqual({
      reason: "probeFailed",
      code: "claude.fetchFailed",
      detail: fetchError,
      message: `Claude Code could not fetch usage from Anthropic: ${fetchError}. It retries on the next refresh.`,
    });
  });

  it("maps the session, weekly, and model-scoped weekly windows", () => {
    expect(
      claudeUsageResponseToLimits({
        checkedAt,
        response: {
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: 54, resets_at: "2026-07-18T14:39:00Z" },
            seven_day: { utilization: 18.4, resets_at: "2026-07-24T08:59:00+00:00" },
            seven_day_opus: { utilization: 3, resets_at: null },
            ...({
              model_scoped: [
                { display_name: "Fable", utilization: 73, resets_at: "2026-07-24T08:59:00Z" },
                { display_name: "Ghost", utilization: null, resets_at: null },
              ],
            } as object),
            extra_usage: {
              is_enabled: false,
              monthly_limit: null,
              used_credits: null,
              utilization: null,
            },
          },
        },
      }),
    ).toEqual({
      names: { overageIncluded: "Fable" },
      limits: {
        checkedAt,
        windows: [
          {
            id: "five_hour",
            kind: "session",
            label: "Session",
            usedPercent: 54,
            windowDurationMins: 300,
            resetsAt: "2026-07-18T14:39:00.000Z",
          },
          {
            id: "seven_day",
            kind: "weekly",
            label: "Weekly",
            usedPercent: 18.4,
            windowDurationMins: 10080,
            resetsAt: "2026-07-24T08:59:00.000Z",
          },
          {
            id: "seven_day_fable",
            kind: "weekly",
            label: "Fable",
            usedPercent: 73,
            windowDurationMins: 10080,
            resetsAt: "2026-07-24T08:59:00.000Z",
          },
        ],
      },
    });
  });

  it("gives an unstarted session the weekly reset while the weekly limit is spent", () => {
    const windows = (fiveHourUtilization: number, fiveHourResetsAt: string | null = null) =>
      claudeUsageResponseToLimits({
        checkedAt,
        response: {
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: fiveHourUtilization, resets_at: fiveHourResetsAt },
            seven_day: { utilization: 100, resets_at: "2026-07-24T08:59:00Z" },
          },
        },
      }).limits.windows;

    const unstartedSession = windows(0)[0]!;
    expect(unstartedSession).toEqual({
      id: "five_hour",
      kind: "session",
      label: "Session",
      usedPercent: 0,
      resetsAt: "2026-07-24T08:59:00.000Z",
    });
    for (const now of [
      Date.parse("2026-07-20T08:59:00.000Z"),
      Date.parse("2026-07-24T06:59:00.000Z"),
    ]) {
      expect(paceOf(unstartedSession, now)).toBeNull();
      expect(paceRemainingPercent(unstartedSession, now)).toBeNull();
    }
    expect(windows(12)[0]).not.toHaveProperty("resetsAt");
    expect(windows(0, "2026-07-18T14:39:00Z")[0]).toEqual({
      id: "five_hour",
      kind: "session",
      label: "Session",
      usedPercent: 0,
      windowDurationMins: 300,
      resetsAt: "2026-07-18T14:39:00.000Z",
    });
  });

  it("leaves an unstarted session without a reset while weekly usage remains", () => {
    expect(
      claudeUsageResponseToLimits({
        checkedAt,
        response: {
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: 0, resets_at: null },
            seven_day: { utilization: 99, resets_at: "2026-07-24T08:59:00Z" },
          },
        },
      }).limits.windows[0],
    ).not.toHaveProperty("resetsAt");
  });

  const enterpriseResponse = {
    rate_limits_available: true,
    rate_limits: {
      five_hour: null,
      seven_day: null,
      spend: {
        enabled: true,
        used: { amount_minor: 4_631, currency: "USD", exponent: 2 },
        limit: { amount_minor: 50_000, currency: "USD", exponent: 2 },
        percent: 9,
      },
      extra_usage: {
        is_enabled: true,
        used_credits: 4_631,
        monthly_limit: 50_000,
        utilization: 9.261999999999999,
        currency: "USD",
        decimal_places: 2,
      },
    },
  };
  const monthlyWindow = {
    id: "monthly_spend",
    kind: "monthly",
    label: "Monthly spend",
    usedPercent: expect.closeTo(9.262, 10),
  };

  it("maps the captured Enterprise budget precisely, preferring spend beside rolling windows", () => {
    expect(claudeUsageResponseToLimits({ checkedAt, response: enterpriseResponse }).limits).toEqual(
      {
        checkedAt,
        windows: [monthlyWindow],
      },
    );
    const response = {
      ...enterpriseResponse,
      rate_limits: {
        ...enterpriseResponse.rate_limits,
        five_hour: { utilization: 12, resets_at: null },
        extra_usage: {
          ...enterpriseResponse.rate_limits.extra_usage,
          used_credits: 30_000,
          utilization: 60,
        },
      },
    };
    expect(claudeUsageResponseToLimits({ checkedAt, response }).limits.windows).toEqual([
      {
        id: "five_hour",
        kind: "session",
        label: "Session",
        usedPercent: 12,
        windowDurationMins: 300,
      },
      monthlyWindow,
    ]);
  });
});

describe("claudeRateLimitEventToUpdate", () => {
  it("scales the 0–1 utilization and epoch-second reset onto the probe's window id", () => {
    expect(
      claudeRateLimitEventToUpdate(
        {
          status: "allowed_warning",
          rateLimitType: "seven_day",
          utilization: 0.85,
          resetsAt: 1_784_000_000,
        },
        noNames,
      ),
    ).toEqual({
      windows: [
        {
          id: "seven_day",
          kind: "weekly",
          label: "Weekly",
          usedPercent: 85,
          windowDurationMins: 10080,
          resetsAt: "2026-07-14T03:33:20.000Z",
        },
      ],
    });
  });

  it("omits window duration without a reset so borrowed weekly resets stay unpaced while real sessions keep pace", () => {
    const borrowed = claudeUsageResponseToLimits({
      checkedAt,
      response: {
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 0, resets_at: null },
          seven_day: { utilization: 100, resets_at: "2026-07-24T08:59:00Z" },
        },
      },
    }).limits;

    const noResetUpdate = claudeRateLimitEventToUpdate(
      { status: "rejected", rateLimitType: "five_hour", utilization: 0.12 },
      noNames,
    )!;
    expect(noResetUpdate.windows[0]).not.toHaveProperty("windowDurationMins");

    const afterBorrowedEvent = applyUsageLimitsUpdate({
      previous: borrowed,
      update: noResetUpdate,
      checkedAt: "2026-07-18T10:05:00.000Z",
    })!;
    const borrowedSession = afterBorrowedEvent.windows[0]!;
    expect(borrowedSession).toEqual({
      id: "five_hour",
      kind: "session",
      label: "Session",
      usedPercent: 12,
      resetsAt: "2026-07-24T08:59:00.000Z",
    });
    const twoHoursBeforeWeekly = Date.parse("2026-07-24T06:59:00.000Z");
    expect(paceOf(borrowedSession, twoHoursBeforeWeekly)).toBeNull();
    expect(paceRemainingPercent(borrowedSession, twoHoursBeforeWeekly)).toBeNull();

    const realResetUpdate = claudeRateLimitEventToUpdate(
      {
        status: "allowed",
        rateLimitType: "five_hour",
        utilization: 0.1,
        resetsAt: Math.floor(Date.parse("2026-07-24T13:59:00.000Z") / 1000),
      },
      noNames,
    )!;
    const restoredSession = applyUsageLimitsUpdate({
      previous: afterBorrowedEvent,
      update: realResetUpdate,
      checkedAt: "2026-07-24T09:05:00.000Z",
    })!.windows[0]!;
    expect(restoredSession).toEqual({
      id: "five_hour",
      kind: "session",
      label: "Session",
      usedPercent: 10,
      windowDurationMins: 300,
      resetsAt: "2026-07-24T13:59:00.000Z",
    });
    expect(paceRemainingPercent(restoredSession, Date.parse("2026-07-24T11:59:00.000Z"))).toBe(40);

    const started = claudeUsageResponseToLimits({
      checkedAt,
      response: {
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: 20, resets_at: "2026-07-18T14:39:00Z" },
          seven_day: { utilization: 50, resets_at: "2026-07-24T08:59:00Z" },
        },
      },
    }).limits;
    const startedSession = applyUsageLimitsUpdate({
      previous: started,
      update: claudeRateLimitEventToUpdate(
        { status: "allowed", rateLimitType: "five_hour", utilization: 0.35 },
        noNames,
      )!,
      checkedAt: "2026-07-18T10:39:00.000Z",
    })!.windows[0]!;
    expect(startedSession).toEqual({
      id: "five_hour",
      kind: "session",
      label: "Session",
      usedPercent: 35,
      windowDurationMins: 300,
      resetsAt: "2026-07-18T14:39:00.000Z",
    });
    expect(paceRemainingPercent(startedSession, Date.parse("2026-07-18T12:39:00.000Z"))).toBe(40);
  });
});

describe("claudeUsageFetchError", () => {
  it("keeps the last usage error Claude Code logged, redacted and without the log prefix", () => {
    const log = [
      "2026-11-30T10:55:00.000Z [ERROR] Failed to load usage data: getaddrinfo ENOTFOUND api.anthropic.com.",
      "2026-11-30T10:55:01.000Z [ERROR] Some other failure.",
      "2026-11-30T10:55:02.000Z [ERROR] Failed to load usage data: Request failed with status code 403 Authorization: Bearer abc.def-ghi.",
      "",
    ].join("\r\n");
    expect(claudeUsageFetchError(log)).toBe(
      "Failed to load usage data: Request failed with status code 403 Authorization: Bearer [redacted]",
    );
    expect(
      claudeUsageFetchError(
        "2026-11-30T10:55:00.000Z [ERROR] Usage fetch returned a fieldless or non-object body (in-band error).\n",
      ),
    ).toBe("Usage fetch returned a fieldless or non-object body (in-band error)");
    expect(claudeUsageFetchError("2026-11-30T10:55:00.000Z [ERROR] Some other failure.\n")).toBe(
      undefined,
    );
  });

  // regression: #432 Claude Code 2.1.336 logs 404 and 5xx answers as a raw AxiosError
  it("keeps the status of a usage request Claude Code logs as a raw AxiosError", () => {
    const log = [
      String.raw`2026-12-04T11:10:18.386Z [ERROR] "AxiosError: [url=/api/oauth/usage,status=503,body=Service unavailable] AxiosError: Request failed with status code 503\n    at settle (B:/~BUN/root/chunk-45htggw6.js:5:10918)\n    at emit (node:events:118:23)"`,
      String.raw`2026-12-04T11:10:19.000Z [ERROR] "AxiosError: [url=/api/oauth/profile,status=500,body=other] AxiosError: Request failed with status code 500\n"`,
      "",
    ].join("\n");
    expect(claudeUsageFetchError(log)).toBe("Usage fetch returned status 503: Service unavailable");
    expect(
      claudeUsageFetchError(
        `2026-12-04T11:10:18.386Z [ERROR] "AxiosError: [url=/api/oauth/usage,status=529] AxiosError: Request failed with status code 529"\n`,
      ),
    ).toBe("Usage fetch returned status 529");
  });

  // regression: #304 a line split across stderr chunks was shown half-written
  it("waits for the rest of a line split across stderr chunks", () => {
    const first = "2026-11-30T10:55:00.000Z [ERROR] Failed to load usage data: Requ";
    expect(claudeUsageFetchError(first)).toBe(undefined);
    expect(claudeUsageFetchError(`${first}est failed with status code 429.\n`)).toBe(
      "Failed to load usage data: Request failed with status code 429",
    );
  });
});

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
            label: "Weekly · Fable",
            usedPercent: 73,
            windowDurationMins: 10080,
            resetsAt: "2026-07-24T08:59:00.000Z",
          },
        ],
      },
    });
  });

  it("names the overage-included bucket only from a scoped entry that drew a row", () => {
    expect(
      claudeUsageResponseToLimits({
        checkedAt,
        response: {
          rate_limits_available: true,
          rate_limits: {
            ...({
              model_scoped: [
                { display_name: "Ghost", utilization: null, resets_at: null },
                { display_name: "Fable", utilization: 5, resets_at: null },
              ],
            } as object),
          },
        },
      }).names,
    ).toEqual({ overageIncluded: "Fable" });
  });

  it("skips a window the endpoint reports without a utilization", () => {
    expect(
      claudeUsageResponseToLimits({
        checkedAt,
        response: {
          rate_limits_available: true,
          rate_limits: {
            five_hour: { utilization: null, resets_at: null },
            seven_day: { utilization: 250, resets_at: null },
          },
        },
      }).limits.windows,
    ).toEqual([
      {
        id: "seven_day",
        kind: "weekly",
        label: "Weekly",
        usedPercent: 100,
        windowDurationMins: 10080,
      },
    ]);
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

  it("falls back to enabled extra usage amounts or utilization when spend is unusable", () => {
    const response = {
      ...enterpriseResponse,
      rate_limits: {
        ...enterpriseResponse.rate_limits,
        spend: {
          ...enterpriseResponse.rate_limits.spend,
          enabled: false,
          used: { amount_minor: 30_000, currency: "USD", exponent: 2 },
        },
        extra_usage: { ...enterpriseResponse.rate_limits.extra_usage, utilization: 9 },
      },
    };
    expect(claudeUsageResponseToLimits({ checkedAt, response }).limits.windows).toEqual([
      monthlyWindow,
    ]);
    const utilizationOnly = {
      ...response,
      rate_limits: {
        ...response.rate_limits,
        spend: { enabled: true, used: null, limit: null, percent: 9 },
        extra_usage: {
          ...enterpriseResponse.rate_limits.extra_usage,
          used_credits: null,
          monthly_limit: null,
        },
      },
    };
    expect(
      claudeUsageResponseToLimits({ checkedAt, response: utilizationOnly }).limits.windows,
    ).toEqual([monthlyWindow]);
  });

  it("flags a $0 cap instead of reporting a monthly window", () => {
    const response = {
      rate_limits_available: true,
      rate_limits: {
        five_hour: null,
        seven_day: null,
        extra_usage: { is_enabled: true, used_credits: 0, monthly_limit: 0, utilization: null },
      },
    };
    expect(claudeUsageResponseToLimits({ checkedAt, response }).limits).toEqual({
      checkedAt,
      windows: [],
      zeroSpendCap: true,
    });
  });

  it("omits disabled budgets and refuses invalid money without an enabled fallback", () => {
    const rateLimits = enterpriseResponse.rate_limits;
    const response = {
      ...enterpriseResponse,
      rate_limits: {
        ...rateLimits,
        spend: { ...rateLimits.spend, enabled: false },
        extra_usage: { ...rateLimits.extra_usage, is_enabled: false },
      },
    };
    expect(claudeUsageResponseToLimits({ checkedAt, response }).limits.windows).toEqual([]);
    response.rate_limits.spend = {
      ...rateLimits.spend,
      limit: { ...rateLimits.spend.limit, currency: "EUR" },
    };
    expect(claudeUsageResponseToLimits({ checkedAt, response }).limits.windows).toEqual([]);
    response.rate_limits.spend = {
      ...rateLimits.spend,
      limit: { ...rateLimits.spend.limit, amount_minor: 0 },
    };
    expect(claudeUsageResponseToLimits({ checkedAt, response }).limits.windows).toEqual([]);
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

  it("lands the streamed overage-included bucket on the row the probe named", () => {
    const event = {
      status: "allowed",
      rateLimitType: "seven_day_overage_included" as never,
      utilization: 0.4,
    } as const;
    expect(claudeRateLimitEventToUpdate(event, noNames)).toBeUndefined();
    expect(claudeRateLimitEventToUpdate(event, { overageIncluded: "Fable" })).toEqual({
      windows: [
        {
          id: "seven_day_fable",
          kind: "weekly",
          label: "Weekly · Fable",
          usedPercent: 40,
          windowDurationMins: 10080,
        },
      ],
    });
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

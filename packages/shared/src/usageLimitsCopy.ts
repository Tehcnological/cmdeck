import type {
  ProviderConsumeResetCreditInput,
  ServerProviderResetCredits,
  ServerProviderUsageLimits,
  ServerProviderUsageWindow,
} from "@t3tools/contracts/providerUsageLimits";
import { mSource, msg, plural, part, type Msg } from "gt-i18n";
import type { M } from "gt-i18n";

import {
  CHATGPT_USAGE_URL,
  collectExternalUsageLinks as collectExternalUsageLinksWith,
  collectLimitNotices as collectLimitNoticesWith,
  cursorUsageWindowDetails as cursorUsageWindowDetailsBase,
  type LimitPool,
  type LimitPresentations,
  type ResetCreditChoice,
  resetCountdown,
} from "./usageLimits.ts";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const CURSOR_USAGE_WINDOW_COPY: Readonly<
  Record<string, { readonly label: string | Msg; readonly description: string }>
> = {
  totalPercentUsed: {
    label: msg({ context: "usage limit covering the whole plan" })`Overall`,
    description: msg("All usage on your plan this billing cycle."),
  },
  autoPercentUsed: {
    label: msg("Cursor Models"),
    description: msg("Grok, Composer, and Auto use this allowance."),
  },
  apiPercentUsed: {
    label: msg("Other Models"),
    description: msg("Usage allowance for third-party models such as Claude, GPT, and Gemini."),
  },
};

/** @public */
export function cursorUsageWindowDetails(id: string, pool: LimitPool, resolve: M = mSource) {
  const details = cursorUsageWindowDetailsBase(id, pool);
  const copy = CURSOR_USAGE_WINDOW_COPY[id];
  if (!details || !copy) return details;
  return {
    ...details,
    label: details.label === null ? null : resolve(copy.label),
    description: details.description === undefined ? undefined : resolve(copy.description),
  };
}

/** @public */
export function collectExternalUsageLinks(presentations: LimitPresentations, resolve: M = mSource) {
  return collectExternalUsageLinksWith(
    presentations,
    (provider, environment) => resolve(msg`${{ provider }} on ${{ environment }}`),
    // Older servers send the ChatGPT reason uncoded, in English; the card then shows its own line.
    (unavailable, url) =>
      url === CHATGPT_USAGE_URL && !unavailable.code
        ? undefined
        : unavailableMessage(unavailable, resolve),
  );
}

// Keyed by the server's `unavailable.code`; each English text matches the server's `message`.
const UNAVAILABLE_COPY: Readonly<
  Record<string, (detail: string | undefined) => string | Msg | null>
> = {
  "claude.statusFailed": () =>
    msg("Claude Code did not finish its status check, so its limits were not read."),
  "claude.usageTimeout": (seconds) =>
    seconds ? msg`Claude Code did not report usage within ${{ seconds }}s.` : null,
  "claude.usageError": (error) =>
    error
      ? msg`Claude Code could not report usage: ${{ error }}`
      : msg("Claude Code could not report usage."),
  "claude.updateRequired": () => msg("Update Claude Code to see its limits."),
  "claude.fetchFailed": (error) =>
    error
      ? msg`Claude Code could not fetch usage from Anthropic: ${{ error }}. It retries on the next refresh.`
      : msg("Claude Code could not fetch usage from Anthropic. It retries on the next refresh."),
  "codex.statusFailed": () =>
    msg("Codex did not finish its status check, so its limits were not read."),
  "codex.customEndpoint": () =>
    msg("Codex uses a custom endpoint. Check your proxy or provider for its limits."),
  "codex.customEndpointChatGpt": () =>
    msg(
      "Codex uses a custom endpoint. Check your proxy or provider for its limits. To view your Codex account limits in ChatGPT, sign in with the same account you use for Codex.",
    ),
  "codex.apiKey": () => msg("Codex signs in with an API key, which has no subscription limits."),
  "codex.configUnread": () =>
    msg("Codex did not return its settings, so its limits were not read."),
  "codex.chatGptSharing": () =>
    msg(
      "CMDeck does not read limits for a connected ChatGPT account: ChatGPT tracks that plan's usage across all connected apps. Open Usage settings in ChatGPT with the account you connected to Codex.",
    ),
  "codex.otherProvider": () =>
    msg("Codex does not use an OpenAI model provider, so it has no ChatGPT limits."),
  "codex.usageRpcError": (code) =>
    code ? msg`Codex could not read usage (JSON-RPC ${{ code }}).` : null,
  "codex.usageSpawnFailed": () => msg("Codex could not be started to read usage."),
  "codex.usageExited": () => msg("Codex exited before it could report usage."),
  "codex.usageNoAnswer": () => msg("Codex did not answer the usage request."),
  "codex.signIn": () => msg("Codex CLI is not authenticated. Run `codex login` and try again."),
  "codex.signInHome": (path) =>
    path
      ? msg`Codex CLI is not authenticated. Run \`codex login\` with CODEX_HOME set to ${{ path }} and try again.`
      : null,
};

function unavailableMessage(
  unavailable: NonNullable<ServerProviderUsageLimits["unavailable"]>,
  resolve: M,
): string | undefined {
  const copy = unavailable.code ? UNAVAILABLE_COPY[unavailable.code]?.(unavailable.detail) : null;
  return copy ? resolve(copy) : unavailable.message;
}

const limitNoticeCopy = (resolve: M) => ({
  needsUsageAccess: () => resolve(msg("Allow usage access to show this agent's limits.")),
  unsupported: () => resolve(msg("This account has no subscription limits.")),
  probeFailed: () => resolve(msg("Could not read limits.")),
  noLimitsReported: () => resolve(msg("No limits reported.")),
  unreadProviders: (source: string, providers: string) =>
    resolve(msg`${{ source }}: No Codex, Claude, or Grok accounts. Skipped ${{ providers }}.`),
  noAccountsReported: (source: string) => resolve(msg`${{ source }}: No accounts reported.`),
});

/** @public */
export function limitsNotice(
  limits: ServerProviderUsageLimits,
  resolve: M = mSource,
): string | null {
  if (limits.needsUsageAccess) {
    return resolve(msg("Allow usage access to show this agent's limits."));
  }
  if (limits.unavailable?.reason === "unsupported") {
    return (
      unavailableMessage(limits.unavailable, resolve) ??
      resolve(msg("This account has no subscription limits."))
    );
  }
  if (limits.unavailable?.reason === "probeFailed") {
    return (
      unavailableMessage(limits.unavailable, resolve) ?? resolve(msg("Could not read limits."))
    );
  }
  return limits.windows.length === 0 ? resolve(msg("No limits reported.")) : null;
}

/** @public */
export function collectLimitNotices(
  presentations: LimitPresentations,
  resolve: M = mSource,
): readonly string[] {
  return collectLimitNoticesWith(presentations, limitNoticeCopy(resolve));
}

/** @public */
export function formatDuration(ms: number, resolve: M = mSource): string {
  const remaining = Math.max(0, ms);
  const days = Math.floor(remaining / DAY);
  const hours = Math.floor((remaining % DAY) / HOUR);
  const minutes = Math.floor((remaining % HOUR) / MINUTE);
  if (days > 0) return resolve(msg`${{ days }}d ${{ hours }}h`);
  if (hours > 0) return resolve(msg`${{ hours }}h ${{ minutes }}m`);
  // Time still left under a minute counts as a minute, so a countdown never reads "0m" early.
  return resolve(msg`${{ minutes: remaining > 0 ? Math.max(1, minutes) : 0 }}m`);
}

/** @public */
export function resetCreditChoices(
  credits: ServerProviderResetCredits,
  input: ProviderConsumeResetCreditInput,
  now: number,
  compact = false,
  resolve: M = mSource,
): ReadonlyArray<ResetCreditChoice> {
  const expiresIn = (at: string | undefined) =>
    at ? formatDuration(Date.parse(at) - now, resolve) : null;
  if (credits.options && "instanceId" in input) {
    return credits.options.map((option) => {
      const expires = expiresIn(option.expiresAt);
      const values = { label: option.label, count: option.availableCount };
      return {
        key: option.creditId,
        summary: expires
          ? resolve(
              msg`${{ label: values.label }} · ${{ count: values.count }} left · expires in ${{ expires }}`,
            )
          : resolve(msg`${{ label: values.label }} · ${{ count: values.count }} left`),
        actionLabel: resolve(msg({ context: "button that redeems a reset credit" })`Use`),
        confirmDescription: resolve(
          msg`${{ label: option.label }}: ${{ description: option.description }} This cannot be undone.`,
        ),
        availableCount: option.availableCount,
        input: { ...input, creditId: option.creditId },
      };
    });
  }
  const count = credits.availableCount;
  const expires = expiresIn(credits.nextExpiresAt);
  return [
    {
      key: "next",
      summary:
        count === 0
          ? resolve(msg("No reset credits banked"))
          : compact
            ? expires
              ? resolve(msg`${{ count }} banked · expires in ${{ expires }}`)
              : resolve(msg`${{ count }} banked`)
            : expires
              ? resolve(
                  msg`${plural(
                    { count },
                    {
                      one: part`${{ count }} reset credit banked · next expires in ${{ expires }}`,
                      other: part`${{ count }} reset credits banked · next expires in ${{ expires }}`,
                    },
                  )}`,
                )
              : resolve(
                  msg`${plural(
                    { count },
                    {
                      one: part`${{ count }} reset credit banked`,
                      other: part`${{ count }} reset credits banked`,
                    },
                  )}`,
                ),
      actionLabel: resolve(msg("Use reset")),
      confirmDescription: resolve(
        msg(
          "This redeems one credit on your account and clears the current rate-limit windows. It cannot be undone.",
        ),
      ),
      availableCount: count,
      input,
    },
  ];
}

/**
 * `full` reads "resets in 2h 5m", `in` reads "in 2h 5m", `refill` reads "↻ 2h 5m".
 * @public
 */
export function formatResetsIn(
  window: ServerProviderUsageWindow,
  now: number,
  resolve: M = mSource,
  style: "full" | "in" | "refill" = "full",
): string | null {
  const countdown = resetCountdown(window, now);
  if (countdown === null) return null;
  if (countdown.kind === "now") return resolve(msg("resets now"));
  if (countdown.kind === "momentarily") return resolve(msg("Resets momentarily"));
  const duration = formatDuration(countdown.ms, resolve);
  if (style === "in") {
    return resolve(msg({ context: "time until a usage window resets" })`in ${{ duration }}`);
  }
  if (style === "refill") return resolve(msg`↻ ${{ duration }}`);
  return resolve(msg`resets in ${{ duration }}`);
}

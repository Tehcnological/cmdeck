import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const TEAM_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com$/;

/** `<team>.cloudflareaccess.com`, the only host the signing keys are fetched from. Empty means unset. */
export const CloudflareAccessTeamDomain = Schema.String.check(
  Schema.isPattern(/^(?:|[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.cloudflareaccess\.com)$/),
);

/** The Access application's Audience (AUD) tag. Empty means unset. */
export const CloudflareAccessAudience = Schema.String.check(
  Schema.isPattern(/^(?:|[A-Za-z0-9_-]{8,256})$/),
);

/**
 * Checks `Cf-Access-Jwt-Assertion` on requests that arrive on the Cloudflare Tunnel address
 * (`publicBaseUrl`). Off by default; LAN, Tailscale and loopback requests are never checked.
 */
export const CloudflareAccessSettings = Schema.Struct({
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  teamDomain: CloudflareAccessTeamDomain.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
  audience: CloudflareAccessAudience.pipe(Schema.withDecodingDefault(Effect.succeed(""))),
});
export type CloudflareAccessSettings = typeof CloudflareAccessSettings.Type;

export const CloudflareAccessSettingsPatch = Schema.Struct({
  enabled: Schema.optionalKey(Schema.Boolean),
  teamDomain: Schema.optionalKey(CloudflareAccessTeamDomain),
  audience: Schema.optionalKey(CloudflareAccessAudience),
});

/**
 * `myteam`, `myteam.cloudflareaccess.com` or `https://myteam.cloudflareaccess.com/` as the team
 * domain, or null when it is none of those. Empty stays empty.
 */
export function normalizeCloudflareAccessTeamDomain(input: string): string | null {
  const value = input
    .trim()
    .toLowerCase()
    .replace(/^https:\/\//, "")
    .replace(/\/+$/, "");
  if (value === "") return "";
  const domain = value.includes(".") ? value : `${value}.cloudflareaccess.com`;
  return TEAM_DOMAIN.test(domain) ? domain : null;
}

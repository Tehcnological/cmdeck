import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { AuthAccessWriteScope } from "../auth.ts";
import { requiredScopesForServerSettingsPatch } from "../settings.ts";
import {
  CloudflareAccessSettingsPatch,
  normalizeCloudflareAccessTeamDomain,
} from "./cloudflareAccess.ts";

const decodePatch = Schema.decodeUnknownSync(CloudflareAccessSettingsPatch);

describe("Cloudflare Access settings", () => {
  it.each([
    ["myteam", "myteam.cloudflareaccess.com"],
    [" MyTeam.cloudflareaccess.com ", "myteam.cloudflareaccess.com"],
    ["https://my-team.cloudflareaccess.com/", "my-team.cloudflareaccess.com"],
    ["", ""],
    ["evil.example.com", null],
    ["http://myteam.cloudflareaccess.com", null],
    ["myteam.cloudflareaccess.com/cdn-cgi/access/certs", null],
    ["-bad", null],
  ])("normalizes the team domain %j to %j", (input, expected) => {
    expect(normalizeCloudflareAccessTeamDomain(input)).toBe(expected);
  });

  it("accepts only a cloudflareaccess.com team domain, so the key fetch cannot be aimed elsewhere", () => {
    expect(decodePatch({ teamDomain: "myteam.cloudflareaccess.com" })).toEqual({
      teamDomain: "myteam.cloudflareaccess.com",
    });
    expect(decodePatch({ teamDomain: "" })).toEqual({ teamDomain: "" });
    for (const teamDomain of ["example.com", "a.cloudflareaccess.com.example.com", "x/y"]) {
      expect(() => decodePatch({ teamDomain })).toThrow();
    }
    expect(() => decodePatch({ audience: "has space" })).toThrow();
    expect(decodePatch({ audience: "a".repeat(64) })).toEqual({ audience: "a".repeat(64) });
  });

  it("needs access management to change the host's sign-in check", () => {
    expect(
      requiredScopesForServerSettingsPatch({ cmdeck: { cloudflareAccess: { enabled: false } } }),
    ).toContain(AuthAccessWriteScope);
    expect(requiredScopesForServerSettingsPatch({ cmdeck: { memoryEnabled: true } })).not.toContain(
      AuthAccessWriteScope,
    );
  });
});

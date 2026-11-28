import { useAtomValue } from "@effect/atom-react";
import {
  AuthAccessWriteScope,
  type CloudflareAccessSettings,
  type EnvironmentId,
  normalizeCloudflareAccessTeamDomain,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";

const AUDIENCE = /^[A-Za-z0-9_-]{8,256}$/;

/** Settings > General: optional Cloudflare Access assertion checks on the tunnel address (WI-3.09). */
export function CloudflareAccessSection() {
  const { environment } = useSettingsScope();
  return environment === null ? null : (
    <CloudflareAccessPanel
      key={environment.environmentId}
      environmentId={environment.environmentId}
    />
  );
}

function CloudflareAccessPanel({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const access = useEnvironmentSettings(environmentId, (s) => s.cmdeck.cloudflareAccess);
  const publicBaseUrl = useEnvironmentSettings(environmentId, (s) => s.publicBaseUrl);
  const canWriteSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  // The host's sign-in check is access management, as the server requires.
  const canManageAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canWrite = canWriteSettings && canManageAccess;
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const save = (patch: Partial<CloudflareAccessSettings>) =>
    updateSettings({ cmdeck: { cloudflareAccess: patch } });

  const [team, setTeam] = useState({ saved: access.teamDomain, draft: access.teamDomain });
  if (team.saved !== access.teamDomain)
    setTeam({ saved: access.teamDomain, draft: access.teamDomain });
  const [audience, setAudience] = useState({ saved: access.audience, draft: access.audience });
  if (audience.saved !== access.audience)
    setAudience({ saved: access.audience, draft: access.audience });

  const normalizedTeam = normalizeCloudflareAccessTeamDomain(team.draft);
  const audienceDraft = audience.draft.trim();
  const audienceValid = audienceDraft === "" || AUDIENCE.test(audienceDraft);
  const saveTeam = () => {
    if (normalizedTeam === null || normalizedTeam === access.teamDomain) return;
    save({ teamDomain: normalizedTeam });
  };
  const saveAudience = () => {
    if (!audienceValid || audienceDraft === access.audience) return;
    save({ audience: audienceDraft });
  };
  const tunnelHost = publicBaseUrl === "" ? null : new URL(publicBaseUrl).host;
  // Turning it on needs everything it checks against; turning it off never waits on them.
  const ready = tunnelHost !== null && access.teamDomain !== "" && access.audience !== "";

  return (
    <SettingsSection id="cloudflare-access" title={gt("Cloudflare Access")}>
      <SettingsRow
        {...searchableSetting("cloudflare-access")}
        title={gt("Check Cloudflare Access sign-ins")}
        description={
          tunnelHost === null
            ? gt(
                "Set a Cloudflare Tunnel address in Settings > Sharing & access first. Requests on LAN, Tailscale and this machine are never checked.",
              )
            : gt(
                "Refuses requests to {host} that do not carry a valid sign-in from your Access application, as a second check behind Cloudflare. Requests on LAN, Tailscale and this machine are never checked. While on, CMDeck fetches your team's public signing keys from Cloudflare.",
                { host: tunnelHost },
              )
        }
        control={
          <Switch
            checked={access.enabled}
            disabled={!canWrite || (!access.enabled && !ready)}
            aria-label={gt("Check Cloudflare Access sign-ins")}
            onCheckedChange={(enabled) => save({ enabled })}
          />
        }
      />
      <SettingsRow
        title={gt("Team domain")}
        description={gt("Your Zero Trust team, such as myteam.cloudflareaccess.com.")}
        control={
          <Input
            size="sm"
            className="w-full min-w-0 sm:w-64"
            value={team.draft}
            placeholder="myteam.cloudflareaccess.com"
            disabled={!canWrite}
            aria-invalid={normalizedTeam === null}
            aria-label={gt("Team domain")}
            onChange={(event) => setTeam({ saved: team.saved, draft: event.currentTarget.value })}
            onBlur={saveTeam}
            onKeyDown={(event) => {
              if (event.key === "Enter") saveTeam();
              if (event.key === "Escape") setTeam({ saved: team.saved, draft: team.saved });
            }}
          />
        }
      />
      <SettingsRow
        title={gt("Application Audience (AUD) tag")}
        description={gt(
          "In Cloudflare One, edit your Access application and copy it from Additional settings.",
        )}
        control={
          <Input
            size="sm"
            className="w-full min-w-0 sm:w-64"
            value={audience.draft}
            disabled={!canWrite}
            aria-invalid={!audienceValid}
            aria-label={gt("Application Audience (AUD) tag")}
            onChange={(event) =>
              setAudience({ saved: audience.saved, draft: event.currentTarget.value })
            }
            onBlur={saveAudience}
            onKeyDown={(event) => {
              if (event.key === "Enter") saveAudience();
              if (event.key === "Escape")
                setAudience({ saved: audience.saved, draft: audience.saved });
            }}
          />
        }
      />
    </SettingsSection>
  );
}

export const settingsSection = {
  page: "general",
  order: 24,
  Component: CloudflareAccessSection,
} as const;

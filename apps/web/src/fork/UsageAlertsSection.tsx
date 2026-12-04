import {
  AuthSettingsWriteScope,
  type EnvironmentId,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { useGT } from "gt-react";
import { useState } from "react";

import {
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { useEnvironmentScope } from "../state/session";
import {
  DEFAULT_USAGE_ALERT_PERCENTS,
  formatUsageAlertPercents,
  parseUsageAlertPercents,
  sameUsageAlertPercents,
} from "./usageAlertPercents.logic";
import {
  DEFAULT_USAGE_HISTORY_RETENTION_DAYS,
  formatUsageHistoryRetention,
  parseUsageHistoryRetention,
} from "./usageSettings.logic";

/**
 * Settings > Providers: usage threshold alerts (WI-2.14), sent through notification channels, and
 * the Usage view's price download and history retention.
 */
export function UsageAlertsSection({
  environmentId,
  settings,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly settings: Pick<
    UnifiedSettings,
    "cmdeck" | "usagePriceDownload" | "usageHistoryRetentionDays"
  >;
  readonly readOnly: boolean;
}) {
  const percents = settings.cmdeck.usageAlertPercents;
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  // `readOnly` is the provider gate; these two rows are plain settings, saved with settings:write.
  const settingsReadOnly = !useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const saved = formatUsageAlertPercents(percents);
  const [field, setField] = useState({ saved, draft: saved });
  if (field.saved !== saved) setField({ saved, draft: saved });
  const parsed = parseUsageAlertPercents(field.draft);

  const save = (next: ReadonlyArray<number>) => {
    setField({ saved, draft: formatUsageAlertPercents(next) });
    if (sameUsageAlertPercents(next, percents)) return;
    updateSettings(
      { cmdeck: { usageAlertPercents: [...next] } },
      { onFailed: () => setField({ saved, draft: saved }) },
    );
  };

  return (
    <SettingsSection title={gt`Usage`}>
      <SettingsRow
        {...searchableSetting("usage-alerts")}
        description={
          parsed === null
            ? gt`Enter whole percentages from 1 to 100, separated by commas.`
            : gt`Tell your notification channels once per limit window when an account's usage passes these percentages. Leave empty to turn alerts off. Nothing is sent without an enabled channel.`
        }
        resetAction={
          !readOnly && !sameUsageAlertPercents(percents, DEFAULT_USAGE_ALERT_PERCENTS) ? (
            <SettingResetButton
              ariaLabel={gt`Reset usage alert thresholds to default`}
              onClick={() => save(DEFAULT_USAGE_ALERT_PERCENTS)}
            />
          ) : null
        }
        control={
          <Input
            size="sm"
            className="w-32"
            value={field.draft}
            placeholder={gt`Off`}
            disabled={readOnly}
            aria-invalid={parsed === null}
            aria-label={gt`Usage alert thresholds in percent`}
            onChange={(event) => setField({ saved, draft: event.currentTarget.value })}
            onBlur={() => {
              if (parsed !== null) save(parsed);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter" && parsed !== null) save(parsed);
              if (event.key === "Escape") setField({ saved, draft: saved });
            }}
          />
        }
      />
      <SettingsRow
        {...searchableSetting("usage-price-download")}
        description={gt`Download model prices from LiteLLM's public price table on GitHub, at most once a day when you open Usage. Off, Usage prices only from the saved table and your custom prices.`}
        control={
          <Switch
            checked={settings.usagePriceDownload}
            disabled={settingsReadOnly}
            aria-label={gt`Download model prices`}
            onCheckedChange={(usagePriceDownload) => updateSettings({ usagePriceDownload })}
          />
        }
      />
      <UsageRetentionRow
        key={String(settings.usageHistoryRetentionDays)}
        environmentId={environmentId}
        value={settings.usageHistoryRetentionDays}
        readOnly={settingsReadOnly}
      />
    </SettingsSection>
  );
}

function UsageRetentionRow({
  environmentId,
  value,
  readOnly,
}: {
  readonly environmentId: EnvironmentId;
  readonly value: UnifiedSettings["usageHistoryRetentionDays"];
  readonly readOnly: boolean;
}) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const saved = formatUsageHistoryRetention(value);
  const [draft, setDraft] = useState(saved);
  const parsed = parseUsageHistoryRetention(draft);
  const save = (next: UnifiedSettings["usageHistoryRetentionDays"]) => {
    if (next !== value) {
      updateSettings({ usageHistoryRetentionDays: next }, { onFailed: () => setDraft(saved) });
    }
  };
  return (
    <SettingsRow
      {...searchableSetting("usage-history-retention")}
      description={
        parsed === null
          ? gt`Enter a whole number of days, or leave it empty to keep history forever.`
          : gt`Days of scanned usage history this server keeps, including Claude history past Claude's own 30-day cleanup. Leave empty to keep it forever. Views show up to 90 days.`
      }
      resetAction={
        !readOnly && value !== DEFAULT_USAGE_HISTORY_RETENTION_DAYS ? (
          <SettingResetButton
            ariaLabel={gt`Reset usage history retention to default`}
            onClick={() => save(DEFAULT_USAGE_HISTORY_RETENTION_DAYS)}
          />
        ) : null
      }
      control={
        <Input
          size="sm"
          className="w-24"
          inputMode="numeric"
          value={draft}
          placeholder={gt({ context: "keep usage history" })`Forever`}
          disabled={readOnly}
          aria-invalid={parsed === null}
          aria-label={gt`Usage history retention in days`}
          onChange={(event) => setDraft(event.currentTarget.value)}
          onBlur={() => {
            if (parsed !== null) save(parsed);
            else setDraft(saved);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && parsed !== null) save(parsed);
            if (event.key === "Escape") setDraft(saved);
          }}
        />
      }
    />
  );
}

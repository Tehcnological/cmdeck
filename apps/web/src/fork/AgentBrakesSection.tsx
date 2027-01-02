import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { DEFAULT_AGENT_BRAKES } from "@t3tools/contracts/fork";
import { useGT } from "gt-react";
import { useState } from "react";

import {
  SettingResetButton,
  SettingsRow,
  SettingsSection,
} from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { Input } from "../components/ui/input";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { type AgentBrakeKey, parseAgentBrakeLimit } from "./agentBrakes.logic";
import { useCanWriteAccessGatedSettings } from "./accessGatedSettings";

/** Settings > Threads: how far agents may drive each other (hops, wake cooldown, daily spawns). */
export function AgentBrakesSection() {
  const { environment } = useSettingsScope();
  return environment === null ? null : (
    <AgentBrakesRows key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function AgentBrakesRows({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const brakes = useEnvironmentSettings(environmentId, (settings) => settings.cmdeck.agentBrakes);
  const canWrite = useCanWriteAccessGatedSettings(environmentId);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const save = (key: AgentBrakeKey, value: number) =>
    updateSettings({ cmdeck: { agentBrakes: { [key]: value } } });

  const limit = (key: AgentBrakeKey, label: string) => (
    <LimitInput
      key={`${key}:${brakes[key]}`}
      limitKey={key}
      value={brakes[key]}
      label={label}
      disabled={!canWrite}
      onSave={(value) => save(key, value)}
    />
  );
  const reset = (key: AgentBrakeKey, label: string) =>
    canWrite && brakes[key] !== DEFAULT_AGENT_BRAKES[key] ? (
      <SettingResetButton ariaLabel={label} onClick={() => save(key, DEFAULT_AGENT_BRAKES[key])} />
    ) : null;

  return (
    <SettingsSection id="agent-brakes" title={gt`Agent brakes`}>
      <SettingsRow
        {...searchableSetting("agent-brakes-hops")}
        title={gt`Delegation depth limit`}
        description={gt`How many nested levels of delegated tasks and thread launches agents may chain, counting across linked environments. Ordinary cross-thread messages carry depth without consuming it. A turn you start always counts from zero.`}
        resetAction={reset("maxHops", gt`Reset delegation depth limit to default`)}
        control={limit("maxHops", gt`Delegation depth limit`)}
      />
      <SettingsRow
        {...searchableSetting("agent-brakes-chain-messages")}
        title={gt`Messages per chain`}
        description={gt`Cross-thread coordination messages allowed within one user-initiated chain before agents must report back. Repeated sends between the same pair are also stopped automatically to break reply loops.`}
        resetAction={reset("maxChainMessages", gt`Reset messages per chain limit to default`)}
        control={limit("maxChainMessages", gt`Messages per chain`)}
      />
      <SettingsRow
        {...searchableSetting("agent-brakes-chain-spawns")}
        title={gt`Spawns per chain`}
        description={gt`Delegated workers and thread launches allowed within one user-initiated chain, alongside your active subagent cap and daily environment budget.`}
        resetAction={reset("maxChainSpawns", gt`Reset spawns per chain limit to default`)}
        control={limit("maxChainSpawns", gt`Spawns per chain`)}
      />
      <SettingsRow
        {...searchableSetting("agent-brakes-cooldown")}
        title={gt`Wake cooldown`}
        description={gt`Seconds before the same agent may wake the same idle thread again. A short wait is held until it passes; a longer one is refused. Messages to a thread that is already working are not counted. 0 turns it off.`}
        resetAction={reset("wakeCooldownSeconds", gt`Reset wake cooldown to default`)}
        control={limit("wakeCooldownSeconds", gt`Wake cooldown in seconds`)}
      />
      <SettingsRow
        {...searchableSetting("agent-brakes-spawns")}
        title={gt`New threads per day`}
        description={gt`Threads agents may start in this environment each day (UTC), through delegated tasks and thread launches. Agents cannot message incognito, temporary or side chat threads, and those threads cannot message others.`}
        resetAction={reset("dailySpawnBudget", gt`Reset daily thread limit to default`)}
        control={limit("dailySpawnBudget", gt`New threads per day`)}
      />
    </SettingsSection>
  );
}

function LimitInput(props: {
  readonly limitKey: AgentBrakeKey;
  readonly value: number;
  readonly label: string;
  readonly disabled: boolean;
  readonly onSave: (value: number) => void;
}) {
  const [draft, setDraft] = useState(String(props.value));
  const parsed = parseAgentBrakeLimit(props.limitKey, draft);
  const commit = () => {
    if (parsed !== null && parsed !== props.value) props.onSave(parsed);
    else if (parsed === null) setDraft(String(props.value));
  };
  return (
    <Input
      size="sm"
      className="w-20"
      inputMode="numeric"
      value={draft}
      disabled={props.disabled}
      aria-invalid={parsed === null}
      aria-label={props.label}
      title={props.label}
      onChange={(event) => setDraft(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        if (event.key === "Escape") setDraft(String(props.value));
      }}
    />
  );
}

export const settingsSection = {
  page: "threads",
  order: 20,
  Component: AgentBrakesSection,
} as const;

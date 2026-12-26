import { useAtomValue } from "@effect/atom-react";
import { AuthAccessWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ApprovalPolicyRules, ApprovalPolicyRulesPatch } from "@t3tools/contracts/fork";
import { isManagedSettingPath } from "@t3tools/contracts/managedPolicy";
import { useGT } from "gt-react";
import { useState } from "react";

import { SettingsRow, SettingsSection } from "../components/settings/settingsLayout";
import { useSettingsScope } from "../components/settings/SettingsScopeContext";
import { useSearchableSetting } from "../components/settings/settingsSearch";
import { Switch } from "../components/ui/switch";
import { Textarea } from "../components/ui/textarea";
import { useEnvironmentSettings, useUpdateEnvironmentSettings } from "../hooks/useSettings";
import { useManagedPolicy } from "../state/managedPolicy";
import { serverEnvironment } from "../state/server";
import { useEnvironmentScope } from "../state/session";
import {
  type ApprovalRuleList,
  formatRuleLines,
  invalidCommandPatterns,
  parseRuleLines,
  sameRuleLines,
} from "./approvalPolicy.logic";

/** Settings > Threads: deny rules for provider approvals (`cmdeck.approvalPolicy`, WI-2.16). */
export function ApprovalPolicySection() {
  const { environment } = useSettingsScope();
  return environment === null ? null : (
    <ApprovalPolicyRows key={environment.environmentId} environmentId={environment.environmentId} />
  );
}

function ApprovalPolicyRows({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const gt = useGT();
  const searchableSetting = useSearchableSetting();
  const rules = useEnvironmentSettings(environmentId, (settings) => settings.cmdeck.approvalPolicy);
  const canWriteSettings = useAtomValue(
    serverEnvironment.updateSettings.permissionAtom(environmentId),
  );
  // Removing a rule loosens what agents may do, so the server also asks for access management.
  const canWriteAccess = useEnvironmentScope(environmentId, AuthAccessWriteScope);
  const canWrite = canWriteSettings && canWriteAccess;
  const policy = useManagedPolicy(environmentId);
  const locked = (rule: keyof ApprovalPolicyRules) =>
    isManagedSettingPath(policy, `cmdeck.approvalPolicy.${rule}`);
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  // Only the changed rule is sent: the server keeps the others, including ones this view has not seen.
  const save = (next: ApprovalPolicyRulesPatch, onFailed?: () => void) =>
    updateSettings(
      { cmdeck: { approvalPolicy: next } },
      onFailed === undefined ? undefined : { onFailed },
    );
  const noPermission = canWrite
    ? null
    : gt`Your session does not have permission to manage access, which these rules need.`;

  const list = (rule: ApprovalRuleList, label: string, placeholder: string) => (
    <RuleListInput
      key={`${rule}:${formatRuleLines(rules[rule])}`}
      rule={rule}
      value={rules[rule]}
      label={label}
      placeholder={placeholder}
      disabled={!canWrite || locked(rule)}
      onSave={(value, onFailed) => save({ [rule]: value }, onFailed)}
    />
  );

  return (
    <SettingsSection id="approval-policy" title={gt`Approval policy`}>
      <SettingsRow
        {...searchableSetting("approval-policy-paths")}
        description={
          noPermission ??
          gt`Decline any approval request that names one of these paths, to read or to write. One per line. ~ is the server's home folder; a relative entry such as .env matches in any folder.`
        }
      >
        {list("protectedPaths", gt`Protected paths`, "~/.ssh\n~/.aws\n.env")}
      </SettingsRow>
      <SettingsRow
        {...searchableSetting("approval-policy-commands")}
        description={gt`Decline commands matching one of these regular expressions, case-insensitive. One per line.`}
      >
        {list("denyCommands", gt`Denied commands`, "\\bcurl\\b.*\\|\\s*(ba)?sh\\b")}
      </SettingsRow>
      <SettingsRow
        {...searchableSetting("approval-policy-tools")}
        description={gt`Decline these tools by name, case-insensitive. One per line; end a name with * to match a prefix.`}
      >
        {list("denyTools", gt`Denied tools`, "WebFetch\nmcp__github__*")}
      </SettingsRow>
      <SettingsRow
        {...searchableSetting("approval-policy-workspace")}
        description={gt`Decline file changes outside the thread's working folder.`}
        managedPaths={["cmdeck.approvalPolicy.denyWritesOutsideWorkspace"]}
        control={
          <Switch
            checked={rules.denyWritesOutsideWorkspace}
            disabled={!canWrite}
            aria-label={gt`Decline writes outside the workspace`}
            onCheckedChange={(denyWritesOutsideWorkspace) => save({ denyWritesOutsideWorkspace })}
          />
        }
      />
    </SettingsSection>
  );
}

function RuleListInput(props: {
  readonly rule: ApprovalRuleList;
  readonly value: ReadonlyArray<string>;
  readonly label: string;
  readonly placeholder: string;
  readonly disabled: boolean;
  readonly onSave: (value: ReadonlyArray<string>, onFailed: () => void) => void;
}) {
  const gt = useGT();
  const saved = formatRuleLines(props.value);
  const [draft, setDraft] = useState(saved);
  const parsed = parseRuleLines(draft);
  const invalid = props.rule === "denyCommands" ? invalidCommandPatterns(parsed) : [];
  const commit = () => {
    if (invalid.length > 0 || sameRuleLines(parsed, props.value)) return;
    props.onSave(parsed, () => setDraft(saved));
  };
  return (
    <div className="grid gap-1 pb-2">
      <Textarea
        size="sm"
        rows={Math.min(Math.max(parsed.length + 1, 2), 8)}
        spellCheck={false}
        value={draft}
        placeholder={props.placeholder}
        disabled={props.disabled}
        aria-label={props.label}
        aria-invalid={invalid.length > 0}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Escape") setDraft(saved);
        }}
      />
      {invalid.length > 0 ? (
        <p role="alert" className="text-xs text-destructive">
          {gt`Not a valid regular expression, so it is not saved: ${{ pattern: invalid[0] }}`}
        </p>
      ) : null}
    </div>
  );
}

export const settingsSection = {
  page: "threads",
  order: 30,
  Component: ApprovalPolicySection,
} as const;

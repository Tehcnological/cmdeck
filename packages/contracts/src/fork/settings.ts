import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ModelSelection } from "../modelSelection.ts";
import { AgentBrakesSettings, AgentBrakesSettingsPatch } from "./agentBrakes.ts";
import { AgentDisciplineSettings, AgentDisciplineSettingsPatch } from "./agentDiscipline.ts";
import { ApprovalPolicyRules, ApprovalPolicyRulesPatch } from "./approvalPolicy.ts";
import { CloudflareAccessSettings, CloudflareAccessSettingsPatch } from "./cloudflareAccess.ts";
import { DecisionModelSetting } from "./decisions.ts";
import { MemoryEmbedderSetting } from "./memory.ts";
import { HeartbeatSettings, HeartbeatSettingsPatch } from "./monitoring.ts";

/**
 * Models a scheduled task's new thread runs on for each routing tier; an unset tier keeps the
 * task's model. `null` is unset too: settings patches merge, so null is how Settings clears a tier.
 */
export const RoutingTierModels = Schema.Struct({
  simple: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  medium: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  complex: Schema.optionalKey(Schema.NullOr(ModelSelection)),
});
export type RoutingTierModels = typeof RoutingTierModels.Type;

/** One usage alert threshold, in percent of a limit window used. */
export const UsageAlertPercent = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }));

/**
 * Fork-only server settings, kept under one `cmdeck` key that upstream clients ignore. Each module
 * adds a field whose decoding default leaves the module off.
 */
export const CmdeckSettings = Schema.Struct({
  /** Memory injects nothing, lists no items and keeps no turn records while this is off. */
  memoryEnabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** The text generator decision points ask once a point has consent; null keeps every point on its rule. */
  decisionModel: Schema.NullOr(DecisionModelSetting).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  routingTierModels: RoutingTierModels.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Embeds memory for search by meaning; null keeps memory search on keywords and off the network. */
  memoryEmbedder: Schema.NullOr(MemoryEmbedderSetting).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  /**
   * Usage alerts fire when a limit window passes one of these; empty turns them off. Without an
   * enabled notification channel nothing is sent, so the default stays inert.
   */
  usageAlertPercents: Schema.Array(UsageAlertPercent).pipe(
    Schema.withDecodingDefault(Effect.succeed([80])),
  ),
  /** Deny rules for provider approvals; a managed policy can set and lock them. */
  approvalPolicy: ApprovalPolicyRules.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Unlike the modules above, on by default: it is how CMDeck wants agents to work. */
  agentDiscipline: AgentDisciplineSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Brakes on agents driving each other (WI-4.07); on by default like agent discipline. */
  agentBrakes: AgentBrakesSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  heartbeat: HeartbeatSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Serves pinned HTTPS on this machine's LAN addresses as a backup route; off opens no listener. */
  lanFallback: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  /** Checks Cloudflare Access assertions on the tunnel address; off makes no request. */
  cloudflareAccess: CloudflareAccessSettings.pipe(Schema.withDecodingDefault(Effect.succeed({}))),
  /** Archives a worktree thread once its pull request merges and nothing on it is unpushed. */
  autoArchiveMergedWorktrees: Schema.Boolean.pipe(
    Schema.withDecodingDefault(Effect.succeed(false)),
  ),
  /** Frees the GPU: CMDeck sends nothing of its own to a local model while this is true. */
  localModelsOff: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
});

export const CmdeckSettingsPatch = Schema.Struct({
  memoryEnabled: Schema.optionalKey(Schema.Boolean),
  decisionModel: Schema.optionalKey(Schema.NullOr(DecisionModelSetting)),
  routingTierModels: Schema.optionalKey(RoutingTierModels),
  memoryEmbedder: Schema.optionalKey(Schema.NullOr(MemoryEmbedderSetting)),
  usageAlertPercents: Schema.optionalKey(Schema.Array(UsageAlertPercent)),
  approvalPolicy: Schema.optionalKey(ApprovalPolicyRulesPatch),
  agentDiscipline: Schema.optionalKey(AgentDisciplineSettingsPatch),
  agentBrakes: Schema.optionalKey(AgentBrakesSettingsPatch),
  heartbeat: Schema.optionalKey(HeartbeatSettingsPatch),
  lanFallback: Schema.optionalKey(Schema.Boolean),
  cloudflareAccess: Schema.optionalKey(CloudflareAccessSettingsPatch),
  autoArchiveMergedWorktrees: Schema.optionalKey(Schema.Boolean),
  localModelsOff: Schema.optionalKey(Schema.Boolean),
});

/**
 * The scope each CMDeck setting's write needs besides `settings:write`. Settings that open network
 * access, loosen agent limits, or choose where prompts go need `access:write`, so a grant narrowed to
 * `settings:write` can't change them. Exhaustive: a new key fails typecheck until its scope is chosen.
 */
const CMDECK_SETTING_SCOPE = {
  memoryEnabled: "settings",
  decisionModel: "access",
  routingTierModels: "access",
  memoryEmbedder: "settings",
  usageAlertPercents: "settings",
  approvalPolicy: "access",
  agentDiscipline: "access",
  agentBrakes: "access",
  heartbeat: "settings",
  lanFallback: "access",
  cloudflareAccess: "access",
  autoArchiveMergedWorktrees: "settings",
  localModelsOff: "settings",
} as const satisfies Record<keyof typeof CmdeckSettingsPatch.Type, "settings" | "access">;

export const changesAccessGatedSetting = (patch: typeof CmdeckSettingsPatch.Type | undefined) =>
  patch !== undefined &&
  Object.entries(CMDECK_SETTING_SCOPE).some(
    ([key, scope]) =>
      scope === "access" && patch[key as keyof typeof CMDECK_SETTING_SCOPE] !== undefined,
  );

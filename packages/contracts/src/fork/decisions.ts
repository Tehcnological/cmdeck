import * as Schema from "effect/Schema";

import { IsoDateTime, ProjectId, TrimmedNonEmptyString } from "../baseSchemas.ts";
import { ProviderInstanceId } from "../providerInstance.ts";

/** Where the decision service may ask a question. Each has a deterministic rule that also serves as its fallback. */
export const DecisionPoint = Schema.Literals([
  "modelRouting",
  "memoryNarrowing",
  "wakeSuppression",
  "riskAnnotation",
  /** Lessons from a project's chats (WI-2.07); consented per project, Local by default with a local model. */
  "lessons",
  /** Skill proposals from a project's busy sessions (WI-3.05); consented per project like lessons. */
  "skillProposals",
]);
export type DecisionPoint = typeof DecisionPoint.Type;

/**
 * What a consent allows a point to ask. `local`: a model API on this machine, the local network or
 * the tailnet. `remote`: any configured model API, granted only per project.
 */
export const DecisionConsentSource = Schema.Literals(["local", "remote"]);
export type DecisionConsentSource = typeof DecisionConsentSource.Type;

/** A project's own choice for a point: a consent, or `off` to opt out of the point's default. */
export const DecisionChoice = Schema.Literals(["off", "local", "remote"]);
export type DecisionChoice = typeof DecisionChoice.Type;

/** Points that read a project's chats. With a local decision model they are on for every project. */
const LOCAL_BY_DEFAULT_POINTS: ReadonlyArray<DecisionPoint> = ["lessons", "skillProposals"];

export const isLocalByDefault = (point: DecisionPoint): boolean =>
  LOCAL_BY_DEFAULT_POINTS.includes(point);

/**
 * The consent a point has for a project: its explicit choice, else Local model only for the points
 * that default to it while the decision model is local. A remote model is never a default.
 */
export const resolveDecisionConsent = (
  point: DecisionPoint,
  choice: DecisionChoice | undefined,
  modelLocal: boolean,
): DecisionConsentSource | undefined =>
  choice === "off"
    ? undefined
    : (choice ?? (modelLocal && isLocalByDefault(point) ? "local" : undefined));

export const DecisionConsent = Schema.Struct({
  point: DecisionPoint,
  /** Null covers every project; a remote consent always names one. */
  projectId: Schema.NullOr(ProjectId),
  source: DecisionConsentSource,
  grantedAt: IsoDateTime,
});
export type DecisionConsent = typeof DecisionConsent.Type;

/** A null `source` withdraws the choice, so the point's default applies; `off` opts out of it. */
export const DecisionConsentSetInput = Schema.Struct({
  point: DecisionPoint,
  projectId: Schema.NullOr(ProjectId),
  source: Schema.NullOr(DecisionChoice),
});
export type DecisionConsentSetInput = typeof DecisionConsentSetInput.Type;

/** The text generator the decision service asks, from `cmdeck.decisionModel`. */
export const DecisionModelSetting = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
});
export type DecisionModelSetting = typeof DecisionModelSetting.Type;

export const DecisionsStatus = Schema.Struct({
  model: Schema.NullOr(
    Schema.Struct({
      instanceId: ProviderInstanceId,
      model: TrimmedNonEmptyString,
      /** Whether its address is on this machine, the local network or the tailnet. */
      local: Schema.Boolean,
    }),
  ),
  consents: Schema.Array(DecisionConsent),
  /** Explicit `off` choices; absent from servers that predate them. */
  optOuts: Schema.optionalKey(
    Schema.Array(Schema.Struct({ point: DecisionPoint, projectId: Schema.NullOr(ProjectId) })),
  ),
});
export type DecisionsStatus = typeof DecisionsStatus.Type;

export class DecisionsError extends Schema.TaggedError<DecisionsError>()("DecisionsError", {
  detail: Schema.String,
  cause: Schema.optionalKey(Schema.Defect()),
}) {
  override get message(): string {
    return this.detail;
  }
}

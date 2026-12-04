import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";

import {
  AuthAccessWriteScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  EnvironmentAuthorizationError,
} from "../auth.ts";
import { DecisionsError } from "./decisions.ts";
import type { ForkRpcScopes } from "./rpc.ts";
import {
  SkillProposal,
  SkillProposalApproveInput,
  SkillProposalInput,
  SkillProposalsError,
  SkillProposalsList,
  SkillProposalsProjectInput,
} from "./skillProposals.ts";

// Which projects are opted in is read from `cmdeck.decisions.status` (consents for `skillProposals`).
export const methods = {
  skillProposalsList: "cmdeck.skillProposals.list",
  skillProposalsSetProject: "cmdeck.skillProposals.setProject",
  skillProposalsApprove: "cmdeck.skillProposals.approve",
  skillProposalsReject: "cmdeck.skillProposals.reject",
  skillProposalsReopen: "cmdeck.skillProposals.reopen",
  skillProposalsArchive: "cmdeck.skillProposals.archive",
  skillProposalsRestore: "cmdeck.skillProposals.restore",
} as const;

const Failure = Schema.Union([SkillProposalsError, EnvironmentAuthorizationError]);

export const rpcs = [
  Rpc.make(methods.skillProposalsList, {
    payload: Schema.Struct({}),
    success: SkillProposalsList,
    error: Failure,
  }),
  Rpc.make(methods.skillProposalsSetProject, {
    payload: SkillProposalsProjectInput,
    error: Schema.Union([DecisionsError, EnvironmentAuthorizationError]),
  }),
  Rpc.make(methods.skillProposalsApprove, {
    payload: SkillProposalApproveInput,
    success: SkillProposal,
    error: Failure,
  }),
  Rpc.make(methods.skillProposalsReject, {
    payload: SkillProposalInput,
    success: SkillProposal,
    error: Failure,
  }),
  Rpc.make(methods.skillProposalsReopen, {
    payload: SkillProposalInput,
    success: SkillProposal,
    error: Failure,
  }),
  Rpc.make(methods.skillProposalsArchive, {
    payload: SkillProposalInput,
    success: SkillProposal,
    error: Failure,
  }),
  Rpc.make(methods.skillProposalsRestore, {
    payload: SkillProposalInput,
    success: SkillProposal,
    error: Failure,
  }),
] as const;

export const readScopes = {
  [methods.skillProposalsList]: AuthOrchestrationReadScope,
} as const;

// Each writes to a harness's skill folder in the user's home or lets chats reach a model.
export const scopes = {
  // Opting in is a decision consent, as `cmdeck.decisions.setConsent` is.
  [methods.skillProposalsSetProject]: AuthAccessWriteScope,
  [methods.skillProposalsApprove]: AuthSettingsWriteScope,
  [methods.skillProposalsReject]: AuthSettingsWriteScope,
  [methods.skillProposalsReopen]: AuthSettingsWriteScope,
  [methods.skillProposalsArchive]: AuthSettingsWriteScope,
  [methods.skillProposalsRestore]: AuthSettingsWriteScope,
} as const satisfies ForkRpcScopes<typeof rpcs, typeof readScopes>;

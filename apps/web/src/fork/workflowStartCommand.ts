import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import { CMDECK_WS_METHODS } from "@t3tools/contracts/fork";
import * as Atom from "effect/reactivity/Atom";
import type * as Schema from "effect/Schema";

import { connectionAtomRuntime } from "../connection/runtime";

export const startWorkflow = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:workflow-start",
  tag: CMDECK_WS_METHODS.workflowStart,
});

/** The Start dialog on the workflows page is open; the palette opens it there. */
export const workflowStartOpenAtom = Atom.make(false).pipe(Atom.keepAlive);

/** The run's input as typed: blank is `{}`, anything else must be JSON. */
export function parseWorkflowInput(text: string): { readonly input: Schema.Json } | null {
  if (text.trim() === "") return { input: {} };
  try {
    return { input: JSON.parse(text) };
  } catch {
    return null;
  }
}

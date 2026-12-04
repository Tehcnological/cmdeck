import { AuthProvidersManageScope, type EnvironmentId } from "@t3tools/contracts";
import { type LimitPresentations, providersWithLimits } from "@t3tools/shared/usageLimits";
import { useGT } from "gt-react";
import { useState } from "react";

import { Button } from "../components/ui/button";
import { UsageAccessDialog, type UsageAccessPrompt } from "../components/usage/UsageAccessDialog";
import { readEnvironmentScope } from "../state/session";

/** Agents whose limits wait for usage access, on environments where the viewer may grant it. */
export function needsUsageAccessPrompts(
  presentations: LimitPresentations,
  canAnswer: (environmentId: EnvironmentId) => boolean = (environmentId) =>
    readEnvironmentScope(environmentId, AuthProvidersManageScope),
): readonly UsageAccessPrompt[] {
  return [...presentations].flatMap(([environmentId, presentation]) =>
    canAnswer(environmentId)
      ? providersWithLimits(presentation.serverConfig?.providers ?? [])
          .filter((provider) => provider.usageLimits?.needsUsageAccess)
          .map((provider) => ({
            environmentId,
            environmentLabel: presentation.entry.target.label,
            instanceId: provider.instanceId,
            driver: provider.driver,
          }))
      : [],
  );
}

/** Opens the same usage access question the first Usage visit and thread details ask. */
export function UsageAccessSetupButton({
  prompts,
}: {
  readonly prompts: readonly UsageAccessPrompt[];
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="xs" variant="outline" onClick={() => setOpen(true)}>
        {gt({ context: "allow reading an agent's usage limits" })`Set up`}
      </Button>
      {open ? <UsageAccessDialog prompts={prompts} onOpenChange={setOpen} /> : null}
    </>
  );
}

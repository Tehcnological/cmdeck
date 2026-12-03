// The sessions a desktop backend publishes for `cmdeck` CLI commands look like any bot client.
// Revoking one breaks the CLI until the app restarts, so the row says so and Revoke asks first.
import { T, useGT } from "gt-react";

import { requestConfirmDialog } from "~/confirmDialog";

type CliSession = { readonly publishedForCli?: boolean };

export function CliSessionNote(props: { readonly session: CliSession }) {
  if (props.session.publishedForCli !== true) return null;
  return (
    <p className="text-xs text-muted-foreground">
      <T>Used by the cmdeck CLI on this machine</T>
    </p>
  );
}

/** Revokes at once, except a published CLI session, which asks first. */
export function useConfirmCliSessionRevoke() {
  const gt = useGT();
  return async (session: CliSession | undefined, revoke: () => Promise<void>) => {
    if (session?.publishedForCli === true) {
      const question = gt(
        "Revoke this session? The cmdeck CLI on this machine stops working until CMDeck restarts.",
      );
      const confirmed =
        (await requestConfirmDialog(question, { variant: "destructive" })) ??
        window.confirm(question);
      if (!confirmed) return;
    }
    await revoke();
  };
}

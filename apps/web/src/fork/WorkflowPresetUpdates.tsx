import { RegistryContext, useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, WorkflowPresetStatus } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { T, useGT } from "gt-react";
import { PackageCheckIcon } from "lucide-react";
import { useContext, useState } from "react";

import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
import { Button } from "../components/ui/button";
import { cn } from "../lib/utils";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { presetStatus, reopenedPresetAtom, updatePreset } from "./presetUpdates";
import { offeredUpdates, patchLines } from "./presetUpdates.logic";

type Notice = { readonly tone: "done" | "failed"; readonly text: string };

/**
 * The workflows page's offer to update installed presets: a diff first, then "Update preset"
 * (the old file is backed up) or "Keep mine". Nothing changes without a click here.
 */
export function WorkflowPresetUpdates({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const registry = useContext(RegistryContext);
  const status = useEnvironmentQuery(presetStatus({ environmentId, input: {} }));
  const canUpdate = useAtomValue(updatePreset.permissionAtom(environmentId));
  const update = useAtomCommand(updatePreset, { reportFailure: false });
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<Notice | null>(null);

  const reopened = useAtomValue(reopenedPresetAtom);
  const offered = offeredUpdates(status.data?.presets ?? [], reopened);
  if (offered.length === 0 && notice === null) return null;

  const review = (id: string) => {
    // Read the file again each time it is opened: it may have changed since.
    registry.refresh(presetStatus({ environmentId, input: { review: id } }));
    setNotice(null);
    setOpen(id);
  };

  const choose = async (
    preset: WorkflowPresetStatus,
    sha256: string,
    choice: "update" | "keep",
  ) => {
    setBusy(true);
    const result = await update({ environmentId, input: { id: preset.id, sha256, choice } });
    setBusy(false);
    status.refresh();
    if (result._tag === "Failure") {
      const error = Cause.squash(result.cause);
      setNotice({ tone: "failed", text: error instanceof Error ? error.message : String(error) });
      registry.refresh(presetStatus({ environmentId, input: { review: preset.id } }));
      return;
    }
    setOpen(null);
    registry.set(reopenedPresetAtom, null);
    setNotice({
      tone: "done",
      text:
        result.value.backup === undefined
          ? gt("Kept your {name}. CMDeck offers its next version when one ships.", {
              name: preset.name,
            })
          : gt("Updated {name}. Your previous file is saved at {backup}.", {
              name: preset.name,
              backup: result.value.backup,
            }),
    });
  };

  return (
    <div className="border-b px-4 py-3 sm:px-6">
      <Alert variant="info">
        <PackageCheckIcon />
        <AlertTitle>
          {offered.length === 0
            ? gt("Workflow presets are up to date")
            : gt(
                "{count, plural, one {{count} workflow preset has a newer version} other {{count} workflow presets have newer versions}}",
                { count: offered.length },
              )}
        </AlertTitle>
        <AlertDescription>
          {offered.length === 0 ? null : (
            <>
              <T>
                CMDeck ships newer versions of presets you added. Review the changes before
                updating: the file you have now is copied to the preset-backups folder first.
              </T>
              {canUpdate ? null : (
                <p>
                  <T>Updating needs terminal access to this server.</T>
                </p>
              )}
            </>
          )}
          {notice === null ? null : (
            <p className={cn("break-all", notice.tone === "failed" && "text-destructive")}>
              {notice.text}
            </p>
          )}
        </AlertDescription>
      </Alert>
      {offered.length === 0 ? null : (
        <ul className="mt-3 max-h-[60dvh] space-y-3 overflow-y-auto overscroll-contain">
          {offered.map((preset) => (
            <li key={preset.id} className="rounded-lg border">
              <div className="flex flex-wrap items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate font-mono text-sm">{preset.name}</p>
                  <p className="text-muted-foreground text-xs">
                    {preset.state === "outdated"
                      ? gt("Unchanged since CMDeck added it.")
                      : preset.state === "modified"
                        ? gt("Changed since CMDeck added it. Updating replaces your changes.")
                        : gt(
                            "Differs from the version CMDeck ships and may hold your own changes.",
                          )}
                  </p>
                </div>
                {open === preset.id ? null : (
                  <Button size="sm" variant="outline" onClick={() => review(preset.id)}>
                    <T context="read a preset's changes before updating it">Review</T>
                  </Button>
                )}
              </div>
              {open === preset.id ? (
                <PresetReview
                  environmentId={environmentId}
                  preset={preset}
                  canUpdate={canUpdate}
                  busy={busy}
                  onChoose={(sha256, choice) => void choose(preset, sha256, choice)}
                  onClose={() => setOpen(null)}
                />
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function PresetReview(props: {
  readonly environmentId: EnvironmentId;
  readonly preset: WorkflowPresetStatus;
  readonly canUpdate: boolean;
  readonly busy: boolean;
  readonly onChoose: (sha256: string, choice: "update" | "keep") => void;
  readonly onClose: () => void;
}) {
  const query = useEnvironmentQuery(
    presetStatus({ environmentId: props.environmentId, input: { review: props.preset.id } }),
  );
  const review = query.data?.review;
  return (
    <div className="border-t">
      {query.error !== null ? (
        <p className="px-3 py-2 text-destructive text-sm">{query.error}</p>
      ) : review === undefined ? (
        <p className="px-3 py-2 text-muted-foreground text-sm" role="status">
          <T>Loading the changes…</T>
        </p>
      ) : (
        <>
          <p className="px-3 pt-2 text-muted-foreground text-xs">
            <T>
              Lines starting with - are in your file; lines starting with + are in the new version.
            </T>
          </p>
          <pre className="max-h-80 overflow-auto px-3 py-2 font-mono text-xs">
            {patchLines(review.patch).map((line, index) => (
              <div
                // oxlint-disable-next-line react/no-array-index-key -- diff lines repeat and never reorder
                key={index}
                className={cn(
                  line.kind === "add" && "bg-success/8 text-success-foreground",
                  line.kind === "remove" && "bg-destructive/8 text-destructive-foreground",
                  line.kind === "hunk" && "text-muted-foreground",
                )}
              >
                {line.text || " "}
              </div>
            ))}
          </pre>
        </>
      )}
      <div className="flex flex-wrap justify-end gap-2 border-t px-3 py-2">
        <Button size="sm" variant="ghost" disabled={props.busy} onClick={props.onClose}>
          <T>Cancel</T>
        </Button>
        {props.canUpdate && review !== undefined ? (
          <>
            <Button
              size="sm"
              variant="outline"
              disabled={props.busy}
              onClick={() => props.onChoose(review.sha256, "keep")}
            >
              <T context="keep my version of a workflow preset instead of updating it">Keep mine</T>
            </Button>
            <Button
              size="sm"
              disabled={props.busy}
              onClick={() => props.onChoose(review.sha256, "update")}
            >
              <T>Update preset</T>
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

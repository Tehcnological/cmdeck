import { useAtomValue } from "@effect/atom-react";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CMDECK_WS_METHODS,
  type EnvironmentId,
  type SkillProposal,
  type SkillTarget,
} from "@t3tools/contracts";
import { T, useGT, Var } from "gt-react";
import { useEffect, useState } from "react";

import { RelativeTime } from "../../components/RelativeTime";
import { SettingsRow, SettingsSection } from "../../components/settings/settingsLayout";
import { Button } from "../../components/ui/button";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { LESSON_CHOICES, type LessonChoice, lessonChoice, lessonProjects } from "./lessons.logic";
import { decisionsStatus } from "./LessonsSection";
import { groupSkillProposals, SKILL_TARGET_NAMES, skillFailure } from "./skillProposals.logic";

const skillProposalsList = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:skill-proposals-list",
  tag: CMDECK_WS_METHODS.skillProposalsList,
  staleTimeMs: 0,
});
const setSkillProposalsProject = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:skill-proposals-set-project",
  tag: CMDECK_WS_METHODS.skillProposalsSetProject,
});
const approveSkill = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:skill-proposals-approve",
  tag: CMDECK_WS_METHODS.skillProposalsApprove,
});
const rejectSkill = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:skill-proposals-reject",
  tag: CMDECK_WS_METHODS.skillProposalsReject,
});
const reopenSkill = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:skill-proposals-reopen",
  tag: CMDECK_WS_METHODS.skillProposalsReopen,
});
const archiveSkill = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:skill-proposals-archive",
  tag: CMDECK_WS_METHODS.skillProposalsArchive,
});
const restoreSkill = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:skill-proposals-restore",
  tag: CMDECK_WS_METHODS.skillProposalsRestore,
});

const TARGETS = Object.keys(SKILL_TARGET_NAMES) as ReadonlyArray<SkillTarget>;

/** Settings > Memory (WI-3.05): which projects may propose skills, and the proposals to review. */
export function SkillProposalsSection({
  environmentId,
}: {
  readonly environmentId: EnvironmentId;
}) {
  const gt = useGT();
  const status = useEnvironmentQuery(decisionsStatus({ environmentId, input: {} }));
  const query = useEnvironmentQuery(skillProposalsList({ environmentId, input: {} }));
  const canWrite = useAtomValue(approveSkill.permissionAtom(environmentId));
  const setProject = useAtomCommand(setSkillProposalsProject);
  const projects = lessonProjects(useProjects(), environmentId);
  const { pending, written, rejected } = groupSkillProposals(query.data);
  const { refresh } = query;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a server worker adds proposals in the background; read them again whenever the section opens
  useEffect(() => {
    refresh();
  }, [refresh]);
  const labels = {
    off: gt("Off", { $context: "skill proposals for a project" }),
    local: gt("Local model only"),
    remote: gt("Any model"),
  } satisfies Record<LessonChoice, string>;

  return (
    <SettingsSection
      id="memory-skill-proposals"
      title={gt("Skill proposals", { $context: "settings section" })}
      headerAction={
        <Button size="xs" variant="ghost" onClick={refresh}>
          <T>Refresh</T>
        </Button>
      }
    >
      <SettingsRow
        title={gt("Propose skills from busy sessions")}
        description={gt(
          "When a session in a project you turn on here used tools a lot and touched no credential files, the decision model may draft a reusable skill. Drafts are redacted, and ones with risky commands are dropped. Nothing is written until you approve it. Skills CMDeck wrote that go unused for 30 days move to an archive you can restore from.",
        )}
      />
      {projects.map((project) => {
        const choice = lessonChoice(status.data, project.id, "skillProposals");
        return (
          <SettingsRow
            key={project.id}
            title={project.title}
            control={
              <Select
                value={choice}
                disabled={!canWrite || status.data === null}
                onValueChange={(value) => {
                  const next = LESSON_CHOICES.find((option) => option === value);
                  if (next === undefined || next === choice) return;
                  void setProject({
                    environmentId,
                    input: { projectId: project.id, source: next === "off" ? null : next },
                  }).then(status.refresh);
                }}
              >
                <SelectTrigger
                  aria-label={gt("Skill proposals for {project}", { project: project.title })}
                  className="min-w-40"
                  size="xs"
                >
                  <SelectValue>{labels[choice]}</SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  {LESSON_CHOICES.map((option) => (
                    <SelectItem key={option} value={option}>
                      {labels[option]}
                    </SelectItem>
                  ))}
                </SelectPopup>
              </Select>
            }
          />
        );
      })}
      {query.error === null ? null : (
        <p className="border-t px-3 py-3 text-destructive text-sm sm:px-4">{query.error}</p>
      )}
      {pending.map((proposal) => (
        <PendingSkill
          key={proposal.id}
          environmentId={environmentId}
          proposal={proposal}
          canWrite={canWrite}
          targets={query.data?.targets ?? []}
          onChanged={refresh}
        />
      ))}
      {[...written, ...rejected].map((proposal) => (
        <ReviewedSkill
          key={proposal.id}
          environmentId={environmentId}
          proposal={proposal}
          canWrite={canWrite}
          onChanged={refresh}
        />
      ))}
    </SettingsSection>
  );
}

function PendingSkill(props: {
  readonly environmentId: EnvironmentId;
  readonly proposal: SkillProposal;
  readonly canWrite: boolean;
  readonly targets: ReadonlyArray<{ readonly target: SkillTarget; readonly path: string }>;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const approve = useAtomCommand(approveSkill);
  const reject = useAtomCommand(rejectSkill);
  const [target, setTarget] = useState<SkillTarget>("claude");
  const [error, setError] = useState<{ readonly message: string; readonly exists: boolean }>();
  const [busy, setBusy] = useState(false);
  const { proposal } = props;
  const folder = props.targets.find((entry) => entry.target === target)?.path ?? "";

  const run = async (action: "approve" | "replace" | "reject") => {
    setBusy(true);
    const result =
      action === "reject"
        ? await reject({ environmentId: props.environmentId, input: { id: proposal.id } })
        : await approve({
            environmentId: props.environmentId,
            input: { id: proposal.id, target, ...(action === "replace" ? { replace: true } : {}) },
          });
    setBusy(false);
    if (result._tag === "Success") {
      setError(undefined);
      props.onChanged();
    } else {
      setError(skillFailure(squashAtomCommandFailure(result)));
    }
  };

  return (
    <SettingsRow
      title={proposal.name}
      description={proposal.description}
      control={
        props.canWrite ? (
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={target}
              onValueChange={(value) => {
                const next = TARGETS.find((option) => option === value);
                if (next !== undefined) {
                  setTarget(next);
                  setError(undefined);
                }
              }}
            >
              <SelectTrigger aria-label={gt("Skill folder")} className="min-w-28" size="xs">
                <SelectValue>{SKILL_TARGET_NAMES[target]}</SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {TARGETS.map((option) => (
                  <SelectItem key={option} value={option}>
                    {SKILL_TARGET_NAMES[option]}
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
            <Button size="xs" disabled={busy} onClick={() => void run("approve")}>
              {gt("Approve", { $context: "write a proposed skill" })}
            </Button>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => void run("reject")}>
              {gt("Reject", { $context: "decline a proposed skill" })}
            </Button>
          </div>
        ) : null
      }
    >
      <div className="flex flex-col gap-2 pt-2">
        <p className="text-muted-foreground text-xs">
          {gt("Approving writes {file} into {folder}.", {
            file: `${proposal.name}/SKILL.md`,
            folder,
          })}
        </p>
        <details>
          <summary className="cursor-pointer text-muted-foreground text-xs">
            <T>Show SKILL.md</T>
          </summary>
          <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md border bg-muted/40 p-2 text-xs">
            {proposal.content}
          </pre>
        </details>
        {error === undefined ? null : (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-destructive text-xs">{error.message}</p>
            {error.exists ? (
              <Button
                size="xs"
                variant="destructive-outline"
                disabled={busy}
                onClick={() => void run("replace")}
              >
                {gt("Replace it (the old skill moves to the archive)")}
              </Button>
            ) : null}
          </div>
        )}
      </div>
    </SettingsRow>
  );
}

function ReviewedSkill(props: {
  readonly environmentId: EnvironmentId;
  readonly proposal: SkillProposal;
  readonly canWrite: boolean;
  readonly onChanged: () => void;
}) {
  const gt = useGT();
  const archive = useAtomCommand(archiveSkill);
  const restore = useAtomCommand(restoreSkill);
  const reopen = useAtomCommand(reopenSkill);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const { proposal } = props;
  const archived = proposal.status === "archived";
  const rejected = proposal.status === "rejected";

  const run = async () => {
    setBusy(true);
    const input = { environmentId: props.environmentId, input: { id: proposal.id } };
    const result = rejected
      ? await reopen(input)
      : archived
        ? await restore(input)
        : await archive(input);
    setBusy(false);
    if (result._tag === "Success") {
      setError(undefined);
      props.onChanged();
    } else {
      setError(skillFailure(squashAtomCommandFailure(result)).message);
    }
  };

  return (
    <SettingsRow
      title={proposal.name}
      description={
        rejected ? (
          gt("Rejected. Reopen puts it back with the proposals to review.")
        ) : archived ? (
          gt("Archived. Restore puts it back in {folder}.", { folder: proposal.path ?? "" })
        ) : (
          <>
            {gt("Installed in {folder}.", { folder: proposal.path ?? "" })}{" "}
            {proposal.lastUsedAt === null ? null : (
              <T>
                Last used{" "}
                <Var>
                  <RelativeTime timestamp={proposal.lastUsedAt} />
                </Var>
                .
              </T>
            )}
          </>
        )
      }
      control={
        props.canWrite ? (
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void run()}>
            {rejected
              ? gt("Reopen", { $context: "bring back a rejected skill proposal" })
              : archived
                ? gt("Restore", { $context: "restore an archived skill" })
                : gt("Archive", { $context: "move a skill to the archive" })}
          </Button>
        ) : null
      }
    >
      {error === undefined ? null : <p className="pt-2 text-destructive text-xs">{error}</p>}
    </SettingsRow>
  );
}

import { AuthTerminalOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type {
  InferenceDiscoveredServer,
  InferenceDiscoveryResult,
} from "@t3tools/contracts/inference";
import type { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  type AtomCommandResult,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { describeInferenceModelContext } from "@t3tools/client-runtime/state/inference-presentation";
import * as Result from "effect/Result";
import { msg, T, useGT, useMessages, Var, select, part } from "gt-react";
import { CheckIcon, CpuIcon, SearchIcon } from "lucide-react";
import { useContext, useEffect, useState } from "react";

import {
  AGENT_ONBOARDING_THREAD_ID,
  AgentInstallTerminal,
  type AgentTerminalSession,
} from "../../fork/AgentInstallTerminal";
import { StartLmStudioServer } from "../../fork/localEngines/StartLmStudioServer";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import type { MessageResolver } from "../../i18n/messages";
import {
  isInstallableAgentDriver,
  resolveOnboardingProviderInstallCommand,
} from "../../onboarding/providerReadiness.logic";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useThreadRunningTerminalIds } from "../../state/terminalSessions";
import { useAtomCommand } from "../../state/use-atom-command";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Radio, RadioGroup } from "../ui/radio-group";
import { Spinner } from "../ui/spinner";
import { normalizeInferenceServerBaseUrl } from "./InferenceSettings.logic";
import {
  describeBackgroundWriting,
  linkedModelSlug,
  localModelAgentChoices,
  planLocalModelSetup,
  UNSLOTH_STUDIO_ENGINE,
  unslothStudioKeyHint,
} from "./localModelSetup.logic";

const NO_PROVIDERS: ReadonlyArray<ServerProvider> = [];

type Search =
  | { readonly status: "searching" }
  | { readonly status: "done"; readonly result: InferenceDiscoveryResult }
  | { readonly status: "failed"; readonly message: string };

type Progress =
  | { readonly step: "choose" }
  | { readonly step: "connecting"; readonly message: string }
  | { readonly step: "done"; readonly lines: ReadonlyArray<string>; readonly note: string }
  | {
      readonly step: "incomplete";
      readonly title: string;
      readonly message: string;
      readonly canRetry: boolean;
      /** The linked agent is not installed; full setup's install terminal is the way forward. */
      readonly install?: { readonly instanceId: ProviderInstanceId; readonly driver: string };
    };

type Selection = { readonly baseUrl: string; readonly modelId: string };

const failureMessage = (
  result: Parameters<typeof squashAtomCommandFailure>[0],
  resolve: MessageResolver,
) => {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? error.message : resolve(msg("The request failed."));
};

const searchFromResult = (
  result: AtomCommandResult<InferenceDiscoveryResult, unknown>,
  resolve: MessageResolver,
): Search =>
  result._tag === "Failure"
    ? { status: "failed", message: failureMessage(result, resolve) }
    : { status: "done", result: result.value };

/** A server already in use comes first, so reopening the dialog does not suggest a switch. */
function defaultSelection(servers: ReadonlyArray<InferenceDiscoveredServer>): Selection | null {
  const ready = servers.filter((server) => server.status === "ready");
  const pick = ready.find((server) => server.registeredServerId !== undefined) ?? ready[0];
  const model = pick?.models[0];
  return pick === undefined || model === undefined
    ? null
    : { baseUrl: pick.baseUrl, modelId: model.id };
}

/**
 * Finds model servers on one environment and makes one of its models the default for new threads:
 * register the server, link an agent to it, then pick the model the agent lists for it.
 */
export function UseLocalModelDialog({
  environmentId,
  machineLabel,
  onClose,
  onAddWithKey,
}: {
  readonly environmentId: EnvironmentId;
  readonly machineLabel: string;
  readonly onClose: () => void;
  /** Opens Add server for a server that wants a key; absent where that dialog is not at hand. */
  readonly onAddWithKey?: (server: InferenceDiscoveredServer) => void;
}) {
  const gt = useGT();
  const resolveMessage = useMessages();
  const settings = useEnvironmentSettings(environmentId);
  const providers =
    useAtomValue(serverEnvironment.providersValueAtom(environmentId)) ?? NO_PROVIDERS;
  const discover = useAtomCommand(serverEnvironment.discoverInferenceServers, {
    reportFailure: false,
  });
  const refreshServers = useAtomCommand(serverEnvironment.refreshInferenceServers, {
    reportFailure: false,
  });
  const refreshProviders = useAtomCommand(serverEnvironment.refreshProviders, {
    reportFailure: false,
  });
  const saveSettings = useAtomCommand(serverEnvironment.updateSettings, { reportFailure: false });
  const serverConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));
  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);
  const [installSession, setInstallSession] = useState<AgentTerminalSession | null>(null);
  // Try again and closing unmount the install terminal, which closes its PTY mid-install.
  const installRunning =
    useThreadRunningTerminalIds({ environmentId, threadId: AGENT_ONBOARDING_THREAD_ID }).length >
      0 && installSession !== null;

  const [search, setSearch] = useState<Search>({ status: "searching" });
  const [address, setAddress] = useState("");
  const [addressError, setAddressError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Selection | null>(null);
  const [driver, setDriver] = useState<ProviderDriverKind | null>(null);
  const [progress, setProgress] = useState<Progress>({ step: "choose" });

  const registry = useContext(RegistryContext);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- searches the environment's machine once when the dialog opens
  useEffect(() => {
    let active = true;
    void runAtomCommand(
      registry,
      serverEnvironment.discoverInferenceServers,
      { environmentId, input: {} },
      { label: "discover inference servers", reportFailure: false, reportDefect: true },
    ).then((result) => {
      if (active) setSearch(searchFromResult(result, resolveMessage));
    });
    return () => {
      active = false;
    };
  }, [environmentId, registry, resolveMessage]);

  const runSearch = async (baseUrl?: string) => {
    setSearch({ status: "searching" });
    const result = await discover({
      environmentId,
      input: baseUrl === undefined ? {} : { baseUrl },
    });
    setSearch(searchFromResult(result, resolveMessage));
    const typed =
      result._tag === "Success" && baseUrl !== undefined
        ? result.value.servers.find((server) => server.baseUrl === baseUrl)
        : undefined;
    if (typed?.status === "ready" && typed.models[0] !== undefined) {
      setChosen({ baseUrl: typed.baseUrl, modelId: typed.models[0].id });
    }
  };

  const servers = search.status === "done" ? search.result.servers : [];
  const selection =
    chosen !== null &&
    servers.some(
      (server) =>
        server.baseUrl === chosen.baseUrl &&
        server.models.some((model) => model.id === chosen.modelId),
    )
      ? chosen
      : defaultSelection(servers);
  const selectedServer = servers.find((server) => server.baseUrl === selection?.baseUrl);
  const choices =
    selectedServer === undefined ? [] : localModelAgentChoices(selectedServer, providers);
  const chosenDriver =
    choices.find((choice) => choice.driver === driver && choice.unavailableReason === undefined)
      ?.driver ?? choices.find((choice) => choice.recommended)?.driver;
  const chosenAgent = choices.find((choice) => choice.driver === chosenDriver);
  const plan =
    selectedServer === undefined || chosenAgent === undefined
      ? null
      : planLocalModelSetup({
          settings,
          server: selectedServer,
          driver: chosenAgent.driver,
          agentLabel: chosenAgent.label,
          machineLabel,
        });

  const loadModelAndFinish = async (
    { instanceId, serverId, serverName }: NonNullable<typeof plan>,
    modelId: string,
    agent: { readonly driver: string; readonly label: string },
  ) => {
    const agentLabel = agent.label;
    setProgress({
      step: "connecting",
      message: gt`Loading the models ${{ agent: agentLabel }} lists…`,
    });
    const refreshed = await refreshProviders({
      environmentId,
      input: { instanceId, refreshModels: true },
    });
    const listed =
      refreshed._tag === "Success"
        ? refreshed.value.providers.find((provider) => provider.instanceId === instanceId)
        : undefined;
    if (listed?.installed === false) {
      setProgress({
        step: "incomplete",
        title: gt`${{ agent: agentLabel }} is not installed on ${{ machine: machineLabel }}`,
        message: gt`${{ server: serverName }} is saved and linked. Install ${{ agent: agentLabel }}, or pick another agent and try again.`,
        canRetry: true,
        install: { instanceId, driver: agent.driver },
      });
      return;
    }
    const slug = linkedModelSlug(listed?.models ?? [], serverId, modelId);
    if (slug === undefined) {
      setProgress({
        step: "incomplete",
        title: gt`${{ agent: agentLabel }} does not list ${{ model: modelId }} yet`,
        message: gt`${{ agent: agentLabel }} is linked to ${{ server: serverName }}, but its model list has not caught up. Try again in a moment.`,
        canRetry: true,
      });
      return;
    }
    const saved = await saveSettings({
      environmentId,
      input: { patch: { defaultModelSelection: { instanceId, model: slug } } },
    });
    if (saved._tag === "Failure") {
      setProgress({
        step: "incomplete",
        title: gt`The default model was not saved`,
        message: failureMessage(saved, resolveMessage),
        canRetry: true,
      });
      return;
    }
    setProgress({
      step: "done",
      lines: [
        `Model server: ${serverName}`,
        `Agent: ${agentLabel}`,
        `New threads on ${machineLabel} use ${modelId}`,
      ],
      note: `Background writing (titles, commit messages, pull request text) uses ${describeBackgroundWriting(settings)}.`,
    });
  };

  const connect = async () => {
    if (plan === null || chosenAgent === undefined || selection === null) return;
    setInstallSession(null);
    setProgress({ step: "connecting", message: gt`Saving…` });
    const patch =
      plan.serverConfig === null
        ? {}
        : { inferenceServers: { [plan.serverId]: plan.serverConfig } };
    if (plan.instanceMutation !== null || plan.serverConfig !== null) {
      const saved = await saveSettings({
        environmentId,
        input: {
          patch,
          ...(plan.instanceMutation === null
            ? {}
            : { providerInstanceMutation: plan.instanceMutation }),
        },
      });
      if (saved._tag === "Failure") {
        setProgress({
          step: "incomplete",
          title: gt`Nothing was saved`,
          message: failureMessage(saved, resolveMessage),
          canRetry: false,
        });
        return;
      }
    }
    setProgress({
      step: "connecting",
      message: gt`Checking ${{ server: plan.serverName }}…`,
    });
    const checked = await refreshServers({ environmentId, input: { id: plan.serverId } });
    const snapshot =
      checked._tag === "Success"
        ? checked.value.inferenceServers.find((server) => server.id === plan.serverId)
        : undefined;
    if (snapshot?.status !== "ready") {
      setProgress({
        step: "incomplete",
        title: gt`${{ server: plan.serverName }} is saved but not ready`,
        message: snapshot?.message ?? gt`It did not answer the check. Start it and try again.`,
        canRetry: true,
      });
      return;
    }
    await loadModelAndFinish(plan, selection.modelId, chosenAgent);
  };

  const checkAddress = () => {
    const normalized = normalizeInferenceServerBaseUrl(address);
    if (Result.isFailure(normalized)) {
      setAddressError(normalized.failure);
      return;
    }
    setAddressError(null);
    void runSearch(normalized.success);
  };

  // The alert's agent, while it is still the one chosen; Install must not install a replaced choice.
  const install =
    progress.step === "incomplete" && progress.install?.driver === chosenDriver
      ? progress.install
      : undefined;
  const openInstall =
    install === undefined ||
    !isInstallableAgentDriver(install.driver) ||
    serverConfig === null ||
    !canOperateTerminal
      ? null
      : {
          environmentId,
          driver: install.driver,
          providerInstanceId: install.instanceId,
          cwd: serverConfig.cwd,
          command: resolveOnboardingProviderInstallCommand(
            install.driver,
            serverConfig.environment.platform.os,
          ),
          keybindings: serverConfig.keybindings,
        };

  const busy = progress.step === "connecting";
  const locked = busy || installRunning;
  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next && !locked) onClose();
      }}
    >
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>
            <T>Use a local model</T>
          </DialogTitle>
          <DialogDescription>
            <T>
              Find a model server on <Var>{machineLabel}</Var> (Ollama, LM Studio, llama.cpp, vLLM,
              SGLang, TensorFold, Unsloth Studio) and run new threads on it. Nothing leaves your
              hardware.
            </T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          {progress.step === "done" ? (
            <div className="grid gap-3">
              <ul className="grid gap-1.5 text-sm">
                {progress.lines.map((line) => (
                  <li key={line} className="flex items-center gap-2">
                    <CheckIcon className="size-4 shrink-0 text-success" aria-hidden />
                    {line}
                  </li>
                ))}
              </ul>
              <p className="text-xs text-muted-foreground">{progress.note}</p>
            </div>
          ) : progress.step === "connecting" ? (
            <p className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
              <Spinner className="size-4" />
              {progress.message}
            </p>
          ) : (
            <div className="grid gap-5">
              {progress.step === "incomplete" ? (
                <Alert variant="warning">
                  <AlertTitle>{progress.title}</AlertTitle>
                  <AlertDescription>{progress.message}</AlertDescription>
                  {openInstall === null ? null : (
                    <AlertAction>
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={installSession !== null}
                        onClick={() => setInstallSession(openInstall)}
                      >
                        <T>Install</T>
                      </Button>
                    </AlertAction>
                  )}
                </Alert>
              ) : null}
              {installSession === null ? null : (
                <AgentInstallTerminal
                  key={installSession.providerInstanceId}
                  session={installSession}
                  onCommandFinished={() =>
                    void refreshProviders({
                      environmentId,
                      input: { instanceId: installSession.providerInstanceId },
                    })
                  }
                  onClose={() => setInstallSession(null)}
                />
              )}
              <section className="grid gap-2" aria-labelledby="local-model-servers">
                <div className="flex items-center justify-between gap-2">
                  <h3 id="local-model-servers" className="text-sm font-medium">
                    <T>
                      Inference servers on <Var>{machineLabel}</Var>
                    </T>
                  </h3>
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    disabled={search.status === "searching"}
                    onClick={() => void runSearch()}
                  >
                    <SearchIcon className="size-3" aria-hidden />
                    <T>Search again</T>
                  </Button>
                </div>
                {search.status === "searching" ? (
                  <p
                    className="flex items-center gap-2 text-sm text-muted-foreground"
                    role="status"
                  >
                    <Spinner className="size-4" />
                    <T>
                      Looking for model servers on <Var>{machineLabel}</Var>…
                    </T>
                  </p>
                ) : search.status === "failed" ? (
                  <p className="text-sm text-destructive">{search.message}</p>
                ) : servers.length === 0 ? (
                  <p className="text-sm text-muted-foreground">
                    {search.result.searchedListeningPorts ? (
                      <T>
                        No model server answered on <Var>{machineLabel}</Var>. Start one, or enter
                        its address below.
                      </T>
                    ) : (
                      <T>
                        No model server answered on <Var>{machineLabel}</Var> at the usual ports.
                        Start one, or enter its address below.
                      </T>
                    )}
                  </p>
                ) : (
                  <RadioGroup
                    aria-labelledby="local-model-servers"
                    value={
                      selection === null
                        ? ""
                        : JSON.stringify([selection.baseUrl, selection.modelId])
                    }
                    onValueChange={(value) => {
                      const [baseUrl, modelId] = JSON.parse(String(value)) as [string, string];
                      setChosen({ baseUrl, modelId });
                    }}
                  >
                    {servers.map((server) => (
                      <DiscoveredServerOption
                        key={server.baseUrl}
                        server={server}
                        registeredName={
                          server.registeredServerId === undefined
                            ? undefined
                            : (settings.inferenceServers[server.registeredServerId]?.displayName ??
                              server.registeredServerId)
                        }
                        onAddWithKey={onAddWithKey}
                      />
                    ))}
                  </RadioGroup>
                )}
                {search.status === "done" ? (
                  <StartLmStudioServer
                    environmentId={environmentId}
                    onStarted={() => void runSearch()}
                  />
                ) : null}
                <div className="grid gap-1.5 pt-1">
                  <Label htmlFor="local-model-address">
                    <T>Or enter its address</T>
                  </Label>
                  <div className="flex gap-2">
                    <Input
                      id="local-model-address"
                      placeholder="http://localhost:11434/v1"
                      value={address}
                      onChange={(event) => setAddress(event.target.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") checkAddress();
                      }}
                      aria-invalid={addressError !== null}
                    />
                    <Button
                      variant="outline"
                      disabled={address.trim() === "" || search.status === "searching"}
                      onClick={checkAddress}
                    >
                      <T context="verb, checks the address">Check</T>
                    </Button>
                  </div>
                  {addressError === null ? null : (
                    <p role="alert" className="text-xs text-destructive">
                      {addressError}
                    </p>
                  )}
                </div>
              </section>
              {selectedServer !== undefined ? (
                <section className="grid gap-2" aria-labelledby="local-model-agent">
                  <h3 id="local-model-agent" className="text-sm font-medium">
                    <T>Agent</T>
                  </h3>
                  <RadioGroup
                    aria-labelledby="local-model-agent"
                    value={chosenDriver ?? ""}
                    onValueChange={(value) => setDriver(value as ProviderDriverKind)}
                  >
                    {choices.map((choice) => (
                      <label
                        key={choice.driver}
                        className="flex items-start gap-2.5 rounded-lg border p-2.5 text-sm has-data-disabled:opacity-64"
                      >
                        <Radio
                          value={choice.driver}
                          disabled={choice.unavailableReason !== undefined}
                        />
                        <span className="grid gap-0.5">
                          <span className="flex items-center gap-1.5 text-sm">
                            {choice.label}
                            {choice.recommended ? (
                              <Badge variant="success">
                                <T>Recommended</T>
                              </Badge>
                            ) : null}
                            {choice.experimental ? (
                              <Badge variant="outline">
                                <T>Experimental</T>
                              </Badge>
                            ) : null}
                          </span>
                          {choice.unavailableReason !== undefined ? (
                            <span className="text-xs text-muted-foreground">
                              {choice.unavailableReason}
                            </span>
                          ) : choice.missing ? (
                            <span className="text-xs text-muted-foreground">
                              <T>
                                Not installed on <Var>{machineLabel}</Var>. You can install it after
                                connecting.
                              </T>
                            </span>
                          ) : choice.unchecked ? (
                            <span className="text-xs text-muted-foreground">
                              <T>
                                Not set up on <Var>{machineLabel}</Var> yet; checked when you
                                connect.
                              </T>
                            </span>
                          ) : null}
                        </span>
                      </label>
                    ))}
                  </RadioGroup>
                </section>
              ) : null}
              {plan !== null && selection !== null && chosenAgent !== undefined ? (
                <p className="text-xs text-muted-foreground">
                  {gt`On ${{ machine: machineLabel }}: ${select({ serverAction: plan.serverConfig === null ? "use" : "add" }, { use: part`use the model server ${{ server: plan.serverName }}`, other: part`add the model server ${{ server: plan.serverName }}` })}, ${select({ agentAction: plan.instanceMutation === null ? "use" : "link" }, { use: part`use ${{ agent: chosenAgent.label }}, already linked to it`, other: part`link ${{ agent: chosenAgent.label }} to it` })}, and make ${{ model: selection.modelId }} the default for new threads.`}
                </p>
              ) : null}
            </div>
          )}
        </DialogPanel>
        <DialogFooter variant="bare">
          {progress.step === "done" ? (
            <Button onClick={onClose}>
              <T>Done</T>
            </Button>
          ) : (
            <>
              <Button variant="outline" disabled={locked} onClick={onClose}>
                <T>Cancel</T>
              </Button>
              <Button
                disabled={locked || plan === null || selectedServer?.status !== "ready"}
                onClick={() => void connect()}
              >
                {busy ? <Spinner className="size-3.5" /> : <CpuIcon className="size-3.5" />}
                {progress.step === "incomplete" && progress.canRetry ? (
                  <T>Try again</T>
                ) : (
                  <T>Use this model</T>
                )}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function DiscoveredServerOption({
  server,
  registeredName,
  onAddWithKey,
}: {
  readonly server: InferenceDiscoveredServer;
  readonly registeredName: string | undefined;
  readonly onAddWithKey: ((server: InferenceDiscoveredServer) => void) | undefined;
}) {
  const resolve = useMessages();
  const heading = [server.engine, server.baseUrl].filter(Boolean).join(" · ");
  return (
    <div className="grid gap-1.5 rounded-lg border p-2.5">
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <span className="font-mono">{heading}</span>
        {registeredName === undefined ? null : (
          <Badge variant="outline">
            <T>
              Added as <Var>{registeredName}</Var>
            </T>
          </Badge>
        )}
        {server.status === "needs-key" ? (
          <Badge variant="warning">
            <T>Needs an API key</T>
          </Badge>
        ) : null}
      </div>
      {server.status === "needs-key" ? (
        <div className="grid justify-items-start gap-1.5">
          <p className="text-xs text-muted-foreground">
            <T>
              It answered, but lists its models only with a key. Add it in Settings, Inference, with
              its key.
            </T>
            {server.engine === UNSLOTH_STUDIO_ENGINE ? ` ${unslothStudioKeyHint(resolve)}` : null}
          </p>
          {onAddWithKey === undefined ? null : (
            <Button size="xs" variant="outline" onClick={() => onAddWithKey(server)}>
              <T>Add with its key</T>
            </Button>
          )}
        </div>
      ) : (
        server.models.map((model) => (
          <label key={model.id} className="flex items-center gap-2.5 text-sm">
            <Radio value={JSON.stringify([server.baseUrl, model.id])} />
            <span className="text-sm">{model.id}</span>
            <span className="text-xs text-muted-foreground">
              {describeInferenceModelContext(model)}
            </span>
          </label>
        ))
      )}
    </div>
  );
}

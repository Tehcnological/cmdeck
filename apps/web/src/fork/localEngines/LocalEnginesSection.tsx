import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import {
  type AtomCommandResult,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  CMDECK_WS_METHODS,
  type LocalEngineKind,
  type LocalEngineStatus,
} from "@t3tools/contracts/fork";
import * as Cause from "effect/Cause";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  inferenceServerDisplayName,
  presentInferenceServers,
} from "@t3tools/client-runtime/state/inference-presentation";
import { T, useGT, useMessages } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { InferenceServerDialog } from "../../components/settings/InferenceServerDialog";
import { EMPTY_INFERENCE_SERVER_DRAFT } from "../../components/settings/InferenceSettings.logic";
import { unslothStudioKeyHint } from "../../components/settings/localModelSetup.logic";
import { SettingsSection } from "../../components/settings/settingsLayout";
import { useSettingsScope } from "../../components/settings/SettingsScopeContext";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "../../components/ui/collapsible";
import { Input } from "../../components/ui/input";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { connectionAtomRuntime } from "../../connection/runtime";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  configFromForm,
  ENGINE_NAMES,
  engineState,
  formatBytes,
  formFromConfig,
  INSTALL_LINKS,
  LAUNCH_FIELDS,
  type LaunchForm,
  offerAddWithKey,
  offerRegister,
  refreshIntervalMs,
} from "./localEngines.logic";

export const localEngines = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:cmdeck:local-engines",
  tag: CMDECK_WS_METHODS.localEnginesList,
  staleTimeMs: 0,
});

export const controlEngine = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:local-engines-control",
  tag: CMDECK_WS_METHODS.localEnginesControl,
});

export const manageEngineModel = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:local-engines-model",
  tag: CMDECK_WS_METHODS.localEnginesModel,
});

export const saveEngineConfig = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:cmdeck:local-engines-save",
  tag: CMDECK_WS_METHODS.localEnginesSaveConfig,
});

/** Settings > Inference: start, stop and fill the model engines on the server's machine (WI-4.03). */
export function LocalEnginesSection() {
  const { environment } = useSettingsScope();
  return environment === null ? null : (
    <ManageGate
      key={environment.environmentId}
      environmentId={environment.environmentId}
      environmentLabel={environment.label}
    />
  );
}

/** Listing needs `providers:manage` too, so without it the section stays hidden. */
function ManageGate(props: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const canManage = useAtomValue(controlEngine.permissionAtom(props.environmentId));
  return canManage ? <LocalEngines {...props} /> : null;
}

type Run = <A, E>(label: string, action: () => Promise<AtomCommandResult<A, E>>) => Promise<void>;

function LocalEngines({
  environmentId,
  environmentLabel,
}: {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}) {
  const gt = useGT();
  const listAtom = localEngines({ environmentId, input: {} });
  const result = useAtomValue(listAtom);
  const refresh = useAtomRefresh(listAtom);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ readonly text: string; readonly error: boolean } | null>(
    null,
  );
  const [addingWithKey, setAddingWithKey] = useState<LocalEngineStatus | null>(null);
  const resolve = useMessages();
  const engines = AsyncResult.getOrElse(result, () => null)?.engines ?? null;
  const interval = engines === null ? null : refreshIntervalMs(engines);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- pulls, startups and held processes change on the server; re-read them only while this panel is open.
  useEffect(() => {
    if (interval === null) return;
    const timer = setInterval(refresh, interval);
    return () => clearInterval(timer);
  }, [interval, refresh]);

  const servers = useAtomValue(
    serverEnvironment.settingsValueAtom(environmentId),
  )?.inferenceServers;
  const seenServers = useRef(servers);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the server marks an engine registered by matching its inference server list, so re-read the engines when that list changes.
  useEffect(() => {
    if (seenServers.current === servers) return;
    seenServers.current = servers;
    refresh();
  }, [servers, refresh]);

  const run: Run = async (label, action) => {
    setBusy(label);
    setMessage(null);
    const outcome = await action();
    setBusy(null);
    if (outcome._tag === "Failure") {
      const error = Cause.squash(outcome.cause);
      setMessage({ text: error instanceof Error ? error.message : String(error), error: true });
    } else if (
      typeof outcome.value === "object" &&
      outcome.value !== null &&
      "message" in outcome.value &&
      typeof outcome.value.message === "string"
    ) {
      setMessage({ text: outcome.value.message, error: false });
    }
    refresh();
  };

  return (
    <SettingsSection
      id="local-engines"
      title={gt`Local engines`}
      headerAction={
        <Button size="xs" variant="outline" onClick={refresh} disabled={busy !== null}>
          <T>Refresh</T>
        </Button>
      }
    >
      <div className="space-y-2 px-4 py-3 text-xs text-muted-foreground sm:px-5">
        <p>
          <T>
            Start and stop the model engines installed on this environment's computer, and pull or
            remove their models. CMDeck never installs an engine; use the links to install one, then
            press Refresh. A started engine is added to your inference servers. Nothing is checked
            while this page is closed.
          </T>
        </p>
        {message === null ? null : (
          <p className={message.error ? "whitespace-pre-wrap text-destructive" : "text-foreground"}>
            {message.text}
          </p>
        )}
      </div>
      {engines === null ? (
        <p className="px-4 pb-3 text-xs text-muted-foreground sm:px-5">
          {AsyncResult.isFailure(result) ? gt`Could not read the local engines.` : gt`Checking…`}
        </p>
      ) : (
        <div className="space-y-3 px-4 pb-4 sm:px-5">
          {engines.map((engine) => (
            <EngineCard
              key={engine.kind}
              engine={engine}
              environmentId={environmentId}
              busy={busy}
              run={run}
              onAddWithKey={() => setAddingWithKey(engine)}
            />
          ))}
        </div>
      )}
      {addingWithKey === null ? null : (
        <InferenceServerDialog
          onClose={() => setAddingWithKey(null)}
          environmentId={environmentId}
          environmentLabel={environmentLabel}
          existingIds={new Set(Object.keys(servers ?? {}))}
          fallbackOptions={presentInferenceServers(servers).map(([id, config]) => ({
            id,
            name: inferenceServerDisplayName(id, config),
          }))}
          initialDraft={{
            ...EMPTY_INFERENCE_SERVER_DRAFT,
            name: ENGINE_NAMES[addingWithKey.kind],
            baseUrl: addingWithKey.baseUrl,
          }}
          note={unslothStudioKeyHint(resolve)}
        />
      )}
    </SettingsSection>
  );
}

function EngineCard(props: {
  readonly engine: LocalEngineStatus;
  readonly environmentId: EnvironmentId;
  readonly busy: string | null;
  readonly run: Run;
  readonly onAddWithKey: () => void;
}) {
  const { engine, environmentId, busy, run } = props;
  const resolve = useMessages();
  const needsKey = offerAddWithKey(engine);
  const gt = useGT();
  const control = useAtomCommand(controlEngine, { reportFailure: false });
  const manage = useAtomCommand(manageEngineModel, { reportFailure: false });
  const [pullName, setPullName] = useState("");
  const state = engineState(engine);
  const name = ENGINE_NAMES[engine.kind];
  const port = new URL(engine.baseUrl).port;
  const live = state === "running" || state === "starting";
  const act = (action: "start" | "stop" | "restart") =>
    run(`${engine.kind}:${action}`, () =>
      control({ environmentId, input: { kind: engine.kind, action } }),
    );
  const model = (action: "pull" | "remove" | "load" | "unload", id: string) =>
    run(`${engine.kind}:${action}:${id}`, () =>
      manage({ environmentId, input: { kind: engine.kind, action, model: id } }),
    );

  return (
    <div className="rounded-lg border border-border p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium text-foreground text-sm">{name}</span>
        {engine.version ? (
          <span className="text-muted-foreground text-xs">{engine.version}</span>
        ) : null}
        <StateBadge state={state} />
        {live || state === "stopped" ? (
          <span className="text-muted-foreground text-xs">
            {gt`Port ${{ port }}`}
            {engine.registeredServerId ? ` · ${gt`Inference server`}` : ""}
          </span>
        ) : null}
        <div className="ms-auto flex gap-1.5">
          {state === "stopped" ? (
            <Button size="xs" disabled={busy !== null} onClick={() => void act("start")}>
              {busy === `${engine.kind}:start` ? gt`Starting…` : gt`Start`}
            </Button>
          ) : null}
          {needsKey ? (
            <Button size="xs" disabled={busy !== null} onClick={props.onAddWithKey}>
              <T>Add with its key</T>
            </Button>
          ) : null}
          {/* A Studio CMDeck started can always be stopped, key or not. */}
          {live && (!needsKey || engine.managed) ? (
            <>
              {offerRegister(engine) ? (
                <Button size="xs" disabled={busy !== null} onClick={() => void act("start")}>
                  {busy === `${engine.kind}:start` ? gt`Adding…` : gt`Add as inference server`}
                </Button>
              ) : null}
              <Button
                size="xs"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void act("restart")}
              >
                <T>Restart</T>
              </Button>
              <Button
                size="xs"
                variant="outline"
                disabled={busy !== null}
                onClick={() => void act("stop")}
              >
                {busy === `${engine.kind}:stop` ? gt`Stopping…` : gt`Stop`}
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {state === "unavailable" ? (
        <p className="mt-2 text-muted-foreground text-xs">
          <T>MLX runs only on Apple silicon Macs.</T>
        </p>
      ) : null}
      {state === "notInstalled" ? <InstallHint kind={engine.kind} /> : null}
      {needsKey ? (
        <p className="mt-2 text-muted-foreground text-xs">{unslothStudioKeyHint(resolve)}</p>
      ) : null}
      {engine.portIssue === "unauthorized" && !needsKey ? (
        <p className="mt-2 text-destructive text-xs">
          {gt`${{ engine: name }} rejected the API key. Set its key on the matching inference server.`}
        </p>
      ) : null}
      {engine.portIssue === "otherService" ? (
        <p className="mt-2 text-destructive text-xs">
          {gt`Another service is using port ${{ port }}. Choose another port in the launch settings.`}
        </p>
      ) : null}
      {engine.lastError ? (
        <p className="mt-2 whitespace-pre-wrap text-destructive text-xs">{engine.lastError}</p>
      ) : null}

      {state === "running" && engine.models.length > 0 ? (
        <ul className="mt-2 divide-y divide-border rounded-md border border-border">
          {engine.models.map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-xs">
              <span className="min-w-0 flex-1 break-all font-mono text-foreground">{entry.id}</span>
              {formatBytes(entry.sizeBytes) ? (
                <span className="text-muted-foreground">{formatBytes(entry.sizeBytes)}</span>
              ) : null}
              {entry.loaded ? (
                <Badge size="sm" variant="success">
                  <T>Loaded</T>
                </Badge>
              ) : null}
              {engine.capabilities.loadUnload ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => void model(entry.loaded ? "unload" : "load", entry.id)}
                >
                  {entry.loaded ? gt`Unload` : gt`Load`}
                </Button>
              ) : null}
              {engine.capabilities.remove ? (
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => {
                    if (window.confirm(gt`Remove ${{ model: entry.id }} from this computer?`)) {
                      void model("remove", entry.id);
                    }
                  }}
                >
                  <T>Remove</T>
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {state === "running" && engine.capabilities.pull ? (
        <form
          className="mt-2 flex gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            const id = pullName.trim();
            if (id === "") return;
            setPullName("");
            void model("pull", id);
          }}
        >
          <Input
            size="sm"
            value={pullName}
            placeholder={engine.kind === "ollama" ? "qwen3:8b" : "qwen/qwen3-8b"}
            aria-label={gt`Model to pull`}
            onChange={(event) => setPullName(event.target.value)}
          />
          <Button size="xs" type="submit" disabled={busy !== null || pullName.trim() === ""}>
            <T>Pull</T>
          </Button>
        </form>
      ) : null}
      {engine.pulling.length > 0 ? (
        <p className="mt-1 text-muted-foreground text-xs">
          {gt`Downloading ${{ models: engine.pulling.join(", ") }}. Progress shows in the logs.`}
        </p>
      ) : null}

      {live || state === "stopped" ? (
        <LaunchSettings engine={engine} environmentId={environmentId} busy={busy} run={run} />
      ) : null}
      {engine.logs.length > 0 ? (
        <Collapsible>
          <CollapsibleTrigger className="mt-2 text-muted-foreground text-xs hover:text-foreground">
            <T>Logs</T>
          </CollapsibleTrigger>
          <CollapsiblePanel>
            <pre className="mt-1 max-h-60 overflow-auto whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono text-2xs">
              {engine.logs.slice(-80).join("\n")}
            </pre>
          </CollapsiblePanel>
        </Collapsible>
      ) : null}
    </div>
  );
}

function StateBadge({ state }: { readonly state: ReturnType<typeof engineState> }) {
  const gt = useGT();
  switch (state) {
    case "starting":
      return (
        <Badge size="sm" variant="outline">
          {gt`Starting…`}
        </Badge>
      );
    case "running":
      return (
        <Badge size="sm" variant="success">
          {gt`Running`}
        </Badge>
      );
    case "stopped":
      return (
        <Badge size="sm" variant="outline">
          {gt`Stopped`}
        </Badge>
      );
    case "notInstalled":
      return (
        <Badge size="sm" variant="outline">
          {gt`Not installed`}
        </Badge>
      );
    case "unavailable":
      return (
        <Badge size="sm" variant="outline">
          {gt`Not available here`}
        </Badge>
      );
  }
}

function InstallHint({ kind }: { readonly kind: LocalEngineKind }) {
  const gt = useGT();
  const hint: Record<LocalEngineKind, string> = {
    "lm-studio": gt`Install LM Studio, open it once, and set up its lms command (see the lms docs).`,
    ollama: gt`Install Ollama from its download page.`,
    "llama-cpp": gt`Install llama.cpp from a release build or your package manager so llama-server is on PATH.`,
    mlx: gt`Install mlx-lm with pip; it provides mlx_lm.server.`,
    "unsloth-studio": gt`Install Unsloth Studio with its installer; it provides the unsloth command. Or open the Unsloth app, then press Refresh.`,
  };
  return (
    <p className="mt-2 text-muted-foreground text-xs">
      {hint[kind]}{" "}
      <a
        className="underline hover:text-foreground"
        href={INSTALL_LINKS[kind]}
        rel="noreferrer"
        target="_blank"
      >
        {gt`Install instructions for ${{ engine: ENGINE_NAMES[kind] }}`}
      </a>
    </p>
  );
}

function LaunchSettings(props: {
  readonly engine: LocalEngineStatus;
  readonly environmentId: EnvironmentId;
  readonly busy: string | null;
  readonly run: Run;
}) {
  const { engine, environmentId, busy, run } = props;
  const gt = useGT();
  const save = useAtomCommand(saveEngineConfig, { reportFailure: false });
  const [form, setForm] = useState<LaunchForm | null>(null);
  const [invalid, setInvalid] = useState<string | null>(null);
  const current = form ?? formFromConfig(engine.launchConfig);
  const fields = LAUNCH_FIELDS[engine.kind];
  const edit = (patch: Partial<LaunchForm>) => setForm({ ...current, ...patch });
  const labels = {
    port: gt`Port`,
    contextLength: gt`Context length`,
    gpuLayers: gt`GPU layers`,
    parallelSlots: gt`Parallel requests`,
  };

  const submit = () => {
    const parsed = configFromForm(current);
    if ("invalid" in parsed) {
      setInvalid(gt`${{ field: labels[parsed.invalid] }} must be a whole number in range.`);
      return;
    }
    setInvalid(null);
    void run(`${engine.kind}:save`, async () => {
      const outcome = await save({
        environmentId,
        input: { kind: engine.kind, launchConfig: parsed.config },
      });
      if (outcome._tag === "Success") setForm(null);
      return outcome;
    });
  };

  return (
    <Collapsible>
      <CollapsibleTrigger className="mt-2 text-muted-foreground text-xs hover:text-foreground">
        <T>Launch settings</T>
      </CollapsibleTrigger>
      <CollapsiblePanel>
        <div className="mt-2 grid gap-3 sm:grid-cols-2">
          <Field label={labels.port}>
            <Input
              size="sm"
              inputMode="numeric"
              value={current.port}
              placeholder={new URL(engine.baseUrl).port}
              onChange={(event) => edit({ port: event.target.value })}
            />
          </Field>
          {/* Headless, Studio skips its admin-password prompt on a LAN bind, so it stays on loopback. */}
          {engine.kind === "unsloth-studio" ? null : (
            <Field label={gt`Reachable from`}>
              <Select
                value={current.host}
                onValueChange={(value) => {
                  if (value === "127.0.0.1" || value === "0.0.0.0") edit({ host: value });
                }}
              >
                <SelectTrigger aria-label={gt`Reachable from`} size="sm">
                  <SelectValue>
                    {current.host === "0.0.0.0" ? gt`Local network` : gt`This computer only`}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="127.0.0.1">{gt`This computer only`}</SelectItem>
                  <SelectItem value="0.0.0.0">{gt`Local network`}</SelectItem>
                </SelectPopup>
              </Select>
            </Field>
          )}
          {fields.has("model") ? (
            <Field
              label={gt`Model`}
              hint={
                engine.kind === "lm-studio"
                  ? gt`Loaded after the server starts.`
                  : gt`A model file path, or a Hugging Face repo such as owner/name.`
              }
            >
              <Input
                size="sm"
                value={current.model}
                onChange={(event) => edit({ model: event.target.value })}
              />
            </Field>
          ) : null}
          {fields.has("contextLength") ? (
            <Field label={labels.contextLength}>
              <Input
                size="sm"
                inputMode="numeric"
                value={current.contextLength}
                onChange={(event) => edit({ contextLength: event.target.value })}
              />
            </Field>
          ) : null}
          {fields.has("gpuLayers") ? (
            <Field label={labels.gpuLayers}>
              <Input
                size="sm"
                inputMode="numeric"
                value={current.gpuLayers}
                onChange={(event) => edit({ gpuLayers: event.target.value })}
              />
            </Field>
          ) : null}
          {fields.has("parallelSlots") ? (
            <Field label={labels.parallelSlots}>
              <Input
                size="sm"
                inputMode="numeric"
                value={current.parallelSlots}
                onChange={(event) => edit({ parallelSlots: event.target.value })}
              />
            </Field>
          ) : null}
          {fields.has("kvCacheQuant") ? (
            <Field label={gt`KV cache`}>
              <Select
                value={current.kvCacheQuant}
                onValueChange={(value) => {
                  if (value === "" || value === "f16" || value === "q8_0" || value === "q4_0") {
                    edit({ kvCacheQuant: value });
                  }
                }}
              >
                <SelectTrigger aria-label={gt`KV cache`} size="sm">
                  <SelectValue>
                    {current.kvCacheQuant === "" ? gt`Engine default` : current.kvCacheQuant}
                  </SelectValue>
                </SelectTrigger>
                <SelectPopup>
                  <SelectItem value="">{gt`Engine default`}</SelectItem>
                  <SelectItem value="f16">f16</SelectItem>
                  <SelectItem value="q8_0">q8_0</SelectItem>
                  <SelectItem value="q4_0">q4_0</SelectItem>
                </SelectPopup>
              </Select>
            </Field>
          ) : null}
          <Field
            label={gt`Extra arguments`}
            hint={gt`Passed to the engine as separate arguments, never through a shell.`}
          >
            <Input
              size="sm"
              value={current.extraArgs}
              onChange={(event) => edit({ extraArgs: event.target.value })}
            />
          </Field>
        </div>
        <div className="mt-3 flex flex-col gap-2 text-xs sm:flex-row sm:flex-wrap sm:items-center sm:gap-4">
          {fields.has("flashAttention") ? (
            <label className="flex items-center gap-2">
              <Switch
                checked={current.flashAttention}
                onCheckedChange={(checked) => edit({ flashAttention: checked })}
              />
              <T>Flash attention</T>
            </label>
          ) : null}
          {engine.kind === "unsloth-studio" ? null : (
            <label className="flex items-center gap-2">
              <Switch
                checked={current.autoRegister}
                onCheckedChange={(checked) => edit({ autoRegister: checked })}
              />
              <T>Add to inference servers when started</T>
            </label>
          )}
          <Button
            className="sm:ms-auto"
            size="xs"
            disabled={busy !== null || form === null}
            onClick={submit}
          >
            <T>Save</T>
          </Button>
        </div>
        {invalid === null ? null : <p className="mt-1 text-destructive text-xs">{invalid}</p>}
        {current.host === "0.0.0.0" && engine.kind !== "unsloth-studio" ? (
          <p className="mt-1 text-muted-foreground text-xs">
            <T>Other devices on your network can then use this engine without a password.</T>
          </p>
        ) : null}
      </CollapsiblePanel>
    </Collapsible>
  );
}

function Field(props: {
  readonly label: string;
  readonly hint?: string;
  readonly children: React.ReactNode;
}) {
  return (
    <label className="flex flex-col gap-1 text-xs">
      <span className="font-medium text-foreground">{props.label}</span>
      {props.children}
      {props.hint === undefined ? null : (
        <span className="text-muted-foreground">{props.hint}</span>
      )}
    </label>
  );
}

export const settingsSection = {
  page: "inference",
  order: 10,
  Component: LocalEnginesSection,
} as const;

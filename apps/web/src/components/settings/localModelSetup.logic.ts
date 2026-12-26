import {
  InferenceServerId,
  type InferenceApiProtocol,
  type InferenceDiscoveredServer,
} from "@t3tools/contracts/inference";
import {
  defaultInstanceIdForDriver,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ProviderInstanceMutation,
} from "@t3tools/contracts/providerInstance";
import type { ServerProvider } from "@t3tools/contracts/server";
import type { InferenceServerConfig, ServerSettings } from "@t3tools/contracts/settings";
import { effectiveTextGenerationFallback } from "@t3tools/shared/serverSettings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../../i18n/messages";
import { inferenceServerIdFromName } from "./InferenceSettings.logic";

/** The engine discovery names from Unsloth Studio's health check, even before it has a key. */
export const UNSLOTH_STUDIO_ENGINE = "Unsloth Studio";

/** Where a Studio key comes from, for a server that answered but wants one. */
export const unslothStudioKeyHint = (resolve: MessageResolver = mSource) =>
  resolve(
    msg(
      "In Unsloth Studio, open Settings, API and create an access token. It starts with sk-unsloth-.",
    ),
  );

const decodeInstanceId = Schema.decodeOption(ProviderInstanceId);

/** Agents that reach a model server through T3's gateway, best first, and the API each needs. */
const LOCAL_MODEL_AGENTS = [
  { driver: ProviderDriverKind.make("pi"), label: "Pi", protocol: "chat-completions" },
  { driver: ProviderDriverKind.make("opencode"), label: "OpenCode", protocol: "chat-completions" },
  // OMP is off until the user adds it, so it is offered only once an OMP instance exists.
  {
    driver: ProviderDriverKind.make("omp"),
    label: "OMP",
    protocol: "chat-completions",
    onlyWhenConfigured: true,
  },
  // Experimental on local servers: Codex sends T3's tools as a group some servers reject.
  { driver: ProviderDriverKind.make("codex"), label: "Codex", protocol: "responses" },
] as const satisfies ReadonlyArray<{
  readonly driver: ProviderDriverKind;
  readonly label: string;
  readonly protocol: InferenceApiProtocol;
  readonly onlyWhenConfigured?: true;
}>;

const PROTOCOL_LABELS: Partial<Record<InferenceApiProtocol, string>> = {
  "chat-completions": "OpenAI Chat Completions",
  responses: "OpenAI Responses",
};

export interface LocalModelAgentChoice {
  readonly driver: ProviderDriverKind;
  readonly label: string;
  /** Why it cannot use this server; absent when it can. */
  readonly unavailableReason?: string;
  /** Not set up on this machine yet, so whether it is installed shows once it is. */
  readonly unchecked: boolean;
  /** Checked and not installed; still offered, since connecting leads to installing it. */
  readonly missing: boolean;
  readonly experimental: boolean;
  readonly recommended: boolean;
}

/**
 * Every agent, in preference order. An agent with no instance yet has not been checked, and one
 * that is not installed can be installed after connecting, so only a missing API rules one out.
 * The recommendation prefers an installed agent, then an unchecked one, then one to install, and
 * Codex only when neither Pi nor OpenCode is ready to use.
 */
export function localModelAgentChoices(
  server: Pick<InferenceDiscoveredServer, "apiProtocols">,
  providers: ReadonlyArray<Pick<ServerProvider, "driver" | "installed" | "enabled">>,
): ReadonlyArray<LocalModelAgentChoice> {
  const offered = LOCAL_MODEL_AGENTS.filter(
    (agent) =>
      !("onlyWhenConfigured" in agent) ||
      providers.some((provider) => provider.driver === agent.driver),
  );
  const choices = offered.map((agent) => {
    // A turned-off instance is not checked, so only enabled ones can say the agent is missing.
    const checked = providers.filter(
      (provider) => provider.driver === agent.driver && provider.enabled,
    );
    const installed = checked.some((provider) => provider.installed);
    const unchecked = checked.length === 0;
    const unavailableReason =
      server.apiProtocols?.includes(agent.protocol) !== true
        ? `The server did not confirm the ${PROTOCOL_LABELS[agent.protocol]} API ${agent.label} needs.`
        : undefined;
    return {
      driver: agent.driver,
      label: agent.label,
      ...(unavailableReason === undefined ? {} : { unavailableReason }),
      unchecked,
      missing: !installed && !unchecked,
      experimental: agent.driver === "codex",
      installed,
    };
  });
  const usable = choices.filter((choice) => choice.unavailableReason === undefined);
  const recommended =
    usable.find((choice) => choice.installed && !choice.experimental) ??
    usable.find((choice) => !choice.missing && !choice.experimental) ??
    usable.find((choice) => !choice.missing) ??
    usable[0];
  return choices.map(({ installed: _installed, ...choice }) => ({
    ...choice,
    recommended: choice.driver === recommended?.driver,
  }));
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);

function urlParts(baseUrl: string): { readonly host: string; readonly port: string } {
  try {
    const url = new URL(baseUrl);
    return { host: url.hostname, port: url.port || (url.protocol === "https:" ? "443" : "80") };
  } catch {
    return { host: baseUrl, port: "" };
  }
}

function firstFreeId<T>(
  candidates: ReadonlyArray<string>,
  taken: ReadonlySet<string>,
  decode: (raw: string) => T | null,
): T | null {
  for (const raw of candidates) {
    const id = decode(raw);
    if (id !== null && !taken.has(String(id))) return id;
  }
  for (let suffix = 2; suffix < 100; suffix++) {
    const id = decode(`${candidates[0]}-${suffix}`);
    if (id !== null && !taken.has(String(id))) return id;
  }
  return null;
}

const sameAddress = (left: string, right: string) =>
  left.trim().replace(/\/+$/, "") === right.trim().replace(/\/+$/, "");

export interface LocalModelSetupPlan {
  readonly serverId: InferenceServerId;
  readonly serverName: string;
  /** The entry to save; null when the registered one already fits. */
  readonly serverConfig: InferenceServerConfig | null;
  readonly instanceId: ProviderInstanceId;
  /** The instance to create or turn on; null when a linked one is ready to reuse. */
  readonly instanceMutation: ProviderInstanceMutation | null;
}

/**
 * What connecting writes; running it twice changes nothing. A new server is named for its engine
 * so the agent's entry does not read like an environment, and an unconfigured default instance is
 * linked rather than adding a second one.
 */
export function planLocalModelSetup(input: {
  readonly settings: Pick<
    ServerSettings,
    "inferenceServers" | "providerInstances" | "projectSettingsOverrides"
  >;
  readonly server: Pick<InferenceDiscoveredServer, "baseUrl" | "registeredServerId" | "engine">;
  readonly driver: ProviderDriverKind;
  readonly agentLabel: string;
  readonly machineLabel: string;
}): LocalModelSetupPlan | null {
  const { settings, server } = input;
  // A search run before an earlier attempt saved the server still names it by address.
  const registeredId =
    server.registeredServerId ??
    (Object.entries(settings.inferenceServers).find(([, config]) =>
      sameAddress(config.baseUrl, server.baseUrl),
    )?.[0] as InferenceServerId | undefined);
  const registered =
    registeredId === undefined ? undefined : settings.inferenceServers[registeredId];
  const { host, port } = urlParts(server.baseUrl);
  const loopback = LOOPBACK.has(host.toLowerCase());
  const name =
    server.engine === undefined
      ? loopback
        ? input.machineLabel
        : host
      : loopback
        ? server.engine
        : `${server.engine} (${host})`;

  let serverId: InferenceServerId;
  let serverConfig: InferenceServerConfig | null;
  let serverName: string;
  if (registeredId !== undefined && registered !== undefined) {
    serverId = registeredId;
    serverName = registered.displayName ?? serverId;
    serverConfig = registered.enabled ? null : { ...registered, enabled: true };
  } else {
    const id = firstFreeId(
      [name, `${name}-${port}`],
      new Set(Object.keys(settings.inferenceServers)),
      inferenceServerIdFromName,
    );
    if (id === null) return null;
    serverId = id;
    serverName = id === inferenceServerIdFromName(name) ? name : `${name} :${port}`;
    serverConfig = {
      displayName: serverName,
      baseUrl: server.baseUrl,
      apiKey: "",
      enabled: true,
    };
  }

  const linked = Object.entries(settings.providerInstances).find(
    ([, instance]) => instance.driver === input.driver && instance.inferenceServerId === serverId,
  );
  if (linked !== undefined) {
    const [rawId, instance] = linked;
    const instanceId = ProviderInstanceId.make(rawId);
    return {
      serverId,
      serverName,
      serverConfig,
      instanceId,
      instanceMutation:
        instance.enabled === false
          ? { operation: "upsert", instanceId, instance: { ...instance, enabled: true } }
          : null,
    };
  }
  const defaultId = defaultInstanceIdForDriver(input.driver);
  // A project that turns the default instance on uses it; linking it would change those threads.
  const configured =
    Object.hasOwn(settings.providerInstances, defaultId) ||
    Object.values(settings.projectSettingsOverrides).some(
      (project) => project.providerInstances?.[defaultId] !== undefined,
    );
  if (!configured) {
    return {
      serverId,
      serverName,
      serverConfig,
      instanceId: defaultId,
      instanceMutation: {
        operation: "upsert",
        instanceId: defaultId,
        instance: { driver: input.driver, inferenceServerId: serverId, enabled: true },
      },
    };
  }
  // A server id can use all 64 characters; leave room for the driver and a "-99" suffix.
  const instanceIdBase = `${input.driver}-${serverId}`.slice(0, 60).replace(/-+$/, "");
  const instanceId = firstFreeId(
    [instanceIdBase],
    new Set(Object.keys(settings.providerInstances)),
    (raw) => Option.getOrNull(decodeInstanceId(raw)),
  );
  if (instanceId === null) return null;
  const instance: ProviderInstanceConfig = {
    driver: input.driver,
    displayName: `${input.agentLabel} · ${serverName}`,
    inferenceServerId: serverId,
    enabled: true,
  };
  return {
    serverId,
    serverName,
    serverConfig,
    instanceId,
    instanceMutation: { operation: "create", instanceId, instance },
  };
}

/**
 * The slug a linked agent lists for a server's model. The managed `t3-<server>/` entry comes first:
 * the agent's own config may list the same model under another prefix that bypasses T3's gateway.
 */
export function linkedModelSlug(
  models: ReadonlyArray<Pick<ServerProvider["models"][number], "slug">>,
  serverId: InferenceServerId,
  modelId: string,
): string | undefined {
  return (
    models.find((model) => model.slug === `t3-${serverId}/${modelId}`)?.slug ??
    models.find((model) => model.slug === modelId)?.slug ??
    // Another server's gateway entry would send threads to the wrong machine.
    models.find((model) => !model.slug.startsWith("t3-") && model.slug.endsWith(`/${modelId}`))
      ?.slug
  );
}

/** Where background writing will go, in the words the completion summary uses. */
export function describeBackgroundWriting(
  settings: Parameters<typeof effectiveTextGenerationFallback>[0] &
    Pick<ServerSettings, "textGenerationModelSelectionExplicit">,
): string {
  if (settings.textGenerationModelSelectionExplicit) return "the model you chose for it";
  return effectiveTextGenerationFallback(settings) === "any"
    ? "local models first, then any provider"
    : "local models";
}

/**
 * Where a registered server may have moved: other servers on its host that no other entry owns,
 * those serving a model it served first. One that wants a key still qualifies; its saved key goes
 * along when it moves.
 */
export function repairCandidates(
  servers: ReadonlyArray<InferenceDiscoveredServer>,
  id: InferenceServerId,
  baseUrl: string,
  knownModelIds: ReadonlySet<string>,
): ReadonlyArray<{ readonly server: InferenceDiscoveredServer; readonly sameModel: boolean }> {
  return servers
    .filter(
      (server) =>
        !sameAddress(server.baseUrl, baseUrl) &&
        (server.registeredServerId === undefined || server.registeredServerId === id),
    )
    .map((server) => ({
      server,
      sameModel: server.models.some((model) => knownModelIds.has(model.id)),
    }))
    .toSorted((left, right) => Number(right.sameModel) - Number(left.sameModel));
}

/** Models a server served, from its last good check and the selections that name it. */
export function knownServerModelIds(
  id: InferenceServerId,
  snapshotModels: ReadonlyArray<{ readonly id: string }>,
  selections: ReadonlyArray<{ readonly model: string } | null | undefined>,
): ReadonlySet<string> {
  const prefix = `t3-${id}/`;
  return new Set([
    ...snapshotModels.map((model) => model.id),
    ...selections.flatMap((selection) =>
      selection?.model.startsWith(prefix) ? [selection.model.slice(prefix.length)] : [],
    ),
  ]);
}

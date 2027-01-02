import * as Layer from "effect/Layer";

import * as AuthHttp from "../auth/http.ts";
import * as RemoteMcpTokens from "../auth/RemoteMcpTokens.ts";
import * as PublicAddressCheck from "../environment/PublicAddressCheck.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as AgentDiscipline from "./agentDiscipline/AgentDiscipline.ts";
import * as AgentRooms from "./agentRooms/AgentRooms.ts";
import * as LocalModels from "./localModels/LocalModels.ts";
import * as SecretResolverLayer from "../secrets/SecretResolver.ts";
import * as ApprovalGate from "./approvalPolicy/ApprovalGate.ts";
import * as ApprovalPolicy from "./approvalPolicy/ApprovalPolicy.ts";
import * as AuditLog from "./audit/AuditLog.ts";
import * as Decisions from "./decisions/Decisions.ts";
import * as Notifications from "./notifications/Notifications.ts";
import * as MemoryEmbeddings from "./memory/MemoryEmbeddings.ts";
import * as MemoryStore from "./memory/MemoryStore.ts";
import * as MessagePins from "./messagePins/MessagePins.ts";
import * as Messaging from "./messaging/MessagingService.ts";
import * as TurnContext from "./memory/TurnContext.ts";
import * as WorkLedger from "./workLedger/WorkLedger.ts";
import * as CheckScripts from "./checkScripts/CheckScripts.ts";
import * as CheckScriptAlerts from "./checkScripts/alerts.ts";
import * as UsageAlerts from "./usageAlerts/UsageAlerts.ts";
import * as Heartbeat from "./monitoring/Heartbeat.ts";
import * as LoopGuard from "./monitoring/LoopGuard.ts";
import * as MonitorGate from "./monitoring/MonitorGate.ts";
import * as MonitorLoops from "./monitoring/MonitorLoops.ts";
import * as Layers from "./layers.ts";
import * as CloudflareAccess from "./cloudflareAccess/CloudflareAccess.ts";
import * as WebPush from "./webPush/WebPush.ts";
import * as WebPushHttp from "./webPush/http.ts";

/** Global HTTP middleware and routes fork modules add, provided to the routes in one `server.ts` line. */
export const layerHttpMiddleware = Layer.mergeAll(
  AuthHttp.layerRemoteTransportPolicyMiddleware,
  CloudflareAccess.layerHttpMiddleware,
  WebPushHttp.routeLayer,
);

/**
 * Every fork service the server provides, in one place so `server.ts` carries a single fork line.
 * It sits above the orchestration layers, so a module may depend on anything the runtime builds.
 * A module whose layer needs nothing from its neighbours lists it in `layers.ts` instead.
 * ForkAlerts stays beside ServerSettings, which writes to it.
 */
export const layer = Layer.mergeAll(
  RemoteMcpTokens.layer,
  PublicAddressCheck.layer,
  // The approval policy audits and alerts on each decline, usage alerts alert on thresholds,
  // check scripts report through alerts, the heartbeat alerts on health changes, the loop
  // detector alerts on a paused run, and Notifications audits its own changes; all share one
  // Notifications. Quiet turns suppress it.
  Layer.mergeAll(
    ApprovalPolicy.layer.pipe(Layer.provide(ProjectionStore.layer)),
    UsageAlerts.layer,
    CheckScriptAlerts.layer,
    // Layers memoize by reference, so these are the links Settings and agents use.
    Heartbeat.layer.pipe(Layer.provide(PeerLinks.layer)),
    LoopGuard.layer,
    // Connects chat apps as channels; their listeners run inside Notifications' channel modules.
    Messaging.layer,
    // Turns the Web Push channel on and off and keeps device subscriptions (WI-3.11).
    WebPush.layer,
  ).pipe(
    Layer.provideMerge(Notifications.layer),
    Layer.provideMerge(MonitorLoops.suppressionLayer),
    Layer.provideMerge(AuditLog.layer),
  ),
  MessagePins.layer.pipe(Layer.provide(ProjectionStore.layer)),
  // Every forward passes the brakes; layers memoize, so this is the instance `layers.ts` provides.
  AgentRooms.layer.pipe(Layer.provide(Layers.agentBrakes)),
  // Unloads through the one engine manager, which tracks the models CMDeck loaded.
  LocalModels.layer.pipe(Layer.provide(Layers.localEngines)),
  ...Object.values(Layers),
);

/**
 * Fork services orchestration reads, provided beneath it. They may depend only on what lies below
 * orchestration: settings, persistence and the project store.
 */
/**
 * Below provider hydration, which builds the Claude adapters and keeps that context: their subagent
 * hooks read agent discipline from here. Layers memoize by reference, so this is the instance
 * `layerBeneathOrchestration` provides too.
 */
export const belowProviders = <A1, E1, R1, A2, E2, R2>(
  settings: Layer.Layer<A1, E1, R1>,
  persistence: Layer.Layer<A2, E2, R2>,
) =>
  AgentDiscipline.layer.pipe(
    Layer.provide(ProjectionStore.layer),
    Layer.provide(Layer.merge(settings, persistence)),
  );

export const layerBeneathOrchestration = Layer.merge(
  Layer.mergeAll(TurnContext.layer, ApprovalGate.layer).pipe(
    Layer.provideMerge(MemoryStore.layer),
    // TurnContext adds the working rules; the adapters, delegate_task and the PR watch enforce them.
    Layer.provideMerge(AgentDiscipline.layer),
    Layer.provideMerge(WorkLedger.layer),
    // Inert until `cmdeck.memoryEmbedder` names a local inference server.
    Layer.provideMerge(MemoryEmbeddings.layer.pipe(Layer.provide(SecretResolverLayer.layer))),
    // TurnContext narrows memory and the scheduler routes models through it.
    Layer.provideMerge(Decisions.layer),
    Layer.provide(ProjectionStore.layer),
  ),
  // The scheduler gates runs on it (WI-2.11), and monitor loops decide right after it (WI-2.12).
  MonitorGate.checkScriptsLayer.pipe(
    Layer.provide(CheckScripts.layer),
    Layer.provideMerge(MonitorGate.layer),
  ),
);

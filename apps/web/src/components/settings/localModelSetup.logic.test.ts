import { ProjectId } from "@t3tools/contracts/baseSchemas";
import { InferenceServerId } from "@t3tools/contracts/inference";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  knownServerModelIds,
  linkedModelSlug,
  localModelAgentChoices,
  planLocalModelSetup,
  repairCandidates,
} from "./localModelSetup.logic";

const pi = ProviderDriverKind.make("pi");
const codex = ProviderDriverKind.make("codex");
const rtx = InferenceServerId.make("rtx");

describe("localModelAgentChoices", () => {
  it("recommends an installed Pi or OpenCode, offers unchecked ones, and says why others cannot", () => {
    const choices = localModelAgentChoices({ apiProtocols: ["chat-completions"] }, [
      { driver: pi, installed: true, enabled: true },
      { driver: codex, installed: true, enabled: true },
    ]);
    expect(choices).toEqual([
      {
        driver: pi,
        label: "Pi",
        unchecked: false,
        missing: false,
        experimental: false,
        recommended: true,
      },
      {
        driver: ProviderDriverKind.make("opencode"),
        label: "OpenCode",
        unchecked: true,
        missing: false,
        experimental: false,
        recommended: false,
      },
      {
        driver: codex,
        label: "Codex",
        unavailableReason: "The server did not confirm the OpenAI Responses API Codex needs.",
        unchecked: false,
        missing: false,
        experimental: true,
        recommended: false,
      },
    ]);
  });

  it("prefers an unchecked Pi over an installed Codex, and keeps a missing one to install", () => {
    const both = { apiProtocols: ["chat-completions", "responses"] } as const;
    const recommended = (providers: Parameters<typeof localModelAgentChoices>[1]) =>
      localModelAgentChoices(both, providers).find((choice) => choice.recommended)?.label;
    expect(recommended([{ driver: codex, installed: true, enabled: true }])).toBe("Pi");
    // regression: cmdeck#243 a Pi reported not installed was greyed out, leaving no way to install it
    const [missingPi] = localModelAgentChoices(both, [
      { driver: pi, installed: false, enabled: true },
    ]);
    expect(missingPi).toMatchObject({ label: "Pi", missing: true });
    expect(missingPi?.unavailableReason).toBeUndefined();
    // A turned-off Pi has not been checked, so it is offered again rather than called missing.
    expect(recommended([{ driver: pi, installed: false, enabled: false }])).toBe("Pi");
    expect(
      recommended([
        { driver: pi, installed: false, enabled: true },
        { driver: ProviderDriverKind.make("opencode"), installed: false, enabled: true },
        { driver: codex, installed: true, enabled: true },
      ]),
    ).toBe("Codex");
  });

  it("offers OMP only once the user has set it up, after Pi and OpenCode", () => {
    const omp = ProviderDriverKind.make("omp");
    const labels = (providers: Parameters<typeof localModelAgentChoices>[1]) =>
      localModelAgentChoices({ apiProtocols: ["chat-completions"] }, providers).map(
        (choice) => choice.label,
      );
    expect(labels([])).toEqual(["Pi", "OpenCode", "Codex"]);
    expect(labels([{ driver: omp, installed: true, enabled: false }])).toEqual([
      "Pi",
      "OpenCode",
      "OMP",
      "Codex",
    ]);
  });
});

describe("planLocalModelSetup", () => {
  const moved = { baseUrl: "http://localhost:8030/v1" };

  // regression: cmdeck#243 the server was named for the machine and Pi gained a second instance
  it("names a new server for its engine and links an unconfigured default instance", () => {
    const configuredCodex = { [ProviderInstanceId.make("codex")]: { driver: codex } };
    const plan = planLocalModelSetup({
      settings: {
        inferenceServers: {},
        providerInstances: configuredCodex,
        projectSettingsOverrides: {},
      },
      server: { baseUrl: "http://localhost:1234/v1", engine: "LM Studio" },
      driver: pi,
      agentLabel: "Pi",
      machineLabel: "CMD2",
    });
    expect(plan).toMatchObject({
      serverId: "lm-studio",
      serverName: "LM Studio",
      instanceId: "pi",
      instanceMutation: {
        operation: "upsert",
        instanceId: "pi",
        instance: { driver: pi, inferenceServerId: "lm-studio", enabled: true },
      },
    });
  });

  it("adds a server and a linked agent beside a configured default, and a stale server", () => {
    expect(
      planLocalModelSetup({
        settings: {
          inferenceServers: {
            [rtx]: { baseUrl: "http://localhost:8888/v1", apiKey: "", enabled: true },
          },
          // The user's own Pi is kept as it is.
          providerInstances: { [ProviderInstanceId.make("pi")]: { driver: pi } },
          projectSettingsOverrides: {},
        },
        server: moved,
        driver: pi,
        agentLabel: "Pi",
        machineLabel: "rtx",
      }),
    ).toEqual({
      serverId: "rtx-8030",
      serverName: "rtx :8030",
      serverConfig: {
        displayName: "rtx :8030",
        baseUrl: "http://localhost:8030/v1",
        apiKey: "",
        enabled: true,
      },
      instanceId: "pi-rtx-8030",
      instanceMutation: {
        operation: "create",
        instanceId: "pi-rtx-8030",
        instance: {
          driver: pi,
          displayName: "Pi · rtx :8030",
          inferenceServerId: "rtx-8030",
          enabled: true,
        },
      },
    });
  });

  it("changes nothing when the server and its linked agent already exist", () => {
    const linkedPi = ProviderInstanceId.make("pi_rtx");
    const settings = {
      inferenceServers: {
        [rtx]: { baseUrl: "http://localhost:8030/v1", apiKey: "", enabled: true },
      },
      providerInstances: { [linkedPi]: { driver: pi, inferenceServerId: rtx } },
      projectSettingsOverrides: {},
    };
    // The second also covers a retry whose search ran before the first attempt saved the server.
    for (const server of [{ ...moved, registeredServerId: rtx }, moved]) {
      const plan = planLocalModelSetup({
        settings,
        server,
        driver: pi,
        agentLabel: "Pi",
        machineLabel: "rtx",
      });
      expect(plan).toMatchObject({ serverId: rtx, serverConfig: null, instanceId: linkedPi });
      expect(plan?.instanceMutation).toBeNull();
    }
  });

  it("turns a registered server and its linked agent back on instead of adding new ones", () => {
    const linkedPi = ProviderInstanceId.make("pi_rtx");
    const plan = planLocalModelSetup({
      settings: {
        inferenceServers: {
          [rtx]: { baseUrl: "http://localhost:8030/v1", apiKey: "", enabled: false },
        },
        providerInstances: { [linkedPi]: { driver: pi, inferenceServerId: rtx, enabled: false } },
        projectSettingsOverrides: {},
      },
      server: { ...moved, registeredServerId: rtx },
      driver: pi,
      agentLabel: "Pi",
      machineLabel: "rtx",
    });
    expect(plan?.serverConfig?.enabled).toBe(true);
    expect(plan?.instanceMutation).toEqual({
      operation: "upsert",
      instanceId: linkedPi,
      instance: { driver: pi, inferenceServerId: rtx, enabled: true },
    });
  });

  // regression: cmdeck#254 a Pi turned on for one project was linked to the server, changing its threads
  it("leaves a default instance alone when a project override configures it", () => {
    const plan = planLocalModelSetup({
      settings: {
        inferenceServers: {},
        providerInstances: {},
        projectSettingsOverrides: {
          [ProjectId.make("project")]: {
            providerInstances: { [ProviderInstanceId.make("pi")]: { enabled: true } },
          },
        },
      },
      server: { baseUrl: "http://localhost:1234/v1", engine: "LM Studio" },
      driver: pi,
      agentLabel: "Pi",
      machineLabel: "CMD2",
    });
    expect(plan).toMatchObject({
      instanceId: "pi-lm-studio",
      instanceMutation: { operation: "create", instanceId: "pi-lm-studio" },
    });
  });

  // regression: cmdeck#254 two remote LM Studio servers became "LM Studio" and "LM Studio :1234"
  it("names a remote server for its engine and host", () => {
    const plan = (baseUrl: string) =>
      planLocalModelSetup({
        settings: { inferenceServers: {}, providerInstances: {}, projectSettingsOverrides: {} },
        server: { baseUrl, engine: "LM Studio" },
        driver: pi,
        agentLabel: "Pi",
        machineLabel: "CMD2",
      });
    expect(plan("http://192.168.1.20:1234/v1")).toMatchObject({
      serverId: "lm-studio-192-168-1-20",
      serverName: "LM Studio (192.168.1.20)",
    });
    expect(plan("http://gpu-box:1234/v1")?.serverName).toBe("LM Studio (gpu-box)");
  });

  it("fits the agent's id under the limit when a long host fills the server id", () => {
    const host = "workstation-development-desktop.tail1234567890abcdef.ts.net";
    const plan = planLocalModelSetup({
      settings: {
        inferenceServers: {},
        providerInstances: { [ProviderInstanceId.make("pi")]: { driver: pi } },
        projectSettingsOverrides: {},
      },
      server: { baseUrl: `http://${host}:1234/v1`, engine: "LM Studio" },
      driver: pi,
      agentLabel: "Pi",
      machineLabel: "CMD2",
    });
    expect(plan?.serverName).toBe(`LM Studio (${host})`);
    expect(plan?.instanceId.startsWith("pi-lm-studio-workstation")).toBe(true);
    expect(plan?.instanceId.length).toBeLessThanOrEqual(64);
    expect(plan?.instanceMutation).toMatchObject({
      operation: "create",
      instance: { displayName: `Pi · LM Studio (${host})` },
    });
  });
});

describe("linkedModelSlug", () => {
  it("prefers the gateway's entry over the agent's own config for the same model", () => {
    expect(
      linkedModelSlug(
        [{ slug: "tensorfold/GLM-5.3-Flash" }, { slug: "t3-rtx/GLM-5.3-Flash" }],
        rtx,
        "GLM-5.3-Flash",
      ),
    ).toBe("t3-rtx/GLM-5.3-Flash");
    expect(linkedModelSlug([{ slug: "GLM-5.3-Flash" }], rtx, "GLM-5.3-Flash")).toBe(
      "GLM-5.3-Flash",
    );
    expect(linkedModelSlug([{ slug: "t3-rtx/GLM-5" }], rtx, "GLM-5.3-Flash")).toBeUndefined();
    expect(
      linkedModelSlug([{ slug: "t3-spark1/GLM-5.3-Flash" }], rtx, "GLM-5.3-Flash"),
    ).toBeUndefined();
  });
});

describe("repairCandidates", () => {
  it("offers other servers on the host, the one serving a known model first", () => {
    const spark1 = InferenceServerId.make("spark1");
    const known = knownServerModelIds(
      rtx,
      [],
      [{ model: "t3-rtx/GLM-5.3-Flash" }, { model: "gpt-6-luna" }, null],
    );
    expect([...known]).toEqual(["GLM-5.3-Flash"]);
    const found = [
      { baseUrl: "http://localhost:8888/v1", status: "ready", models: [], registeredServerId: rtx },
      { baseUrl: "http://localhost:39459/v1", status: "ready", models: [{ id: "DeepSeek" }] },
      { baseUrl: "http://localhost:8030/v1", status: "ready", models: [{ id: "GLM-5.3-Flash" }] },
      { baseUrl: "http://localhost:11434/v1", status: "needs-key", models: [] },
      {
        baseUrl: "http://localhost:9000/v1",
        status: "ready",
        models: [{ id: "GLM-5.3-Flash" }],
        registeredServerId: spark1,
      },
    ] as const;
    expect(
      repairCandidates(found, rtx, "http://localhost:8888/v1/", known).map(
        ({ server, sameModel }) => [server.baseUrl, sameModel],
      ),
    ).toEqual([
      ["http://localhost:8030/v1", true],
      ["http://localhost:39459/v1", false],
      ["http://localhost:11434/v1", false],
    ]);
  });
});

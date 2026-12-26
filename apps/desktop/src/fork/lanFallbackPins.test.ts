// oxlint-disable effecttsgo/node-builtin-import -- real certificates from Node's bundled root store.
import {
  BearerConnectionProfile,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import {
  ConnectionCatalogDocument,
  EMPTY_CONNECTION_CATALOG_DOCUMENT,
} from "@t3tools/client-runtime/platform";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as NodeWS from "@effect/platform-node/NodeWS";
import * as Schema from "effect/Schema";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttps from "node:https";
import * as NodeNet from "node:net";
import * as NodeTls from "node:tls";
import { describe, expect, it } from "vite-plus/test";

import {
  pemSha256,
  pinnedWsOptions,
  pinsFromCatalog,
  verifyPinnedCertificate,
} from "./lanFallbackPins.ts";

const [PINNED_PEM, PUBLIC_CA_PEM] = NodeTls.rootCertificates;
const PIN = pemSha256(PINNED_PEM!);
const ENVIRONMENT_ID = EnvironmentId.make("environment-lan");

const profile = (connectionId: string, httpBaseUrl: string, certificateSha256?: string) =>
  new BearerConnectionProfile({
    connectionId,
    environmentId: ENVIRONMENT_ID,
    label: "Box",
    httpBaseUrl,
    wsBaseUrl: httpBaseUrl.replace(/^http/, "ws"),
    ...(certificateSha256 === undefined ? {} : { certificateSha256 }),
  });

const catalog = Schema.encodeSync(Schema.fromJsonString(ConnectionCatalogDocument))({
  ...EMPTY_CONNECTION_CATALOG_DOCUMENT,
  targets: [
    new BearerConnectionTarget({
      environmentId: ENVIRONMENT_ID,
      label: "Box",
      connectionId: "bearer:tailnet",
    }),
  ],
  profiles: [
    profile("bearer:tailnet", "https://box.example.ts.net/"),
    profile("learned:lan", "https://192.168.1.10:4000/", PIN),
    profile("learned:ula", "https://[fd12::10]:4000/", PIN),
    // A pin never makes plain HTTP trusted, so it is not one.
    profile("learned:http", "http://192.168.1.11:4000/", PIN),
  ],
});

describe("LAN fallback pins", () => {
  it("hashes a PEM certificate the way the server computes its pin", () => {
    const expected = new NodeCrypto.X509Certificate(PINNED_PEM!).fingerprint256
      .replaceAll(":", "")
      .toLowerCase();
    expect(PIN).toBe(expected);
  });

  it("reads pins for saved HTTPS routes from the catalog", () => {
    const pins = pinsFromCatalog(catalog);
    expect([...pins.keys()].toSorted()).toEqual(["192.168.1.10", "fd12::10"]);
    expect([...pins.get("192.168.1.10")!]).toEqual([PIN]);
    expect(pinsFromCatalog(null).size).toBe(0);
    expect(pinsFromCatalog("not json").size).toBe(0);
  });

  it("accepts only the exact pinned certificate on a pinned host", () => {
    const pins = pinsFromCatalog(catalog);
    expect(verifyPinnedCertificate(pins, "192.168.1.10", PINNED_PEM!)).toBe(0);
    expect(verifyPinnedCertificate(pins, "[fd12::10]", PINNED_PEM!)).toBe(0);
    // A publicly trusted certificate for a pinned host is refused, not handed to Chromium.
    expect(verifyPinnedCertificate(pins, "192.168.1.10", PUBLIC_CA_PEM!)).toBe(-2);
  });

  it("leaves every other host to Chromium, so the pinned certificate proves nothing there", () => {
    const pins = pinsFromCatalog(catalog);
    expect(verifyPinnedCertificate(pins, "192.168.1.11", PINNED_PEM!)).toBe(-3);
    expect(verifyPinnedCertificate(pins, "box.example.ts.net", PINNED_PEM!)).toBe(-3);
    expect(verifyPinnedCertificate(new Map(), "192.168.1.10", PINNED_PEM!)).toBe(-3);
  });
});

describe("LAN fallback pins on Node WebSockets", () => {
  // A self-signed certificate, like the LAN fallback's; Node's CA store does not trust it.
  const fixture = (name: string) =>
    NodeFS.readFileSync(new URL(`../../../server/src/peer/fixtures/${name}`, import.meta.url));
  const cert = fixture("localhost-cert.pem");

  const withServer = async (run: (url: URL, upgrades: () => number) => Promise<void>) => {
    const server = NodeHttps.createServer({ key: fixture("localhost-key.pem"), cert });
    const sockets = new NodeWS.WebSocketServer({ noServer: true });
    let upgrades = 0;
    server.on("upgrade", (request, socket, head) => {
      upgrades += 1;
      sockets.handleUpgrade(request, socket, head, (ws) => ws.close());
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as NodeNet.AddressInfo;
    try {
      await run(
        new URL(`wss://127.0.0.1:${port}/api/preview/tunnel?ticket=secret`),
        () => upgrades,
      );
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  };

  const dial = (url: URL, options?: NodeWS.ClientOptions) =>
    new Promise<"open" | "error">((resolve) => {
      const socket = new NodeWS.WebSocket(url, options);
      socket.once("open", () => {
        socket.terminate();
        resolve("open");
      });
      socket.once("error", () => resolve("error"));
    });

  it("opens a tunnel to a pinned host that Node alone refuses", async () => {
    await withServer(async (url) => {
      const pins = new Map([["127.0.0.1", new Set([pemSha256(cert.toString())])]]);
      expect(await dial(url)).toBe("error");
      expect(await dial(url, pinnedWsOptions(url, pins))).toBe("open");
    });
  });

  it("refuses another certificate before the request and its ticket are sent", async () => {
    await withServer(async (url, upgrades) => {
      const pins = new Map([["127.0.0.1", new Set(["0".repeat(64)])]]);
      expect(await dial(url, pinnedWsOptions(url, pins))).toBe("error");
      expect(upgrades()).toBe(0);
    });
  });

  it("destroys the socket when a pinned host accepts TCP but never finishes TLS", async () => {
    const server = NodeNet.createServer();
    const closed = new Promise((resolve) =>
      // Reading lets the server see the client's FIN; it still never answers the ClientHello.
      server.once("connection", (socket) => socket.resume().once("close", resolve)),
    );
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as NodeNet.AddressInfo;
    try {
      const url = new URL(`wss://127.0.0.1:${port}/`);
      const pins = new Map([["127.0.0.1", new Set([PIN])]]);
      expect(await dial(url, pinnedWsOptions(url, pins, 50))).toBe("error");
      await closed;
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it("leaves unpinned hosts and plain WebSockets to Node", () => {
    const pins = pinsFromCatalog(catalog);
    expect(pinnedWsOptions(new URL("wss://192.168.1.11:4000/"), pins)).toBeUndefined();
    expect(pinnedWsOptions(new URL("ws://192.168.1.10:4000/"), pins)).toBeUndefined();
    expect(pinnedWsOptions(new URL("wss://[fd12::10]:4000/"), pins)).toBeDefined();
  });
});

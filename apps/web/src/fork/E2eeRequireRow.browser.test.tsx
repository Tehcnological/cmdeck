import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import "../index.css";
import type { EnvironmentPresentation } from "../state/environments";

const environmentId = EnvironmentId.make("e2ee-require");
const host = vi.hoisted(() => ({ url: "http://localhost:3773" }));
const environment = (): EnvironmentPresentation =>
  ({
    environmentId,
    label: "Desk",
    displayUrl: host.url,
    relayManaged: false,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: "Desk",
        httpBaseUrl: host.url,
        wsBaseUrl: host.url.replace("http", "ws") + "/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected", error: null, traceId: null },
    refusedRouteIds: [],
    serverConfig: null,
  }) as EnvironmentPresentation;

vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online" as const,
    environments: [environment()],
    presentationById: new Map(),
  }),
}));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  usePreparedConnection: () => Option.none() as never,
}));

import { E2eeRequireRow } from "./E2eeRequireRow";

const name = "Refuse remote sessions without end-to-end encryption";

describe("Require end-to-end encryption", () => {
  it("cannot be turned on from a session it would disconnect, but can be turned off", async () => {
    host.url = "http://192.168.1.20:3773";
    {
      await using screen = await render(
        <E2eeRequireRow environmentId={environmentId} e2eeMode="prefer" canManage />,
        { router: "/settings/connections" },
      );
      await expect.element(screen.getByRole("switch", { name })).toBeDisabled();
      await expect
        .element(screen.getByText(/turning this on would disconnect it/))
        .toBeInTheDocument();
    }
    await using screen = await render(
      <E2eeRequireRow environmentId={environmentId} e2eeMode="require" canManage />,
      { router: "/settings/connections" },
    );
    await expect.element(screen.getByRole("switch", { name })).toBeEnabled();
  });

  it("can be turned on from this machine", async () => {
    host.url = "http://localhost:3773";
    await using screen = await render(
      <E2eeRequireRow environmentId={environmentId} e2eeMode="prefer" canManage />,
      { router: "/settings/connections" },
    );
    await expect.element(screen.getByRole("switch", { name })).toBeEnabled();
  });
});

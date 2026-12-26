import type { AccessEnvironment } from "@t3tools/client-runtime/access-matrix";
import { AuthSessionId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../test/render";
import { AccessClientsSettings } from "../components/settings/AccessClientsSettings";
import type { ServerClientSessionRecord } from "../environments/primary";
import { useConfirmCliSessionRevoke } from "./cliSessions";

const environmentId = EnvironmentId.make("local");

const confirm = vi.hoisted(() => ({ answer: true, messages: [] as Array<string> }));
const accessState = vi.hoisted(() => ({ environments: [] as ReadonlyArray<AccessEnvironment> }));

vi.mock(import("~/confirmDialog"), async (original) => ({
  ...(await original()),
  requestConfirmDialog: ((message: string) => {
    confirm.messages.push(message);
    return Promise.resolve(confirm.answer);
  }) as never,
}));
vi.mock(import("../components/settings/accessEnvironments"), () => ({
  accessEnvironmentsAtom: Atom.make(() => accessState.environments),
  refreshAccess: vi.fn(),
}));
vi.mock(import("../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({ environments: [] })) as never,
  useEnvironment: (() => null) as never,
}));

const session = (
  id: string,
  label: string,
  publishedForCli?: boolean,
): ServerClientSessionRecord => ({
  sessionId: AuthSessionId.make(id),
  subject: "cli",
  scopes: [],
  method: "bearer-access-token",
  client: { label, deviceType: "bot" },
  issuedAt: "2026-12-01T00:00:00.000Z",
  expiresAt: "2026-12-31T00:00:00.000Z",
  lastConnectedAt: null,
  connected: false,
  current: false,
  ...(publishedForCli === undefined ? {} : { publishedForCli }),
});

const cliSession = session("cli", "t3 pair", true);
const botSession = session("bot", "Other bot");

function RevokeHarness(props: {
  readonly session: ServerClientSessionRecord;
  readonly revoke: () => Promise<void>;
}) {
  const confirmRevoke = useConfirmCliSessionRevoke();
  return (
    <button type="button" onClick={() => void confirmRevoke(props.session, props.revoke)}>
      Revoke
    </button>
  );
}

describe("CLI sessions in Sharing & access", () => {
  it("marks only the sessions the server published for the CLI", async () => {
    accessState.environments = [
      {
        environmentId,
        label: "This computer",
        machine: "desktop",
        online: true,
        read: "ready",
        failure: null,
        retrying: false,
        canWrite: true,
        canCreateLink: true,
        approvalRequired: false,
        scopes: [],
        lists: {
          pairingLinks: [],
          connectDeviceRequests: [],
          clientSessions: [cliSession, botSession],
          connectDevices: [],
        },
      },
    ];
    {
      await using screen = await render(
        <AccessClientsSettings
          environmentId={environmentId}
          onOpenRequest={() => {}}
          onCreateLink={() => {}}
        />,
      );

      await expect.element(screen.getByText("t3 pair")).toBeVisible();
      await expect.element(screen.getByText("Other bot")).toBeVisible();

      await screen.getByRole("button", { name: "t3 pair" }).click();
      await expect
        .element(screen.getByText("Used by the cmdeck CLI on this machine"))
        .toBeVisible();
      // Revoke stays available: the user may want to cut the CLI off.
      await expect
        .element(screen.getByRole("button", { name: "Revoke on This computer" }))
        .toBeVisible();
    }

    await using botScreen = await render(
      <AccessClientsSettings
        environmentId={environmentId}
        onOpenRequest={() => {}}
        onCreateLink={() => {}}
      />,
    );
    await botScreen.getByRole("button", { name: "Other bot" }).click();
    await expect
      .element(botScreen.getByRole("button", { name: "Revoke on This computer" }))
      .toBeVisible();
    expect(botScreen.getByText("Used by the cmdeck CLI on this machine").query()).toBeNull();
  });

  it("asks before revoking a CLI session and revokes nothing on cancel", async () => {
    confirm.messages = [];
    confirm.answer = false;
    const revoke = vi.fn(() => Promise.resolve());
    await using screen = await render(<RevokeHarness session={cliSession} revoke={revoke} />);

    await screen.getByRole("button", { name: "Revoke" }).click();
    await vi.waitFor(() => expect(confirm.messages).toHaveLength(1));
    expect(confirm.messages[0]).toBe(
      "Revoke this session? The cmdeck CLI on this machine stops working until CMDeck restarts.",
    );
    expect(revoke).not.toHaveBeenCalled();

    confirm.answer = true;
    await screen.getByRole("button", { name: "Revoke" }).click();
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledTimes(1));
  });

  it("revokes any other session without asking", async () => {
    confirm.messages = [];
    const revoke = vi.fn(() => Promise.resolve());
    await using screen = await render(<RevokeHarness session={botSession} revoke={revoke} />);

    await screen.getByRole("button", { name: "Revoke" }).click();
    await vi.waitFor(() => expect(revoke).toHaveBeenCalledTimes(1));
    expect(confirm.messages).toEqual([]);
  });
});

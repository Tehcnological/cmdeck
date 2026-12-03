import { AuthSessionId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../test/render";
import { PairingClientsList } from "../components/settings/AuthorizedClientsSettings";
import type { ServerClientSessionRecord } from "../environments/primary";
import { useConfirmCliSessionRevoke } from "./cliSessions";

const confirm = vi.hoisted(() => ({ answer: true, messages: [] as Array<string> }));
vi.mock(import("~/confirmDialog"), async (original) => ({
  ...(await original()),
  requestConfirmDialog: ((message: string) => {
    confirm.messages.push(message);
    return Promise.resolve(confirm.answer);
  }) as never,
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
    await using screen = await render(
      <PairingClientsList
        servedByEnvironment
        endpointUrl={null}
        endpoints={[]}
        defaultEndpointKey={null}
        isLoading={false}
        pairingLinks={[]}
        createdPairingCredentials={new Map()}
        sharedPairingLinkId={null}
        clientSessions={[cliSession, botSession]}
        revokingPairingLinkId={null}
        revokingClientSessionId={null}
        onRevokePairingLink={() => {}}
        onRevokeClientSession={() => {}}
        canRevoke
        privateTransportsOnly={false}
      />,
    );

    await expect.element(screen.getByText("t3 pair")).toBeVisible();
    await expect.element(screen.getByText("Other bot")).toBeVisible();
    expect(screen.getByText("Used by the cmdeck CLI on this machine").all()).toHaveLength(1);
    // Revoke stays available: the user may want to cut the CLI off.
    expect(screen.getByRole("button", { name: "Revoke" }).all()).toHaveLength(2);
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

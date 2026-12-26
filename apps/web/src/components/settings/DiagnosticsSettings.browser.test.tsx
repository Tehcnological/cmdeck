import { AuthAccessReadScope } from "@t3tools/contracts/auth";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { DiagnosticsSettingsPanel } from "./DiagnosticsSettings";

const environmentId = EnvironmentId.make("local");

vi.mock(import("./SettingsScopeContext"), async (original) => ({
  ...(await original()),
  useSettingsScope: (() => ({
    environment: { environmentId, connection: { phase: "connected" } },
  })) as never,
}));
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((atom: unknown) => ({
    // Only the session query runs while diagnostics is denied.
    data:
      atom === null
        ? null
        : { authenticated: true, scopes: [], permissions: [AuthAccessReadScope] },
    error: null,
    isPending: false,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => vi.fn()) as never,
}));
vi.mock(import("~/fork/AuditLogSection"), () => ({
  AuditLogSection: () => <p>Audit log stub</p>,
}));

describe("DiagnosticsSettingsPanel", () => {
  it("keeps the audit log for a connection with access:read but not diagnostics:read", async () => {
    await using screen = await render(<DiagnosticsSettingsPanel />);

    await expect
      .element(screen.getByText("This connection does not have access to diagnostics and usage."))
      .toBeVisible();
    await expect.element(screen.getByText("Audit log stub")).toBeVisible();
  });
});

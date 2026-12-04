import {
  AuthAccessWriteScope,
  AuthOrchestrationOperateScope,
  AuthSettingsWriteScope,
  EnvironmentId,
  ThreadId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import "../index.css";

const session = vi.hoisted(() => ({ granted: new Set<string>() }));
vi.mock(import("../state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: (_environmentId, scope) => session.granted.has(scope),
}));
vi.mock(import("../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((_environmentId: unknown, select: (settings: unknown) => unknown) =>
    select({
      cmdeck: { agentDiscipline: { enabled: true, subagentCap: 2, reviewRoundCap: 2 } },
    })) as never,
}));
vi.mock(import("../state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadProjection: (() => ({
    projection: { thread: { tags: [], pullRequests: [] }, subagents: [] },
  })) as never,
}));

import { AgentBudgetIndicator } from "./AgentBudgetIndicator";

// Agents and MCP tokens can hold operate and settings:write, so a cap tag needs access management.
it.each([
  { scopes: [AuthOrchestrationOperateScope], enabled: false },
  { scopes: [AuthOrchestrationOperateScope, AuthSettingsWriteScope], enabled: false },
  {
    scopes: [AuthOrchestrationOperateScope, AuthSettingsWriteScope, AuthAccessWriteScope],
    enabled: true,
  },
])("lets $scopes change the thread's subagent cap: $enabled", async ({ scopes, enabled }) => {
  session.granted = new Set(scopes);
  await using screen = await render(
    <AgentBudgetIndicator
      threadRef={{ environmentId: EnvironmentId.make("budget"), threadId: ThreadId.make("t") }}
    />,
  );

  const button = screen.getByRole("button", { name: /Subagents running/ });
  await (enabled ? expect.element(button).toBeEnabled() : expect.element(button).toBeDisabled());
});

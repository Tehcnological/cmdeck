import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { CHATGPT_USAGE_URL } from "@t3tools/shared/usageLimits";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));

import { render } from "../../../test/render";
import { UsageLimitsPooled } from "./UsageLimitsPooled";

const checkedAt = "2026-10-25T16:00:00.000Z";
const SHARING_REASON =
  "CMDeck does not read limits for a connected ChatGPT account: ChatGPT tracks that plan's usage across all connected apps. Open Usage settings in ChatGPT with the account you connected to Codex.";

function managedChatGpt(instanceId: string, displayName: string): ServerProvider {
  return {
    instanceId: ProviderInstanceId.make(instanceId),
    driver: ProviderDriverKind.make("codex"),
    displayName,
    enabled: true,
    installed: true,
    version: "0.164.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt,
    models: [],
    slashCommands: [],
    skills: [],
    usageLimits: {
      checkedAt,
      windows: [],
      unavailable: { reason: "unsupported", code: "codex.chatGptSharing", message: SHARING_REASON },
      externalUsage: { label: "ChatGPT usage", url: CHATGPT_USAGE_URL },
    },
  };
}

describe("UsageLimitsPooled ChatGPT usage card", () => {
  // regression: #245 the card showed no reason for the missing numbers
  it("names the managed connections it covers and why it shows no limits", async () => {
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              managedChatGpt("chatgpt_work", "ChatGPT Work"),
              managedChatGpt("chatgpt_personal", "ChatGPT Personal"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect
      .element(screen.getByText("ChatGPT Work on Desk, ChatGPT Personal on Desk"))
      .toBeVisible();
    await expect.element(screen.getByText(SHARING_REASON)).toBeVisible();
  });
});

describe("UsageLimitsPooled next refill", () => {
  it("skips elapsed resets while waiting for refreshed account data", async () => {
    function account(instanceId: string, usedPercent: number, resetsAt: string): ServerProvider {
      return {
        ...managedChatGpt(instanceId, instanceId),
        usageLimits: {
          checkedAt,
          windows: [{ id: "weekly", label: "Weekly", kind: "weekly", usedPercent, resetsAt }],
        },
      };
    }
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: {
            providers: [
              account("Work", 20, "2026-10-25T17:00:00.000Z"),
              account("Personal", 60, "2026-10-25T18:00:00.000Z"),
            ],
          },
        },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T17:30:00Z")} />,
    );
    await expect.element(screen.getByText("↻ +30%", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("↻ +30% in 30m")).toBeVisible();

    await screen.rerender(
      <UsageLimitsPooled presentations={presentations} now={Date.parse("2026-10-25T18:00:00Z")} />,
    );
    await expect.element(screen.getByText(/^↻ \+\d+%$/)).not.toBeInTheDocument();
  });
});

describe("UsageLimitsPooled usage access", () => {
  // regression: #419 an agent waiting for usage access had no way to allow it from Limits
  it("offers to set up usage access for an agent whose limits need it", async () => {
    const antigravity: ServerProvider = {
      ...managedChatGpt("antigravity", "Antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      usageLimits: { checkedAt, windows: [], needsUsageAccess: true },
    };
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        { entry: { target: { label: "Desk" } }, serverConfig: { providers: [antigravity] } },
      ],
    ]);
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    await expect
      .element(screen.getByText("Antigravity: Allow usage access to show this agent's limits."))
      .toBeVisible();
    await screen.getByRole("button", { name: "Set up" }).click();
    // regression: #433 the prompt left out that Antigravity's access also reads its Google sign-in
    await expect.element(screen.getByText("Conversation history and Google sign-in")).toBeVisible();
  });

  // regression: #433 at phone width the button sat beside another agent's notice
  it("keeps the Set up button beside the notice it answers, without horizontal scroll", async () => {
    const claude: ServerProvider = {
      ...managedChatGpt("claude", "Claude"),
      driver: ProviderDriverKind.make("claudeAgent"),
      usageLimits: { checkedAt, windows: [], unavailable: { reason: "probeFailed" } },
    };
    const antigravity: ServerProvider = {
      ...managedChatGpt("antigravity", "Antigravity"),
      driver: ProviderDriverKind.make("antigravity"),
      usageLimits: { checkedAt, windows: [], needsUsageAccess: true },
    };
    const presentations = new Map([
      [
        EnvironmentId.make("desk"),
        {
          entry: { target: { label: "Desk" } },
          serverConfig: { providers: [claude, antigravity] },
        },
      ],
    ]);
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(390, 844);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    await using screen = await render(
      <UsageLimitsPooled presentations={presentations} now={Date.parse(checkedAt)} />,
    );

    const button = screen.getByRole("button", { name: "Set up" });
    await expect.element(button).toBeVisible();
    const alert = button.element().closest('[role="alert"]');
    expect(alert?.textContent).toContain("Antigravity: Allow usage access");
    expect(alert?.textContent).not.toContain("Claude");
    await expect.element(screen.getByText("Claude: Could not read limits.")).toBeVisible();
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
      document.documentElement.clientWidth,
    );
  });
});

import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";

/**
 * `T3-Agent-Hop: <n>` carries the hop of the agent a linked environment calls for, so a chain
 * that crosses machines keeps counting. Older peers omit it, which counts as hop 0.
 */
export const AGENT_HOP_HEADER = "t3-agent-hop";

/** `T3-Agent-Hop` for a forwarded call; nothing for hop 0, which is what its absence means. */
export const hopHeader = (hop: number | undefined): Record<string, string> =>
  hop === undefined || hop <= 0 ? {} : { [AGENT_HOP_HEADER]: String(hop) };

/** Reads `T3-Agent-Hop`; anything but a small whole number is ignored. */
const parseHopHeader = (header: string | undefined): number | undefined => {
  if (header === undefined || !/^\d{1,3}$/u.test(header.trim())) return undefined;
  return Number(header.trim());
};

/** Records a linked client's `T3-Agent-Hop` on its invocation; other callers ignore the header. */
export const withAgentHop = (
  invocation: McpInvocationScope,
  headers: Readonly<Record<string, string | undefined>>,
): McpInvocationScope => {
  const hop = parseHopHeader(headers[AGENT_HOP_HEADER]);
  return hop === undefined || invocation.client?.linked !== true
    ? invocation
    : { ...invocation, client: { ...invocation.client, agentHop: hop } };
};

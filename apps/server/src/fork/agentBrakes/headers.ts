import type { McpInvocationScope } from "../../mcp/McpInvocationContext.ts";

/**
 * `T3-Agent-Hop: <n>` carries the hop of the agent a linked environment calls for, so a chain
 * that crosses machines keeps counting. Older peers omit it, which counts as hop 0.
 */
export const AGENT_HOP_HEADER = "t3-agent-hop";

/**
 * `T3-Agent-Chain: <id>` carries the root coordination chain id across linked environments so
 * a new user turn resets peer-side chain counters instead of inheriting an old static key.
 */
export const AGENT_CHAIN_HEADER = "t3-agent-chain";

const MAX_CHAIN_HEADER_CHARS = 128;

/** `T3-Agent-Hop` for a forwarded call; nothing for hop 0, which is what its absence means. */
export const hopHeader = (hop: number | undefined): Record<string, string> =>
  hop === undefined || hop <= 0 ? {} : { [AGENT_HOP_HEADER]: String(hop) };

/** `T3-Agent-Chain` for a forwarded call; omitted when absent. */
export const chainHeader = (chainId: string | undefined): Record<string, string> =>
  chainId === undefined || chainId.trim() === ""
    ? {}
    : { [AGENT_CHAIN_HEADER]: chainId.trim().slice(0, MAX_CHAIN_HEADER_CHARS) };

/** Reads `T3-Agent-Hop`; anything but a small whole number is ignored. */
const parseHopHeader = (header: string | undefined): number | undefined => {
  if (header === undefined || !/^\d{1,3}$/u.test(header.trim())) return undefined;
  return Number(header.trim());
};

/** Reads `T3-Agent-Chain`; accepts safe printable non-whitespace identifiers up to 128 chars. */
const parseChainHeader = (header: string | undefined): string | undefined => {
  if (header === undefined) return undefined;
  const trimmed = header.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_CHAIN_HEADER_CHARS) return undefined;
  return /^[\x21-\x7e]+$/u.test(trimmed) ? trimmed : undefined;
};

/** Records a linked client's `T3-Agent-Hop` and `T3-Agent-Chain` on its invocation; other callers ignore them. */
export const withAgentHop = (
  invocation: McpInvocationScope,
  headers: Readonly<Record<string, string | undefined>>,
): McpInvocationScope => {
  if (invocation.client?.linked !== true) return invocation;
  const hop = parseHopHeader(headers[AGENT_HOP_HEADER]);
  const chain = parseChainHeader(headers[AGENT_CHAIN_HEADER]);
  if (hop === undefined && chain === undefined) return invocation;
  return {
    ...invocation,
    client: {
      ...invocation.client,
      ...(hop === undefined ? {} : { agentHop: hop }),
      ...(chain === undefined ? {} : { agentChain: chain }),
    },
  };
};

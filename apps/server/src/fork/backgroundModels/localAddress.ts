import {
  isPrivateNetworkHost,
  isSharedAddressSpaceHost,
  isTailnetHost,
} from "@t3tools/shared/hostClassification";

/** On this machine, the local network or the tailnet: the places A5 counts as local inference. */
export const isLocalModelAddress = (baseUrl: string): boolean => {
  try {
    const host = new URL(baseUrl).hostname;
    return isPrivateNetworkHost(host) || isSharedAddressSpaceHost(host) || isTailnetHost(host);
  } catch {
    return false;
  }
};

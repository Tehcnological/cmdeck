import { describe, expect, it } from "@effect/vitest";

import { tailnetPeerUrl } from "./LinkSuggestions.ts";

const cmd2 = { name: "cmd2", hostName: "ubuntu", ipv4: "100.101.102.103" };
const phone = { name: "pixel", hostName: "Pixel-8a", ipv4: "100.70.0.2" };

describe("tailnetPeerUrl", () => {
  it("suggests the peer named exactly, ignoring case and a leading 'my'", () => {
    expect(tailnetPeerUrl([phone, cmd2], "cmd2")).toBe("http://100.101.102.103:3783");
    expect(tailnetPeerUrl([phone, cmd2], "my CMD2")).toBe("http://100.101.102.103:3783");
  });

  it("also knows a peer by its OS host name", () => {
    expect(tailnetPeerUrl([phone, cmd2], "pixel-8A")).toBe("http://100.70.0.2:3783");
  });

  it("suggests nothing for a partial name, no match, or a name two peers share", () => {
    expect(tailnetPeerUrl([cmd2], "cmd")).toBeUndefined();
    expect(tailnetPeerUrl([cmd2], "vps")).toBeUndefined();
    expect(tailnetPeerUrl([cmd2], "  ")).toBeUndefined();
    expect(
      tailnetPeerUrl(
        [cmd2, { name: "cmd2-old", hostName: "ubuntu", ipv4: "100.64.0.9" }],
        "ubuntu",
      ),
    ).toBeUndefined();
  });
});

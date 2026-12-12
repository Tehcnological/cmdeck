// oxlint-disable-next-line effecttsgo/node-builtin-import -- verifies against node's own ECDSA.
import * as NodeCrypto from "node:crypto";

import { describe, expect, it } from "@effect/vitest";

import { encryptPayload, generateVapidKeys, vapidAuthorization } from "./encryption.ts";

describe("encryptPayload", () => {
  it("matches the RFC 8291 Appendix A example byte for byte", () => {
    const body = encryptPayload({
      p256dh:
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
      auth: "BTBZMqHH6r4Tts7J_aSIgg",
      plaintext: Buffer.from("When I grow up, I want to be a watermelon"),
      salt: Buffer.from("DGv6ra1nlYgDCS1FRnbzlw", "base64url"),
      senderKey: Buffer.from("yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw", "base64url"),
    });
    expect(body.toString("base64url")).toBe(
      "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
    );
  });

  it("uses a fresh salt and sender key for each message", () => {
    const receiver = NodeCrypto.createECDH("prime256v1");
    receiver.generateKeys();
    const input = {
      p256dh: receiver.getPublicKey("base64url"),
      auth: NodeCrypto.randomBytes(16).toString("base64url"),
      plaintext: Buffer.from("same"),
    };
    expect(encryptPayload(input).equals(encryptPayload(input))).toBe(false);
  });
});

describe("vapidAuthorization", () => {
  it("signs an ES256 JWT for the push service's origin with the server's public key", () => {
    const keys = generateVapidKeys();
    expect(Buffer.from(keys.publicKey, "base64url")).toHaveLength(65);
    const header = vapidAuthorization({
      keys,
      endpoint: "https://web.push.apple.com/QGuQyavXutnMsoQUc0dq/abc",
      subject: "https://example.com",
      nowSeconds: 1_000,
    });
    const match = /^vapid t=([\w-]+)\.([\w-]+)\.([\w-]+), k=([\w-]+)$/.exec(header);
    expect(match).not.toBeNull();
    const [, head, claims, signature, publicKey] = match!;
    expect(publicKey).toBe(keys.publicKey);
    expect(JSON.parse(Buffer.from(claims!, "base64url").toString())).toEqual({
      aud: "https://web.push.apple.com",
      exp: 1_000 + 12 * 60 * 60,
      sub: "https://example.com",
    });
    const verifier = NodeCrypto.createPublicKey({
      key: { kty: "EC", crv: "P-256", x: keys.jwk.x, y: keys.jwk.y },
      format: "jwk",
    });
    expect(
      NodeCrypto.verify(
        "sha256",
        Buffer.from(`${head}.${claims}`),
        { key: verifier, dsaEncoding: "ieee-p1363" },
        Buffer.from(signature!, "base64url"),
      ),
    ).toBe(true);
  });
});

// Fork-only (WI-3.11). Web Push message encryption (RFC 8291, aes128gcm per RFC 8188) and VAPID
// (RFC 8292) on node:crypto; small enough that the `web-push` package is not worth a dependency.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect has no ECDH, HKDF or AES-GCM.
import * as NodeCrypto from "node:crypto";

/** A VAPID key pair as a P-256 JWK; `publicKey` is the uncompressed point browsers subscribe with. */
export interface VapidKeys {
  readonly publicKey: string;
  readonly jwk: { readonly x: string; readonly y: string; readonly d: string };
}

const RECORD_SIZE = 4096;
const VAPID_TTL_SECONDS = 12 * 60 * 60;

const fromB64u = (value: string) => Buffer.from(value, "base64url");

const publicKeyOf = (jwk: { readonly x: string; readonly y: string }) =>
  Buffer.concat([Buffer.of(4), fromB64u(jwk.x), fromB64u(jwk.y)]).toString("base64url");

export const generateVapidKeys = (): VapidKeys => {
  const { privateKey } = NodeCrypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y, d } = privateKey.export({ format: "jwk" });
  if (x === undefined || y === undefined || d === undefined) throw new Error("bad P-256 key");
  return { publicKey: publicKeyOf({ x, y }), jwk: { x, y, d } };
};

const hkdf = (salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, length: number) =>
  Buffer.from(NodeCrypto.hkdfSync("sha256", ikm, salt, info, length));

/**
 * One aes128gcm record for a subscription's `p256dh` and `auth` keys. `salt` and `senderKey` (the
 * sender's ephemeral private key) are fresh per message; tests pass the RFC 8291 example's.
 */
export const encryptPayload = (input: {
  readonly p256dh: string;
  readonly auth: string;
  readonly plaintext: Uint8Array;
  readonly salt?: Uint8Array;
  readonly senderKey?: Uint8Array;
}): Buffer => {
  const receiverKey = fromB64u(input.p256dh);
  const sender = NodeCrypto.createECDH("prime256v1");
  if (input.senderKey === undefined) sender.generateKeys();
  else sender.setPrivateKey(input.senderKey);
  const senderPublic = sender.getPublicKey();
  const salt = input.salt ?? NodeCrypto.randomBytes(16);
  const ikm = hkdf(
    fromB64u(input.auth),
    sender.computeSecret(receiverKey),
    Buffer.concat([Buffer.from("WebPush: info\0"), receiverKey, senderPublic]),
    32,
  );
  const key = hkdf(salt, ikm, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = hkdf(salt, ikm, Buffer.from("Content-Encoding: nonce\0"), 12);
  const cipher = NodeCrypto.createCipheriv("aes-128-gcm", key, nonce);
  // 0x02 marks the last (only) record, with no further padding.
  const body = Buffer.concat([cipher.update(input.plaintext), cipher.update(Buffer.of(2))]);
  const header = Buffer.alloc(21);
  Buffer.from(salt).copy(header, 0);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(senderPublic.length, 20);
  return Buffer.concat([header, senderPublic, body, cipher.final(), cipher.getAuthTag()]);
};

/** The `Authorization` header value for a push to `endpoint`, signed with ES256. */
export const vapidAuthorization = (input: {
  readonly keys: VapidKeys;
  readonly endpoint: string;
  readonly subject: string;
  readonly nowSeconds: number;
}) => {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const signingInput = `${encode({ typ: "JWT", alg: "ES256" })}.${encode({
    aud: new URL(input.endpoint).origin,
    exp: input.nowSeconds + VAPID_TTL_SECONDS,
    sub: input.subject,
  })}`;
  const key = NodeCrypto.createPrivateKey({
    key: { kty: "EC", crv: "P-256", ...input.keys.jwk },
    format: "jwk",
  });
  const signature = NodeCrypto.sign("sha256", Buffer.from(signingInput), {
    key,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url");
  return `vapid t=${signingInput}.${signature}, k=${input.keys.publicKey}`;
};

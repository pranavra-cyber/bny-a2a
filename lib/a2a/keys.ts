// Ed25519 key pairs for the prototype's real signatures (Agent Cards and approvals). Node's built-in
// crypto does the work; no dependency. Keys are derived from fixed labels so every server instance
// agrees on them (the same reason auth.ts has a fixed demo secret). The labels are written in the
// source, so these keys protect nothing: they are for synthetic data only. Setting
// NETWORK_SIGNING_SECRET changes the registry's key; do that before pointing this at anything real.
import "server-only";
import crypto from "node:crypto";

// The fixed DER prefix of an Ed25519 private key in PKCS#8; the 32-byte seed follows it.
const PKCS8_ED25519 = Buffer.from("302e020100300506032b657004220420", "hex");

export type Keypair = { privateKey: crypto.KeyObject; publicKey: crypto.KeyObject; publicB64: string };

export function keypairFromSeed(label: string): Keypair {
  const seed = crypto.createHash("sha256").update(label).digest();
  const privateKey = crypto.createPrivateKey({ key: Buffer.concat([PKCS8_ED25519, seed]), format: "der", type: "pkcs8" });
  const publicKey = crypto.createPublicKey(privateKey);
  return { privateKey, publicKey, publicB64: publicKey.export({ type: "spki", format: "der" }).toString("base64url") };
}

/** A public key as it is stored in the registry (base64url SPKI). */
export const publicKeyFrom = (publicB64: string) => crypto.createPublicKey({ key: Buffer.from(publicB64, "base64url"), format: "der", type: "spki" });

export const sign = (data: string, key: crypto.KeyObject) => crypto.sign(null, Buffer.from(data), key).toString("base64url");
export const verify = (data: string, sig: string, publicB64: string): boolean => {
  try {
    return crypto.verify(null, Buffer.from(data), publicKeyFrom(publicB64), Buffer.from(sig, "base64url"));
  } catch {
    return false;
  }
};

/** The network registry's key: it signs every Agent Card, and anyone can verify a card against its public half. */
export const REGISTRY_KEY_ID = "registry-2026-11";
export const registryKeys = () => keypairFromSeed(`bny-a2a-demo/registry/${REGISTRY_KEY_ID}/${process.env.NETWORK_SIGNING_SECRET ?? ""}`);

/** Goldman's own key for approvals. Goldman holds the private half; BNY's registry stores only the public half. */
export const goldmanKeys = () => keypairFromSeed("bny-a2a-demo/goldman/approval-key/2026-11");

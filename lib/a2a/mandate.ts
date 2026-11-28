// Delegated authority: a signed approval ("mandate") from a named person at the sender's firm, for one
// action on one trade. The token proves which agent is calling; a mandate proves which person approved
// this request. It is a compact JWS (EdDSA): header.payload.signature, signed with the approving firm's
// key. The gateway checks it against the public key stored in BNY's registry, so a firm cannot approve
// as another, and an agent cannot approve for itself without the firm's key.
// In the prototype both firms run in one process; signMandate stands for Goldman's side of that.
import "server-only";
import crypto from "node:crypto";
import { goldmanKeys, type Keypair, sign, verify } from "./keys";

export type MandateClaims = {
  mandateId: string;
  /** Registered person at the sender's firm who approved (an id from the registry's approver list). */
  approver: string;
  approverFirm: string;
  /** The trade the approval covers: the DTC reference the request must carry. */
  tradeRef: string;
  /** The skill the approval covers. */
  action: string;
  iat: number;
  exp: number;
};

export const MANDATE_TTL_SECONDS = 15 * 60;
const CLOCK_SKEW_SECONDS = 60;
const HEADER = { alg: "EdDSA", typ: "a2a-mandate+jws" };

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");

/** Goldman's side: after a person approves, sign the approval with Goldman's key. */
export function signMandate(
  claims: Omit<MandateClaims, "mandateId" | "iat" | "exp">,
  opts: { key?: Keypair; now?: number; ttlSeconds?: number } = {},
): string {
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  const body = b64({ ...claims, mandateId: `mnd_${crypto.randomBytes(4).toString("hex")}`, iat: now, exp: now + (opts.ttlSeconds ?? MANDATE_TTL_SECONDS) });
  const input = `${b64(HEADER)}.${body}`;
  return `${input}.${sign(input, (opts.key ?? goldmanKeys()).privateKey)}`;
}

export type MandateResult = { ok: true; claims: MandateClaims } | { ok: false; reason: string };

const isStr = (v: unknown) => typeof v === "string" && v.length > 0;

/** BNY's side: verify the signature against the firm's registered public key, then the claims' shape and lifetime. */
export function verifyMandate(token: string, publicKeyB64: string, now = Math.floor(Date.now() / 1000)): MandateResult {
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "malformed approval" };
  const [h, p, sig] = parts;
  let header: { alg?: string };
  let claims: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(h, "base64url").toString());
    claims = JSON.parse(Buffer.from(p, "base64url").toString());
  } catch {
    return { ok: false, reason: "malformed approval" };
  }
  if (header.alg !== "EdDSA") return { ok: false, reason: "unsupported signature algorithm" };
  if (!verify(`${h}.${p}`, sig, publicKeyB64)) return { ok: false, reason: "signature not made with the firm's registered key" };
  const c = claims;
  if (!(isStr(c.mandateId) && isStr(c.approver) && isStr(c.approverFirm) && isStr(c.tradeRef) && isStr(c.action) && typeof c.iat === "number" && typeof c.exp === "number")) return { ok: false, reason: "malformed approval" };
  if ((c.iat as number) > now + CLOCK_SKEW_SECONDS) return { ok: false, reason: "approval issued in the future" };
  if ((c.exp as number) < now) return { ok: false, reason: "approval expired" };
  return { ok: true, claims: c as unknown as MandateClaims };
}

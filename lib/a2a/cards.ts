// Agent Card signatures. The network registry signs each card's contents (everything except the
// signature) with its Ed25519 key, so a card that was edited, or made by someone else, fails
// verification. Real cryptography on the card itself; the surrounding transport is still simulated.
import "server-only";
import { REGISTRY_KEY_ID, registryKeys, sign, verify } from "./keys";
import type { AgentCard } from "./types";

/** JSON with keys in a fixed order, so the same card always produces the same bytes to sign. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.entries(v as Record<string, unknown>)
      .filter(([, x]) => x !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, x]) => `${JSON.stringify(k)}:${canonicalJson(x)}`)
      .join(",")}}`;
  return JSON.stringify(v);
}

export const signCard = (card: Omit<AgentCard, "signature">): AgentCard["signature"] => ({ alg: "EdDSA", keyId: REGISTRY_KEY_ID, value: sign(canonicalJson(card), registryKeys().privateKey) });

/** True only if the registry signed exactly this card. */
export function verifyCard(card: AgentCard): boolean {
  const { signature, ...body } = card;
  return signature.alg === "EdDSA" && signature.keyId === REGISTRY_KEY_ID && verify(canonicalJson(body), signature.value, registryKeys().publicB64);
}

// BNY-initiated contact: before BNY sends anything to a counterparty's agent, it finds the firm in the
// registry, takes the Agent Card listed for it, and verifies that the card really is that firm's.
// Four checks, all real code: the firm's standing in the registry, the registry's signature on the
// card, the card's endpoint against the firm's attested domain, and the card's named provider.
// Reads the registry only; nothing is sent here.
import "server-only";
import { verifyCard } from "./cards";
import { AGENT_CARDS, discoverByParticipant, isSuspended, registry } from "./registry";
import type { AgentCard, GatewayCheck, MembershipRecord } from "./types";

export type CardVerification = { member: MembershipRecord | undefined; card: AgentCard | undefined; checks: GatewayCheck[]; trusted: boolean };

/**
 * @param presented a card to verify in place of the registry's listing (a look-alike, in the attack demo).
 */
export function verifyCounterparty(participant: string, presented?: AgentCard): CardVerification {
  const member = registry().members.find((m) => m.dtcParticipant === participant);
  const card = presented ?? discoverByParticipant(participant);
  const checks: GatewayCheck[] = [];
  if (!member) {
    checks.push({ id: "registry", label: "Registry standing", ok: false, detail: `no firm in the network registry for DTC participant ${participant}` });
    return { member, card, checks, trusted: false };
  }

  const standing = [member.kycStatus !== "VERIFIED" && `KYC ${member.kycStatus}`, member.domainAttestation !== "ATTESTED" && "domain not attested", isSuspended(member.firm) && "suspended by the network operator"].filter(Boolean) as string[];
  checks.push({
    id: "registry",
    label: "Registry standing",
    ok: standing.length === 0,
    detail: standing.length ? standing.join("; ") : `${member.legalName} · LEI ${member.lei} · DTC participant ${participant} · KYC verified · ${member.domain} attested`,
  });
  if (!card) {
    checks.push({ id: "card", label: "Agent Card", ok: false, detail: `no network-visible card listed for ${member.legalName}` });
    return { member, card, checks, trusted: false };
  }

  const signed = verifyCard(card);
  checks.push({
    id: "card-signature",
    label: "Card signature",
    ok: signed,
    detail: signed ? `signed by the network registry (${card.signature.alg}, key ${card.signature.keyId}); the card is exactly as the registry signed it` : "not signed by the network registry's key, or changed after signing",
  });

  let host = "";
  try {
    host = new URL(card.url).hostname;
  } catch {
    /* an unparseable endpoint fails the check below */
  }
  checks.push({
    id: "card-host",
    label: "Endpoint domain",
    ok: host === member.domain,
    detail: host === member.domain ? `${host} is ${member.legalName}'s attested domain` : `card points to ${host || "an unreadable address"}, but ${member.legalName}'s attested domain is ${member.domain}`,
  });

  const named = card.provider.organization.startsWith(member.legalName);
  checks.push({
    id: "card-provider",
    label: "Named provider",
    ok: named,
    detail: named ? `card names ${card.provider.organization}` : `card names ${card.provider.organization}, not ${member.legalName}`,
  });

  return { member, card, checks, trusted: checks.every((c) => c.ok) };
}

/** What a look-alike would present for the same participant: Goldman's name, an address the attacker controls, a signature of its own. */
export function lookAlikeCard(participant: string, sign: (card: Omit<AgentCard, "signature">) => AgentCard["signature"]): AgentCard {
  const real = discoverByParticipant(participant) ?? AGENT_CARDS[0];
  const { signature: _signature, ...body } = real;
  void _signature;
  const fake = { ...body, url: real.url.replace(/\/\/[^/]+/, "//gs-agents.example") };
  return { ...fake, signature: sign(fake) };
}

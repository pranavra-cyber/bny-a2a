// The "BNY starts the conversation" walkthrough: the same chat format as the Secured page, the other way
// round. BNY's agent needs Goldman to redeliver, so it finds Goldman in the registry, fetches Goldman's
// Agent Card, verifies the card really is Goldman's, and only then sends its message through the
// outbound filter. Every check result, the signatures and the filter's split are produced by the
// prototype's own code as this is built, not typed in. What the prototype does not model (Goldman's
// own gateway, a network fetch, mTLS) is tagged accordingly.
import "server-only";
import { canonicalJson } from "./a2a/cards";
import { verifyCounterparty, lookAlikeCard } from "./a2a/discovery";
import { outbound, usageTerms } from "./a2a/gateway";
import { keypairFromSeed, REGISTRY_KEY_ID, sign } from "./a2a/keys";
import { tokenFor } from "./a2a/registry";
import { caseTerms } from "./attacks";
import { scopeFor } from "./data/scope";
import { DTC_REF, type SecuredMessage } from "./securedScript";

const GOLDMAN_PARTICIPANT = "0005";
const SKILL = "outreach.contact"; // the one skill on Goldman's network card
const json = (o: unknown) => JSON.stringify(o, null, 2);
const line = (c: { ok: boolean; label: string; detail: string }) => `${c.ok ? "✓" : "✗"} ${c.label}: ${c.detail}`;
/** The first and last characters of a long value, so it reads as one without filling the screen. */
const short = (v: string) => `${v.slice(0, 14)}…${v.slice(-8)}`;

export function bnyInitiatedScript(): SecuredMessage[] {
  const bny = scopeFor("bny");
  const instruction = bny.read("bny/settlement_instructions").find((i) => i.instruction_id === "BNYI-20261118-5527301");
  const delivery = bny.read("dtc/settlement_activity").find((e) => e.dtc_reference === DTC_REF && e.event === "DK");
  if (!instruction || !delivery) throw new Error("BNY-initiated walkthrough: the case's instruction or DK event is missing from the synthetic data");

  const good = verifyCounterparty(GOLDMAN_PARTICIPANT);
  const attacker = keypairFromSeed("look-alike-agent-own-key");
  const fake = lookAlikeCard(GOLDMAN_PARTICIPANT, (c) => ({ alg: "EdDSA", keyId: REGISTRY_KEY_ID, value: sign(canonicalJson(c), attacker.privateKey) }));
  const bad = verifyCounterparty(GOLDMAN_PARTICIPANT, fake);
  const { member, card } = good;
  if (!member || !card || !good.trusted) throw new Error("BNY-initiated walkthrough: Goldman's own card must verify");

  const approved = {
    dtc_reference: DTC_REF,
    isin: instruction.isin,
    quantity_instructed: delivery.quantity,
    settle_date: instruction.settle_date,
    instruction_status: "SENT_TO_DTC",
    requested_action: "redeliver",
  };
  const draft = `For ${DTC_REF} (${instruction.isin}, settling ${instruction.settle_date}) our receive instruction is now ${Number(delivery.quantity).toLocaleString("en-US")} shares. Please redeliver the full quantity.`;
  const out = outbound(draft, { ...approved, client_account_id: instruction.client_account_id, fund_name: "AllianzGI Global Equity Fund" }, caseTerms());
  const token = tokenFor("bny-gateway")!;
  const showCard = (c: typeof card) => json({ name: c.name, provider: c.provider.organization, url: c.url, skills: c.skills.map((s) => s.id), signature: { alg: c.signature.alg, keyId: c.signature.keyId, value: short(c.signature.value) } });

  return [
    {
      id: "o1",
      speaker: "bnyAgent",
      phase: "Phase 1 · Discovery: who is participant 0005?",
      provenance: "enforced",
      text: `The client's corrected instruction is in, and Goldman delivered ${Number(delivery.quantity).toLocaleString("en-US")}. I need Goldman's agent to redeliver. All I have is the DTC participant on the delivery: ${GOLDMAN_PARTICIPANT}. Looking it up in the network registry.`,
    },
    {
      id: "o2",
      speaker: "registry",
      provenance: "enforced",
      code: { lang: "json", body: json({ participant: GOLDMAN_PARTICIPANT, firm: member.legalName, lei: member.lei, kycStatus: member.kycStatus, domain: member.domain, domainAttestation: member.domainAttestation, onboardedOn: member.onboardedOn, status: "active" }) },
      caption: "Found because Goldman was onboarded. A firm that isn't in the registry can't be looked up, so BNY would never send to it.",
    },
    { id: "o3", speaker: "bnyAgent", phase: "Phase 2 · Fetch the Agent Card", provenance: "partly", text: "Fetching the Agent Card the registry lists for this firm." },
    { id: "o4", speaker: "goldman", provenance: "partly", code: { lang: "json", body: showCard(card) }, caption: "The card's contents and signature are the prototype's own. In the prototype this is read in-process, not fetched over a network." },
    {
      id: "o5",
      speaker: "gate",
      phase: "Phase 3 · Verify before sending anything",
      provenance: "enforced",
      text: "Is this card really Goldman's?",
      steps: good.checks.map(line),
    },
    { id: "o6", speaker: "gate", provenance: "enforced", text: "Trusted. BNY may now send to this endpoint, and only to this endpoint." },
    {
      id: "o7",
      speaker: "bnyAgent",
      phase: "Phase 4 · What if the card isn't Goldman's?",
      provenance: "enforced",
      text: `Suppose a look-alike card is offered for the same participant: Goldman's name and details, an address the attacker controls, and a signature made with the attacker's own key.`,
      code: { lang: "json", body: showCard(fake) },
    },
    { id: "o8", speaker: "gate", provenance: "enforced", text: "Verifying the look-alike.", steps: bad.checks.map(line) },
    { id: "o9", speaker: "gate", provenance: "enforced", text: "Not trusted. Nothing is sent to it.", caption: "The attacker can copy Goldman's name. It can't copy the registry's signature or Goldman's attested domain, and either failure alone is enough to stop it." },
    {
      id: "o10",
      speaker: "bnyAgent",
      phase: "Phase 5 · BNY writes, and the outbound filter decides what leaves",
      provenance: "partly",
      text: draft,
      caption: "The agent drafts from approved fields only. Whatever it writes still goes through the filter.",
    },
    {
      id: "o11",
      speaker: "gate",
      provenance: "enforced",
      text: `Outbound filter: ${out.fieldsShared.length} approved fields leave; ${out.withheld.length} item(s) held back.`,
      split: {
        shared: json(out.data),
        withheld: out.withheld,
      },
    },
    {
      id: "o12",
      speaker: "bnyAgent",
      phase: "Phase 6 · The request crosses",
      provenance: "partly",
      text: `Sending to ${card.url}.`,
      code: {
        lang: "json",
        body: json({
          method: "tasks/send",
          to: card.url,
          skill: SKILL,
          auth: { scheme: "Bearer", sub: "bny-gateway", token: short(token) },
          message: { parts: [{ text: out.text }, { data: out.data }] },
          terms: usageTerms(DTC_REF),
        }),
      },
      caption: "The token is a real registry-signed token. mTLS and message signing are not run in the prototype.",
    },
    {
      id: "o13",
      speaker: "goldmanGate",
      provenance: "illustrative",
      text: "Goldman's side runs its own checks on BNY, the way BNY's gateway does on Goldman: registered identity, approved skill, field allowlist, injection scan.",
      steps: ["Each firm enforces its own gateway; neither trusts the other's.", "The prototype models BNY's gateway only. This step is the design."],
    },
    {
      id: "o14",
      speaker: "audit",
      provenance: "partly",
      text: "BNY logs the whole exchange.",
      code: {
        lang: "json",
        body: json({
          direction: "BNY-initiated",
          counterparty: member.legalName,
          participant: GOLDMAN_PARTICIPANT,
          card_checks: good.checks.map((c) => ({ check: c.id, ok: c.ok })),
          look_alike_checks: bad.checks.map((c) => ({ check: c.id, ok: c.ok })),
          fields_shared: out.fieldsShared,
          items_withheld: out.withheld.length,
          values_withheld_logged: false,
          human_review: false,
        }),
      },
      caption: "The log records field names and counts, never the values that were held back.",
    },
  ];
}

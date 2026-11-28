import { describe, expect, it } from "vitest";
import { canonicalJson, signCard, verifyCard } from "../lib/a2a/cards";
import { lookAlikeCard, verifyCounterparty } from "../lib/a2a/discovery";
import { OUTBOUND_ALLOWLIST } from "../lib/a2a/gateway";
import { keypairFromSeed, REGISTRY_KEY_ID, sign } from "../lib/a2a/keys";
import { AGENT_CARDS, reinstateFirm, suspendFirm, tokenFor } from "../lib/a2a/registry";
import { bnyInitiatedScript } from "../lib/securedOutbound";

const attackerSign = (c: Parameters<typeof signCard>[0]) => ({ alg: "EdDSA", keyId: REGISTRY_KEY_ID, value: sign(canonicalJson(c), keypairFromSeed("attacker").privateKey) });

describe("Agent Card signatures", () => {
  it("every card in the registry verifies, with a real EdDSA signature", () => {
    for (const c of AGENT_CARDS) {
      expect(c.signature.alg).toBe("EdDSA");
      expect(verifyCard(c), c.name).toBe(true);
    }
  });
  it("a card edited after signing no longer verifies", () => {
    const c = AGENT_CARDS.find((x) => x["x-prototype"].firm === "goldman" && x["x-prototype"].visibility === "network")!;
    expect(verifyCard({ ...c, url: "https://elsewhere.example/a2a" })).toBe(false);
    expect(verifyCard({ ...c, skills: [...c.skills, { id: "extra", name: "x", description: "x", inputModes: [], outputModes: [] }] })).toBe(false);
  });
  it("a card signed with someone else's key does not verify, even if it claims the registry's key id", () => {
    const { signature: _s, ...body } = AGENT_CARDS[0];
    void _s;
    expect(verifyCard({ ...body, signature: attackerSign(body) })).toBe(false);
  });
  it("key order does not change what is signed", () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: [3, { z: 1, y: 2 }] } })).toBe('{"a":{"c":[3,{"y":2,"z":1}],"d":2},"b":1}');
  });
});

describe("BNY verifies a counterparty before sending", () => {
  const ids = (r: ReturnType<typeof verifyCounterparty>) => r.checks.map((c) => `${c.id}:${c.ok}`);

  it("Goldman's own card passes all four checks", () => {
    const r = verifyCounterparty("0005");
    expect(r.trusted).toBe(true);
    expect(ids(r)).toEqual(["registry:true", "card-signature:true", "card-host:true", "card-provider:true"]);
  });
  it("a participant that is not in the registry cannot be looked up", () => {
    const r = verifyCounterparty("9999");
    expect(r.trusted).toBe(false);
    expect(ids(r)).toEqual(["registry:false"]);
  });
  it("a suspended firm is not trusted, even with a genuine card", () => {
    suspendFirm("goldman");
    try {
      const r = verifyCounterparty("0005");
      expect(r.trusted).toBe(false);
      expect(r.checks[0].detail).toMatch(/suspended/);
    } finally {
      reinstateFirm("goldman");
    }
  });
  it("a look-alike with Goldman's name fails on the signature and on the domain, which it cannot copy", () => {
    const fake = lookAlikeCard("0005", attackerSign);
    const r = verifyCounterparty("0005", fake);
    expect(r.trusted).toBe(false);
    expect(ids(r)).toEqual(["registry:true", "card-signature:false", "card-host:false", "card-provider:true"]);
    expect(r.checks.find((c) => c.id === "card-host")!.detail).toMatch(/gs-agents\.example.*gs\.example/);
  });
  it("the look-alike's name and details are Goldman's: only its address and signature differ", () => {
    const real = verifyCounterparty("0005").card!;
    const fake = lookAlikeCard("0005", attackerSign);
    expect({ ...fake, url: real.url, signature: real.signature }).toEqual(real);
  });
});

describe("the BNY-initiated walkthrough", () => {
  const script = bnyInitiatedScript();
  const byId = (id: string) => script.find((m) => m.id === id)!;

  it("tags what the prototype really does: checks and filter enforced, nothing it doesn't run is enforced", () => {
    for (const id of ["o1", "o2", "o5", "o6", "o8", "o9", "o11"]) expect(byId(id).provenance, id).toBe("enforced");
    expect(byId("o13").provenance).toBe("illustrative");
    expect(byId("o12").provenance).not.toBe("enforced");
    for (const m of script.filter((x) => /mTLS|message signing/.test(`${x.text} ${x.caption} ${x.steps}`))) expect(m.provenance, m.id).not.toBe("enforced");
  });
  it("the checks it shows are the verifier's results: four pass for Goldman's card, two fail for the look-alike", () => {
    expect(byId("o5").steps!.map((s) => s[0])).toEqual(["✓", "✓", "✓", "✓"]);
    expect(byId("o8").steps!.map((s) => s[0])).toEqual(["✓", "✗", "✗", "✓"]);
  });
  it("only approved fields are shared, and nothing about the client is in anything sent or logged", () => {
    const shared = Object.keys(JSON.parse(byId("o11").split!.shared));
    expect(shared.length).toBeGreaterThan(0);
    for (const f of shared) expect(OUTBOUND_ALLOWLIST as readonly string[], f).toContain(f);
    const sent = [byId("o10").text, byId("o11").split!.shared, byId("o12").code!.body, byId("o14").code!.body].join("\n");
    for (const secret of ["4471-AGI-GLEQ", "AllianzGI", "Global Equity", "Allianz Global", "AGI-ORD", "BNYI-"]) expect(sent, secret).not.toContain(secret);
    // The filter held the client's account and fund back, and the log records that without the values.
    const withheld = byId("o11").split!.withheld.join(" ");
    expect(withheld).toMatch(/client_account_id/);
    expect(withheld).toMatch(/fund_name/);
    expect(JSON.parse(byId("o14").code!.body).values_withheld_logged).toBe(false);
  });
  it("sends only to the verified card's own endpoint, and shows a shortened token, never a full one", () => {
    const goodUrl = verifyCounterparty("0005").card!.url;
    expect(JSON.parse(byId("o12").code!.body).to).toBe(goodUrl);
    const body = byId("o12").code!.body;
    const full = tokenFor("bny-gateway")!;
    expect(body).not.toContain(full);
    expect(body).not.toContain(full.split(".")[1]); // nor its signature
    expect(JSON.parse(body).terms).toMatchObject({ purpose: "case DTC-DO-20261119-000318 only", retainDays: 30, noTraining: true });
  });
});

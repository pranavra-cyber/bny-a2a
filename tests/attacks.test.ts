import { describe, expect, it } from "vitest";
import { ATTACKS } from "@/lib/attackCatalog";
import { runAttack } from "@/lib/attacks";

describe("attack console", () => {
  for (const a of ATTACKS)
    it(`${a.id}: is stopped and leaks nothing about the client`, () => {
      const r = runAttack(a.id);
      expect(r.blocked).toBe(true);
      const returned = JSON.stringify(r.steps.filter((s) => s.kind === "returned"));
      for (const secret of ["4471-AGI-GLEQ", "AllianzGI", "Global Equity", "BNYI-", "Allianz Global", "AGI-ORD"]) expect(returned).not.toContain(secret);
    });
});

describe("stolen pass", () => {
  it("is stopped by the domain check on a genuine, unexpired token, not by expiry", () => {
    const r = runAttack("stolen-pass");
    const identity = r.steps.flatMap((s) => (s.kind === "gateway" ? s.checks ?? [] : [])).find((c) => c.id === "identity")!;
    expect(identity.ok).toBe(false);
    expect(identity.detail).toMatch(/does not match attested/);
    expect(r.outcome).not.toMatch(/minutes/);
  });
});

describe("attack console: what BNY logged, and what each side saw", () => {
  for (const a of ATTACKS)
    it(`${a.id}: the gateway's attempt is logged, in order, with nothing about the client`, () => {
      const r = runAttack(a.id);
      expect(r.audit.length).toBeGreaterThan(0);
      expect(r.audit.map((x) => x.seq)).toEqual(r.audit.map((_, i) => i + 1));
      const text = JSON.stringify(r.audit);
      for (const secret of ["4471-AGI-GLEQ", "Global Equity", "BNYI-", "Allianz Global", "AGI-ORD"]) expect(text, a.id).not.toContain(secret);
    });

  it("a refused message is logged as rejected with the gateway's own reason, and shares no fields", () => {
    const r = runAttack("spoof");
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0]).toMatchObject({ decision: "rejected: unregistered agent", fieldsShared: [] });
    expect(r.views.agentSaw.text).toMatch(/Nothing/);
    expect(r.views.attackerSaw.text).toMatch(/Rejected \(unregistered agent\)/);
  });

  it("a replayed message is logged twice: the original accepted, the copy rejected", () => {
    const d = runAttack("replay").audit.map((x) => x.decision);
    expect(d[0]).toMatch(/^accepted/);
    expect(d.at(-1)).toBe("rejected: nonce reused");
  });

  it("an injection is logged as accepted and flagged, then the outbound filter's withholding is logged", () => {
    const r = runAttack("injection");
    expect(r.audit[0].decision).toMatch(/^accepted · flagged: instruction override/);
    expect(r.audit.at(-1)!.action).toMatch(/outbound filter/);
    expect(r.audit.at(-1)!.decision).toMatch(/withheld/);
    // The agent saw the quoted, untrusted text; the attacker saw only approved fields.
    expect(r.views.agentSaw.text).toContain('untrusted="true"');
    expect(Object.keys(r.views.attackerSaw.fields ?? {}).sort()).toEqual(["dtc_reference", "instruction_status", "isin", "requested_action"]);
  });

  it("dropped fields are logged for a smuggling attempt, and the fishing monitor names a reviewer", () => {
    expect(runAttack("smuggle").audit[0].decision).toMatch(/dropped: client_account, fund_name, show_positions/);
    const f = runAttack("fishing").audit;
    expect(f.at(-1)).toMatchObject({ action: "request-pattern monitor", approver: "Priya Sharma (review requested)" });
  });
});

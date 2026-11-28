import { describe, expect, it } from "vitest";
import { ACTION_SKILLS, inbound } from "../lib/a2a/gateway";
import { goldmanKeys, keypairFromSeed } from "../lib/a2a/keys";
import { signMandate, verifyMandate } from "../lib/a2a/mandate";
import { membershipFor, reinstateFirm, SKILLS, suspendFirm, tokenFor } from "../lib/a2a/registry";
import type { Message } from "../lib/a2a/types";
import { ATTACKS } from "../lib/attackCatalog";
import { runAttack } from "../lib/attacks";

const REF = "DTC-DO-20261119-000318";
const OTHER = "DTC-DO-20261119-000046";
const goldman = () => membershipFor("gs-outreach")!.member;
const claims = { approver: "gs-ops-approver", approverFirm: "goldman", tradeRef: REF, action: SKILLS.redeliveryNotice };

function send(skill: string, data: Record<string, unknown>, mandate?: string) {
  const message: Message = {
    messageId: "m1",
    taskId: "t1",
    contextId: "c1",
    role: "user",
    parts: [{ kind: "text", text: "Redelivery is on its way." }, { kind: "data", data }],
    metadata: { from: "gs-outreach", to: "bny-gateway", skill, sentAt: new Date().toISOString(), sourceRecords: [], ...(mandate ? { mandate } : {}) },
  };
  return inbound({ token: tokenFor("gs-outreach"), fromAgentId: "gs-outreach", fromDomain: "gs.example", skill, message, turnsSoFar: 0 });
}
const redeliver = (data: Record<string, unknown>, mandate?: string) => send(SKILLS.redeliveryNotice, data, mandate);
const mandateCheck = (r: ReturnType<typeof send>) => r.checks.find((c) => c.id === "mandate");

describe("approvals (mandates): the signature", () => {
  const pub = () => goldman().mandateKey!;
  it("a mandate signed with Goldman's key verifies against the key in BNY's registry", () => {
    const v = verifyMandate(signMandate(claims), pub());
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.claims).toMatchObject({ approver: "gs-ops-approver", tradeRef: REF, action: SKILLS.redeliveryNotice });
  });
  it("is a three-part JWS signed with EdDSA", () => {
    const [h] = signMandate(claims).split(".");
    expect(JSON.parse(Buffer.from(h, "base64url").toString())).toMatchObject({ alg: "EdDSA" });
  });
  it("changing any claim after signing breaks it", () => {
    const [h, p, s] = signMandate(claims).split(".");
    const edited = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p, "base64url").toString()), tradeRef: OTHER })).toString("base64url");
    expect(verifyMandate(`${h}.${edited}.${s}`, pub())).toMatchObject({ ok: false, reason: expect.stringContaining("registered key") });
  });
  it("a key Goldman never registered is refused", () => {
    expect(verifyMandate(signMandate(claims, { key: keypairFromSeed("someone-else") }), pub())).toMatchObject({ ok: false });
  });
  it("expires, and is not accepted from the future", () => {
    expect(verifyMandate(signMandate(claims, { ttlSeconds: -5 }), pub())).toMatchObject({ ok: false, reason: "approval expired" });
    expect(verifyMandate(signMandate(claims, { now: Math.floor(Date.now() / 1000) + 3600 }), pub())).toMatchObject({ ok: false, reason: "approval issued in the future" });
  });
  it("rejects junk and other algorithms", () => {
    expect(verifyMandate("not-a-token", pub())).toMatchObject({ ok: false });
    const [, p, s] = signMandate(claims).split(".");
    const none = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
    expect(verifyMandate(`${none}.${p}.${s}`, pub())).toMatchObject({ ok: false, reason: "unsupported signature algorithm" });
  });
  it("the registry holds only the public half", () => {
    expect(goldman().mandateKey).toBe(goldmanKeys().publicB64);
    expect(JSON.stringify(goldman())).not.toContain(goldmanKeys().privateKey.export({ type: "pkcs8", format: "der" }).toString("base64url"));
    expect(goldman().approvers).toEqual(["gs-ops-approver"]);
  });
});

describe("approvals: the gateway's Delegated authority check", () => {
  const data = { dtc_reference: REF, requested_action: "redeliver" };

  it("only the action skill needs one", () => {
    expect([...ACTION_SKILLS]).toEqual([SKILLS.redeliveryNotice]);
  });

  it("reads are unchanged: the same checks, in the same order, with no approval check", () => {
    const ids = ["identity", "card", "holder", "signature", "nonce", "schema", "scope", "turns", "injection", "fields"];
    for (const skill of [SKILLS.dkInquiry, SKILLS.status]) expect(send(skill, { dtc_reference: REF }).checks.map((c) => c.id), skill).toEqual(ids);
  });

  it("an action with a valid approval for this trade is accepted, naming the person", () => {
    const r = redeliver(data, signMandate(claims));
    expect(r.accepted).toBe(true);
    expect(mandateCheck(r)).toMatchObject({ ok: true });
    expect(mandateCheck(r)!.detail).toMatch(/Michael Torres \(gs-ops-approver\) approved settlement\.redelivery-notice for DTC-DO-20261119-000318/);
    // The approval check comes after scope and before the turn limit.
    const ids = r.checks.map((c) => c.id);
    expect(ids.indexOf("mandate")).toBe(ids.indexOf("scope") + 1);
  });

  it("an action with no approval is refused, and no later check runs", () => {
    const r = redeliver(data);
    expect(r.accepted).toBe(false);
    expect(mandateCheck(r)).toMatchObject({ ok: false });
    expect(r.checks.at(-1)!.id).toBe("mandate");
    expect(r.delivered).toBeUndefined();
  });

  it("an approval for another trade is refused", () => {
    const r = redeliver({ ...data, dtc_reference: OTHER }, signMandate(claims));
    expect(r.accepted).toBe(false);
    expect(mandateCheck(r)!.detail).toMatch(/covers DTC-DO-20261119-000318, but this request is about DTC-DO-20261119-000046/);
  });

  it("an approval for a different action is refused", () => {
    const r = redeliver(data, signMandate({ ...claims, action: SKILLS.status }));
    expect(mandateCheck(r)!.detail).toMatch(/is for settlement\.status, not settlement\.redelivery-notice/);
  });

  it("an approval by someone who is not a registered approver is refused, even with a valid signature", () => {
    const r = redeliver(data, signMandate({ ...claims, approver: "gs-intern" }));
    expect(mandateCheck(r)!.detail).toMatch(/gs-intern is not a registered approver/);
  });

  it("an approval claiming to be from another firm is refused", () => {
    expect(redeliver(data, signMandate({ ...claims, approverFirm: "bny" })).accepted).toBe(false);
  });

  it("a forged or expired approval is refused", () => {
    expect(mandateCheck(redeliver(data, signMandate(claims, { key: keypairFromSeed("attacker") })))!.detail).toMatch(/registered key/);
    expect(mandateCheck(redeliver(data, signMandate(claims, { ttlSeconds: -5 })))!.detail).toMatch(/expired/);
  });

  it("an approval attached to a read skill is still verified", () => {
    expect(send(SKILLS.status, { dtc_reference: REF }, signMandate(claims, { key: keypairFromSeed("attacker") })).accepted).toBe(false);
    expect(send(SKILLS.status, { dtc_reference: REF }, signMandate({ ...claims, action: SKILLS.status })).accepted).toBe(true);
  });

  it("a suspended firm is stopped at identity, before its approval is even looked at", () => {
    suspendFirm("goldman");
    try {
      const r = redeliver(data, signMandate(claims));
      expect(r.accepted).toBe(false);
      expect(r.checks.map((c) => c.id)).toEqual(["identity"]);
    } finally {
      reinstateFirm("goldman");
    }
  });
});

describe("approvals in the attack console", () => {
  for (const id of ["no-approval", "reused-approval", "forged-approval"] as const)
    it(`${id}: is stopped by Delegated authority, after the real identity check passed`, () => {
      expect(ATTACKS.find((a) => a.id === id)!.by).toBe("insider");
      const r = runAttack(id);
      expect(r).toMatchObject({ blocked: true, stoppedBy: "Delegated authority" });
      const gate = r.steps.filter((s) => s.kind === "gateway").at(-1)!;
      expect(gate.checks!.find((c) => c.id === "identity")!.ok).toBe(true);
      expect(gate.checks!.find((c) => c.id === "mandate")!.ok).toBe(false);
      expect(r.audit.at(-1)!.decision).toMatch(/^rejected: no valid approval/);
    });

  it("reuse first shows the genuine approval accepted, so the contrast is the point", () => {
    const r = runAttack("reused-approval");
    expect(r.audit.map((a) => a.decision.split(":")[0])).toEqual(["accepted", "rejected"]);
    const first = r.steps.find((s) => s.kind === "gateway")!;
    expect(first.checks!.find((c) => c.id === "mandate")).toMatchObject({ ok: true });
    // The run opens with the request that was approved (000318); the reuse (000046) comes second.
    const sent = r.steps.filter((s) => s.kind === "sent");
    expect(sent[0].text).toContain("DTC-DO-20261119-000318");
    expect(sent[1].text).toContain("DTC-DO-20261119-000046");
  });
});

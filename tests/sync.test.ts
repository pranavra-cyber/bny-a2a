// A case must never reset or stall because a request reached another server instance. These
// tests drive the real route handlers the browser calls, with the browser's journal, and
// simulate the worst case: every request reaching an instance that has never seen the run,
// or one holding an old copy of it.
import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { POST as approveRoute } from "../app/api/runs/[id]/approve/route";
import { POST as auditRoute } from "../app/api/runs/[id]/audit/route";
import { POST as chatRoute } from "../app/api/runs/[id]/chat/route";
import { POST as syncRoute } from "../app/api/runs/[id]/sync/route";
import { POST as startRoute } from "../app/api/runs/route";
import { submitChat } from "../lib/engine/chat";
import type { Run } from "../lib/engine/run";
import { startRun } from "../lib/engine/start";
import { dropRun, getRun } from "../lib/engine/store";
import { type Journal, type JournalEntry, parseJournal, syncRun } from "../lib/engine/sync";
import type { RunEvent, RunSummary } from "../lib/engine/types";

const REQUEST = "Why was our NVDA delivery rejected?";

function waitFor(run: Run, ready: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = () => ready() && (unsub(), resolve());
    const unsub = run.subscribe(() => queueMicrotask(check));
    queueMicrotask(check);
  });
}

const post = (url: string, body: unknown) => new NextRequest(`http://test${url}`, { method: "POST", body: JSON.stringify(body), headers: { "Content-Type": "application/json" } });
const ctx = (id: string) => ({ params: Promise.resolve({ id }) }) as never;

/** The browser: keeps the journal and calls the routes as the case view does. */
class Browser {
  journal!: Journal;
  constructor(private hop: boolean) {}
  /** Every request reaches a fresh instance: the run this instance had is gone. */
  private instance() {
    if (this.hop) dropRun(this.journal.id);
  }
  async start(mode: "replay" | "mock") {
    const d = await (await startRoute(post("/api/runs", { scenario: "golden", mode, request: REQUEST }))).json();
    this.journal = { id: d.runId, scenario: "golden", mode, request: REQUEST, entries: [] };
  }
  async sync(view = "goldman"): Promise<{ summary: RunSummary; events: RunEvent[]; inputs: number }> {
    this.instance();
    const r = await syncRoute(post(`/api/runs/${this.journal.id}/sync`, { view, journal: this.journal }), ctx(this.journal.id));
    expect(r.status).toBe(200);
    return r.json();
  }
  /** Polls until the case is where the person expects it. */
  async until(ready: (s: RunSummary) => boolean, view = "goldman") {
    for (let i = 0; i < 400; i++) {
      const d = await this.sync(view);
      if (ready(d.summary)) return d;
      await new Promise((r) => setTimeout(r, 25));
    }
    throw new Error("the case never got there");
  }
  async chat(seat: string, body: { action?: string; text?: string }, cp?: string) {
    this.instance();
    const r = await chatRoute(post(`/api/runs/${this.journal.id}/chat`, { view: seat, ...body, cp, journal: this.journal }), ctx(this.journal.id));
    const d = await r.json();
    expect(r.status, d.error).toBe(200);
    this.journal.entries.push({ t: "chat", seat, ...body, cp, n: d.n, answer: d.answer } as JournalEntry);
    return d;
  }
  async approve(view: string, kind: string, by: string) {
    this.instance();
    const r = await approveRoute(post(`/api/runs/${this.journal.id}/approve`, { view, kind, outcome: "approved", by, journal: this.journal }), ctx(this.journal.id));
    const d = await r.json();
    expect(r.status, d.error).toBe(200);
    this.journal.entries.push({ t: "approve", kind, outcome: "approved", by } as JournalEntry);
  }
}

async function wholeCase(b: Browser) {
  await b.until((s) => s.pendingCheckpoint?.id === "send" && !s.copilotBusy);
  // A question on the way: answered once, and kept in its place on every rebuild.
  const q = await b.chat("goldman", { text: "What happens if this misses the cutoff?" }, "send");
  expect(q.answer?.reply).toBeTruthy();
  await b.chat("goldman", { action: "send" }, "send");
  await b.until((s) => s.pendingApprovals.includes("bny-client-message"), "bny");
  await b.approve("bny", "bny-client-message", "Daniel Kim");
  await b.until((s) => s.pendingApprovals.includes("gs-redelivery"));
  await b.approve("goldman", "gs-redelivery", "Michael Torres");
  const end = await b.until((s) => s.status === "settled");
  const titles = end.events.map((e) => e.title);
  expect(titles.filter((t) => t === q.answer.reply)).toHaveLength(1);
  return end;
}

describe("a case on many server instances", () => {
  for (const mode of ["replay", "mock"] as const)
    it(`${mode}: runs to settlement when every request reaches an instance that has never seen it`, async () => {
      const b = new Browser(true);
      await b.start(mode);
      const end = await wholeCase(b);
      expect(end.inputs).toBe(4);
      // Sarah's audit, on yet another instance, has the whole case.
      dropRun(b.journal.id);
      const a = await (await auditRoute(post(`/api/runs/${b.journal.id}/audit`, { journal: b.journal }), ctx(b.journal.id))).json();
      expect(a.audit.some((x: { action: string }) => x.action.startsWith("review"))).toBe(true);
    }, 60000);

  it("a rebuilt replay case is the same case, event for event", async () => {
    const b = new Browser(false);
    await b.start("replay");
    getRun(b.journal.id)!.fast = true;
    const first = await wholeCase(b);
    dropRun(b.journal.id);
    const again = await b.sync();
    expect(again.events.map((e) => [e.seq, e.title])).toEqual(first.events.map((e) => [e.seq, e.title]));
  }, 60000);

  it("brings an old copy up to date instead of answering from it", async () => {
    const run = startRun("golden", "replay", { fast: true, request: REQUEST });
    await waitFor(run, () => run.pendingCheckpoint?.def.id === "send" && !run.copilotWorking);
    // The person went on elsewhere: sent to BNY and approved Daniel's email.
    const journal: Journal = {
      id: run.id,
      scenario: "golden",
      mode: "replay",
      request: REQUEST,
      entries: [
        { t: "chat", seat: "goldman", action: "send", cp: "send" },
        { t: "approve", kind: "bny-client-message", outcome: "approved", by: "Daniel Kim" },
      ],
    };
    const same = await syncRun(journal);
    expect(same).toBe(run);
    await waitFor(run, () => run.pendingApprovals.includes("gs-redelivery"));
    expect(run.inputs).toBe(2);
  });

  it("an approval that reaches a copy still playing towards it waits for it instead of failing", async () => {
    // The paced original (as on the instance that started it), still working towards the send step.
    const b = new Browser(false);
    await b.start("replay");
    const run = getRun(b.journal.id)!;
    expect(run.fast).toBe(false);
    // Another instance already showed Michael the send step; his click reaches this one.
    const t = Date.now();
    await b.chat("goldman", { action: "send" }, "send");
    expect(Date.now() - t).toBeLessThan(10000);
    expect(run.pendingCheckpoint).toBeUndefined();
    expect(run.fast).toBe(false);
  }, 30000);

  it("a long poll answers at once with what the browser hasn't seen, and waits when there is nothing new", async () => {
    const run = startRun("golden", "replay", { fast: true, request: REQUEST });
    await waitFor(run, () => run.pendingCheckpoint?.def.id === "send" && !run.copilotWorking);
    const first = await (await syncRoute(post(`/api/runs/${run.id}/sync`, { view: "goldman" }), ctx(run.id))).json();
    expect(first.full).toBe(true);
    const since = first.events.at(-1).seq;
    const t = Date.now();
    const pending = syncRoute(post(`/api/runs/${run.id}/sync`, { view: "goldman", epoch: first.epoch, v: first.v, since, wait: true }), ctx(run.id));
    setTimeout(() => void submitChat(run, "goldman", { action: "send" }), 100);
    const next = await (await pending).json();
    expect(Date.now() - t).toBeLessThan(3000);
    expect(next.full).toBe(false);
    expect(next.events.length).toBeGreaterThan(0);
    expect(next.events.every((e: RunEvent) => e.seq > since)).toBe(true);
  });

  it("refuses a journal that isn't for a guided golden case", () => {
    expect(parseJournal({ id: "r_00000000", scenario: "fp1", mode: "replay", request: "x", entries: [] })).toBeNull();
    expect(parseJournal({ id: "../etc", scenario: "golden", mode: "replay", request: "x", entries: [] })).toBeNull();
    expect(parseJournal({ id: "r_00000000", scenario: "golden", mode: "replay", request: "x", entries: [{ t: "approve", kind: "nope", outcome: "a", by: "b" }] })).toBeNull();
    expect(parseJournal({ id: "r_00000000", scenario: "golden", mode: "replay", request: "x", entries: [{ t: "chat", seat: "goldman", text: "q", answer: { reply: 5 } }] })).toBeNull();
  });
});

describe("a repeated click", () => {
  it("an approval sent twice (the first answer lost) counts once and doesn't fail", async () => {
    const run = startRun("golden", "replay", { fast: true, request: REQUEST });
    await waitFor(run, () => run.pendingCheckpoint?.def.id === "send" && !run.copilotWorking);
    await submitChat(run, "goldman", { action: "send" });
    await waitFor(run, () => run.pendingApprovals.includes("bny-client-message"));
    const j: Journal = { id: run.id, scenario: "golden", mode: "replay", request: REQUEST, entries: [{ t: "chat", seat: "goldman", action: "send", cp: "send" }] };
    run.inputs = 1;
    const body = { view: "bny", kind: "bny-client-message", outcome: "approved", by: "Daniel Kim", journal: j };
    expect((await approveRoute(post(`/api/runs/${run.id}/approve`, body), ctx(run.id))).status).toBe(200);
    const t = Date.now();
    expect((await approveRoute(post(`/api/runs/${run.id}/approve`, body), ctx(run.id))).status).toBe(200);
    expect(Date.now() - t).toBeLessThan(2000);
    expect(run.events.filter((e) => e.kind === "approval")).toHaveLength(1);
  });
});

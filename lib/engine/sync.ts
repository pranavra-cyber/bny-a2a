// Keeping a run the same on every server instance. A run lives in one instance's memory, and
// on Vercel consecutive requests can reach different instances, a recycled instance loses
// everything, and an instance can hold an old copy that never saw the person's later clicks.
// So the browser keeps a journal of what the person did (the opening request, each chat
// message with the answer it got, each approval) and sends it with every request. Before
// answering, the instance brings its copy up to the journal: it applies the entries it is
// missing, or rebuilds the run under the same id by playing the case at full speed and
// feeding each entry at the point it was originally given. Replay and mock runs come back
// identical; a live run calls the model again, so its wording may differ.
import "server-only";
import type { Answer } from "./ask";
import { submitChat } from "./chat";
import type { Seat } from "./guide";
import type { Run } from "./run";
import { FINAL } from "./status";
import { startRun } from "./start";
import { dropRun, getRun } from "./store";
import type { ApprovalKind, RunMode, Scenario } from "./types";

export type JournalEntry =
  | {
      t: "chat";
      seat: Seat;
      text?: string;
      action?: string;
      /** The checkpoint this answered, if any. */
      cp?: string;
      /** How many events the run had when the message arrived (keeps a question in its place). */
      n?: number;
      /** The answer a question got, given again on a rebuild instead of asking the model twice. */
      answer?: Answer;
    }
  | { t: "approve"; kind: ApprovalKind; outcome: string; by: string };

export type Journal = { id: string; scenario: Scenario; mode: RunMode; request: string; entries: JournalEntry[] };

const SEATS: Seat[] = ["goldman", "bny", "bny-cs"];
const KINDS: ApprovalKind[] = ["bny-client-message", "gs-redelivery", "bny-late-exception"];
const str = (x: unknown, max: number) => typeof x === "string" && x.length <= max;
const optStr = (x: unknown, max: number) => x === undefined || str(x, max);

function validAnswer(a: unknown): boolean {
  if (a === undefined) return true;
  const x = a as Answer;
  return (
    !!x &&
    str(x.reply, 6000) &&
    (x.answeredBy === "model" || x.answeredBy === "offline") &&
    (x.costUsd === undefined || typeof x.costUsd === "number") &&
    Array.isArray(x.sources) &&
    x.sources.length <= 50 &&
    x.sources.every((s) => s && str(s.file, 300) && str(s.version, 100) && str(s.system, 200) && str(s.usedFor, 600))
  );
}

/** Validates a journal sent by the browser; returns null if it is malformed. */
export function parseJournal(x: unknown): Journal | null {
  const j = x as Journal;
  if (!j || typeof j.id !== "string" || !/^r_[0-9a-f]{8}$/.test(j.id) || !str(j.request, 500) || !Array.isArray(j.entries) || j.entries.length > 200) return null;
  if (!["live", "replay", "mock"].includes(j.mode) || j.scenario !== "golden") return null;
  for (const e of j.entries) {
    const ok =
      e?.t === "chat"
        ? SEATS.includes(e.seat) && optStr(e.text, 500) && optStr(e.action, 40) && optStr(e.cp, 40) && (e.n === undefined || Number.isInteger(e.n)) && validAnswer(e.answer)
        : e?.t === "approve"
          ? KINDS.includes(e.kind) && str(e.outcome, 40) && str(e.by, 100)
          : false;
    if (!ok) return null;
  }
  return j;
}

/** Resolves true once ready() holds, or false after timeoutMs. */
function until(run: Run, ready: () => boolean, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      unsub();
      clearTimeout(timer);
      resolve(ok);
    };
    const check = () => ready() && finish(true);
    const unsub = run.subscribe(() => queueMicrotask(check));
    const timer = setTimeout(() => finish(false), timeoutMs);
    queueMicrotask(check);
  });
}

/** How long to hurry a run towards the point an input was given before giving up. A live run waits on the model at each step. */
const waitFor = (run: Run) => (run.mode === "live" ? 90_000 : 12_000);

const atHumanWait = (run: Run) => FINAL.has(run.status) || run.pendingApprovals.length > 0 || (!!run.pendingCheckpoint && !run.copilotWorking);

/** This approval was already given (a retried click whose first answer was lost). */
const decided = (run: Run, kind: ApprovalKind) => run.events.some((x) => x.kind === "approval" && x.decision?.kind === kind);

function readyFor(run: Run, e: JournalEntry): () => boolean {
  if (e.t === "approve") return () => run.pendingApprovals.includes(e.kind) || decided(run, e.kind);
  if (e.cp) return () => run.pendingCheckpoint?.def.id === e.cp && run.pendingCheckpoint?.def.seat === e.seat && !run.copilotWorking;
  // A question: at the point it was asked, or wherever the case next waits on a person.
  return () => !run.copilotWorking && (e.n === undefined || run.events.length >= e.n || atHumanWait(run));
}

/**
 * Applies one entry. If the run isn't at that point yet (this copy is behind), it is hurried
 * there first. strict: the person's own click, so a refusal (ChatError, or false from decide)
 * is passed back; otherwise (catching up) an entry that never comes due returns false.
 */
async function apply(run: Run, e: JournalEntry, strict: boolean): Promise<boolean> {
  const ready = readyFor(run, e);
  if (!ready()) {
    const was = run.fast;
    run.fast = true;
    const ok = await until(run, ready, waitFor(run));
    run.fast = was;
    if (!ok && !strict) return false;
  }
  if (e.t === "approve") {
    if (!run.decide(e.kind, e.outcome, e.by) && !decided(run, e.kind)) return false;
  } else {
    run.cannedAnswer = e.answer;
    try {
      await submitChat(run, e.seat, { text: e.text, action: e.action });
    } catch (err) {
      if (strict) throw err;
    } finally {
      run.cannedAnswer = undefined;
    }
  }
  run.inputs++;
  return true;
}

/** Plays the case again under the same id, feeding the journal, and catches up to the next point that waits on a person. */
async function rebuild(j: Journal): Promise<Run> {
  const run = startRun(j.scenario, j.mode, { request: j.request, id: j.id, fast: true });
  try {
    for (const e of j.entries) if (!(await apply(run, e, false))) break;
    await until(run, () => atHumanWait(run), waitFor(run));
  } finally {
    // Caught up: from here the case moves at its normal pace.
    run.fast = false;
    // Whatever happened, this copy has seen the whole journal; don't rebuild it again for it.
    run.inputs = Math.max(run.inputs, j.entries.length);
  }
  return run;
}

// One update at a time per run on this instance: a poll and a click must not both rebuild it.
const chains = new Map<string, Promise<unknown>>();
function serial<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const p = (chains.get(id) ?? Promise.resolve()).then(fn, fn);
  chains.set(id, p);
  const clean = () => void (chains.get(id) === p && chains.delete(id));
  p.then(clean, clean);
  return p;
}

async function bringUp(j: Journal): Promise<Run> {
  let run = getRun(j.id);
  if (run && run.inputs < j.entries.length) {
    for (const e of j.entries.slice(run.inputs)) {
      if (await apply(run, e, false).catch(() => false)) continue;
      // This copy went another way: a replay or mock run is rebuilt exactly; a live one keeps going.
      if (run.mode !== "live") {
        dropRun(run.id);
        run = undefined;
      }
      break;
    }
    if (run) run.inputs = Math.max(run.inputs, j.entries.length);
  }
  return run ?? rebuild(j);
}

/** Returns this instance's copy of the run, brought up to the browser's journal (rebuilt if missing). */
export function syncRun(j: Journal): Promise<Run> {
  return serial(j.id, () => bringUp(j));
}

/** Brings the run up to the journal, then applies the person's new input to it. Refusals are thrown (ChatError) or returned as false. */
export function applyInput(j: Journal, e: JournalEntry): Promise<{ run: Run; ok: boolean }> {
  return serial(j.id, async () => {
    const run = await bringUp(j);
    return { run, ok: await apply(run, e, true) };
  });
}

/** Resolves when the run changes, after ms, or when the request is aborted. */
export function changed(run: Run, ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const v = run.version;
    let unsub = () => {};
    const done = () => {
      clearTimeout(timer);
      unsub();
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    unsub = run.subscribe(() => run.version !== v && done());
    signal?.addEventListener("abort", done);
  });
}

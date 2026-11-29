// Rebuilding a lost run. A run lives in one server instance's memory, so a restart, a
// recycled instance, or a request that reaches another instance loses it. The browser
// keeps a short journal of what the person did (the opening request, chat messages and
// approvals); from it the run is rebuilt under the same id by playing the case again at
// full speed and feeding each input at the point it was originally given. Replay and mock
// runs come back identical; a live run calls the model again, so wording may differ.
import "server-only";
import { submitChat } from "./chat";
import { FINAL } from "./status";
import type { Seat } from "./guide";
import type { Run } from "./run";
import { startRun } from "./start";
import { getRun } from "./store";
import type { ApprovalKind, RunMode, Scenario } from "./types";

export type JournalEntry =
  | { t: "chat"; seat: Seat; text?: string; action?: string; /** The checkpoint this answered, if any. */ cp?: string }
  | { t: "approve"; kind: ApprovalKind; outcome: string; by: string };

export type Journal = { id: string; scenario: Scenario; mode: RunMode; request: string; entries: JournalEntry[] };

const SEATS: Seat[] = ["goldman", "bny", "bny-cs"];
const KINDS: ApprovalKind[] = ["bny-client-message", "gs-redelivery", "bny-late-exception"];

/** Validates a journal sent by the browser; returns null if it is malformed. */
export function parseJournal(x: unknown): Journal | null {
  const j = x as Journal;
  if (!j || typeof j.id !== "string" || !/^r_[0-9a-f]{8}$/.test(j.id) || typeof j.request !== "string" || !Array.isArray(j.entries) || j.entries.length > 200) return null;
  if (!["live", "replay", "mock"].includes(j.mode) || j.scenario !== "golden") return null;
  for (const e of j.entries) {
    if (e.t === "chat" ? !SEATS.includes(e.seat) : e.t === "approve" ? !KINDS.includes(e.kind) || typeof e.outcome !== "string" || typeof e.by !== "string" : true) return null;
  }
  return j;
}

/** Resolves true once ready() holds, or false after timeoutMs (the rebuilt run went another way). */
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

const inFlight = new Map<string, Promise<Run>>();

/** Returns the run, rebuilding it from the journal if this instance doesn't have it. */
export function restoreRun(j: Journal): Promise<Run> {
  const have = getRun(j.id);
  if (have) return Promise.resolve(have);
  const pending = inFlight.get(j.id);
  if (pending) return pending;
  const p = (async () => {
    const run = startRun(j.scenario, j.mode, { request: j.request, id: j.id, fast: true });
    // A live run waits on the model at each step, so give each input longer to come due.
    const wait = j.mode === "live" ? 90_000 : 15_000;
    try {
      for (const e of j.entries) {
        const ready =
          e.t === "approve"
            ? () => run.pendingApprovals.includes(e.kind)
            : e.cp
              ? () => run.pendingCheckpoint?.def.id === e.cp && run.pendingCheckpoint?.def.seat === e.seat && !run.copilotWorking
              : () => !run.copilotWorking;
        if (!(await until(run, ready, wait))) break;
        if (e.t === "approve") run.decide(e.kind, e.outcome, e.by);
        else await submitChat(run, e.seat, { text: e.text, action: e.action }).catch(() => {});
      }
      // The original had moved on since the last input: catch up to the next point that waits
      // on a person (or the end), as the original would have.
      await until(run, () => FINAL.has(run.status) || run.pendingApprovals.length > 0 || (!!run.pendingCheckpoint && !run.copilotWorking), wait);
    } finally {
      // Caught up: from here the case moves at its normal pace.
      run.fast = false;
    }
    return run;
  })();
  inFlight.set(j.id, p);
  return p.finally(() => inFlight.delete(j.id));
}

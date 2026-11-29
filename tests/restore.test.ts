import { describe, expect, it } from "vitest";
import { submitChat } from "../lib/engine/chat";
import { type Journal, parseJournal, restoreRun } from "../lib/engine/restore";
import type { Run } from "../lib/engine/run";
import { startRun } from "../lib/engine/start";
import { dropRun, getRun } from "../lib/engine/store";

function waitFor(run: Run, ready: () => boolean): Promise<void> {
  return new Promise((resolve) => {
    const check = () => ready() && (unsub(), resolve());
    const unsub = run.subscribe(() => queueMicrotask(check));
    queueMicrotask(check);
  });
}

describe("restoring a lost run", () => {
  for (const mode of ["mock", "replay"] as const)
    it(`rebuilds a ${mode} case under the same id, at the same point, from the browser's journal`, async () => {
      const request = "Why did BNY reject our NVDA delivery this morning?";
      const run = startRun("golden", mode, { fast: true, request });
      await waitFor(run, () => run.pendingCheckpoint?.def.id === "send" && !run.copilotWorking);
      await submitChat(run, "goldman", { action: "send" });
      await waitFor(run, () => run.pendingApprovals.includes("bny-client-message"));
      run.decide("bny-client-message", "approved", "Daniel Kim");
      await waitFor(run, () => run.pendingApprovals.includes("gs-redelivery"));

      const journal: Journal = {
        id: run.id,
        scenario: "golden",
        mode,
        request,
        entries: [
          { t: "chat", seat: "goldman", action: "send", cp: "send" },
          { t: "approve", kind: "bny-client-message", outcome: "approved", by: "Daniel Kim" },
        ],
      };
      expect(parseJournal(JSON.parse(JSON.stringify(journal)))).not.toBeNull();
      dropRun(run.id);
      expect(getRun(run.id)).toBeUndefined();

      const back = await restoreRun(journal);
      expect(back.id).toBe(run.id);
      expect(getRun(run.id)).toBe(back);
      await waitFor(back, () => back.pendingApprovals.includes("gs-redelivery"));
      expect(back.fast).toBe(false);
      expect(back.events.map((e) => e.title)).toEqual(run.events.map((e) => e.title));
    });

  it("refuses a journal that isn't for a guided golden case", () => {
    expect(parseJournal({ id: "r_00000000", scenario: "fp1", mode: "replay", request: "x", entries: [] })).toBeNull();
    expect(parseJournal({ id: "../etc", scenario: "golden", mode: "replay", request: "x", entries: [] })).toBeNull();
    expect(parseJournal({ id: "r_00000000", scenario: "golden", mode: "replay", request: "x", entries: [{ t: "approve", kind: "nope", outcome: "a", by: "b" }] })).toBeNull();
  });
});

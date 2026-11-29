// The run a request is about, on whichever server instance it reached: brought up to the
// browser's journal when one comes with the request (see sync.ts), otherwise as this
// instance has it.
import "server-only";
import type { Run } from "./run";
import { StartError } from "./start";
import { getRun } from "./store";
import { type Journal, parseJournal, syncRun } from "./sync";

export type Found = { run: Run; journal: Journal | null } | { error: Response };

export async function runFor(id: string, journal: unknown): Promise<Found> {
  const j = journal ? parseJournal(journal) : null;
  try {
    const run = j && j.id === id ? await syncRun(j) : getRun(id);
    if (!run) return { error: Response.json({ error: "run not found" }, { status: 404 }) };
    return { run, journal: j && j.id === id ? j : null };
  } catch (e) {
    if (e instanceof StartError) return { error: Response.json({ error: e.message }, { status: 409 }) };
    throw e;
  }
}

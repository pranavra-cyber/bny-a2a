// Rebuilds a run this server instance has lost, from the browser's journal of what the
// person did (see lib/engine/restore.ts). Answers once the run has caught up.
import { NextRequest } from "next/server";
import { parseJournal, restoreRun } from "@/lib/engine/restore";
import { StartError } from "@/lib/engine/start";

export const maxDuration = 300;

export async function POST(req: NextRequest, ctx: RouteContext<"/api/runs/[id]/restore">) {
  const { id } = await ctx.params;
  const journal = parseJournal(await req.json().catch(() => null));
  if (!journal || journal.id !== id) return Response.json({ error: "no usable journal for this run" }, { status: 400 });
  try {
    const run = await restoreRun(journal);
    return Response.json({ ok: true, runId: run.id, status: run.status });
  } catch (e) {
    if (e instanceof StartError) return Response.json({ error: e.message }, { status: 409 });
    throw e;
  }
}

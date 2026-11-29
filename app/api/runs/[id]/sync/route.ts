// The case view's one connection to its run: a long poll that carries the browser's journal,
// so whichever server instance answers first brings its copy of the run up to date (see
// lib/engine/sync.ts). It answers at once with what the browser hasn't seen, or waits up to a
// few seconds for the next change. Holding a request open also keeps the instance running,
// so the case keeps moving between polls.
import { NextRequest } from "next/server";
import { project, projectSummary } from "@/lib/engine/project";
import { runFor } from "@/lib/engine/runFor";
import { changed } from "@/lib/engine/sync";
import { parseView } from "@/lib/engine/views";

export const maxDuration = 300;

type Body = { journal?: unknown; view?: string; epoch?: string; v?: number; since?: number; wait?: boolean; summaryOnly?: boolean };

export async function POST(req: NextRequest, ctx: RouteContext<"/api/runs/[id]/sync">) {
  const { id } = await ctx.params;
  const body = ((await req.json().catch(() => null)) ?? {}) as Body;
  const found = await runFor(id, body.journal);
  if ("error" in found) return found.error;
  const { run } = found;
  const view = parseView(body.view ?? null);
  const same = body.epoch === run.epoch;
  if (body.wait && same && body.v === run.version) await changed(run, 8000, req.signal);
  const head = { epoch: run.epoch, v: run.version, inputs: run.inputs };
  if (body.summaryOnly) return Response.json({ ...head, summary: projectSummary(run.summary(), view) });
  const p = project(run.summary(), run.events, view);
  const since = typeof body.since === "number" ? body.since : -1;
  const full = !same || since < 0;
  return Response.json({ ...head, full, summary: p.summary, events: full ? p.events : p.events.filter((e) => e.seq > since) });
}

import { NextRequest } from "next/server";
import { auditCsv } from "@/lib/engine/audit";
import { runFor } from "@/lib/engine/runFor";

export const maxDuration = 300;

function answer(req: NextRequest, run: Awaited<ReturnType<typeof runFor>>) {
  if ("error" in run) return run.error;
  const r = run.run;
  if (req.nextUrl.searchParams.get("format") === "csv")
    return new Response(auditCsv(r.audit), {
      headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="audit-${r.id}.csv"` },
    });
  return Response.json({ summary: r.summary(), audit: r.audit });
}

export async function GET(req: NextRequest, ctx: RouteContext<"/api/runs/[id]/audit">) {
  const { id } = await ctx.params;
  return answer(req, await runFor(id, null));
}

/** With the browser's journal, so the instance that answers has the case (see lib/engine/sync.ts). */
export async function POST(req: NextRequest, ctx: RouteContext<"/api/runs/[id]/audit">) {
  const { id } = await ctx.params;
  const body = (await req.json().catch(() => null)) as { journal?: unknown } | null;
  return answer(req, await runFor(id, body?.journal));
}

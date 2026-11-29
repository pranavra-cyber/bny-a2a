// Human decisions. Each approval can only be made from its own firm's console. The browser
// sends its journal along, so the instance that answers is brought up to date first, and if
// its copy hasn't reached the approval yet it is hurried there (see lib/engine/sync.ts).
import { NextRequest } from "next/server";
import { runFor } from "@/lib/engine/runFor";
import { applyInput } from "@/lib/engine/sync";
import type { ApprovalKind } from "@/lib/engine/types";

export const maxDuration = 300;

const FIRM: Record<ApprovalKind, string> = { "bny-client-message": "bny", "gs-redelivery": "goldman", "bny-late-exception": "bny" };

export async function POST(req: NextRequest, ctx: RouteContext<"/api/runs/[id]/approve">) {
  const { id } = await ctx.params;
  const { kind, outcome, by, view, journal } = (await req.json().catch(() => ({}))) as { kind: ApprovalKind; outcome: string; by: string; view: string; journal?: unknown };
  if (!(kind in FIRM)) return Response.json({ error: "unknown approval" }, { status: 400 });
  if (FIRM[kind] !== view) return Response.json({ error: `${kind} can only be decided from the ${FIRM[kind]} view` }, { status: 403 });
  if (!by?.trim() || !outcome) return Response.json({ error: "approver name and outcome are required" }, { status: 400 });
  const found = await runFor(id, journal);
  if ("error" in found) return found.error;
  const ok = found.journal
    ? (await applyInput(found.journal, { t: "approve", kind, outcome, by: by.trim().slice(0, 100) })).ok
    : found.run.decide(kind, outcome, by.trim());
  if (!ok) return Response.json({ error: "no pending approval of that kind" }, { status: 409 });
  return Response.json({ ok: true });
}

// Guided case: a person's message (or chosen suggestion) to their assistant. view is the seat.
// The browser sends its journal along, so the instance that answers is brought up to date
// before the message is applied (see lib/engine/sync.ts).
import { NextRequest } from "next/server";
import { ChatError, submitChat } from "@/lib/engine/chat";
import { runFor } from "@/lib/engine/runFor";
import { applyInput, type JournalEntry } from "@/lib/engine/sync";

export const maxDuration = 300;

export async function POST(req: NextRequest, ctx: RouteContext<"/api/runs/[id]/chat">) {
  const { id } = await ctx.params;
  const { view, text, action, cp, journal } = (await req.json().catch(() => ({}))) as { view?: string; text?: string; action?: string; cp?: string; journal?: unknown };
  if (view !== "goldman" && view !== "bny" && view !== "bny-cs") return Response.json({ error: "view must be goldman, bny or bny-cs" }, { status: 400 });
  const found = await runFor(id, journal);
  if ("error" in found) return found.error;
  const input = { text: typeof text === "string" ? text.slice(0, 500) : undefined, action: typeof action === "string" ? action.slice(0, 40) : undefined };
  try {
    const { run } = found;
    const n = run.events.length;
    if (found.journal) {
      const entry: JournalEntry = { t: "chat", seat: view, ...input, cp: typeof cp === "string" ? cp.slice(0, 40) : undefined };
      await applyInput(found.journal, entry);
    } else await submitChat(run, view, input);
    // What the browser journals: where the message came, and the answer a question got.
    const reply = run.events.slice(n).findLast((e) => e.kind === "chat" && e.chat?.role === "assistant" && e.chat.answeredBy && e.desk === view);
    const answer = reply && { reply: reply.title, sources: reply.chat!.sources ?? [], answeredBy: reply.chat!.answeredBy!, costUsd: reply.chat!.costUsd };
    return Response.json({ ok: true, n, answer });
  } catch (e) {
    if (e instanceof ChatError) return Response.json({ error: e.message }, { status: e.status });
    throw e;
  }
}

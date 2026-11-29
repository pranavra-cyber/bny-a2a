// The browser's journal of what the person did in the open case: the opening request, each
// chat message (with the answer a question got) and each approval. It goes with every request
// about the case, so whichever server instance answers brings its copy of the run up to date
// first, or rebuilds it under the same id if it has none (lib/engine/sync.ts). So the case
// never resets or goes stale on its own. Prototype plumbing, not part of the product.
type Answer = { reply: string; sources: { file: string; system: string; version: string; usedFor: string }[]; answeredBy: "model" | "offline"; costUsd?: number };
type Entry =
  | { t: "chat"; seat: string; text?: string; action?: string; cp?: string; n?: number; answer?: Answer }
  | { t: "approve"; kind: string; outcome: string; by: string };
export type Journal = { id: string; scenario: string; mode: string; request: string; entries: Entry[] };

const KEY = "a2a.journal";

function read(): Journal | null {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "null");
  } catch {
    return null;
  }
}
function write(j: Journal | null) {
  try {
    if (j) localStorage.setItem(KEY, JSON.stringify(j));
    else localStorage.removeItem(KEY);
  } catch {}
}

export function journalStart(id: string, mode: string, request: string) {
  write({ id, scenario: "golden", mode, request, entries: [] });
}
export function journalClear() {
  write(null);
}
/** This run's journal, if it is the case this browser opened. */
export function journalFor(id: string): Journal | undefined {
  const j = read();
  return j?.id === id ? j : undefined;
}
export function journalAdd(id: string, e: Entry) {
  const j = read();
  // Bounded: the server accepts at most 200 entries (a case needs about a dozen).
  if (j?.id !== id || j.entries.length >= 200) return;
  j.entries.push(e);
  write(j);
}

/** POSTs about a run with its journal attached. Retries a dropped connection or a server error a few times. */
export async function runPost(id: string, url: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<Response> {
  let last: unknown;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...body, journal: journalFor(id) }), signal });
      if (r.status < 500) return r;
      last = new Error(`HTTP ${r.status}`);
    } catch (e) {
      if (signal?.aborted) throw e;
      last = e;
    }
    await new Promise((res) => setTimeout(res, 600 * (attempt + 1)));
  }
  throw last instanceof Error ? last : new Error("The server didn't answer.");
}

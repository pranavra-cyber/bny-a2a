// The browser's journal of what the person did in the open case: the opening request,
// each chat message and each approval. If the server has lost the run (a restart, a
// recycled instance, a request that reached another instance), the journal is sent to
// /api/runs/{id}/restore, which rebuilds the run under the same id. So the case never
// resets on its own. Prototype plumbing, not part of the product.
type Entry =
  | { t: "chat"; seat: string; text?: string; action?: string; cp?: string }
  | { t: "approve"; kind: string; outcome: string; by: string };
type Journal = { id: string; scenario: string; mode: string; request: string; entries: Entry[] };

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
export function journalAdd(id: string, e: Entry) {
  const j = read();
  // Bounded: the server accepts at most 200 entries (a case needs about a dozen).
  if (j?.id !== id || j.entries.length >= 200) return;
  j.entries.push(e);
  write(j);
}

const restoring = new Map<string, Promise<boolean>>();

/** Asks the server to rebuild a lost run from the journal. True if the run is back. */
export function restoreRun(id: string): Promise<boolean> {
  const j = read();
  if (j?.id !== id) return Promise.resolve(false);
  let p = restoring.get(id);
  if (!p) {
    p = fetch(`/api/runs/${id}/restore`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(j) })
      .then((r) => r.ok)
      .catch(() => false)
      .finally(() => setTimeout(() => restoring.delete(id), 3000));
    restoring.set(id, p);
  }
  return p;
}

/** fetch for a run's API: on "run not found", rebuilds the run and tries once more. */
export async function runFetch(id: string, url: string, init?: RequestInit): Promise<Response> {
  const r = await fetch(url, init);
  if (r.status !== 404 || !(await restoreRun(id))) return r;
  return fetch(url, init);
}

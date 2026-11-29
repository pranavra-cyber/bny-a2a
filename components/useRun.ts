"use client";
// Follows one run from the server. All the views use the same runId, so an approval in
// one console shows up in the others.
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
import { journalAdd, runPost } from "./proto/journal";
import type { RunEvent, RunSummary, View } from "@/lib/engine/types";

export function useRunId({ autoLatest = true }: { autoLatest?: boolean } = {}): string | null {
  const params = useSearchParams();
  const router = useRouter();
  const fromUrl = params.get("run");
  const [latest, setLatest] = useState<string | null>(null);
  useEffect(() => {
    if (fromUrl || !autoLatest) return;
    let alive = true;
    fetch("/api/runs")
      .then((r) => r.json())
      .then((d: { runs: { id: string }[] }) => {
        if (!alive || !d.runs[0]) return;
        setLatest(d.runs[0].id);
        const q = new URLSearchParams(params.toString());
        q.set("run", d.runs[0].id);
        router.replace(`?${q.toString()}`);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [fromUrl, autoLatest, params, router]);
  return fromUrl ?? latest;
}

type Sync = { epoch: string; v: number; inputs: number; full: boolean; summary: RunSummary; events: RunEvent[] };

/**
 * Follows one run with a long poll that carries this browser's journal (see proto/journal.ts),
 * so whichever server instance answers is brought up to date first. Never goes backwards:
 * another instance's copy is shown only once it is at least as far along as what is on screen.
 */
export function useRun(runId: string | null, view: View) {
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [events, setEvents] = useState<RunEvent[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!runId) return;
    const ctl = new AbortController();
    let cur: { epoch: string; v: number; inputs: number; events: RunEvent[] } | null = null;
    let misses = 0;
    let missing = 0;
    const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
    (async () => {
      while (!ctl.signal.aborted) {
        try {
          const since = cur?.events.at(-1)?.seq ?? -1;
          const r = await runPost(runId, `/api/runs/${runId}/sync`, { view, epoch: cur?.epoch, v: cur?.v, since: cur ? since : undefined, wait: !!cur }, ctl.signal);
          if (r.status === 404) {
            // Only a case this browser didn't open can be missing (there is no journal to rebuild it from).
            if (++missing >= 4) setError("This run was not found. The server may have restarted, which clears runs that weren't saved.");
            await pause(1500);
            continue;
          }
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const d = (await r.json()) as Sync;
          missing = misses = 0;
          setError(null);
          if (cur && d.epoch !== cur.epoch) {
            // Another instance's copy of the run: switch only if it isn't behind what is shown.
            const behind = d.inputs < cur.inputs || (d.inputs === cur.inputs && d.events.length < cur.events.length);
            if (behind) {
              await pause(700);
              continue;
            }
          }
          let next: RunEvent[];
          if (d.full || !cur) next = d.events;
          else {
            const seen = new Set(cur.events.map((e) => e.seq));
            next = [...cur.events, ...d.events.filter((e) => !seen.has(e.seq))];
          }
          cur = { epoch: d.epoch, v: d.v, inputs: d.inputs, events: next };
          setSummary(d.summary);
          setEvents(next);
        } catch {
          if (ctl.signal.aborted) return;
          if (++misses >= 3) setError("Reconnecting to the case…");
          await pause(Math.min(4000, 500 * misses));
        }
      }
    })();
    return () => ctl.abort();
  }, [runId, view]);

  return { summary, events, error };
}

export async function decide(runId: string, view: string, kind: string, outcome: string, by: string) {
  const r = await runPost(runId, `/api/runs/${runId}/approve`, { kind, outcome, by, view });
  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? "approval failed");
  journalAdd(runId, { t: "approve", kind, outcome, by });
}

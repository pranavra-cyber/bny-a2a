// Replay mode: plays a saved run with no model calls. Approval cards still wait
// for a click so the presenter drives the demo; the recorded cost is shown as-is.
import "server-only";
import { checkpoint } from "./chat";
import { AUTO_CHECKPOINTS, AUTO_NOTICES, type Checkpoint, type CheckpointId, firmOfSeat, relayNoticeDetail, relayNoticeTitle, SEATS, sendPromptTail, sendTo } from "./guide";
import type { Recording } from "./persist";
import type { Run } from "./run";

const isApproval = (action: string) => action.startsWith("review ");

type Envelope = { params?: { message?: { parts?: { kind: string; text?: string; data?: Record<string, unknown> }[]; metadata?: { skill?: string } } } };

/**
 * Recordings made before the send step showed its message: fill it in from the envelope of the
 * message that was sent, so the person sees exactly what goes to BNY before confirming.
 */
function withSentMessage(rec: Recording) {
  const sent = rec.events.find((e) => e.kind === "message" && e.lane === "goldman" && e.flags?.includes("outbound") && e.envelope);
  const msg = (sent?.envelope as Envelope | undefined)?.params?.message;
  const body = msg?.parts?.find((p) => p.kind === "text")?.text;
  const fields = msg?.parts?.find((p) => p.kind === "data")?.data ?? {};
  const skill = msg?.metadata?.skill;
  const agent = rec.events.map((e) => /^Found (.+) for participant/.exec(e.title)?.[1]).find(Boolean);
  const checkpoint = (def: Checkpoint): Checkpoint => {
    if (def.id !== "send" || def.message || !body || !skill || !agent) return def;
    const tail = /I've drafted an inquiry \(above\)\. It goes to BNY's gateway with (\d+) structured fields, including our confirm affirmed at ([\d,]+); client names and allocation ids stay with us\. Send it\?$/;
    const m = tail.exec(def.prompt);
    return { ...def, prompt: m ? def.prompt.replace(tail, sendPromptTail(Number(m[1]), m[2])) : def.prompt, message: { to: sendTo(agent, "BNY"), title: skill, body, fields } };
  };
  return { checkpoint, skill };
}

export async function replayRun(run: Run, rec: Recording): Promise<void> {
  run.recordedMode = rec.recordedMode;
  run.recordedModel = rec.model;
  run.toolCalls = 0;
  let auditIdx = 0;
  let prevWall = 0;
  let lastBy = "";
  // Set when a recorded "pass the time on" step is skipped: Daniel is told once the message goes.
  let relayFrom: { actor: (typeof rec.events)[number]["actor"] } | null = null;
  const fill = withSentMessage(rec);

  const flushAudit = (emitted: number) => {
    while (auditIdx < rec.audit.length && rec.audit[auditIdx].afterSeq <= emitted) {
      const entry = { ...rec.audit[auditIdx++] };
      if (entry.action.startsWith("chat:")) continue; // the user's own chat is live, not replayed
      if (isApproval(entry.action) && lastBy) entry.approver = lastBy;
      if (entry.action.startsWith("tool ")) run.toolCalls++;
      run.log({ ...entry, at: entry.at });
    }
  };

  for (const ev of rec.events) {
    // The client's email reply comes from outside the network: hold it back a few seconds, as in a live run.
    const pause = ev.actor.id === "agi-trade-ops" ? 5000 : Math.min(1200, Math.max(250, ev.wallMs - prevWall));
    if (!run.fast) await new Promise((r) => setTimeout(r, pause));
    prevWall = ev.wallMs;
    run.clock.set(ev.at);
    run.turns = Math.max(run.turns, ev.kind === "gateway" ? run.turns + 1 : run.turns);

    if (ev.kind === "approval") continue; // re-emitted below with the actual approver
    if (ev.kind === "chat" || ev.modelCall?.agent.includes("Copilot")) continue; // chat happens live
    if (ev.kind === "checkpoint" && ev.checkpoint && AUTO_CHECKPOINTS.has(ev.checkpoint.id)) {
      // A step that now runs on its own: no stop. Tell the person, as a live run does.
      const notice = AUTO_NOTICES[ev.checkpoint.id as CheckpointId];
      if (notice) {
        const firm = firmOfSeat(notice.seat);
        run.emit({
          kind: "notification",
          lane: firm,
          audience: [firm],
          desk: notice.seat,
          actor: ev.actor,
          title: notice.title,
          detail: notice.detail,
          notification: { seat: notice.seat, level: "info", channel: "app", from: SEATS[notice.seat].assistant },
        });
      } else relayFrom = { actor: ev.actor };
      flushAudit(ev.seq);
      continue;
    }
    if (ev.kind === "checkpoint" && ev.checkpoint) {
      const primary = (ev.checkpoint.actions.find((a) => a.kind === "primary") ?? ev.checkpoint.actions[0]).id;
      const action = await checkpoint(run, fill.checkpoint(ev.checkpoint));
      flushAudit(ev.seq);
      if (action !== primary) {
        run.emit({ kind: "status", lane: "network", audience: [], actor: ev.actor, title: "Replay stopped", detail: `The recording continued with "${primary}". Switch to live or mock mode to explore other choices.` });
        run.setStatus("escalated", "replay diverged from recording");
        return;
      }
      continue;
    }
    if (ev.modelCall) {
      const m = ev.modelCall;
      run.budget.calls.push({
        n: run.budget.calls.length + 1,
        agent: m.agent,
        firm: ev.actor.firm,
        model: m.model,
        usage: { inputTokens: m.tokensIn, cachedInputTokens: 0, outputTokens: m.tokensOut },
        costUsd: m.costUsd,
        runningUsd: m.runningUsd,
        worstCaseUsd: 0,
        maxOutputTokens: 0,
      });
      run.budget.spentUsd = m.runningUsd;
    }
    const { seq: _seq, wallMs: _wall, ...rest } = ev;
    // Older recordings: the inquiry BNY received didn't name its skill (its title).
    if (rest.shared?.text && !rest.shared.skill && rest.title.startsWith("Incoming counterparty inquiry") && fill.skill) rest.shared = { ...rest.shared, skill: fill.skill };
    void _seq;
    void _wall;
    run.emit(rest);
    flushAudit(ev.seq);
    const fix = relayFrom && ev.kind === "message" && ev.lane === "goldman" && /^BNY: fix expected by (.+)$/.exec(ev.title);
    if (relayFrom && fix) {
      run.emit({
        kind: "notification",
        lane: "bny",
        audience: ["bny"],
        desk: "bny-cs",
        actor: relayFrom.actor,
        title: relayNoticeTitle(fix[1]),
        detail: relayNoticeDetail(/1[2-9]:|11:[3-5]/.test(fix[1])),
        notification: { seat: "bny-cs", level: "info", channel: "teams", from: "BNY Settlement Ops Agent" },
      });
      relayFrom = null;
    }

    if (ev.kind === "approval-request" && ev.approval) {
      const recorded = rec.events.find((e) => e.kind === "approval" && e.decision?.kind === ev.approval!.kind);
      const d = await run.awaitApproval(ev.approval.kind);
      lastBy = d.by;
      run.emit({
        kind: "approval",
        lane: ev.lane,
        audience: ev.audience,
        actor: { ...ev.actor, name: d.by },
        desk: ev.desk,
        title: `${ev.title}: ${d.outcome} by ${d.by}`,
        decision: { kind: ev.approval.kind, outcome: d.outcome, by: d.by },
      });
      if (recorded && recorded.decision?.outcome !== d.outcome) {
        run.emit({ kind: "status", lane: "network", audience: [], actor: ev.actor, title: "Replay stopped", detail: `The recording continued with "${recorded.decision?.outcome}". Switch to live or mock mode to explore "${d.outcome}".` });
        run.setStatus("escalated", "replay diverged from recording");
        return;
      }
    }
  }
  flushAudit(Number.MAX_SAFE_INTEGER);
  run.clock.set(rec.summary.clock);
  run.negotiationMinutes = rec.summary.negotiationMinutes;
  run.setStatus(rec.summary.status, rec.summary.statusReason);
}

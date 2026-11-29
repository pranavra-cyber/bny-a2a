"use client";
// "Secured": a legitimate Goldman connection to BNY, established and secured end to end, played as a
// chat (Goldman's agent on the right, BNY's systems on the left). It plays from scratch on open, one
// bubble at a time with a typing pause; handshake and entitlement lines appear one by one. It uses the
// same workspace frame and chat style as Supervision, and every bubble says whether the prototype
// enforces that step in code or only simulates it.
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { PROVENANCE_LABEL, type Provenance, SECURED, type SecuredMessage, SPEAKER_LABEL, type Speaker } from "@/lib/securedScript";
import { Shell } from "../eliza/Shell";


const unitsOf = (m: SecuredMessage) => 1 + (m.steps?.length ?? 0);
const pauseFor = (m: SecuredMessage) => 700 + Math.min((m.text ?? "").length, 140) * 4 + (m.code || m.split ? 500 : 0);
const STEP_MS = 800;
const HOLD_MS = 600;

// The same badges as Supervision: Goldman, the gateway and BNY's security systems, BNY's agents, tools and logs.
const GOLDMAN = "bg-gs-soft text-gs";
const GATEWAY = "bg-navy text-white";
const AGENT = "bg-teal-soft text-navy";
const TOOL = "bg-canvas text-ink ring-1 ring-line";
const BADGE: Record<Speaker, string> = {
  goldman: GOLDMAN,
  goldmanGate: GOLDMAN,
  card: GATEWAY,
  auth: GATEWAY,
  tls: GATEWAY,
  gate: GATEWAY,
  registry: TOOL,
  audit: TOOL,
  bny: AGENT,
  orchestrator: AGENT,
  bnyAgent: AGENT,
};
const PROV: Record<Provenance, string> = {
  enforced: "bg-ok-soft text-ok",
  partly: "bg-ok-soft text-ok/80",
  simulated: "bg-warn-soft text-warn",
  illustrative: "bg-canvas text-muted ring-1 ring-line",
};

const DEFAULT_SUBTITLE = "A legitimate connection, established and secured end to end";
const DEFAULT_FOOTNOTE =
  "An illustrative walkthrough with synthetic values. The tag on each message says what this prototype does with that step: enforced in its code, partly enforced, or simulated (mTLS, signature checks and rate limits run no real cryptography; tokens are HMAC-signed by the registry).";

type Props = {
  /** The conversation to play. Defaults to the Goldman-to-BNY walkthrough. */
  script?: SecuredMessage[];
  subtitle?: string;
  footnote?: string;
  /** A link to the other walkthrough, shown under the conversation once it has finished. */
  link?: { href: string; label: string };
};

export function SecuredPipeline({ script = SECURED, subtitle = DEFAULT_SUBTITLE, footnote = DEFAULT_FOOTNOTE, link }: Props = {}) {
  const [shown, setShown] = useState(0);
  const [stage, setStage] = useState<"typing" | "reveal">("typing");
  const [unit, setUnit] = useState(0);
  const done = shown >= script.length;
  const next = script[shown];
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (done) return;
    const total = unitsOf(next);
    const advance =
      stage === "typing" ? () => (setStage("reveal"), setUnit(1)) : unit < total ? () => setUnit(unit + 1) : () => (setShown(shown + 1), setStage("typing"), setUnit(0));
    const wait = stage === "typing" ? pauseFor(next) : unit < total ? STEP_MS : HOLD_MS;
    const t = setTimeout(advance, wait);
    return () => clearTimeout(t);
  }, [done, shown, stage, unit, next]);
  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end", behavior: stage === "reveal" ? "auto" : "smooth" });
  }, [shown, stage, unit]);

  const restart = () => {
    setShown(0);
    setStage("typing");
    setUnit(0);
  };
  return (
    <Shell title="Secured" subtitle={subtitle}>
      <div className="mx-auto max-w-3xl px-5 py-5 pb-28">
        <div className="flex flex-wrap items-center gap-3 px-1">
          <span className="text-xs text-muted">Goldman&apos;s agent connects to BNY, one step at a time.</span>
          {done && (
            <button onClick={restart} className="ml-auto text-xs font-medium text-teal hover:underline">
              Replay
            </button>
          )}
        </div>
        <div className="mt-2 flex justify-between px-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
          <span>BNY</span>
          <span>Goldman</span>
        </div>
        <ol role="log" aria-label="The security pipeline, as a conversation" className="mt-2 space-y-2.5">
          {script.slice(0, shown).map((m) => (
            <Row key={m.id} m={m} />
          ))}
          {!done && stage === "reveal" && <Row key={next.id} m={next} reveal={unit} />}
          {!done && stage === "typing" && <Typing m={next} />}
        </ol>
        {done && link && (
          <Link href={link.href} className="mt-6 block text-center text-sm font-medium text-teal hover:underline">
            {link.label} <span aria-hidden>→</span>
          </Link>
        )}
        <p className="mt-8 text-[11px] leading-snug text-muted">{footnote}</p>
        <div ref={endRef} />
      </div>
    </Shell>
  );
}

function SpeakerBadge({ m }: { m: SecuredMessage }) {
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${BADGE[m.speaker]}`}>{SPEAKER_LABEL[m.speaker]}</span>;
}

const side = (m: SecuredMessage) => (m.speaker === "goldman" || m.speaker === "goldmanGate" ? "right" : "left");

function Typing({ m }: { m: SecuredMessage }) {
  const right = side(m) === "right";
  return (
    <li aria-label="Typing" className={`dock-in flex flex-col gap-1 ${right ? "items-end" : "items-start"}`}>
      <SpeakerBadge m={m} />
      <span className={`flex gap-1 rounded-2xl bg-white px-3.5 py-3 ring-1 ring-line ${right ? "rounded-tr-sm" : "rounded-tl-sm"}`}>
        {[0, 1, 2].map((i) => (
          <span key={i} className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted" style={{ animationDelay: `${i * 160}ms` }} />
        ))}
      </span>
    </li>
  );
}

function Row({ m, reveal }: { m: SecuredMessage; reveal?: number }) {
  const right = side(m) === "right";
  const r = reveal ?? Infinity;
  const steps = m.steps?.slice(0, Math.max(0, r - 1));
  return (
    <>
      {m.phase && (
        <li className="dock-in flex items-center gap-3 pt-3 text-[11px] font-semibold tracking-wide text-muted uppercase">
          <span className="h-px flex-1 bg-line" />
          {m.phase}
          <span className="h-px flex-1 bg-line" />
        </li>
      )}
      <li className={`dock-in flex flex-col gap-1 ${right ? "items-end" : "items-start"}`}>
        <p className={`flex flex-wrap items-center gap-1.5 text-[11px] ${right ? "justify-end" : ""}`}>
          <SpeakerBadge m={m} />
          <span className={`rounded px-1.5 py-px text-[10px] font-medium ${PROV[m.provenance]}`}>{PROVENANCE_LABEL[m.provenance]}</span>
        </p>
        <article className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 ${right ? "rounded-tr-sm border border-gs/25 bg-gs-soft" : "rounded-tl-sm border border-line bg-white"}`}>
          {m.text && <p className="text-sm leading-snug text-ink">{m.text}</p>}
          {steps && steps.length > 0 && (
            <ul className="mt-1.5 space-y-1 text-sm text-ink">
              {steps.map((s) => (
                <li key={s} className="dock-in">
                  {s}
                </li>
              ))}
            </ul>
          )}
          {m.code && <Code lang={m.code.lang} body={m.code.body} />}
          {m.split && (
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              <div className="rounded-lg border border-ok/30 bg-ok-soft p-2.5">
                <p className="text-[11px] font-semibold text-ok">Shared with Goldman</p>
                <p className="text-[11px] text-muted">fields in fields_allowed_outbound</p>
                <Code lang="json" body={m.split.shared} />
              </div>
              <div className="rounded-lg border border-bad/30 bg-bad-soft p-2.5">
                <p className="text-[11px] font-semibold text-bad">Withheld from Goldman</p>
                <p className="text-[11px] text-muted">fields in fields_blocked_outbound · BNY&apos;s view only</p>
                <ul className="mt-1.5 space-y-0.5 font-mono text-[11px] text-ink">
                  {m.split.withheld.map((w) => (
                    <li key={w} className="break-all">
                      <span className="text-bad">██</span> {w}
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
          {m.caption && <p className="mt-2 text-xs text-muted">{m.caption}</p>}
        </article>
      </li>
    </>
  );
}

function Code({ lang, body }: { lang: string; body: string }) {
  return (
    <pre aria-label={lang} className={`mt-2 overflow-auto rounded bg-canvas px-3 py-2 font-mono text-[11px] leading-relaxed whitespace-pre text-ink ring-1 ring-line ${lang === "yaml" ? "" : "max-h-80"}`}>
      {body}
    </pre>
  );
}

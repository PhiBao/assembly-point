import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import type { AskResponse } from "@shared/types";
import { api } from "../lib/api";
import { groupConflictFacts } from "../lib/conflicts";

/**
 * Grounded answer card for Ask the house:
 * answered → stamp + answer + Box source line + Play (Deepgram TTS with browser speech fallback);
 * refused → NOT IN THE BOOK / fixed safe refusal / degraded notice. Children render owner-only answer box.
 */
export function AnswerCard({ result, children }: { result: AskResponse; children?: ReactNode }) {
  const [speakState, setSpeakState] = useState<"idle" | "loading" | "playing" | "fallback">("idle");
  const [speakNote, setSpeakNote] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      try {
        window.speechSynthesis?.cancel();
      } catch {
        /* ignore */
      }
    };
  }, []);

  async function play() {
    const text = result.answer.slice(0, 600);
    setSpeakNote(null);
    setSpeakState("loading");
    try {
      const blob = await api.speakText(text);
      const url = URL.createObjectURL(blob);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => setSpeakState("idle");
      await audio.play();
      setSpeakState("playing");
    } catch {
      setSpeakState("fallback");
      try {
        const synth = window.speechSynthesis;
        if (synth && typeof SpeechSynthesisUtterance !== "undefined") {
          synth.cancel();
          synth.speak(new SpeechSynthesisUtterance(text));
          setSpeakNote("Deepgram voice is unavailable right now — using your browser's voice instead.");
        } else {
          setSpeakNote("Voice playback is unavailable right now — read the answer above.");
        }
      } catch {
        setSpeakNote("Voice playback is unavailable right now — read the answer above.");
      }
    }
  }

  if (result.status === "answered") {
    const cite = result.citation;
    return (
      <article className="answer-card answer-answered" aria-label="Answer from the house's book" aria-live="polite">
        <div className="row" style={{ alignItems: "flex-start" }}>
          <div>
            <p className="eyebrow">You asked</p>
            <p className="muted">{result.question}</p>
          </div>
          <span className="stamp stamp-met">From the house's book</span>
        </div>
        <p className="answer-text">{result.answer}</p>
        {cite && (
          <p className="mono muted answer-source">
            Box · {cite.documentName}
            {cite.quoteVerified ? " · quote verified" : ""}
            {typeof result.ms === "number" ? ` · ${result.ms} ms` : ""}
          </p>
        )}
        <div className="row" style={{ justifyContent: "flex-start" }}>
          <button type="button" className="mini-btn" disabled={speakState === "loading" || speakState === "playing"} onClick={() => void play()}>
            {speakState === "loading" ? "Loading voice…" : speakState === "playing" ? "Playing…" : speakState === "fallback" ? "Play with browser voice" : "Play"}
          </button>
          {cite && (
            <details className="why">
              <summary>Why?</summary>
              <dl className="why-grid">
                {cite.extraction === "structured" ? (
                  <>
                    <dt>Source</dt>
                    <dd>Structured field from the Box document (exact quote)</dd>
                  </>
                ) : (
                  <>
                    <dt>Jev supported</dt>
                    <dd>{cite.jev.supported.toFixed(2)}</dd>
                    <dt>Jev answers question</dt>
                    <dd>{cite.jev.answers_question.toFixed(2)}</dd>
                    <dt>Pinecone score</dt>
                    <dd>{cite.pineconeScore.toFixed(2)}</dd>
                  </>
                )}
                <dt>Quote</dt>
                <dd className="mono">{cite.quote}</dd>
              </dl>
            </details>
          )}
        </div>
        {speakNote && (
          <p className="notice" role="status" data-answer-tts="fallback">
            {speakNote}
          </p>
        )}
        {children}
      </article>
    );
  }

  const refusedKind = result.kind ?? "unknown";
  return (
    <article className={`answer-card answer-refused answer-refused-${refusedKind}`} aria-label="Refusal card" aria-live="polite">
      <div className="row" style={{ alignItems: "flex-start" }}>
        <div>
          <p className="eyebrow">You asked</p>
          <p className="muted">{result.question}</p>
        </div>
        <span className={`stamp ${refusedKind === "safety" ? "stamp-unmet" : "stamp-unknown"}`}>
          {refusedKind === "unknown"
            ? "Not in the book"
            : refusedKind === "safety"
              ? "Not a book answer"
              : refusedKind === "conflict"
                ? "Conflict in the book"
                : "Unavailable"}
        </span>
      </div>
      <p className="answer-text">{result.answer}</p>
      {refusedKind === "unknown" && (
        <p className="muted">I won't guess. Your question is logged for Maya; once she answers it, ask again and it will be in the book.</p>
      )}
      {refusedKind === "safety" && <p className="muted">For an emergency call 911. For medical or legal advice, call a clinician or a professional.</p>}
      {refusedKind === "conflict" && result.conflicts && result.conflicts.length > 0 && (
        <div className="conflict-answer stack" aria-label="Conflicting records">
          {result.conflicts.map((c, idx) => (
            <div key={`${c.subject}-${c.predicate}-${idx}`}>
              <p className="eyebrow">
                {c.subject} · {c.predicate.replace(/_/g, " ")}
              </p>
              <ul className="conflict-answer-list">
                {groupConflictFacts(c.options).map((g) => (
                  <li key={g.key}>
                    <div className="conflict-answer-value">
                      <strong>{g.value}</strong>
                      {g.facts.length > 1 && <span className="muted"> · {g.facts.length} sources agree</span>}
                    </div>
                    <ul className="conflict-answer-sources">
                      {g.facts.map((o, i) => (
                        <li key={`${o.documentName ?? "source"}-${i}`}>
                          {o.documentName ? <span className="mono muted">Box · {o.documentName}</span> : <span className="muted">No source document</span>}
                          {o.quote && <span className="mono muted"> — “{o.quote}”</span>}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
            </div>
          ))}
          <p>
            <Link className="quiet-link" to="/house#facts">
              Resolve this in the book →
            </Link>
          </p>
        </div>
      )}
      {children}
    </article>
  );
}

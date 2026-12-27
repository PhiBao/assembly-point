import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { AskResponse, MeView, QuestionView, Role, Sensitivity } from "@shared/types";
import { api, ApiError } from "../lib/api";
import { AnswerCard } from "../components/AnswerCard";
import { MicButton } from "../components/MicButton";
import { VoiceFixPanel } from "../components/VoiceFixPanel";
import type { RecordingResult } from "../lib/recorder";

const EXAMPLES: Record<Role, string[]> = {
  owner: ["Can Milo have cheese?", "What is Sam's allergy?", "Where is the water main shutoff?"],
  family: ["Can Milo have cheese?", "What is Sam's allergy?", "Where is the water main shutoff?"],
  sitter: ["Can Milo have cheese?", "Who can collect Sam from school?", "What is the alarm code?"],
};

const SCOPE_NOTE: Record<Role, string> = {
  owner: "Owner: you can ask about everything in the house's book.",
  family: "Family: you can ask about household and family documents. Owner-only documents stay private.",
  sitter: "Jules (sitter) can ask about the house, pets, and emergency info. Some documents stay private.",
};

function OwnerAnswerBox({ questionId, onSaved }: { questionId: number; onSaved: () => void }) {
  const [visibility, setVisibility] = useState<Sensitivity>("household");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <div className="owner-answer-box stack">
      <p className="eyebrow">Answer once; the house remembers</p>
      {error && (
        <div className="banner-error" role="alert">
          {error}
        </div>
      )}
      {saved ? (
        <p className="notice" role="status">
          Saved to the book — ask the question again and the house will answer it with a citation.
        </p>
      ) : (
        <>
          <label className="field">
            <span className="eyebrow">Who can see this answer?</span>
            <select value={visibility} disabled={busy} onChange={(e) => setVisibility(e.target.value as Sensitivity)} aria-label="Answer visibility">
              <option value="household">Household (everyone incl. sitter)</option>
              <option value="family">Family only (owner + family)</option>
              <option value="owner_only">Owner only</option>
            </select>
          </label>
          <VoiceFixPanel
            prompt="Answer the question in your own words. Type it, or hold the mic and speak."
            fixHint="One or two sentences — this becomes a fact in the book with your name and today's date."
            busy={busy}
            busyLabel="Saving to the book…"
            onSubmit={async (text, kind) => {
              setError(null);
              setBusy(true);
              try {
                await api.answerQuestion(questionId, { text, visibility });
                setSaved(true);
                onSaved();
              } catch (e) {
                setError(e instanceof ApiError ? e.message : "The answer could not be saved.");
              } finally {
                setBusy(false);
              }
            }}
            onCancel={() => onSaved()}
          />
        </>
      )}
    </div>
  );
}

export function Ask() {
  const navigate = useNavigate();
  const [me, setMe] = useState<MeView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [question, setQuestion] = useState("");
  const [result, setResult] = useState<AskResponse | null>(null);
  const [asking, setAsking] = useState(false);
  const [phase, setPhase] = useState<"idle" | "asking">("idle");
  const [error, setError] = useState<string | null>(null);
  const [questions, setQuestions] = useState<QuestionView[]>([]);
  const [openCount, setOpenCount] = useState(0);
  const [answerOpenId, setAnswerOpenId] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function loadQuestions() {
    try {
      const res = await api.questions();
      setQuestions(res.questions);
      setOpenCount(res.open);
    } catch {
      /* inbox is owner-only and best-effort */
    }
  }

  useEffect(() => {
    (async () => {
      try {
        const current = await api.me();
        setMe(current);
        if (current?.role === "owner") await loadQuestions();
      } catch {
        setMe(null);
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  async function signOut() {
    try {
      await api.logout();
    } catch {
      /* ignore */
    }
    navigate("/");
  }

  async function askText(text: string) {
    const q = text.trim();
    if (!q || asking) return;
    setAsking(true);
    setPhase("asking");
    setError(null);
    setNotice(null);
    setResult(null);
    try {
      const res = await api.askText(q);
      setResult(res);
      setQuestion("");
      if (me?.role === "owner") await loadQuestions();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The house couldn't answer that right now.");
    } finally {
      setAsking(false);
      setPhase("idle");
    }
  }

  async function askVoice(recording: RecordingResult) {
    if (asking) return;
    setAsking(true);
    setPhase("asking");
    setError(null);
    setNotice(null);
    setResult(null);
    try {
      const res = await api.askAudio(recording.blob, recording.durationMs);
      setResult(res);
      if (me?.role === "owner") await loadQuestions();
    } catch (e) {
      const message = e instanceof ApiError ? e.message : "Voice input failed.";
      setError(`${message} You can type your question instead.`);
    } finally {
      setAsking(false);
      setPhase("idle");
    }
  }

  return (
    <main className="page">
      <div className="topbar">
        <Link to="/" className="brand">
          <img src="/favicon.svg" alt="" width={32} height={32} />
          Assembly Point
        </Link>
        <div className="topbar-right">
          {me && (
            <span className="role-chip">
              {me.person.name} · {me.role}
            </span>
          )}
          <Link className="nav-link" to="/house">
            House
          </Link>
          {me && me.role !== "sitter" && (
            <>
              <Link className="nav-link" to="/vault">
                Vault
              </Link>
              <Link className="nav-link" to="/people">
                People
              </Link>
            </>
          )}
          <button className="mini-btn" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </div>

      {!loaded && <p className="muted">Opening the house's book…</p>}

      {loaded && !me && (
        <div className="card stack">
          <h2>Enter the house first.</h2>
          <div>
            <Link className="btn btn-primary" to="/">
              Go to the front door
            </Link>
          </div>
        </div>
      )}

      {loaded && me && (
        <div className="stack ask-layout">
          <div>
            <p className="eyebrow">Ask the house</p>
            <h1>Ask about the house. Get it from the book.</h1>
            <p className="muted">{SCOPE_NOTE[me.role]}</p>
          </div>

          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}

          <div className="chip-row" aria-label="Example questions">
            {EXAMPLES[me.role].map((chip) => (
              <button
                key={chip}
                type="button"
                className="chip-btn"
                disabled={asking}
                onClick={() => {
                  setQuestion(chip);
                  void askText(chip);
                }}
              >
                {chip}
              </button>
            ))}
          </div>

          <section className="card stack ask-box" aria-label="Ask a question">
            <div className="row" style={{ alignItems: "center" }}>
              <MicButton disabled={asking} onRecorded={askVoice} onError={(m) => setError(`${m} You can type your question instead.`)} />
              <span className="muted" role="status">
                {asking ? (phase === "asking" ? "Checking the book…" : "Listening…") : "Hold to talk, or type your question."}
              </span>
            </div>
            <form
              className="form-row"
              onSubmit={(e) => {
                e.preventDefault();
                void askText(question);
              }}
            >
              <label className="field" style={{ flex: 3 }}>
                <span className="eyebrow">Your question</span>
                <input
                  value={question}
                  disabled={asking}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="e.g. Can Milo have cheese?"
                  aria-label="Question text"
                />
              </label>
              <button className="btn btn-primary" type="submit" disabled={asking || !question.trim()}>
                {asking ? "Checking the book…" : "Ask the house"}
              </button>
            </form>
            {error && (
              <div className="banner-error" role="alert">
                {error}
              </div>
            )}
            {me.isDemo && (
              <p className="muted">
                Demo view — answers come only from the synthetic Alvarez House book. Some documents stay private by role.
              </p>
            )}
          </section>

          {result && (
            <AnswerCard result={result}>
              {me.role === "owner" && result.status === "refused" && result.kind === "unknown" && result.questionId ? (
                <OwnerAnswerBox
                  questionId={result.questionId}
                  onSaved={() => {
                    setNotice("Answer saved to the book — ask the question again to hear it with a citation.");
                    void loadQuestions();
                  }}
                />
              ) : result.status === "refused" && result.kind === "unknown" ? (
                <p className="muted">Logged for Maya — switching to the owner view lets her answer it once for everyone.</p>
              ) : null}
            </AnswerCard>
          )}

          {me.role === "owner" && (
            <section className="stack owner-inbox" aria-label="Owner question inbox">
              <div className="row">
                <div>
                  <p className="eyebrow">Owner inbox</p>
                  <h2>Questions the house couldn't answer</h2>
                </div>
                <span className={`stamp ${openCount > 0 ? "stamp-unknown" : "stamp-met"}`}>{openCount} open</span>
              </div>
              {questions.filter((q) => q.status === "open").length === 0 && (
                <p className="muted">No open questions right now. When a helper asks something not in the book, it lands here.</p>
              )}
              {questions
                .filter((q) => q.status === "open")
                .map((q) => (
                  <article key={q.id} className="card stack inbox-question">
                    <div className="row" style={{ alignItems: "flex-start" }}>
                      <div>
                        <p className="question-text">{q.text}</p>
                        <p className="mono muted">
                          asked by {q.askedByName ?? q.askedByRole} ({q.askedByRole}) · {q.createdAt.slice(0, 16).replace("T", " ")} UTC
                        </p>
                      </div>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={() => setAnswerOpenId(answerOpenId === q.id ? null : q.id)}
                      >
                        {answerOpenId === q.id ? "Close" : "Answer"}
                      </button>
                    </div>
                    {answerOpenId === q.id && (
                      <OwnerAnswerBox
                        questionId={q.id}
                        onSaved={() => {
                          setAnswerOpenId(null);
                          setNotice("Answer saved to the book — ask the question again to hear it with a citation.");
                          void loadQuestions();
                        }}
                      />
                    )}
                  </article>
                ))}
              {questions.filter((q) => q.status === "answered").length > 0 && (
                <details className="answered-list">
                  <summary className="muted">Recently answered ({questions.filter((q) => q.status === "answered").length})</summary>
                  <ul className="plain-list" style={{ marginTop: "var(--space-2)" }}>
                    {questions
                      .filter((q) => q.status === "answered")
                      .slice(0, 8)
                      .map((q) => (
                        <li key={q.id}>
                          <strong>{q.text}</strong> — {q.answerText} <span className="mono muted">(now in the book)</span>
                        </li>
                      ))}
                  </ul>
                </details>
              )}
            </section>
          )}
        </div>
      )}
    </main>
  );
}

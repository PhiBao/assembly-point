import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import type { DrillRunView, VerdictStatus } from "@shared/types";
import { api, ApiError } from "../lib/api";

function statusLabel(status: VerdictStatus): string {
  return status === "met" ? "MET" : status === "unmet" ? "UNMET" : "UNKNOWN";
}

export function DrillRun() {
  const { key = "" } = useParams();
  const navigate = useNavigate();
  const [run, setRun] = useState<DrillRunView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [rerunning, setRerunning] = useState(false);

  async function load() {
    setLoading(true);
    setError(null);
    try {
      setRun(await api.latestRun(key));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        setRun(null);
      } else {
        setError(e instanceof ApiError ? e.message : "Could not load the drill.");
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  async function runAgain() {
    setRerunning(true);
    setError(null);
    try {
      const fresh = await api.runDrill(key);
      setRun(fresh);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The drill could not run.");
    } finally {
      setRerunning(false);
    }
  }

  const summary = run?.summary;
  return (
    <main className="page">
      <div className="topbar">
        <Link to="/" className="brand">
          <img src="/favicon.svg" alt="" width={32} height={32} />
          Assembly Point
        </Link>
        <Link to="/house" className="eyebrow" style={{ textDecoration: "none" }}>
          ← Back to the cabinet
        </Link>
      </div>
      {error && <div className="banner-error">{error}</div>}
      {loading && <p className="muted">Loading the drill sheet…</p>}
      {!loading && !run && !error && (
        <div className="card stack">
          <h2>This drill hasn't been run yet.</h2>
          <div>
            <button className="btn btn-primary" disabled={rerunning} onClick={() => void runAgain()}>
              {rerunning ? "Running…" : "Run drill"}
            </button>
          </div>
        </div>
      )}
      {run && (
        <div className="stack">
          <div className="row">
            <div>
              <p className="eyebrow">Drill {run.drillKey}</p>
              <h1>{run.title}</h1>
            </div>
            <div className="row">
              <button className="btn btn-secondary" disabled={rerunning} onClick={() => void runAgain()}>
                {rerunning ? "Running…" : "Run again"}
              </button>
            </div>
          </div>
          {summary && (
            <p style={{ fontSize: "var(--text-h3)", lineHeight: "var(--leading-h3)" }}>
              <span className="stamp stamp-met">{summary.met} MET</span>{" "}
              <span className="stamp stamp-unmet">{summary.unmet} UNMET</span>{" "}
              <span className="stamp stamp-unknown">{summary.unknown} UNKNOWN</span>
            </p>
          )}
          <div className="card">
            {run.verdicts.map((v) => (
              <section key={v.requirementKey} className="verdict">
                <div className="row">
                  <div>
                    <span className="mono muted">{v.requirementKey}</span>
                    <h3>{v.title}</h3>
                  </div>
                  <span className={`stamp stamp-${v.status}`}>{statusLabel(v.status)}</span>
                </div>
                <p style={{ marginTop: "var(--space-2)" }}>{v.rationale}</p>
                {v.evidence.documentName && (
                  <p className="mono muted" style={{ marginTop: "var(--space-2)" }}>
                    Source: {v.evidence.documentName}
                    {typeof v.evidence.pineconeScore === "number"
                      ? ` · match ${v.evidence.pineconeScore.toFixed(2)}`
                      : ""}
                    {v.evidence.jev?.satisfies !== undefined
                      ? ` · Jev satisfies ${v.evidence.jev.satisfies.toFixed(2)}, contradiction ${v.evidence.jev.contradiction?.toFixed(2)}`
                      : ""}
                  </p>
                )}
                {v.evidence.quote && <p className="quote">“{v.evidence.quote}”</p>}
                {v.status !== "met" && v.fixHint && (
                  <p className="muted" style={{ marginTop: "var(--space-2)" }}>
                    Next fix: {v.fixHint}
                  </p>
                )}
              </section>
            ))}
          </div>
          <p className="mono muted">
            Run #{run.runId} · finished {run.finishedAt} · evidence and fix tools land in the next build slice.
          </p>
        </div>
      )}
    </main>
  );
}

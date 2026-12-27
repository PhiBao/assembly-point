import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { ProofView } from "@shared/types";
import { api, ApiError } from "../lib/api";
import { TopBar } from "../components/TopBar";
import { Banner } from "../components/Banner";
import { Button } from "../components/Button";

function PassStamp({ pass }: { pass: boolean | null }) {
  if (pass === null) return <span className="stamp stamp-unknown">Pending</span>;
  return <span className={`stamp ${pass ? "stamp-met" : "stamp-unmet"}`}>{pass ? "Pass" : "Fail"}</span>;
}

export function Proof() {
  const [proof, setProof] = useState<ProofView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  async function load() {
    setError(null);
    setLoaded(false);
    try {
      setProof(await api.proof());
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load the proof sheet.");
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const metricRows = proof
    ? [
        ...proof.metrics,
        {
          metric: "Scope leaks",
          assemblyPoint:
            proof.scope.leaks !== null
              ? `${proof.scope.leaks} leaks${proof.scope.attempts !== null ? ` / ${proof.scope.attempts} attempts` : ""}`
              : "Not recorded yet",
          staticBaseline: "n/a",
          llmBaseline: "n/a",
          pass: proof.scope.passed,
        },
        {
          metric: "Voice round-trip",
          assemblyPoint: proof.voice
            ? `${proof.voice.summary.transcriptsNonEmptyIntelligible ?? "—"} transcripts intelligible · ${proof.voice.summary.groundedAnswers ?? "—"} grounded · unknown refused → logged → answered → re-asked`
            : "Not recorded yet",
          staticBaseline: "n/a",
          llmBaseline: "Text only",
          pass: proof.voice ? proof.voice.passed : null,
        },
      ]
    : [];

  return (
    <>
      <TopBar>
        <Link className="nav-link quiet-link" to="/">
          Home
        </Link>
        <a className="nav-link quiet-link" href="/auth/login">
          Sign in
        </a>
      </TopBar>
      <main id="main-content" className="page proof-page">
        <div className="proof-head">
          <div>
            <p className="eyebrow">Public evidence sheet</p>
            <h1>Proof</h1>
          </div>
          {proof && (
            <div className="mono muted proof-meta">
              commit {proof.commit}
              <br />
              generated {proof.generatedAt.slice(0, 19).replace("T", " ")} UTC
            </div>
          )}
        </div>
        <p className="muted proof-intro">
          Public and read-only. No secrets, connection IDs or private data are shown. Evidence files live in the public repository.
        </p>

        {!loaded && <p className="muted">Loading the evidence sheet…</p>}
        {error && (
          <Banner tone="error">
            {error}{" "}
            <button className="quiet-btn" onClick={() => void load()}>
              Retry
            </button>
          </Banner>
        )}

        {proof && (
          <div className="stack proof-sections">
            <section className="stack">
              <div className="section-rule">
                <h2>Connectors</h2>
                <p className="muted">Each partner does a real job; no provider key lives on the Sprite or in the repo.</p>
              </div>
              <div className="table-wrap">
                <table className="proof-table">
                  <thead>
                    <tr>
                      <th scope="col">Service</th>
                      <th scope="col">Job in Assembly Point</th>
                      <th scope="col">Status</th>
                      <th scope="col">Key location</th>
                    </tr>
                  </thead>
                  <tbody>
                    {proof.connectors.map((c) => (
                      <tr key={c.service}>
                        <th scope="row">{c.service}</th>
                        <td data-label="Job">{c.job}</td>
                        <td data-label="Status">
                          <span className={`stamp ${c.configured ? "stamp-met" : "stamp-unmet"}`}>{c.configured ? "Configured" : "Degraded"}</span>
                          <span className="mono muted table-note"> {c.statusNote}</span>
                        </td>
                        <td data-label="Key location">{c.keyLocation}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="stack">
              <div className="section-rule">
                <h2>Deciding test</h2>
                <p className="muted">
                  One synthetic household, 12 documents, 6 drills, 29 requirements. Held-out split D4–D6 run once on the build commit;
                  tuning split D1–D3 for calibration. No threshold tuning on held-out.
                </p>
              </div>
              {proof.decidingTest ? (
                <div className="proof-summary-line">
                  <span className={`stamp ${proof.decidingTest.overallPass ? "stamp-met" : "stamp-unmet"} stamp-lg`}>
                    {proof.decidingTest.overallPass ? "Deciding test passed" : "Deciding test not passing"}
                  </span>
                  <span className="mono muted">
                    held-out commit {proof.decidingTest.heldoutCommit ?? "—"} · checked {String(proof.decidingTest.checkedAt ?? "").slice(0, 19).replace("T", " ")} UTC ·{" "}
                    {proof.decidingTest.historyCount} recorded runs kept in history
                    {proof.decidingTest.missedKeys.length > 0 ? ` · recorded miss: ${proof.decidingTest.missedKeys.join(", ")} (expected MET → UNKNOWN, not false-ready)` : ""}
                  </span>
                </div>
              ) : (
                <Banner tone="info">No deciding-test evidence file found yet.</Banner>
              )}
              <div className="table-wrap">
                <table className="proof-table">
                  <thead>
                    <tr>
                      <th scope="col">Metric</th>
                      <th scope="col">Assembly Point</th>
                      <th scope="col">Static checklist baseline</th>
                      <th scope="col">Generic LLM baseline</th>
                      <th scope="col">Result</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metricRows.map((m) => (
                      <tr key={m.metric}>
                        <th scope="row">{m.metric}</th>
                        <td data-label="Assembly Point">{m.assemblyPoint}</td>
                        <td data-label="Static checklist">{m.staticBaseline}</td>
                        <td data-label="Generic LLM">{m.llmBaseline}</td>
                        <td data-label="Result">
                          <PassStamp pass={m.pass} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="proof-grid">
              <article className="card stack">
                <p className="eyebrow">Scope test</p>
                <h3>{proof.scope.leaks !== null ? `${proof.scope.leaks} leaks` : "Pending"}</h3>
                <p className="muted">
                  {proof.scope.summary ?? "Role-boundary probes have not been recorded yet (sitter, family, demo, cross-household and owner-only attempts)."}
                </p>
              </article>
              <article className="card stack">
                <p className="eyebrow">Zero provider keys</p>
                <h3>{proof.zeroKeys.forbiddenEnvVars === 0 ? "0 forbidden keys in boot env" : `${proof.zeroKeys.forbiddenEnvVars} forbidden env vars`}</h3>
                <p className="muted">
                  {proof.zeroKeys.fileSummary ?? "Repository and Sprite environment scan has not been recorded yet."} Boot key guard rejects
                  provider credential names before the app starts.
                </p>
              </article>
              <article className="card stack">
                <p className="eyebrow">Voice round-trip</p>
                <h3>{proof.voice ? (proof.voice.passed ? "Passed" : "Failed") : "Pending"}</h3>
                <p className="muted">
                  {proof.voice
                    ? `${proof.voice.summary.transcriptsNonEmptyIntelligible ?? "—"} intelligible transcripts · ${proof.voice.summary.groundedAnswers ?? "—"} grounded answers · unknown refused, logged, answered, re-asked with citation · TTS playable · median ask ${proof.voice.summary.medianAskMs ?? "—"} ms.`
                    : "The spoken round-trip has not been recorded yet."}
                </p>
              </article>
              <article className="card stack">
                <p className="eyebrow">Watch</p>
                <h3>{proof.watch.lastRunAt ? `${proof.watch.findingsCount ?? "?"} findings` : "No run yet"}</h3>
                <p className="muted">
                  {proof.watch.lastRunAt
                    ? `Last run ${proof.watch.lastRunAt.slice(0, 16).replace("T", " ")} UTC.`
                    : "The house checks its own paperwork every day at 13:00 UTC. No watch run has been recorded yet."}
                </p>
              </article>
            </section>

            <section className="proof-grid">
              <article className="card stack">
                <p className="eyebrow">Model &amp; index pins</p>
                <dl className="pin-list">
                  <dt>Jev</dt>
                  <dd>{proof.pins.jevModel}</dd>
                  <dt>Pinecone index</dt>
                  <dd>
                    {proof.pins.pineconeIndex} ({proof.pins.pineconeNamespaces})
                  </dd>
                  <dt>Extraction</dt>
                  <dd>
                    {proof.pins.openrouterModel} (fallbacks: {proof.pins.openrouterFallbacks})
                  </dd>
                  <dt>Voice</dt>
                  <dd>
                    {proof.pins.deepgramSttModel} / {proof.pins.deepgramTtsModel}
                  </dd>
                </dl>
              </article>
              <article className="card stack">
                <p className="eyebrow">Thresholds (fixed before held-out)</p>
                <dl className="pin-list">
                  <dt>MET gate</dt>
                  <dd>
                    Jev satisfies ≥ {proof.thresholds.jevSatisfiesMet} and contradiction ≤ {proof.thresholds.jevContradictionMax}
                  </dd>
                  <dt>UNMET</dt>
                  <dd>deterministic failure or satisfies ≤ {proof.thresholds.jevSatisfiesUnmetMax}</dd>
                  <dt>Ask gate</dt>
                  <dd>
                    supported ≥ {proof.thresholds.askSupportedMin}, answers question ≥ {proof.thresholds.askAnswersQuestionMin}, retrieval floor{" "}
                    {proof.thresholds.askRetrievalMinScore}
                  </dd>
                  <dt>Contacts</dt>
                  <dd>verified within {proof.thresholds.contactVerifiedDays} days</dd>
                </dl>
              </article>
              <article className="card stack">
                <p className="eyebrow">Spend &amp; checkpoints</p>
                <h3>
                  ${proof.spend.spriteSpendLimitUsd} Sprite limit · ${proof.spend.guardrailUsd} guardrail
                </h3>
                <p className="muted">{proof.spend.note}</p>
              </article>
            </section>

            <section className="stack">
              <div className="section-rule">
                <h2>Evidence files</h2>
              </div>
              <ul className="evidence-links">
                {proof.evidenceLinks.map((e) => (
                  <li key={e.path}>
                    <a href={e.url} rel="noreferrer">
                      {e.label}
                    </a>{" "}
                    <span className="mono muted">{e.path}</span>
                  </li>
                ))}
              </ul>
            </section>

            <section className="stack">
              <div className="section-rule">
                <h2>Sources</h2>
              </div>
              <ul className="plain-list">
                {proof.sources.map((s) => (
                  <li key={s}>{s}</li>
                ))}
              </ul>
            </section>
          </div>
        )}
      </main>
    </>
  );
}

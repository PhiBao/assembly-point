import { useEffect, useState, type ReactNode } from "react";
import { Link, useParams } from "react-router-dom";
import type { DrillRunView, FactView, MeView, VerdictView } from "@shared/types";
import { answerFixFor } from "@shared/fixes";
import { api, ApiError } from "../lib/api";
import { RequirementRow } from "../components/RequirementRow";
import { PaperCard } from "../components/PaperCard";
import { Stamp } from "../components/Stamp";
import { VoiceFixPanel } from "../components/VoiceFixPanel";
import { TopBar } from "../components/TopBar";

function diffSentence(run: DrillRunView): string {
  if (!run.previousRunId) return "First run saved.";
  const changes = run.changes ?? [];
  if (changes.length === 0) return "Re-run complete — no verdicts changed.";
  return `Re-run complete — ${changes.length} check${changes.length === 1 ? "" : "s"} changed: ${changes
    .map((c) => `${c.requirementKey} ${c.from.toUpperCase()} → ${c.to.toUpperCase()}`)
    .join(", ")}.`;
}

function formatWhen(iso: string): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  return `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function DrillRun() {
  const { key = "" } = useParams();
  const [me, setMe] = useState<MeView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [run, setRun] = useState<DrillRunView | null>(null);
  const [facts, setFacts] = useState<FactView[]>([]);
  const [scenario, setScenario] = useState("");
  const [sample, setSample] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const [fixBusy, setFixBusy] = useState<string | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [reportNote, setReportNote] = useState<string | null>(null);
  const [reportError, setReportError] = useState<string | null>(null);
  const [openAnswer, setOpenAnswer] = useState<string | null>(null);

  async function refreshFacts() {
    try {
      const view = await api.facts();
      setFacts(view.facts);
    } catch {
      /* facts are only needed for inline contact verification hints */
    }
  }

  async function load() {
    setLoaded(false);
    setError(null);
    try {
      const current = await api.me();
      setMe(current);
      if (!current || current.role === "sitter") return;
      try {
        setRun(await api.latestRun(key));
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) setRun(null);
        else throw e;
      }
      try {
        const catalog = await api.drills();
        const entry = catalog.drills.find((d) => d.key === key);
        setScenario(entry?.scenario ?? "");
        setSample(entry ? !entry.portable : false);
      } catch {
        setScenario("");
        setSample(false);
      }
      await refreshFacts();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load the drill.");
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  async function runAgain() {
    setRunning(true);
    setError(null);
    setReportNote(null);
    setNotice("Running the drill…");
    try {
      const fresh = await api.runDrill(key);
      setRun(fresh);
      setNotice(diffSentence(fresh));
      await refreshFacts();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The drill could not run.");
      setNotice(null);
    } finally {
      setRunning(false);
    }
  }

  async function applyFix(busyKey: string, label: string, fn: () => Promise<unknown>) {
    setFixBusy(busyKey);
    setError(null);
    setReportNote(null);
    setNotice(`${label} — saved. Re-running the drill…`);
    try {
      const saved = await fn();
      const fresh = await api.runDrill(key);
      setRun(fresh);
      const rec = (saved as { record?: { searchable?: boolean; indexingNote?: string } } | null)?.record;
      const indexNote =
        rec && rec.searchable === false
          ? ` ${rec.indexingNote ?? "Record filed in Box; search index pending — retry or reprocess."}`
          : (saved as { indexed?: boolean } | null)?.indexed === false
            ? " Search index update is pending — retry shortly."
            : "";
      setNotice(`${label}. ${diffSentence(fresh)}${indexNote}`);
      setOpenAnswer(null);
      await refreshFacts();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : `${label} failed.`);
      setNotice(null);
    } finally {
      setFixBusy(null);
    }
  }

  async function generateReport() {
    if (!run) return;
    setReportBusy(true);
    setReportError(null);
    setReportNote(null);
    try {
      const res = await api.generateDrillReport(key, run.runId);
      setReportNote(`Saved to Box Drills: ${res.boxFiles.markdown.name} (+ JSON).`);
    } catch (e) {
      setReportError(e instanceof ApiError ? e.message : "The drill report could not be saved.");
    } finally {
      setReportBusy(false);
    }
  }

  function actionsFor(v: VerdictView): ReactNode {
    if (!me || v.status === "met") return null;
    const owner = me.role === "owner";
    const busy = fixBusy !== null || running;
    if (v.fixKind === "resolve-conflict") {
      return owner ? (
        <Link className="btn btn-secondary" to="/house#facts">
          Resolve conflict in the book
        </Link>
      ) : (
        <p className="muted">Owner action: resolve the conflicting values in the book.</p>
      );
    }
    if (v.fixKind === "invite-helper") {
      if (!owner) return <p className="muted">Owner action: invite or activate a helper.</p>;
      if (me.isDemo) {
        const busyKey = `invite-${v.requirementKey}`;
        return (
          <button className="btn btn-primary" disabled={busy} onClick={() => void applyFix(busyKey, "Sitter role activated", () => api.activateSitter())}>
            {fixBusy === busyKey ? "Activating…" : "Activate sitter (Jules)"}
          </button>
        );
      }
      return (
        <Link className="btn btn-secondary" to="/people">
          Invite a helper in People
        </Link>
      );
    }
    if (v.fixKind === "verify-contact") {
      if (!owner) return <p className="muted">Owner action: verify the contact in the book.</p>;
      const stale = facts.filter((f) => f.predicate === "emergency_contact" && (f.staleness === "stale" || f.staleness === "unverified"));
      if (stale.length === 0) {
        return (
          <Link className="btn btn-secondary" to="/house#facts">
            Verify contacts in the book
          </Link>
        );
      }
      return (
        <>
          {stale.map((f) => {
            const busyKey = `verify-${v.requirementKey}-${f.id}`;
            return (
              <button key={f.id} className="btn btn-primary" disabled={busy} onClick={() => void applyFix(busyKey, `${f.subject} verified`, () => api.verifyFact(f.id))}>
                {fixBusy === busyKey ? "Verifying…" : `Verify ${f.subject}`}
              </button>
            );
          })}
        </>
      );
    }
    if (v.fixKind === "answer-voice" || v.fixKind === "add-fact") {
      const meta = answerFixFor(v.requirementKey);
      if (!meta) return null;
      if (openAnswer !== v.requirementKey) {
        return (
          <button className="btn btn-primary" disabled={busy} onClick={() => setOpenAnswer(v.requirementKey)}>
            Fix by answer
          </button>
        );
      }
      const busyKey = `answer-${v.requirementKey}`;
      return (
        <VoiceFixPanel
          key={v.requirementKey}
          prompt={meta.prompt}
          fixHint={v.fixHint ?? ""}
          requiredFields={meta.requiredFields}
          busy={busy}
          busyLabel={fixBusy === busyKey ? "Saving…" : "Re-running…"}
          onSubmit={(text, kind) =>
            applyFix(busyKey, "Answer saved to the house", async () => {
              await api.addFact({
                subject: meta.subject,
                predicate: meta.predicate,
                value: text,
                quote: text,
                category: meta.category,
                sensitivity: "household",
                sourceKind: kind,
              });
            })
          }
          onCancel={() => setOpenAnswer(null)}
        />
      );
    }
    if (v.fixKind === "upload-document") {
      return (
        <Link className="btn btn-secondary" to="/vault">
          Upload document in the Vault
        </Link>
      );
    }
    return null;
  }

  const summary = run?.summary;

  return (
    <>
      <TopBar context={run?.title ?? key}>
        <Link to="/house" className="quiet-link">
          ← Back to the cabinet
        </Link>
      </TopBar>
      <main id="main-content" className="page">

      {!loaded && <p className="muted">Loading the drill sheet…</p>}

      {loaded && !me && (
        <PaperCard className="stack">
          <h2>Enter the house first.</h2>
          <div>
            <Link className="btn btn-primary" to="/">
              Go to the front door
            </Link>
          </div>
        </PaperCard>
      )}

      {loaded && me && me.role === "sitter" && (
        <PaperCard className="stack">
          <p className="eyebrow">Sitter view</p>
          <h2>Drills stay with Maya and Dev.</h2>
          <p className="muted">Sitters can ask the house questions and see the sitter emergency card.</p>
          <div>
            <Link className="btn btn-secondary" to="/house">
              Back to the house
            </Link>
          </div>
        </PaperCard>
      )}

      {loaded && me && me.role !== "sitter" && (
        <div className="stack">
          {error && (
            <div className="banner-error" role="alert">
              {error}
            </div>
          )}
          {notice && (
            <p className="notice" role="status">
              {notice}
            </p>
          )}
          {running && (
            <p className="notice" role="status" aria-live="polite">
              Checking each requirement against the book…
            </p>
          )}

          {!run && !error && (
            <PaperCard className="stack">
              <p className="eyebrow">
                Drill {key}
                {sample && <span className="sample-tag">Sample drill</span>}
              </p>
              <h1>This drill hasn't been run yet.</h1>
              <p className="muted">Run it to check every requirement against the house's documents, facts and access.</p>
              <div>
                <button className="btn btn-primary" disabled={running} onClick={() => void runAgain()}>
                  {running ? "Running…" : "Run drill"}
                </button>
              </div>
            </PaperCard>
          )}

          {run && (
            <>
              <div className="row drill-header">
                <div>
                  <p className="eyebrow">
                    Drill {run.drillKey}
                    {sample && <span className="sample-tag">Sample drill</span>}
                  </p>
                  <h1>{run.title}</h1>
                  {scenario && <p className="drill-scenario">{scenario}</p>}
                </div>
                <div className="row" style={{ gap: "var(--space-3)" }}>
                  <span className="mono muted">Run #{run.runId} · {formatWhen(run.finishedAt)}</span>
                  <button className="btn btn-primary" disabled={running || fixBusy !== null} onClick={() => void runAgain()}>
                    {running ? "Running…" : "Run again"}
                  </button>
                </div>
              </div>

              {summary && (
                <div className="stack" style={{ gap: "var(--space-2)" }}>
                  <div className="summary-stamps">
                    <Stamp tone="met" label={`${summary.met} MET`} />
                    <Stamp tone="unmet" label={`${summary.unmet} UNMET`} />
                    <Stamp tone="unknown" label={`${summary.unknown} UNKNOWN`} />
                  </div>
                  <p className="drill-verdict-sentence">
                    {summary.unmet === 0 && summary.unknown === 0
                      ? "Every check passed with evidence in Box."
                      : `This scenario would fail in ${summary.unmet} place${summary.unmet === 1 ? "" : "s"}${
                          summary.unknown > 0 ? `; ${summary.unknown} answer${summary.unknown === 1 ? " is" : "s are"} unknown.` : "."
                        }`}
                  </p>
                </div>
              )}

              <div className="requirement-sheet" aria-busy={running}>
                {run.verdicts.map((v) => (
                  <RequirementRow key={v.requirementKey} verdict={v} actions={actionsFor(v)} />
                ))}
              </div>

              <PaperCard className="drill-footer stack">
                <div className="row">
                  <div>
                    <p className="eyebrow">Paper trail</p>
                    <h3>File this drill report in Box</h3>
                    <p className="muted">
                      Generates Markdown + JSON with every verdict, rationale, source line and evidence quote, and files
                      both in Box <span className="mono">Drills/</span>.
                    </p>
                  </div>
                  <div className="row" style={{ justifyContent: "flex-end" }}>
                    <button className="btn btn-secondary" disabled={reportBusy || running} onClick={() => void generateReport()}>
                      {reportBusy ? "Filing report…" : "Generate drill report → Box"}
                    </button>
                    <Link className="btn btn-secondary" to="/card">
                      Open ICE card
                    </Link>
                  </div>
                </div>
                {reportNote && (
                  <p className="notice" role="status">
                    {reportNote}
                  </p>
                )}
                {reportError && (
                  <div className="banner-error" role="alert">
                    {reportError}
                  </div>
                )}
                {run.previousRunId && <p className="mono muted">Compared with previous run #{run.previousRunId}.</p>}
              </PaperCard>
            </>
          )}
        </div>
      )}
    </main>
    </>
  );
}

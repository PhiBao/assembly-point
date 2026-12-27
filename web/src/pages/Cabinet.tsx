import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { ConflictView, DrillCatalogEntry, FactView, FactsView, HouseholdView, MeView, Sensitivity } from "@shared/types";
import { api, ApiError } from "../lib/api";
import { EvidenceChip } from "../components/EvidenceChip";

function Stamp({ status }: { status: "met" | "unmet" | "unknown" }) {
  const label = status === "met" ? "Ready" : status === "unmet" ? "Not ready" : "Unknowns";
  return <span className={`stamp stamp-${status}`}>{label}</span>;
}

const VIS_LABEL: Record<Sensitivity, string> = { household: "Household", family: "Family only", owner_only: "Owner only" };

function humanize(predicate: string): string {
  return predicate.replace(/_/g, " ");
}

function stalenessText(fact: FactView): string {
  const day = fact.verifiedAt ? fact.verifiedAt.slice(0, 10) : null;
  if (fact.staleness === "stale") return `Stale · last verified ${day ?? "unknown"}`;
  if (fact.staleness === "unverified") return "Not verified";
  return day ? `Verified ${day}` : "Verified";
}

function expiryText(fact: FactView): string {
  if (fact.expiryState === "expired") return `Expired ${fact.expiresOn}`;
  if (fact.expiryState === "soon") return `Expires ${fact.expiresOn}`;
  return `Valid to ${fact.expiresOn}`;
}

export function Cabinet() {
  const navigate = useNavigate();
  const [me, setMe] = useState<MeView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [household, setHousehold] = useState<HouseholdView | null>(null);
  const [drills, setDrills] = useState<DrillCatalogEntry[]>([]);
  const [facts, setFacts] = useState<FactsView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [factsError, setFactsError] = useState<string | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showAddFact, setShowAddFact] = useState(false);
  const [newFact, setNewFact] = useState({
    subject: "",
    predicate: "",
    value: "",
    quote: "",
    sensitivity: "household" as Sensitivity,
  });
  const [addFactError, setAddFactError] = useState<string | null>(null);
  const [addingFact, setAddingFact] = useState(false);

  async function load() {
    setError(null);
    try {
      const current = await api.me();
      setMe(current);
      if (!current) return;
      const h = await api.household();
      setHousehold(h);
      if (current.role !== "sitter") {
        const d = await api.drills();
        setDrills(d.drills);
        try {
          setFacts(await api.facts());
          setFactsError(null);
        } catch (e) {
          setFactsError(e instanceof ApiError ? e.message : "Could not load facts.");
        }
      } else {
        setDrills([]);
        setFacts(null);
      }
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load the house.");
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function run(key: string) {
    setRunning(key);
    setError(null);
    try {
      await api.runDrill(key);
      navigate(`/drills/${key}`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "The drill could not run.");
      setRunning(null);
    }
  }

  async function signOut() {
    try {
      await api.logout();
    } catch {
      /* clear client view regardless */
    }
    navigate("/");
  }

  async function switchView(view: "owner" | "sitter") {
    setSwitching(true);
    setError(null);
    try {
      await api.demoSession(view);
      await load();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not switch the demo view.");
    } finally {
      setSwitching(false);
    }
  }

  async function resolveConflict(factId: number, conflict: ConflictView, value: string) {
    setBusyAction(`resolve-${factId}`);
    setFactsError(null);
    try {
      await api.resolveConflict(factId, conflict.id);
      setFacts(await api.facts());
      setActionNote(`Chose “${value}” — the conflict is resolved. Re-run the affected drill above to see the verdict change.`);
    } catch (e) {
      setFactsError(e instanceof ApiError ? e.message : "Could not resolve that conflict.");
    } finally {
      setBusyAction(null);
    }
  }

  async function verifyFact(fact: FactView) {
    setBusyAction(`verify-${fact.id}`);
    setFactsError(null);
    try {
      await api.verifyFact(fact.id);
      setFacts(await api.facts());
      setActionNote(`Verified ${fact.subject} (${humanize(fact.predicate)}). Re-run the affected drill above to see the verdict change.`);
    } catch (e) {
      setFactsError(e instanceof ApiError ? e.message : "Could not verify that fact.");
    } finally {
      setBusyAction(null);
    }
  }

  async function submitFact(e: React.FormEvent) {
    e.preventDefault();
    if (!me) return;
    setAddFactError(null);
    if (!newFact.subject.trim() || !newFact.predicate.trim() || !newFact.value.trim()) {
      setAddFactError("Subject, predicate and value are required.");
      return;
    }
    setAddingFact(true);
    try {
      const before = facts?.counts.conflicts ?? 0;
      const res = await api.addFact({
        subject: newFact.subject.trim(),
        predicate: newFact.predicate.trim(),
        value: newFact.value.trim(),
        ...(newFact.quote.trim() ? { quote: newFact.quote.trim() } : {}),
        sensitivity: newFact.sensitivity,
      });
      setFacts(await api.facts());
      setActionNote(
        res.conflicts.length > before
          ? "Fact added. A new conflict opened — pick the right value below."
          : res.indexed
            ? "Fact added to the book and indexed for search."
            : "Fact added to the book, but search indexing failed; try again later.",
      );
      setNewFact({ subject: "", predicate: "", value: "", quote: "", sensitivity: newFact.sensitivity });
    } catch (err) {
      setAddFactError(err instanceof ApiError ? err.message : "Could not add that fact.");
    } finally {
      setAddingFact(false);
    }
  }

  if (!loaded) {
    return (
      <main className="page">
        <div className="topbar">
          <Link to="/" className="brand">
            <img src="/favicon.svg" alt="" width={32} height={32} />
            Assembly Point
          </Link>
        </div>
        <p className="muted">Waking the house…</p>
      </main>
    );
  }

  if (!me) {
    return (
      <main className="page">
        <div className="topbar">
          <Link to="/" className="brand">
            <img src="/favicon.svg" alt="" width={32} height={32} />
            Assembly Point
          </Link>
        </div>
        <div className="card stack">
          <h2>Enter the house first.</h2>
          <p className="muted">Sign in with WorkOS or open the labelled demo as Maya or Jules.</p>
          <div>
            <Link className="btn btn-primary" to="/">
              Go to the front door
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const notReady = drills.filter((d) => d.latest && d.latest.summary.met < d.requirementCount).length;
  const canSeePeople = me.role === "owner" || me.role === "family";
  const visibilityChoices: Sensitivity[] = me.role === "owner" ? ["household", "family", "owner_only"] : ["household", "family"];

  return (
    <main className="page">
      <div className="topbar">
        <Link to="/" className="brand">
          <img src="/favicon.svg" alt="" width={32} height={32} />
          Assembly Point
        </Link>
        <div className="topbar-right">
          <span className="eyebrow">{household?.name ?? me.household.name}</span>
          <span className="role-chip">
            {me.person.name} · {me.role}
          </span>
          {me.isDemo && (
            <span className="demo-switch">
              <button className="mini-btn" disabled={switching || me.role === "owner"} onClick={() => void switchView("owner")}>
                Owner
              </button>
              <button className="mini-btn" disabled={switching || me.role === "sitter"} onClick={() => void switchView("sitter")}>
                Sitter
              </button>
            </span>
          )}
          <Link className="nav-link" to="/ask">
            Ask the house
          </Link>
          {canSeePeople && (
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

      {me.isDemo && (
        <p className="notice" role="status">
          Demo view — you are looking at the synthetic Alvarez House. Nothing here is real family data.
        </p>
      )}
      {error && (
        <div className="banner-error" role="alert">
          {error}
        </div>
      )}

      {me.role === "sitter" ? (
        <div className="stack">
          <div>
            <p className="eyebrow">Sitter view</p>
            <h1>Jules's corner of the house.</h1>
            <p className="muted">
              Sitters can ask the house questions and see the sitter emergency card. The vault, drills and people list
              stay with Maya and Dev.
            </p>
          </div>
          <div className="card stack">
            <h3>What you can reach</h3>
            <ul className="plain-list">
              <li>Ask the house about visible household information (coming with the Ask page).</li>
              <li>The sitter emergency card (coming with the card print view).</li>
            </ul>
            <p className="muted">Switch to the owner view in the demo above to see the readiness drills.</p>
          </div>
        </div>
      ) : (
        <div className="stack">
          <div className="row">
            <div>
              <p className="eyebrow">The cabinet</p>
              <h1>
                {notReady === 0 ? "Ready for all 6 drills." : `Not ready for ${notReady} of ${drills.length || 6} drills.`}
              </h1>
              <p className="muted">
                {household?.counts.documents ?? 0} documents in Box · {household?.counts.facts ?? 0} facts ·{" "}
                {household?.people.filter((p) => p.active).length ?? 0} active people
              </p>
            </div>
            <button className="btn btn-secondary" onClick={() => void load()}>
              Refresh
            </button>
          </div>

          <div className="drill-grid">
            {drills.map((drill) => {
              const s = drill.latest?.summary;
              const state: "met" | "unmet" | "unknown" = !s
                ? "unknown"
                : s.met === s.total
                  ? "met"
                  : s.met + s.unknown >= s.total || (s.unmet === 0 && s.unknown > 0)
                    ? "unknown"
                    : "unmet";
              return (
                <article key={drill.key} className="card stack">
                  <div className="row">
                    <span className="mono muted">
                      {drill.code} · {drill.key.toUpperCase()}
                    </span>
                    <Stamp status={state} />
                  </div>
                  <h3>{drill.title}</h3>
                  <p className="muted">{drill.scenario}</p>
                  <p className="mono">
                    {s ? `${s.met} met · ${s.unmet} gaps · ${s.unknown} unknown` : `${drill.requirementCount} checks · not run yet`}
                  </p>
                  <div className="row">
                    <Link className="btn btn-secondary" to={`/drills/${drill.key}`}>
                      View run
                    </Link>
                    <button className="btn btn-primary" disabled={running !== null} onClick={() => void run(drill.key)}>
                      {running === drill.key ? "Running…" : "Run drill"}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          <section className="stack" aria-label="Facts and conflicts" style={{ marginTop: "var(--space-6)" }}>
            <div>
              <p className="eyebrow">Book facts</p>
              <h2>What the house currently believes.</h2>
              <p className="muted">
                Every fact keeps its source document and quote. When two records disagree, drills stay UNKNOWN until an
                owner picks the right value.
                {facts ? ` ${facts.counts.conflicts} open conflict${facts.counts.conflicts === 1 ? "" : "s"} · ${facts.counts.stale} stale contact${facts.counts.stale === 1 ? "" : "s"}.` : ""}
              </p>
            </div>

            {actionNote && (
              <p className="notice" role="status">
                {actionNote}
              </p>
            )}
            {factsError && (
              <div className="banner-error" role="alert">
                {factsError}
              </div>
            )}

            {facts && facts.conflicts.length > 0 && (
              <div className="conflict-grid">
                {facts.conflicts.map((c) => (
                  <article key={c.id} className="card stack conflict-card">
                    <div className="row">
                      <div>
                        <p className="eyebrow">Open conflict</p>
                        <h3>
                          {c.facts[0]?.subject ?? c.subjectKey} · {humanize(c.predicate)}
                        </h3>
                      </div>
                      <span className="stamp stamp-unknown">{c.facts.length} values</span>
                    </div>
                    <p className="muted">
                      These records disagree. Drills that depend on this stay UNKNOWN until an owner picks the right
                      value.
                    </p>
                    <div className="stack">
                      {c.facts.map((f) => (
                        <div key={f.id} className="conflict-option">
                          <div className="row">
                            <div>
                              <strong className="conflict-value">{f.value}</strong>
                              <p className="mono muted">
                                fact #{f.id} · {f.sourceKind} · {VIS_LABEL[f.sensitivity]} ·{" "}
                                {f.verifiedAt ? `verified ${f.verifiedAt.slice(0, 10)}` : "not verified"}
                              </p>
                            </div>
                            {facts.canManage && (
                              <button
                                className="btn btn-primary"
                                disabled={busyAction !== null}
                                onClick={() => void resolveConflict(f.id, c, f.value)}
                              >
                                {busyAction === `resolve-${f.id}` ? "Saving…" : `Use ${f.value}`}
                              </button>
                            )}
                          </div>
                          <EvidenceChip documentName={f.documentName} quote={f.quote} />
                        </div>
                      ))}
                    </div>
                    {!facts.canManage && <p className="muted">Only an owner can decide.</p>}
                  </article>
                ))}
              </div>
            )}

            {facts && (
              <>
                <div className="row">
                  <h3>All facts ({facts.counts.active})</h3>
                  {canSeePeople && (
                    <button className="btn btn-secondary" onClick={() => setShowAddFact((v) => !v)}>
                      {showAddFact ? "Close form" : "Add a fact"}
                    </button>
                  )}
                </div>

                {showAddFact && (
                  <form className="card stack" onSubmit={(e) => void submitFact(e)} aria-label="Add a fact">
                    <h3>Add a fact by text</h3>
                    <p className="muted">
                      Saved with provenance (your text becomes the quote; your name and the date are recorded).
                    </p>
                    {addFactError && (
                      <div className="banner-error" role="alert">
                        {addFactError}
                      </div>
                    )}
                    <div className="form-row">
                      <label className="field">
                        <span className="eyebrow">Subject</span>
                        <input value={newFact.subject} disabled={addingFact} onChange={(e) => setNewFact({ ...newFact, subject: e.target.value })} placeholder="Sam" />
                      </label>
                      <label className="field">
                        <span className="eyebrow">Predicate (snake_case)</span>
                        <input value={newFact.predicate} disabled={addingFact} onChange={(e) => setNewFact({ ...newFact, predicate: e.target.value })} placeholder="allergy_note" />
                      </label>
                      <label className="field">
                        <span className="eyebrow">Value</span>
                        <input value={newFact.value} disabled={addingFact} onChange={(e) => setNewFact({ ...newFact, value: e.target.value })} placeholder="carries epinephrine in backpack" />
                      </label>
                      <label className="field">
                        <span className="eyebrow">Visibility</span>
                        <select value={newFact.sensitivity} disabled={addingFact} onChange={(e) => setNewFact({ ...newFact, sensitivity: e.target.value as Sensitivity })}>
                          {visibilityChoices.map((s) => (
                            <option key={s} value={s}>
                              {VIS_LABEL[s]}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button className="btn btn-primary" type="submit" disabled={addingFact}>
                        {addingFact ? "Saving…" : "Save fact"}
                      </button>
                    </div>
                    <label className="field">
                      <span className="eyebrow">Quote (optional — defaults to the value)</span>
                      <input value={newFact.quote} disabled={addingFact} onChange={(e) => setNewFact({ ...newFact, quote: e.target.value })} placeholder="Exact words to keep as the source quote" />
                    </label>
                  </form>
                )}

                <div className="facts-list">
                  {facts.facts.length === 0 && <p className="muted">No facts in the book yet.</p>}
                  {facts.facts.map((f) => (
                    <article key={f.id} className={`fact-row ${f.conflict ? "fact-conflict" : ""}`}>
                      <div className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
                        <div className="fact-main">
                          <p className="mono muted">
                            {f.subject} · {humanize(f.predicate)}
                          </p>
                          <h3 className="fact-value">{f.value}</h3>
                          <div className="chip-row">
                            <span className="stamp stamp-visibility">{VIS_LABEL[f.sensitivity]}</span>
                            <span className={`stamp ${f.staleness === "verified" ? "stamp-met" : f.staleness === "stale" ? "stamp-unmet" : "stamp-unknown"}`}>
                              {stalenessText(f)}
                            </span>
                            {f.expiresOn && (
                              <span className={`stamp ${f.expiryState === "expired" ? "stamp-unmet" : f.expiryState === "soon" ? "stamp-unknown" : "stamp-met"}`}>
                                {expiryText(f)}
                              </span>
                            )}
                            {f.conflict && <span className="stamp stamp-unknown">Needs owner decision</span>}
                          </div>
                        </div>
                        {facts.canManage && (
                          <button className="btn btn-secondary" disabled={busyAction !== null} onClick={() => void verifyFact(f)}>
                            {busyAction === `verify-${f.id}` ? "Verifying…" : f.staleness === "verified" ? "Verify / renew" : "Verify now"}
                          </button>
                        )}
                      </div>
                      <details className="fact-provenance">
                        <summary>Why this is true</summary>
                        <div className="stack" style={{ marginTop: "var(--space-2)" }}>
                          <EvidenceChip documentName={f.documentName} quote={f.quote} boxFileId={f.boxFileId} />
                          <p className="mono muted">
                            source: {f.sourceKind} · category: {f.category ?? "—"} · verified: {f.verifiedAt ? f.verifiedAt.slice(0, 10) : "never"}
                            {f.expiresOn ? ` · expires: ${f.expiresOn}` : ""} · added: {f.createdAt.slice(0, 10)}
                          </p>
                        </div>
                      </details>
                    </article>
                  ))}
                </div>
              </>
            )}
          </section>
        </div>
      )}
    </main>
  );
}

import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { ConflictView, DrillCatalogEntry, FactView, FactsView, HouseholdView, MeView, QuestionView, Sensitivity } from "@shared/types";
import { api, ApiError } from "../lib/api";
import { EvidenceChip } from "../components/EvidenceChip";
import { TopBar } from "../components/TopBar";
import { RoleChip } from "../components/RoleChip";
import { Banner } from "../components/Banner";
import { DrillCard } from "../components/DrillCard";
import { groupConflictFacts } from "../lib/conflicts";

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

function formatShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "—";
  return `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function Cabinet() {
  const navigate = useNavigate();
  const [me, setMe] = useState<MeView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [household, setHousehold] = useState<HouseholdView | null>(null);
  const [drills, setDrills] = useState<DrillCatalogEntry[]>([]);
  const [facts, setFacts] = useState<FactsView | null>(null);
  const [openQuestions, setOpenQuestions] = useState<QuestionView[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [factsError, setFactsError] = useState<string | null>(null);
  const [actionNote, setActionNote] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [showAddFact, setShowAddFact] = useState(false);
  const [newFact, setNewFact] = useState({ subject: "", predicate: "", value: "", quote: "", sensitivity: "household" as Sensitivity });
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
        if (current.role === "owner") {
          try {
            const q = await api.questions();
            setOpenQuestions(q.questions.filter((x) => x.status === "open"));
          } catch {
            setOpenQuestions([]);
          }
        }
      } else {
        setDrills([]);
        setFacts(null);
        setOpenQuestions([]);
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
      <>
        <TopBar />
        <main id="main-content" className="page">
          <div className="stack" aria-busy="true">
            <p className="muted" role="status">
              Waking the house…
            </p>
            <div className="skeleton skeleton-title" />
            <div className="drill-grid">
              {Array.from({ length: 6 }).map((_, i) => (
                <div key={i} className="skeleton skeleton-card" />
              ))}
            </div>
          </div>
        </main>
      </>
    );
  }

  if (!me) {
    return (
      <>
        <TopBar />
        <main id="main-content" className="page">
          <div className="card stack">
            <h1>Enter the house first.</h1>
            <p className="muted">Sign in with WorkOS or open the labelled demo as Maya or Jules.</p>
            <div>
              <Link className="btn btn-primary" to="/">
                Go to the front door
              </Link>
            </div>
          </div>
        </main>
      </>
    );
  }

  const notReady = drills.filter((d) => !d.latest || d.latest.summary.met < d.requirementCount).length;
  const canSeePeople = me.role === "owner" || me.role === "family";
  const visibilityChoices: Sensitivity[] = me.role === "owner" ? ["household", "family", "owner_only"] : ["household", "family"];
  const lastDrillAt = drills
    .map((d) => d.latest?.finishedAt)
    .filter((x): x is string => Boolean(x))
    .sort()
    .pop();
  const activePeople = household?.people.filter((p) => p.active).length ?? 0;
  const readyLine =
    drills.length > 0 && notReady === 0
      ? `Ready for all ${drills.length} drills${lastDrillAt ? ` — last checked ${formatShort(lastDrillAt)}` : ""}.`
      : `Not ready for ${notReady || (drills.length === 0 ? 6 : 0)} of ${drills.length || 6} drills.`;

  return (
    <>
      <TopBar context={household?.name ?? me.household.name}>
        <RoleChip name={me.person.name} role={me.role} />
        {me.isDemo && (
          <span className="demo-switch" role="group" aria-label="Demo view switcher">
            <button className="mini-btn" disabled={switching || me.role === "owner"} onClick={() => void switchView("owner")}>
              Owner
            </button>
            <button className="mini-btn" disabled={switching || me.role === "sitter"} onClick={() => void switchView("sitter")}>
              Sitter
            </button>
          </span>
        )}
        <Link className="btn btn-primary topbar-ask" to="/ask">
          Ask the house
        </Link>
        {canSeePeople && (
          <>
            <Link className="quiet-link" to="/vault">
              Vault
            </Link>
            <Link className="quiet-link" to="/people">
              People
            </Link>
          </>
        )}
        <button className="mini-btn" onClick={() => void signOut()}>
          Sign out
        </button>
      </TopBar>

      <main id="main-content" className="page">
        {me.isDemo && (
          <Banner tone="info">
            Demo view — you are looking at the synthetic Alvarez House. Nothing here is real family data. Demo resets automatically.
          </Banner>
        )}
        {household && household.degraded.length > 0 && (
          <Banner tone="degraded">
            Some connectors are down — {household.degraded.map((d) => `${d.service}: ${d.detail}`).join(" ")}
          </Banner>
        )}
        {error && (
          <Banner tone="error">
            {error}{" "}
            <button className="quiet-btn" onClick={() => void load()}>
              Retry
            </button>
          </Banner>
        )}

        {me.role === "sitter" ? (
          <div className="stack">
            <div className="page-head">
              <div>
                <p className="eyebrow">Sitter view</p>
                <h1 className="display">Jules's corner of the house.</h1>
                <p className="muted">
                  Sitters can ask the house questions and see the sitter emergency card. The vault, drills and people list stay with Maya
                  and Dev.
                </p>
              </div>
              <div className="row" style={{ justifyContent: "flex-start" }}>
                <Link className="btn btn-primary" to="/ask">
                  Ask the house
                </Link>
                <Link className="btn btn-secondary" to="/card">
                  Open the emergency card
                </Link>
              </div>
            </div>
            <div className="card stack">
              <h3>What you can reach</h3>
              <ul className="plain-list">
                <li>Ask the house about household-visible information — house notes, pets, emergency contacts and plans.</li>
                <li>The sitter emergency card: contacts, Sam's allergy and pickup notes, Milo's care — never owner-only papers.</li>
              </ul>
              <p className="muted">Switch to the owner view in the demo above to see the readiness drills.</p>
            </div>
          </div>
        ) : (
          <div className="stack cabinet">
            <div className="cabinet-head">
              <div className="stack" style={{ gap: "var(--space-2)" }}>
                <p className="eyebrow">The cabinet</p>
                <h1 className="display">{readyLine}</h1>
                <p className="muted">
                  {lastDrillAt ? `Last drill ${formatShort(lastDrillAt)} · ` : ""}
                  {household?.watch.lastRunAt
                    ? `Last watch ${formatShort(household.watch.lastRunAt)} — ${household.watch.findingsCount ?? "?"} findings`
                    : "The house checks its own paperwork every day at 13:00 UTC."}
                </p>
              </div>
              <div className="cabinet-stats" role="group" aria-label="Household counts">
                <div>
                  <strong>{household?.counts.documents ?? 0}</strong>
                  <span className="muted">documents in Box</span>
                </div>
                <div>
                  <strong>{activePeople}</strong>
                  <span className="muted">active people</span>
                </div>
                <button className="quiet-btn" onClick={() => void load()}>
                  Refresh
                </button>
              </div>
            </div>

            {drills.length === 0 ? (
              <div className="card stack">
                <h3>Run your first drill — it takes about five seconds.</h3>
                <p className="muted">Reload the cabinet to pick up the seeded drill board.</p>
                <div>
                  <button className="btn btn-primary" onClick={() => void load()}>
                    Refresh
                  </button>
                </div>
              </div>
            ) : (
              <div className="drill-grid" role="group" aria-label="Drill board">
                {drills.map((drill) => (
                  <DrillCard key={drill.key} drill={drill} onRun={(k) => void run(k)} running={running} />
                ))}
              </div>
            )}

            {me.role === "owner" && (
              <div className="owner-extras stack">
                <div className="owner-extras-grid">
                  <section className="card stack owner-inbox-mini" aria-label="Questions the house couldn't answer">
                    <div className="row">
                      <div>
                        <p className="eyebrow">Owner inbox</p>
                        <h3>Questions the house couldn't answer</h3>
                      </div>
                      <span className={`stamp ${openQuestions.length > 0 ? "stamp-unknown" : "stamp-met"}`}>{openQuestions.length} open</span>
                    </div>
                    {openQuestions.length === 0 ? (
                      <p className="muted">No open questions right now. When a helper asks something not in the book, it lands here.</p>
                    ) : (
                      openQuestions.slice(0, 4).map((q) => (
                        <div key={q.id} className="mini-question">
                          <div>
                            <p className="mini-question-text">{q.text}</p>
                            <p className="mono muted">
                              asked by {q.askedByName ?? q.askedByRole} ({q.askedByRole}) · {formatShort(q.createdAt)}
                            </p>
                          </div>
                          <Link className="btn btn-secondary" to="/ask">
                            Answer
                          </Link>
                        </div>
                      ))
                    )}
                    <Link className="quiet-link" to="/ask">
                      Open the question inbox →
                    </Link>
                  </section>

                  <div className="stack owner-side">
                    <section className="card stack watch-strip" aria-label="Readiness watch">
                      <div className="row">
                        <p className="eyebrow">Watch</p>
                        <span className="mono muted">Daily · 13:00 UTC</span>
                      </div>
                      <h3>
                        {household?.watch.lastRunAt
                          ? household.watch.findingsCount === 0
                            ? "No findings"
                            : `${household.watch.findingsCount} finding${household.watch.findingsCount === 1 ? "" : "s"}`
                          : "No watch run yet"}
                      </h3>
                      {household?.watch.lastError && (
                        <p className="field-error" role="status">
                          {household.watch.lastError.message} Last failed attempt {formatShort(household.watch.lastError.startedAt)}.
                        </p>
                      )}
                      {household && household.watch.findings.length > 0 && (
                        <ul className="watch-findings">
                          {household.watch.findings.map((f) => (
                            <li key={f.id}>
                              <div className="watch-finding-head">
                                <strong>{f.title}</strong>
                                <span className={`stamp ${f.severity === "urgent" ? "stamp-unmet" : "stamp-unknown"}`}>
                                  {f.severity === "urgent" ? "Urgent" : "Watch"}
                                </span>
                              </div>
                              <p className="muted">{f.detail}</p>
                            </li>
                          ))}
                        </ul>
                      )}
                      <p className="muted">
                        {household?.watch.lastRunAt ? `Last watch ${formatShort(household.watch.lastRunAt)}. ` : ""}
                        The house checks its own paperwork every day at 13:00 UTC.
                      </p>
                    </section>
                    <section className="card stack people-mini" aria-label="People and access">
                      <p className="eyebrow">People &amp; access</p>
                      <div className="chip-row">
                        {household?.people.map((p) => (
                          <span key={p.id} className={`role-chip ${p.active ? "" : "role-inactive"}`}>
                            {p.name.split(" ")[0]} · {p.role}
                            {p.active ? "" : " · inactive"}
                          </span>
                        ))}
                      </div>
                      <Link className="quiet-link" to="/people">
                        Manage people &amp; access →
                      </Link>
                    </section>
                  </div>
                </div>
              </div>
            )}

            <section className="stack facts-section" id="facts" aria-label="Facts and conflicts">
              <div className="section-rule">
                <div>
                  <p className="eyebrow">Book facts</p>
                  <h2>What the house currently believes.</h2>
                </div>
                <p className="muted section-note">
                  Every fact keeps its source document and quote. When two records disagree, drills stay UNKNOWN until an owner picks the
                  right value.
                  {facts
                    ? ` ${facts.counts.conflicts} open conflict${facts.counts.conflicts === 1 ? "" : "s"} · ${facts.counts.stale} stale contact${facts.counts.stale === 1 ? "" : "s"}.`
                    : ""}
                </p>
              </div>

              {actionNote && (
                <p className="notice" role="status">
                  {actionNote}
                </p>
              )}
              {factsError && <Banner tone="error">{factsError}</Banner>}

              {facts && facts.conflicts.length > 0 && (
                <div className="conflict-grid">
                  {facts.conflicts.map((c) => {
                    const groups = groupConflictFacts(c.facts);
                    const recordCount = c.facts.length;
                    return (
                      <article key={c.id} className="card stack conflict-card">
                        <div className="row">
                          <div>
                            <p className="eyebrow">Open conflict</p>
                            <h3>
                              {c.facts[0]?.subject ?? c.subjectKey} · {humanize(c.predicate)}
                            </h3>
                          </div>
                          <span className="stamp stamp-unknown stamp-md">
                            {groups.length} value{groups.length === 1 ? "" : "s"} · {recordCount} record{recordCount === 1 ? "" : "s"}
                          </span>
                        </div>
                        <p className="muted">
                          These records disagree. Drills that depend on this stay UNKNOWN until an owner picks the right value. Identical values are
                          grouped with their sources; one choice per value.
                        </p>
                        <div className="stack">
                          {groups.map((g) => (
                            <div key={g.key} className="conflict-option" role="group" aria-label={`Conflict value ${g.value}`}>
                              <div className="row conflict-option-head">
                                <div>
                                  <strong className="conflict-value">{g.value}</strong>
                                  <p className="mono muted">
                                    {g.facts.length > 1
                                      ? `${g.facts.length} records agree on this value`
                                      : "1 record shows this value"}
                                    {" · "}
                                    {VIS_LABEL[g.facts[0].sensitivity]}
                                  </p>
                                </div>
                                {facts.canManage && (
                                  <button
                                    className="btn btn-primary"
                                    disabled={busyAction !== null}
                                    onClick={() => void resolveConflict(g.facts[0].id, c, g.value)}
                                  >
                                    {busyAction === `resolve-${g.facts[0].id}` ? "Saving…" : `Use ${g.value}`}
                                  </button>
                                )}
                              </div>
                              <div className="conflict-sources">
                                {g.facts.map((f) => (
                                  <div key={f.id} className="conflict-source" role="group" aria-label={`Source for fact ${f.id}`}>
                                    <p className="mono muted">
                                      fact #{f.id} · {f.sourceKind} ·{" "}
                                      {f.verifiedAt ? `verified ${f.verifiedAt.slice(0, 10)}` : "not verified"}
                                    </p>
                                    <EvidenceChip documentName={f.documentName} quote={f.quote} boxFileId={f.boxFileId} />
                                  </div>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                        {!facts.canManage && <p className="muted">Only an owner can decide.</p>}
                      </article>
                    );
                  })}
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
                      <p className="muted">Saved with provenance: your text becomes the quote; your name and the date are recorded.</p>
                      {addFactError && <Banner tone="error">{addFactError}</Banner>}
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
                        <div className="row fact-row-top">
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
    </>
  );
}

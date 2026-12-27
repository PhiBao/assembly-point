import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { DrillCatalogEntry, HouseholdView, MeView } from "@shared/types";
import { api, ApiError } from "../lib/api";

function Stamp({ status }: { status: "met" | "unmet" | "unknown" }) {
  const label = status === "met" ? "Ready" : status === "unmet" ? "Not ready" : "Unknowns";
  return <span className={`stamp stamp-${status}`}>{label}</span>;
}

export function Cabinet() {
  const navigate = useNavigate();
  const [me, setMe] = useState<MeView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [household, setHousehold] = useState<HouseholdView | null>(null);
  const [drills, setDrills] = useState<DrillCatalogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const [switching, setSwitching] = useState(false);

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
      } else {
        setDrills([]);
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
                {notReady === 0
                  ? "Ready for all 6 drills."
                  : `Not ready for ${notReady} of ${drills.length || 6} drills.`}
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
        </div>
      )}
    </main>
  );
}

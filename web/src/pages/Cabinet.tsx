import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { DrillCatalogEntry, HouseholdView } from "@shared/types";
import { api, ApiError } from "../lib/api";

function Stamp({ status }: { status: "met" | "unmet" | "unknown" }) {
  const label = status === "met" ? "Ready" : status === "unmet" ? "Not ready" : "Unknowns";
  return <span className={`stamp stamp-${status}`}>{label}</span>;
}

export function Cabinet() {
  const [household, setHousehold] = useState<HouseholdView | null>(null);
  const [drills, setDrills] = useState<DrillCatalogEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState<string | null>(null);
  const navigate = useNavigate();

  async function load() {
    setError(null);
    try {
      const [h, d] = await Promise.all([api.household(), api.drills()]);
      setHousehold(h);
      setDrills(d.drills);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load the house.");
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

  const notReady = drills.filter((d) => d.latest && d.latest.summary.met < d.requirementCount).length;

  return (
    <main className="page">
      <div className="topbar">
        <Link to="/" className="brand">
          <img src="/favicon.svg" alt="" width={32} height={32} />
          Assembly Point
        </Link>
        <span className="eyebrow">Owner view · {household?.name ?? "Loading"}</span>
      </div>
      {error && <div className="banner-error">{error}</div>}
      {!household && !error && <p className="muted">Waking the house…</p>}
      {household && (
        <div className="stack">
          <div className="row">
            <div>
              <p className="eyebrow">The cabinet</p>
              <h1>
                {notReady === 0
                  ? "Ready for all 6 drills."
                  : `Not ready for ${notReady} of ${drills.length} drills.`}
              </h1>
              <p className="muted">
                {household.counts.documents} documents in Box · {household.counts.facts} facts ·{" "}
                {household.people.filter((p) => p.active).length} active people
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
                    <button
                      className="btn btn-primary"
                      disabled={running !== null}
                      onClick={() => void run(drill.key)}
                    >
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

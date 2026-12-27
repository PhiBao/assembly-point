import { Link } from "react-router-dom";
import type { DrillCatalogEntry } from "@shared/types";

function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return "not run yet";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "recently";
  const diffSec = Math.max(0, Math.round((now - t) / 1000));
  if (diffSec < 60) return "just now";
  if (diffSec < 3600) return `${Math.round(diffSec / 60)} min ago`;
  if (diffSec < 86400) return `${Math.round(diffSec / 3600)} h ago`;
  return `${Math.round(diffSec / 86400)} d ago`;
}

function cardState(drill: DrillCatalogEntry): { tone: "met" | "unmet" | "unknown"; word: string } {
  const s = drill.latest?.summary;
  if (!s) return { tone: "unknown", word: "Not run" };
  if (s.met === s.total) return { tone: "met", word: "Ready" };
  if (s.unknown > 0 && s.unmet === 0) return { tone: "unknown", word: "Checked · unknowns" };
  if (s.unknown > 0 && s.met + s.unknown >= s.total) return { tone: "unknown", word: "Checked · unknowns" };
  return { tone: "unmet", word: "Not ready" };
}

/** One paper card on the cabinet drill board (DESIGN §4.2). */
export function DrillCard({
  drill,
  onRun,
  running,
  disabled,
}: {
  drill: DrillCatalogEntry;
  onRun: (key: string) => void;
  running: string | null;
  disabled?: boolean;
}) {
  const s = drill.latest?.summary;
  const state = cardState(drill);
  return (
    <article className="card stack drill-card">
      <div className="row drill-card-top">
        <span className="mono muted">
          {drill.code} · {drill.title.toUpperCase()}
          {!drill.portable && <span className="sample-tag">Sample drill</span>}
        </span>
        <span className={`stamp stamp-lg stamp-${state.tone} stamp-tilt`}>{state.word}</span>
      </div>
      <h3>{drill.title}</h3>
      <p className="muted">{drill.scenario}</p>
      <p className="mono drill-counts">
        {s ? `${s.met} met · ${s.unmet} gaps · ${s.unknown} unknown` : `${drill.requirementCount} checks · not run yet`}
      </p>
      <p className="mono muted drill-time">
        {drill.latest ? `Last run ${relativeTime(drill.latest.finishedAt)} · run #${drill.latest.runId}` : "Run your first drill — it takes about five seconds."}
      </p>
      <div className="row drill-card-actions">
        <Link className="btn btn-secondary" to={`/drills/${drill.key}`}>
          {drill.latest ? "View run" : "Open sheet"}
        </Link>
        <button className="btn btn-primary" disabled={running !== null || disabled} onClick={() => onRun(drill.key)}>
          {running === drill.key ? "Running…" : "Run drill"}
        </button>
      </div>
    </article>
  );
}

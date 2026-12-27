import type { ReactNode } from "react";
import type { VerdictView } from "@shared/types";
import { EvidenceChip } from "./EvidenceChip";
import { Stamp, verdictLabel } from "./Stamp";

function fmt(n: number | undefined | null): string {
  return typeof n === "number" && Number.isFinite(n) ? n.toFixed(2) : "—";
}

/**
 * One requirement row on the drill sheet (DESIGN §4.3): title + guidance source, status stamp,
 * Box evidence chip, one-line rationale, "Why?" disclosure (Jev/retrieval/rule hits) and fix actions.
 */
export function RequirementRow({
  verdict,
  actions,
}: {
  verdict: VerdictView;
  actions?: ReactNode;
}) {
  const e = verdict.evidence;
  const hasEvidence = Boolean(e.documentName || e.quote);
  const conflictBlocked = (e.ruleHits ?? []).some((h) => h.startsWith("noOpenConflict:") && h.includes(":fail:"));
  const emptyLabel = conflictBlocked
    ? "Open conflict in the book — not evidence"
    : e.redacted
      ? "Owner-only record — not accessible in this role view"
      : "No matching record";
  const multiCitations = e.citations && e.citations.length > 1 ? e.citations : null;
  return (
    <article className={`requirement-row requirement-${verdict.status}`} aria-label={`${verdict.requirementKey} ${verdict.title}`}>
      <div className="requirement-head">
        <div className="requirement-title">
          <p className="eyebrow">
            {verdict.requirementKey}
            {verdict.source ? ` · ${verdict.source}` : ""}
          </p>
          <h3>{verdict.title}</h3>
        </div>
        <Stamp tone={verdict.status} label={verdictLabel(verdict.status)} className="stamp-verdict" />
      </div>
      <div className="requirement-body">
        {multiCitations ? (
          <>
            <p className="eyebrow evidence-list-label">Verified Box sources ({multiCitations.length})</p>
            <div className="evidence-list" role="list" aria-label={`${multiCitations.length} Box sources verified`}>
              {multiCitations.map((c, i) => (
                <div role="listitem" key={`${c.documentName ?? "source"}-${i}`}>
                  {c.redacted ? (
                    <div className="evidence-chip evidence-inaccessible">
                      <span className="mono evidence-doc">Owner-only document</span>
                      <span className="muted">Not accessible in this role view — details visible to an owner.</span>
                    </div>
                  ) : (
                    <EvidenceChip documentName={c.documentName} quote={c.quote} boxFileId={c.boxFileId} emptyLabel={emptyLabel} />
                  )}
                </div>
              ))}
            </div>
          </>
        ) : e.redacted ? (
          <div className="evidence-chip evidence-inaccessible">
            <span className="mono evidence-doc">Owner-only document</span>
            <span className="muted">Not accessible in this role view — details visible to an owner.</span>
          </div>
        ) : (
          <EvidenceChip
            documentName={e.documentName}
            quote={e.quote}
            boxFileId={e.boxFileId}
            emptyLabel={hasEvidence ? undefined : emptyLabel}
          />
        )}
        {e.redacted && <p className="muted">Evidence verified in an owner-only document (details visible to the owner).</p>}
        <p className="requirement-rationale">{verdict.rationale}</p>
        <details className="why">
          <summary>Why?</summary>
          <dl className="why-grid">
            <dt>Jev satisfies</dt>
            <dd>{fmt(e.jev?.satisfies)}</dd>
            <dt>Jev contradiction</dt>
            <dd>{fmt(e.jev?.contradiction)}</dd>
            <dt>Pinecone score</dt>
            <dd>{fmt(e.pineconeScore)}</dd>
            <dt>Box file</dt>
            <dd className="mono">{e.boxFileId ?? "—"}</dd>
            <dt>Rule hits</dt>
            <dd className="mono">{e.ruleHits && e.ruleHits.length > 0 ? e.ruleHits.join(" · ") : "—"}</dd>
          </dl>
        </details>
        {verdict.status !== "met" && (verdict.fixHint || actions) && (
          <div className="requirement-fix">
            {verdict.fixHint && <p className="muted">Next fix: {verdict.fixHint}</p>}
            {actions && <div className="requirement-actions">{actions}</div>}
          </div>
        )}
      </div>
    </article>
  );
}

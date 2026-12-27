export function EvidenceChip({
  documentName,
  quote,
  boxFileId,
  emptyLabel = "No evidence in the vault",
}: {
  documentName?: string | null;
  quote?: string | null;
  boxFileId?: string | null;
  emptyLabel?: string;
}) {
  if (!documentName && !quote) {
    return <span className="evidence-chip evidence-empty">{emptyLabel}</span>;
  }
  return (
    <div className="evidence-chip">
      <div className="evidence-head">
        <span className="mono evidence-doc">{documentName ?? "Source note"}</span>
        {boxFileId && <span className="mono muted">Box {boxFileId}</span>}
      </div>
      {quote && <blockquote className="evidence-quote">“{quote}”</blockquote>}
    </div>
  );
}

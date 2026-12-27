export interface CapabilityRow {
  capability: string;
  owner: boolean | "partial";
  family: boolean | "partial";
  sitter: boolean | "partial";
}

export const CAPABILITIES: CapabilityRow[] = [
  { capability: "Run drills and apply fixes", owner: true, family: true, sitter: false },
  { capability: "See vault documents", owner: true, family: "partial", sitter: false },
  { capability: "Ask the house", owner: true, family: true, sitter: true },
  { capability: "See owner-only facts (passport, finance)", owner: true, family: false, sitter: false },
  { capability: "Manage people and roles", owner: true, family: false, sitter: false },
  { capability: "Receive the watch digest", owner: true, family: false, sitter: false },
];

function Mark({ value }: { value: boolean | "partial" }) {
  if (value === true) {
    return (
      <span className="matrix-mark matrix-yes">
        <span aria-hidden="true">✓</span>
        <span className="sr-only">Yes</span>
      </span>
    );
  }
  if (value === "partial") {
    return (
      <span className="matrix-mark matrix-partial">
        <span aria-hidden="true">◐</span>
        <span className="sr-only">Partly — household and family documents only</span>
      </span>
    );
  }
  return (
    <span className="matrix-mark matrix-no">
      <span aria-hidden="true">—</span>
      <span className="sr-only">No</span>
    </span>
  );
}

/** Role matrix table: capability rows × Owner / Family / Sitter columns with text alternatives. */
export function RoleMatrix({ rows = CAPABILITIES }: { rows?: CapabilityRow[] }) {
  return (
    <table className="matrix-table">
      <caption className="sr-only">What each role can reach in the house</caption>
      <thead>
        <tr>
          <th scope="col">Capability</th>
          <th scope="col">Owner</th>
          <th scope="col">Family</th>
          <th scope="col">Sitter</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.capability}>
            <th scope="row">{row.capability}</th>
            <td data-label="Owner">
              <Mark value={row.owner} />
            </td>
            <td data-label="Family">
              <Mark value={row.family} />
            </td>
            <td data-label="Sitter">
              <Mark value={row.sitter} />
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

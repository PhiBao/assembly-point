import { Link } from "react-router-dom";

export function Landing() {
  return (
    <main className="page">
      <div className="topbar">
        <Link to="/" className="brand">
          <img src="/favicon.svg" alt="" width={32} height={32} />
          Assembly Point
        </Link>
        <span className="eyebrow">Fly.io Hack-mas 2026</span>
      </div>
      <div className="stack" style={{ maxWidth: 820 }}>
        <p className="eyebrow">Household readiness, tested</p>
        <h1>The fire drill your family never runs.</h1>
        <p style={{ fontSize: "var(--text-h3)", lineHeight: "var(--leading-h3)", color: "var(--ink-soft)" }}>
          Assembly Point runs fire drills for your family's worst days — the hospital week, the power cut, the sitter
          locked out — and fixes what would fail before it happens.
        </p>
        <div className="card stack">
          <div className="row">
            <div>
              <p className="eyebrow">Live demo house</p>
              <h3>The Alvarez House</h3>
            </div>
            <span className="stamp stamp-unknown">Synthetic household · live connectors</span>
          </div>
          <p className="muted">
            A synthetic family with 12 documents in Box, one live conflict, and six drills. Real Box, Pinecone, WorkOS
            and Deepgram connectors on a Fly.io Sprite. No signup.
          </p>
          <div>
            <Link className="btn btn-primary" to="/house">
              Enter the house
            </Link>
          </div>
        </div>
        <p className="mono muted">
          What it does not do: give medical, legal or emergency advice, or replace calling 911.
        </p>
      </div>
    </main>
  );
}

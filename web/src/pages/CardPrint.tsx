import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { CardView, MeView } from "@shared/types";
import { api, ApiError } from "../lib/api";
import { TopBar } from "../components/TopBar";
import { RoleChip } from "../components/RoleChip";
import { Banner } from "../components/Banner";

export function CardPrint() {
  const [me, setMe] = useState<MeView | null>(null);
  const [card, setCard] = useState<CardView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    (async () => {
      try {
        const current = await api.me();
        setMe(current);
        if (current) setCard(await api.card());
      } catch (e) {
        setError(e instanceof ApiError ? e.message : "Could not build the emergency card.");
      } finally {
        setLoaded(true);
      }
    })();
  }, []);

  return (
    <>
      <TopBar>
        {me && (
          <>
            <RoleChip name={me.person.name} role={me.role} />
            <Link className="nav-link" to="/house">
              House
            </Link>
          </>
        )}
        {card && (
          <button className="btn btn-primary no-print" onClick={() => window.print()}>
            Print card
          </button>
        )}
      </TopBar>
      <main id="main-content" className="page card-page">
        {!loaded && <p className="muted">Building the card…</p>}
        {loaded && !me && (
          <div className="card stack">
            <h2>Enter the house first.</h2>
            <p className="muted">The emergency card is built from the house's book and depends on your role.</p>
            <div>
              <Link className="btn btn-primary" to="/">
                Go to the front door
              </Link>
            </div>
          </div>
        )}
        {error && <Banner tone="error">{error}</Banner>}
        {card && (
          <>
            <p className="mono muted no-print card-hint">
              One-page card · {card.viewerRole} view · print or save as PDF. Navigation and buttons are hidden when printed.
            </p>
            <article className="card-sheet" aria-label={`${card.householdName} emergency card`}>
              <header className="card-sheet-head">
                <div>
                  <p className="eyebrow">Assembly Point · Emergency card</p>
                  <h1>{card.householdName} — Emergency card</h1>
                </div>
                <div className="mono card-sheet-meta">
                  Updated {card.generatedAt.slice(0, 10)}
                  <br />
                  {card.viewerName} · {card.viewerRole} view
                </div>
              </header>

              <p className="card-scope mono">{card.scopeNote}</p>

              <section className="card-sheet-section">
                <h2>If you can't reach us</h2>
                {card.reachUs.length > 0 ? (
                  <ol className="reach-list">
                    {card.contacts.slice(0, 3).map((c) => (
                      <li key={c.name}>
                        <strong>{c.name}</strong> — {c.phone}
                        <span className="mono muted"> ({c.fresh ? "verified" : "last verified"} {c.verifiedAt ? c.verifiedAt.slice(0, 10) : "never"})</span>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p>No emergency contacts are recorded for this view yet.</p>
                )}
                {card.contacts.some((c) => !c.fresh) && (
                  <p className="mono muted card-warn">One or more contacts are stale — verify them in the house's book.</p>
                )}
              </section>

              <div className="card-sheet-grid">
                {card.sections.map((section) => (
                  <section key={section.key} className="card-sheet-section">
                    <h2>{section.title}</h2>
                    <ul>
                      {section.lines.map((line, i) => (
                        <li key={i}>{line}</li>
                      ))}
                    </ul>
                    {section.sources.length > 0 && <p className="mono muted card-source">Source: Box · {section.sources.join(", ")}</p>}
                  </section>
                ))}
              </div>

              <footer className="card-sheet-foot">
                <p>
                  <strong>Ask the house:</strong> <span className="mono">{card.askUrl}</span>
                </p>
                <p className="mono muted">{card.footer}</p>
              </footer>
            </article>
          </>
        )}
      </main>
    </>
  );
}

import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { Mark } from "./Mark";
import { Wordmark } from "./Wordmark";

/** Shared top bar: mark + wordmark, optional context line (household / drill), and right-aligned nav. */
export function TopBar({ context, children, homeTo = "/" }: { context?: string | null; children?: ReactNode; homeTo?: string }) {
  return (
    <header className="topbar">
      <Link to={homeTo} className="brand" aria-label="Assembly Point home">
        <Mark size={32} />
        <Wordmark />
        {context && <span className="brand-context">{context}</span>}
      </Link>
      <nav className="topbar-right" aria-label="Primary">
        {children}
      </nav>
    </header>
  );
}

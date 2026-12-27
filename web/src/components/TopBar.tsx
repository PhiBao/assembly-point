import type { ReactNode } from "react";
import { Link } from "react-router-dom";

/** Shared top bar: mark + wordmark, optional context line (household / drill), and right-aligned nav. */
export function TopBar({ context, children, homeTo = "/" }: { context?: string | null; children?: ReactNode; homeTo?: string }) {
  return (
    <header className="topbar">
      <Link to={homeTo} className="brand" aria-label="Assembly Point home">
        <img src="/favicon.svg" alt="" width={32} height={32} />
        <span className="brand-word">Assembly Point</span>
        {context && <span className="brand-context">{context}</span>}
      </Link>
      <nav className="topbar-right" aria-label="Primary">
        {children}
      </nav>
    </header>
  );
}

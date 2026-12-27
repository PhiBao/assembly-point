import { useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { MeView } from "@shared/types";
import { api, ApiError } from "../lib/api";
import { TopBar } from "../components/TopBar";
import { Banner } from "../components/Banner";
import { RoleChip } from "../components/RoleChip";
import { Button, ButtonLink } from "../components/Button";

const AUTH_ERRORS: Record<string, string> = {
  workos_unavailable: "WorkOS sign-in is not configured on this deployment. Use the live demo below.",
  access_denied: "Sign-in was cancelled or the provider denied access.",
  state_mismatch: "The sign-in request expired. Please try again.",
  missing_code: "The sign-in provider did not return a code. Please try again.",
  exchange_failed: "WorkOS could not complete the sign-in. Please try again.",
  role_not_allowed: "That WorkOS account does not have an owner, family, or sitter role in this household.",
  org_not_linked: "That WorkOS account is not part of the Alvarez House organization yet.",
  no_organization: "Choose the household organization when you sign in.",
  session_invalid: "Your session expired. Please sign in again.",
  sign_in_failed: "Sign-in failed. Please try again.",
};

const STEPS = [
  { n: "1", title: "Run a drill", body: "Pick the hospital week, the power cut, the sitter locked out. Each drill checks specific requirements against your real book." },
  { n: "2", title: "See what fails, with evidence", body: "MET, UNMET or UNKNOWN — every verdict cites the Box document and exact quote, or says plainly that the book does not know yet." },
  { n: "3", title: "Fix by voice and re-run", body: "Answer by voice, upload the missing paper, verify a contact. The drill re-runs and shows the exact checks that changed." },
];

export function Landing() {
  const navigate = useNavigate();
  const [me, setMe] = useState<MeView | null>(null);
  const [busy, setBusy] = useState<"owner" | "sitter" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wake, setWake] = useState<"checking" | "ok" | "slow" | "down">("checking");
  const [demoDisabled, setDemoDisabled] = useState(false);
  const [lastDemo, setLastDemo] = useState<"owner" | "sitter" | null>(null);
  const wakeTimer = useRef<number | null>(null);
  const authErrorCode = new URLSearchParams(window.location.search).get("auth_error");
  const authError = authErrorCode ? AUTH_ERRORS[authErrorCode] ?? "Sign-in could not be completed. Please try again." : null;

  useEffect(() => {
    api
      .me()
      .then(setMe)
      .catch(() => setMe(null));
    wakeTimer.current = window.setTimeout(() => setWake((w) => (w === "checking" ? "slow" : w)), 1600);
    api
      .health()
      .then(() => setWake("ok"))
      .catch(() => setWake("down"));
    return () => {
      if (wakeTimer.current) window.clearTimeout(wakeTimer.current);
    };
  }, []);

  async function enterDemo(view: "owner" | "sitter") {
    setLastDemo(view);
    setBusy(view);
    setError(null);
    try {
      await api.demoSession(view);
      navigate("/house");
    } catch (e) {
      if (e instanceof ApiError && e.code === "demo_disabled") setDemoDisabled(true);
      else setError(e instanceof ApiError ? e.message : "Could not enter the demo house.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <>
      <TopBar>
        <Link className="nav-link quiet-link" to="/proof">
          Proof
        </Link>
        {me ? (
          <>
            <RoleChip name={me.person.name} role={me.role} />
            <ButtonLink to="/house" variant="secondary">
              Open the house
            </ButtonLink>
          </>
        ) : (
          <a className="nav-link quiet-link" href="/auth/login">
            Sign in
          </a>
        )}
      </TopBar>

      <main id="main-content" className="page landing">
        <section className="hero stack">
          <p className="eyebrow">Household readiness, tested</p>
          <h1 className="display-xl">The fire drill your family never runs.</h1>
          <p className="hero-lede">
            Assembly Point runs drills against your household's real documents, people and access — the hospital week, the power
            cut, the sitter locked out — shows what would fail, and fixes it before it happens.
          </p>
          {(authError || error) && (
            <Banner tone="error">
              {authError ?? error}{" "}
              {lastDemo && !authError && (
                <button className="quiet-btn" onClick={() => void enterDemo(lastDemo)}>
                  Try again
                </button>
              )}
            </Banner>
          )}
          {demoDisabled && (
            <Banner tone="degraded">
              The public demo is turned off on this deployment. <a href="/auth/login">Sign in with WorkOS</a> to open a household.
            </Banner>
          )}
          {wake === "slow" || wake === "down" ? (
            <p className="mono muted wake-note" role="status">
              {wake === "slow" ? "Waking the house…" : "The house is waking up — this can take a few seconds."}
            </p>
          ) : null}
        </section>

        <section className="card demo-card" aria-label="Live demo house">
          <div className="demo-copy stack">
            <div>
              <p className="eyebrow">Live demo house</p>
              <h2>The Alvarez House — live demo</h2>
            </div>
            <p>Synthetic household. Real Box, Pinecone, WorkOS and Deepgram connectors on a Fly.io Sprite.</p>
            <p className="mono muted">No signup. Demo resets automatically; limited to protect the house.</p>
          </div>
          <div className="demo-actions stack">
            <Button variant="primary" disabled={busy !== null} onClick={() => void enterDemo("owner")}>
              {busy === "owner" ? "Opening as Maya…" : "Enter as Maya (owner)"}
            </Button>
            <Button variant="secondary" disabled={busy !== null} onClick={() => void enterDemo("sitter")}>
              {busy === "sitter" ? "Opening as Jules…" : "Enter as Jules (sitter)"}
            </Button>
            <p className="mono muted demo-note">Maya runs drills and fixes; Jules sees what a sitter can reach.</p>
          </div>
        </section>

        <section className="steps-ruled" aria-label="How Assembly Point works">
          {STEPS.map((step) => (
            <div key={step.n} className="step-row">
              <span className="step-num" aria-hidden="true">
                {step.n}
              </span>
              <div>
                <h3>{step.title}</h3>
                <p className="muted">{step.body}</p>
              </div>
            </div>
          ))}
        </section>

        <section className="stamp-strip" aria-label="Sample verdicts">
          <span className="stamp stamp-unmet stamp-md">UNMET — sitter can't open the plan</span>
          <span className="stamp stamp-unknown stamp-md">UNKNOWN — asked Maya</span>
          <span className="stamp stamp-met stamp-md">READY — water shutoff documented</span>
        </section>

        <div className="card workos-card">
          <div>
            <p className="eyebrow">For real households</p>
            <h3>Sign in with WorkOS AuthKit</h3>
            <p className="muted">
              Owners, family members and sitters get roles through WorkOS. Sign in with the test owner account to open the
              People page and manage access.
            </p>
          </div>
          <ButtonLink href="/auth/login" variant="secondary">
            Sign in with WorkOS
          </ButtonLink>
        </div>

        <footer className="site-footer">
          <p className="mono muted">
            Built for Fly.io Hack-mas 2026. Sources: ready.gov Make A Plan · FEMA Safeguard Critical Documents · American Red Cross.
            <br />
            What it does not do: give medical, legal or emergency advice, or replace calling 911.
          </p>
          <p className="mono">
            <Link className="quiet-link" to="/proof">
              Proof &amp; evidence
            </Link>
          </p>
        </footer>
      </main>
    </>
  );
}

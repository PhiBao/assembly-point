import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { MeView } from "@shared/types";
import { api, ApiError } from "../lib/api";

const AUTH_ERRORS: Record<string, string> = {
  workos_unavailable: "WorkOS sign-in is not configured on this deployment. Use the demo entry below.",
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

export function Landing() {
  const navigate = useNavigate();
  const [me, setMe] = useState<MeView | null>(null);
  const [busy, setBusy] = useState<"owner" | "sitter" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const authErrorCode = new URLSearchParams(window.location.search).get("auth_error");
  const authError = authErrorCode ? AUTH_ERRORS[authErrorCode] ?? "Sign-in could not be completed. Please try again." : null;

  useEffect(() => {
    api
      .me()
      .then(setMe)
      .catch(() => setMe(null));
  }, []);

  async function enterDemo(view: "owner" | "sitter") {
    setBusy(view);
    setError(null);
    try {
      await api.demoSession(view);
      navigate("/house");
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not enter the demo house.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="page">
      <div className="topbar">
        <Link to="/" className="brand">
          <img src="/favicon.svg" alt="" width={32} height={32} />
          Assembly Point
        </Link>
        <span className="eyebrow">Fly.io Hack-mas 2026</span>
      </div>
      <div className="stack" style={{ maxWidth: 860 }}>
        <p className="eyebrow">Household readiness, tested</p>
        <h1>The fire drill your family never runs.</h1>
        <p style={{ fontSize: "var(--text-h3)", lineHeight: "var(--leading-h3)", color: "var(--ink-soft)" }}>
          Assembly Point runs fire drills for your family's worst days — the hospital week, the power cut, the sitter
          locked out — and fixes what would fail before it happens.
        </p>

        {(authError || error) && <div className="banner-error" role="alert">{authError ?? error}</div>}

        {me && (
          <div className="card stack">
            <div className="row">
              <div>
                <p className="eyebrow">Signed in</p>
                <h3>
                  {me.person.name} · {me.household.name}
                </h3>
              </div>
              <span className="stamp stamp-met">{me.role}</span>
            </div>
            <div className="row">
              <Link className="btn btn-primary" to="/house">
                Continue to the house
              </Link>
            </div>
          </div>
        )}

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
            and Deepgram connectors on a Fly.io Sprite. No signup to look around.
          </p>
          <div className="row" style={{ justifyContent: "flex-start" }}>
            <button className="btn btn-primary" disabled={busy !== null} onClick={() => void enterDemo("owner")}>
              {busy === "owner" ? "Opening as Maya…" : "Enter as Maya · owner"}
            </button>
            <button className="btn btn-secondary" disabled={busy !== null} onClick={() => void enterDemo("sitter")}>
              {busy === "sitter" ? "Opening as Jules…" : "Enter as Jules · sitter"}
            </button>
          </div>
          <p className="muted">
            Demo sessions are labelled and limited to the synthetic house: no invites, no email, and nothing outside the
            Alvarez House.
          </p>
        </div>

        <div className="card stack">
          <p className="eyebrow">For real households</p>
          <h3>Sign in with WorkOS</h3>
          <p className="muted">
            Owners, family members and sitters get roles through WorkOS AuthKit. Sign in with the test owner account to
            open the People page and manage access.
          </p>
          <div>
            <a className="btn btn-secondary" href="/auth/login">
              Sign in with WorkOS
            </a>
          </div>
        </div>

        <p className="mono muted">
          What it does not do: give medical, legal or emergency advice, or replace calling 911.
        </p>
      </div>
    </main>
  );
}

import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { MeView, PeopleView, Role } from "@shared/types";
import { api, ApiError } from "../lib/api";

const ROLES: Role[] = ["owner", "family", "sitter"];

export function People() {
  const navigate = useNavigate();
  const [me, setMe] = useState<MeView | null>(null);
  const [data, setData] = useState<PeopleView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<number | null>(null);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<Role>("family");
  const [inviteBusy, setInviteBusy] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteDone, setInviteDone] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const current = await api.me();
      setMe(current);
      if (!current) return;
      const view = await api.people();
      setData(view);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load people.");
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  async function signOut() {
    try {
      await api.logout();
    } catch {
      /* ignore */
    }
    navigate("/");
  }

  async function changeRole(personId: number, role: Role) {
    setSavingId(personId);
    setError(null);
    try {
      await api.changeRole(personId, role);
      const view = await api.people();
      setData(view);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not change that role.");
    } finally {
      setSavingId(null);
    }
  }

  async function submitInvite(e: React.FormEvent) {
    e.preventDefault();
    setInviteBusy(true);
    setInviteError(null);
    setInviteDone(null);
    try {
      const res = await api.invite(inviteEmail.trim(), inviteRole);
      setInviteDone(`Invitation sent to ${res.invitation.email} for the ${res.invitation.role} role.`);
      setInviteEmail("");
    } catch (err) {
      setInviteError(err instanceof ApiError ? err.message : "The invitation could not be sent.");
    } finally {
      setInviteBusy(false);
    }
  }

  return (
    <main className="page">
      <div className="topbar">
        <Link to="/" className="brand">
          <img src="/favicon.svg" alt="" width={32} height={32} />
          Assembly Point
        </Link>
        <div className="topbar-right">
          {me && (
            <span className="role-chip">
              {me.person.name} · {me.role}
            </span>
          )}
          <Link className="nav-link" to="/house">
            House
          </Link>
          <button className="mini-btn" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </div>

      {!loaded && <p className="muted">Loading people…</p>}

      {loaded && !me && (
        <div className="card stack">
          <h2>Sign in to see who has access.</h2>
          <div>
            <Link className="btn btn-primary" to="/">
              Go to the front door
            </Link>
          </div>
        </div>
      )}

      {loaded && me && (
        <div className="stack">
          <div>
            <p className="eyebrow">People &amp; access</p>
            <h1>Who can reach what.</h1>
            <p className="muted">
              Roles come from WorkOS organization membership. Invites are real WorkOS invitations; demo visitors can
              never invite or change roles.
            </p>
          </div>

          {error && (
            <div className="banner-error" role="alert">
              {error}
            </div>
          )}

          {!data && !error && <p className="muted">People are visible to owners and family members.</p>}

          {data && (
            <>
              {data.demo && (
                <p className="notice" role="status">
                  {data.note ?? "Demo — sign in to manage people."}
                </p>
              )}

              <section className="role-matrix" aria-label="Role matrix">
                {data.roleMatrix.map((entry) => (
                  <article key={entry.role} className="card stack">
                    <h3>{entry.label}</h3>
                    <ul className="plain-list">
                      {entry.can.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </article>
                ))}
              </section>

              <section className="card stack" aria-label="Household people">
                <h3>{me.household.name} people</h3>
                <div className="people-list">
                  {data.people.map((p) => (
                    <div key={p.id} className="person">
                      <div className="person-main">
                        <div>
                          <strong>{p.name}</strong>{" "}
                          <span className={`stamp ${p.active ? "stamp-met" : "stamp-unknown"}`}>
                            {p.active ? "active" : "inactive"}
                          </span>
                          {p.linked && <span className="mono muted"> · WorkOS linked</span>}
                        </div>
                        <p className="muted">
                          {p.email ? `${p.email} · ` : ""}
                          {p.access}
                        </p>
                        <p className="mono muted">{p.verifiedAt ? `verified ${p.verifiedAt.slice(0, 10)}` : "not verified yet"}</p>
                      </div>
                      <div className="person-action">
                        {data.canManage ? (
                          <label className="field-inline">
                            <span className="muted">Role</span>
                            <select
                              aria-label={`Role for ${p.name}`}
                              value={p.role}
                              disabled={savingId !== null}
                              onChange={(e) => void changeRole(p.id, e.target.value as Role)}
                            >
                              {ROLES.map((r) => (
                                <option key={r} value={r}>
                                  {r}
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : (
                          <span className="role-chip">{p.role}</span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                <div className="stack" style={{ borderTop: "1px solid var(--line)", paddingTop: "var(--space-4)" }}>
                  <h3>Invite a person</h3>
                  {me.role !== "owner" ? (
                    <p className="muted">Only an owner can invite people.</p>
                  ) : (
                    <form className="stack" onSubmit={(e) => void submitInvite(e)}>
                      {!data.invitationsEnabled && (
                        <p className="muted">
                          {data.demo
                            ? "Demo — sign in to manage people."
                            : "This household is not linked to a WorkOS organization yet, so invitations are unavailable."}
                        </p>
                      )}
                      {inviteError && (
                        <div className="banner-error" role="alert">
                          {inviteError}
                        </div>
                      )}
                      {inviteDone && (
                        <p className="notice" role="status">
                          {inviteDone}
                        </p>
                      )}
                      <div className="form-row">
                        <label className="field">
                          <span className="eyebrow">Email</span>
                          <input
                            type="email"
                            required
                            placeholder="name@example.com"
                            value={inviteEmail}
                            disabled={!data.invitationsEnabled || inviteBusy}
                            onChange={(e) => setInviteEmail(e.target.value)}
                          />
                        </label>
                        <label className="field">
                          <span className="eyebrow">Role</span>
                          <select
                            value={inviteRole}
                            disabled={!data.invitationsEnabled || inviteBusy}
                            onChange={(e) => setInviteRole(e.target.value as Role)}
                          >
                            {ROLES.map((r) => (
                              <option key={r} value={r}>
                                {r}
                              </option>
                            ))}
                          </select>
                        </label>
                        <button className="btn btn-primary" type="submit" disabled={!data.invitationsEnabled || inviteBusy}>
                          {inviteBusy ? "Sending…" : "Send invite"}
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              </section>
            </>
          )}
        </div>
      )}
    </main>
  );
}

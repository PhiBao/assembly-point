import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { MeView, PeopleView, Role } from "@shared/types";
import { api, ApiError } from "../lib/api";
import { TopBar } from "../components/TopBar";
import { RoleChip } from "../components/RoleChip";
import { Banner } from "../components/Banner";
import { RoleMatrix } from "../components/RoleMatrix";
import { Button } from "../components/Button";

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
      setData(await api.people());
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
      setData(await api.people());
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
      setInviteDone(`Invitation sent to ${res.invitation.email} for the ${res.invitation.role} role through WorkOS.`);
      setInviteEmail("");
    } catch (err) {
      setInviteError(err instanceof ApiError ? err.message : "The invitation could not be sent.");
    } finally {
      setInviteBusy(false);
    }
  }

  return (
    <>
      <TopBar context={me?.household.name}>
        {me && <RoleChip name={me.person.name} role={me.role} />}
        <Link className="quiet-link" to="/house">
          House
        </Link>
        {me && me.role !== "sitter" && (
          <>
            <Link className="quiet-link" to="/vault">
              Vault
            </Link>
            <Link className="quiet-link" to="/ask">
              Ask the house
            </Link>
          </>
        )}
        {me && (
          <button className="mini-btn" onClick={() => void signOut()}>
            Sign out
          </button>
        )}
      </TopBar>

      <main id="main-content" className="page">
        {!loaded && <p className="muted">Loading who can reach what…</p>}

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
            <div className="page-head">
              <div>
                <p className="eyebrow">People &amp; access</p>
                <h1>Who can see what in an emergency.</h1>
                <p className="muted">
                  Roles come from WorkOS organization membership. Invites are real WorkOS invitations; demo visitors can never invite or
                  change roles.
                </p>
              </div>
            </div>

            {data?.demo && <Banner tone="info">{data.note ?? "Demo — sign in to manage people."}</Banner>}
            {error && <Banner tone="error">{error}</Banner>}

            {!data && !error && <p className="muted">People are visible to owners and family members.</p>}

            {data && (
              <>
                <section className="stack section-block" aria-label="Role matrix">
                  <div className="section-rule">
                    <h2>Role matrix</h2>
                    <p className="muted">Capability rows across Owner, Family and Sitter.</p>
                  </div>
                  <div className="card table-card">
                    <RoleMatrix />
                  </div>
                </section>

                <section className="card stack section-block" aria-label="Household people">
                  <div className="section-rule">
                    <h2>{me.household.name} people</h2>
                    <p className="muted">
                      Owner · everything · Family · plan + drills · Sitter · ask + emergency card
                    </p>
                  </div>
                  <div className="people-list">
                    {data.people.map((p) => (
                      <div key={p.id} className="person">
                        <div className="person-main">
                          <div className="person-title">
                            <strong>{p.name}</strong>
                            <span className={`stamp ${p.active ? "stamp-met" : "stamp-unknown"}`}>{p.active ? "Active" : "Inactive"}</span>
                            {p.linked && <span className="mono muted">WorkOS linked</span>}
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
                              <span className="eyebrow">Role</span>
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
                            <RoleChip role={p.role} />
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </section>

                <section className="card stack section-block" aria-label="Invite a person">
                  <div className="section-rule">
                    <h2>Invite a person</h2>
                  </div>
                  {me.role !== "owner" ? (
                    <p className="muted">Only an owner can invite people or change roles.</p>
                  ) : (
                    <>
                      {!data.invitationsEnabled && (
                        <Banner tone={data.demo ? "info" : "degraded"}>
                          {data.demo
                            ? "Demo — sign in to manage people."
                            : "WorkOS invitations are unavailable: this household is not linked to a WorkOS organization yet."}
                        </Banner>
                      )}
                      {inviteError && <Banner tone="error">{inviteError}</Banner>}
                      {inviteDone && <Banner tone="info">{inviteDone}</Banner>}
                      <form className="stack" onSubmit={(e) => void submitInvite(e)}>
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
                          <Button variant="primary" type="submit" disabled={!data.invitationsEnabled || inviteBusy}>
                            {inviteBusy ? "Sending…" : "Send invite"}
                          </Button>
                        </div>
                        <p className="muted">
                          WorkOS sends the invitation. An invited person gets access only after accepting and signing in.
                        </p>
                      </form>
                    </>
                  )}
                </section>
              </>
            )}
          </div>
        )}
      </main>
    </>
  );
}

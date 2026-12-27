import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { DocumentView, DocumentsView, MeView, UploadExtraction } from "@shared/types";
import { api, ApiError } from "../lib/api";
import { TopBar } from "../components/TopBar";
import { RoleChip } from "../components/RoleChip";
import { Banner } from "../components/Banner";

const VISIBILITY_LABEL: Record<string, string> = {
  household: "Household",
  family: "Family only",
  owner_only: "Owner only",
};

function titleCase(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function ExpiryStamp({ doc }: { doc: DocumentView }) {
  if (doc.expiryState === "none") return null;
  if (doc.expiryState === "expired") return <span className="stamp stamp-unmet">Expired {doc.expiresOn}</span>;
  if (doc.expiryState === "soon") return <span className="stamp stamp-unknown">Expires {doc.expiresOn}</span>;
  return <span className="stamp stamp-met">Valid to {doc.expiresOn}</span>;
}

export function Vault() {
  const navigate = useNavigate();
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [me, setMe] = useState<MeView | null>(null);
  const [data, setData] = useState<DocumentsView | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState("home");
  const [sensitivity, setSensitivity] = useState("household");
  const [busy, setBusy] = useState(false);
  const [uploadNote, setUploadNote] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [reprocessing, setReprocessing] = useState<number | null>(null);
  const [rowMessage, setRowMessage] = useState<string | null>(null);

  async function load() {
    setError(null);
    try {
      const current = await api.me();
      setMe(current);
      if (!current) return;
      if (current.role === "sitter") {
        setData(null);
        return;
      }
      const view = await api.documents();
      setData(view);
      if (view.categories.length && !view.categories.includes(category)) setCategory(view.categories[0]);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not load the vault.");
    } finally {
      setLoaded(true);
    }
  }

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const grouped = useMemo(() => {
    const map = new Map<string, DocumentView[]>();
    for (const doc of data?.documents ?? []) {
      const arr = map.get(doc.category) ?? [];
      arr.push(doc);
      map.set(doc.category, arr);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [data]);

  async function signOut() {
    try {
      await api.logout();
    } catch {
      /* ignore */
    }
    navigate("/");
  }

  function extractionMessage(extraction: UploadExtraction): string {
    if (extraction.status === "extracted") {
      return `Stored in Box and extracted ${extraction.accepted} quote-verified fact${extraction.accepted === 1 ? "" : "s"}${
        extraction.rejected ? ` (${extraction.rejected} rejected because the quote was not in the document)` : ""
      }.`;
    }
    if (extraction.status === "no_facts") return "Stored in Box and searchable; no facts were found in the text.";
    if (extraction.status === "not_text") return extraction.warning ?? "Stored in Box for safekeeping. This file type is not parsed yet.";
    return extraction.warning ?? "Stored in Box, but facts could not be extracted. Try Reprocess.";
  }

  async function upload(e: React.FormEvent) {
    e.preventDefault();
    setUploadError(null);
    setUploadNote(null);
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setUploadError("Choose a file first.");
      return;
    }
    const form = new FormData();
    form.set("file", file);
    form.set("category", category);
    form.set("sensitivity", sensitivity);
    setBusy(true);
    try {
      const res = await api.uploadDocument(form);
      setUploadNote(`${res.document.name}: ${extractionMessage(res.extraction)}`);
      if (fileRef.current) fileRef.current.value = "";
      await load();
    } catch (err) {
      setUploadError(err instanceof ApiError ? err.message : "The upload failed.");
    } finally {
      setBusy(false);
    }
  }

  async function reprocess(doc: DocumentView) {
    setReprocessing(doc.id);
    setRowMessage(null);
    setError(null);
    try {
      const res = await api.reprocessDocument(doc.id);
      setRowMessage(`${doc.name}: ${extractionMessage(res.extraction)}`);
      await load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Reprocess failed.");
    } finally {
      setReprocessing(null);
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
            <Link className="quiet-link" to="/ask">
              Ask the house
            </Link>
            <Link className="quiet-link" to="/people">
              People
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
        {!loaded && <p className="muted">Opening the vault…</p>}

        {loaded && !me && (
          <div className="card stack">
            <h2>Sign in to open the vault.</h2>
            <div>
              <Link className="btn btn-primary" to="/">
                Go to the front door
              </Link>
            </div>
          </div>
        )}

        {loaded && me && me.role === "sitter" && (
          <div className="card stack">
            <p className="eyebrow">Vault</p>
            <h1>The vault stays with Maya and Dev.</h1>
            <p className="muted">Sitters can ask the house questions and see the sitter emergency card, but not the document vault.</p>
            <div className="row" style={{ justifyContent: "flex-start" }}>
              <Link className="btn btn-primary" to="/ask">
                Ask the house
              </Link>
              <Link className="btn btn-secondary" to="/card">
                Open the emergency card
              </Link>
            </div>
          </div>
        )}

        {loaded && me && me.role !== "sitter" && (
          <div className="stack">
            <div className="page-head">
              <div>
                <p className="eyebrow">Vault</p>
                <h1>Every document the house depends on.</h1>
                <p className="muted">
                  Stored in your Box · <span className="mono">Assembly Point/Vault</span> — files stay in Box; text is extracted into
                  quote-verified facts and search chunks.
                </p>
              </div>
            </div>

            {me.isDemo && <Banner tone="info">Demo view — uploads go into the synthetic Alvarez House vault and can be reset by the operator.</Banner>}
            {error && <Banner tone="error">{error}</Banner>}
            {rowMessage && <Banner tone="info">{rowMessage}</Banner>}

            <section className="card stack upload-card" aria-label="Upload a document">
              <div className="section-rule">
                <h2>Add a document</h2>
                <p className="muted">
                  Text, markdown, HTML, JSON, CSV up to 1 MB — parsed, extracted and searchable. PDFs and images up to 1 MB are kept for
                  safekeeping without parsing. Nothing is deleted from Box.
                </p>
              </div>
              <form className="stack" onSubmit={(e) => void upload(e)}>
                {uploadError && <Banner tone="error">{uploadError}</Banner>}
                {uploadNote && <Banner tone="info">{uploadNote}</Banner>}
                <div className="upload-box form-row">
                  <label className="field upload-file">
                    <span className="eyebrow">Document file</span>
                    <input
                      ref={fileRef}
                      type="file"
                      disabled={busy}
                      accept=".md,.txt,.html,.htm,.json,.csv,.pdf,.png,.jpg,.jpeg,.webp"
                      aria-label="Document file"
                    />
                  </label>
                  <label className="field">
                    <span className="eyebrow">Category</span>
                    <select value={category} disabled={busy} onChange={(e) => setCategory(e.target.value)} aria-label="Category">
                      {(data?.categories ?? ["insurance", "medical", "school", "pets", "identity", "contacts", "utilities", "home", "other"]).map((c) => (
                        <option key={c} value={c}>
                          {titleCase(c)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="field">
                    <span className="eyebrow">Visibility</span>
                    <select value={sensitivity} disabled={busy} onChange={(e) => setSensitivity(e.target.value)} aria-label="Visibility">
                      <option value="household">Household (everyone incl. sitter Q&amp;A)</option>
                      <option value="family">Family only (owner + family)</option>
                      {me.role === "owner" && <option value="owner_only">Owner only</option>}
                    </select>
                  </label>
                  <button className="btn btn-primary" type="submit" disabled={busy}>
                    {busy ? "Uploading & extracting…" : "Upload document"}
                  </button>
                </div>
              </form>
            </section>

            {!data && !error && <p className="muted">Loading documents…</p>}

            {data && data.documents.length === 0 && (
              <div className="card stack">
                <h3>The vault is empty.</h3>
                <p className="muted">Add a text document above to see facts extracted and searchable.</p>
              </div>
            )}

            {grouped.map(([group, docs]) => (
              <section key={group} className="stack vault-group" aria-label={`${titleCase(group)} documents`}>
                <div className="section-rule">
                  <h2>{titleCase(group)}</h2>
                  <span className="mono muted">
                    {docs.length} document{docs.length === 1 ? "" : "s"}
                  </span>
                </div>
                <div className="card vault-list">
                  {docs.map((doc) => (
                    <article key={doc.id} className="vault-row vault-doc">
                      <div className="vault-main">
                        <h3 className="vault-name">{doc.name}</h3>
                        <div className="chip-row">
                          <span className="stamp stamp-visibility">{VISIBILITY_LABEL[doc.sensitivity] ?? doc.sensitivity}</span>
                          <span className={`stamp ${doc.status === "parsed" ? "stamp-met" : "stamp-unknown"}`}>
                            {doc.status === "parsed" ? "Facts ready" : "Stored — facts not extracted yet"}
                          </span>
                          <ExpiryStamp doc={doc} />
                        </div>
                        <p className="muted">
                          {doc.factCount} fact{doc.factCount === 1 ? "" : "s"} · {doc.source} · added by {doc.uploadedBy ?? "—"} on {doc.createdAt.slice(0, 10)}
                        </p>
                        <p className="mono muted vault-box-id">
                          Box file {doc.boxFileId ?? "—"} · {doc.mime}
                        </p>
                        {!doc.hasText && (
                          <p className="muted">
                            {doc.mime === "application/pdf" || doc.mime.startsWith("image/")
                              ? "Stored — facts not extracted yet. PDFs and images are kept for safekeeping, not parsed."
                              : "No readable text was found in this file."}
                          </p>
                        )}
                      </div>
                      <div className="vault-actions">
                        <a className="btn btn-secondary" href={`/api/documents/${doc.id}/download`}>
                          Download
                        </a>
                        {doc.canReprocess ? (
                          <button className="btn btn-secondary" disabled={reprocessing !== null} onClick={() => void reprocess(doc)}>
                            {reprocessing === doc.id ? "Reprocessing…" : "Reprocess"}
                          </button>
                        ) : (
                          <button className="btn btn-secondary" disabled title="Seeded, generated, or unparsed documents can't be reprocessed.">
                            Reprocess
                          </button>
                        )}
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            ))}
          </div>
        )}
      </main>
    </>
  );
}

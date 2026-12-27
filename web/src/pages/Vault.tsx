import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import type { DocumentView, DocumentsView, MeView, UploadExtraction } from "@shared/types";
import { api, ApiError } from "../lib/api";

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
      return `Stored in Box and extracted ${extraction.accepted} quote-verified fact${extraction.accepted === 1 ? "" : "s"}${extraction.rejected ? ` (${extraction.rejected} rejected because the quote was not in the document)` : ""}.`;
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
          {me && me.role !== "sitter" && (
            <Link className="nav-link" to="/people">
              People
            </Link>
          )}
          <button className="mini-btn" onClick={() => void signOut()}>
            Sign out
          </button>
        </div>
      </div>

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
          <div>
            <Link className="btn btn-secondary" to="/house">
              Back to the house
            </Link>
          </div>
        </div>
      )}

      {loaded && me && me.role !== "sitter" && (
        <div className="stack">
          <div>
            <p className="eyebrow">Vault</p>
            <h1>Every document the house depends on.</h1>
            <p className="muted">
              Files live in Box under <span className="mono">Assembly Point/Vault/&lt;category&gt;</span>. Text documents get quote-verified
              facts and search chunks; PDFs and images are kept safe but not parsed.
            </p>
          </div>

          {me.isDemo && (
            <p className="notice" role="status">
              Demo view — uploads go into the synthetic Alvarez House vault and can be reset by the operator.
            </p>
          )}
          {error && (
            <div className="banner-error" role="alert">
              {error}
            </div>
          )}

          <section className="card stack" aria-label="Upload a document">
            <h3>Add a document</h3>
            <form className="stack" onSubmit={(e) => void upload(e)}>
              {uploadError && (
                <div className="banner-error" role="alert">
                  {uploadError}
                </div>
              )}
              {uploadNote && (
                <p className="notice" role="status">
                  {uploadNote}
                </p>
              )}
              <div className="form-row">
                <label className="field">
                  <span className="eyebrow">File</span>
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
              <p className="muted">
                Up to 1 MB. Text formats (.md, .txt, .html, .json, .csv) are parsed and extracted; PDFs and images are stored for safekeeping
                without parsing. Nothing is deleted from Box.
              </p>
            </form>
          </section>

          {rowMessage && (
            <p className="notice" role="status">
              {rowMessage}
            </p>
          )}

          {!data && !error && <p className="muted">Loading documents…</p>}

          {data && data.documents.length === 0 && (
            <div className="card stack">
              <h3>The vault is empty.</h3>
              <p className="muted">Upload a text document above to see facts extracted and searchable.</p>
            </div>
          )}

          {grouped.map(([group, docs]) => (
            <section key={group} className="stack" aria-label={`${titleCase(group)} documents`}>
              <h3>{titleCase(group)}</h3>
              <div className="vault-grid">
                {docs.map((doc) => (
                  <article key={doc.id} className="card stack vault-doc">
                    <div className="row" style={{ alignItems: "flex-start" }}>
                      <div>
                        <h3 style={{ overflowWrap: "anywhere" }}>{doc.name}</h3>
                        <p className="mono muted">
                          Box file {doc.boxFileId ?? "—"} · {doc.mime}
                        </p>
                      </div>
                      <div className="row" style={{ gap: 6, justifyContent: "flex-end" }}>
                        <span className="stamp stamp-visibility">{VISIBILITY_LABEL[doc.sensitivity] ?? doc.sensitivity}</span>
                        <span className={`stamp ${doc.status === "parsed" ? "stamp-met" : "stamp-unknown"}`}>
                          {doc.status === "parsed" ? "Facts ready" : "Needs facts"}
                        </span>
                        <ExpiryStamp doc={doc} />
                      </div>
                    </div>
                    <p className="muted">
                      {doc.factCount} fact{doc.factCount === 1 ? "" : "s"} · {doc.source} · added by {doc.uploadedBy ?? "—"} on{" "}
                      {doc.createdAt.slice(0, 10)}
                    </p>
                    {!doc.hasText && (
                      <p className="muted">
                        {doc.mime === "application/pdf" || doc.mime.startsWith("image/")
                          ? "PDFs and images are kept for safekeeping but are not parsed yet; no facts were extracted."
                          : "No readable text was found in this file."}
                      </p>
                    )}
                    <div className="row">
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
  );
}

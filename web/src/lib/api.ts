import type { ArtifactView, AskResponse, CardView, ConflictView, DocumentsView, DrillCatalogEntry, DrillRunSummaryView, DrillRunView, FactView, FactsView, HouseholdView, MeView, PeopleView, ProofView, QuestionView, Role, Sensitivity, UploadResult } from "@shared/types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

let csrfToken: string | null = null;

async function fetchCsrfToken(): Promise<string> {
  let res: Response;
  try {
    res = await fetch("/api/csrf", { credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "network_error", "Could not reach the house. Check your connection and try again.");
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* ignore */
  }
  if (!res.ok || typeof data?.csrfToken !== "string") {
    throw new ApiError(res.status, data?.error?.code ?? "csrf_unavailable", "Could not start a secure session. Refresh the page and try again.");
  }
  const token = String(data.csrfToken);
  csrfToken = token;
  return token;
}

async function request<T>(path: string, init: RequestInit & { retryCsrf?: boolean } = {}): Promise<T> {
  const method = (init.method ?? "GET").toUpperCase();
  const mutating = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
  const headers = new Headers(init.headers ?? {});
  if (init.body !== undefined && !(init.body instanceof FormData) && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  if (mutating) {
    headers.set("x-csrf-token", csrfToken ?? (await fetchCsrfToken()));
  }
  let res: Response;
  try {
    res = await fetch(path, { ...init, headers, credentials: "same-origin" });
  } catch {
    throw new ApiError(0, "network_error", "Could not reach the house. Check your connection and try again.");
  }
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON response */
  }
  if (!res.ok) {
    const code = data?.error?.code ?? `http_${res.status}`;
    const message = data?.error?.message ?? "Something went wrong. Please try again.";
    if (res.status === 403 && code === "csrf_invalid" && mutating && init.retryCsrf !== false) {
      csrfToken = null;
      await fetchCsrfToken();
      return request<T>(path, { ...init, retryCsrf: false });
    }
    throw new ApiError(res.status, code, message);
  }
  return data as T;
}

export const api = {
  health: () => request<{ ok: boolean; commit: string }>("/api/health"),
  csrf: () => fetchCsrfToken(),
  me: async (): Promise<MeView | null> => {
    try {
      return await request<MeView>("/api/me");
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) return null;
      throw e;
    }
  },
  household: () => request<HouseholdView>("/api/household"),
  proof: () => request<ProofView>("/api/proof"),
  card: () => request<CardView>("/api/card"),
  drills: () => request<{ drills: DrillCatalogEntry[] }>("/api/drills"),
  runDrill: (key: string) => request<DrillRunView>(`/api/drills/${encodeURIComponent(key)}/run`, { method: "POST" }),
  latestRun: (key: string) => request<DrillRunView>(`/api/drills/${encodeURIComponent(key)}/latest`),
  demoSession: (view: "owner" | "sitter") =>
    request<{ ok: true; view: string; role: Role; household: { id: number; name: string }; person: { id: number; name: string } }>(
      "/api/demo/session",
      { method: "POST", body: JSON.stringify({ view }) },
    ),
  demoExit: () => request<{ ok: true }>("/api/demo/exit", { method: "POST" }),
  activateSitter: () =>
    request<{ alreadyActive?: boolean; person: { id: number; name: string; role: Role; active: boolean }; record?: { documentId: number; name: string; boxFileId: string | null } }>(
      "/api/demo/people/activate-sitter",
      { method: "POST", body: JSON.stringify({}) },
    ),
  generateDrillReport: (drillKey: string, runId?: number) =>
    request<{ ok: true; artifact: ArtifactView; boxFiles: { markdown: { id: string; name: string }; json: { id: string; name: string } }; summary: DrillRunSummaryView }>(
      "/api/artifacts/drill-report",
      { method: "POST", body: JSON.stringify({ drill_key: drillKey, ...(runId ? { run_id: runId } : {}) }) },
    ),
  artifacts: () => request<{ artifacts: ArtifactView[] }>("/api/artifacts"),
  askText: (text: string, tts = false) => request<AskResponse>("/api/ask", { method: "POST", body: JSON.stringify({ text, tts }) }),
  askAudio: (blob: Blob, durationMs: number, tts = false) => {
    const form = new FormData();
    form.set("audio", blob, "question.webm");
    form.set("durationMs", String(durationMs));
    if (tts) form.set("tts", "1");
    return request<AskResponse>("/api/ask", { method: "POST", body: form });
  },
  questions: () => request<{ questions: QuestionView[]; open: number }>("/api/questions"),
  answerQuestion: (id: number, input: { text: string; visibility?: Sensitivity }) =>
    request<{
      ok: true;
      question: QuestionView;
      fact: { id: number; subject: string; predicate: string; value: string; sensitivity: Sensitivity; verifiedAt: string; documentName: string; boxFileId: string | null };
      record: { documentId: number; name: string; boxFileId: string | null };
    }>(`/api/questions/${id}/answer`, { method: "POST", body: JSON.stringify(input) }),
  answerArtifactUrl: (id: number) => `/api/artifacts/${id}/download`,
  transcribeAudio: (blob: Blob, durationMs: number) => {
    const form = new FormData();
    form.set("audio", blob, "answer.webm");
    form.set("durationMs", String(durationMs));
    return request<{ ok: true; transcript: string; ms?: number; durationSeconds?: number }>("/api/voice/transcribe", { method: "POST", body: form });
  },
  speakText: async (text: string): Promise<Blob> => {
    const doPost = async (): Promise<Response> => {
      const headers = new Headers({ "content-type": "application/json", "x-csrf-token": csrfToken ?? (await fetchCsrfToken()) });
      return fetch("/api/voice/speak", { method: "POST", headers, body: JSON.stringify({ text }), credentials: "same-origin" });
    };
    let res: Response;
    try {
      res = await doPost();
    } catch {
      throw new ApiError(0, "network_error", "Could not reach the house's voice.");
    }
    if (res.status === 403) {
      csrfToken = null;
      await fetchCsrfToken();
      res = await doPost();
    }
    if (!res.ok) {
      let data: any = null;
      try {
        data = await res.json();
      } catch {
        /* ignore */
      }
      throw new ApiError(res.status, data?.error?.code ?? `http_${res.status}`, data?.error?.message ?? "Voice playback failed.");
    }
    return res.blob();
  },
  artifactDownloadUrl: (id: number) => `/api/artifacts/${id}/download`,
  logout: () => request<{ ok: true }>("/auth/logout", { method: "POST" }),
  documents: () => request<DocumentsView>("/api/documents"),
  uploadDocument: (form: FormData) => request<UploadResult>("/api/documents", { method: "POST", body: form }),
  reprocessDocument: (id: number) => request<UploadResult & { ok: true }>(`/api/documents/${id}/reprocess`, { method: "POST" }),
  documentDownloadUrl: (id: number) => `/api/documents/${id}/download`,
  facts: () => request<FactsView>("/api/facts"),
  addFact: (input: {
    subject: string;
    predicate: string;
    value: string;
    quote?: string;
    category?: string;
    sensitivity?: Sensitivity;
    expiresOn?: string;
    sourceKind?: "text" | "voice" | "owner";
  }) =>
    request<{ ok: true; fact: FactView | null; conflicts: ConflictView[]; indexed: boolean }>("/api/facts", {
      method: "POST",
      body: JSON.stringify(input),
    }),
  resolveConflict: (factId: number, conflictId: number) =>
    request<{
      conflict: { id: number; status: string; resolvedFactId: number | null };
      winningFact: { id: number; subject: string; predicate: string; value: string };
      supersededIds: number[];
      record: { documentId: number; name: string; boxFileId: string | null };
    }>(`/api/facts/${factId}/resolve-conflict`, { method: "POST", body: JSON.stringify({ conflictId }) }),
  verifyFact: (factId: number, expiresOn?: string) =>
    request<{ fact: { id: number; subject: string; predicate: string; value: string; verifiedAt: string; expiresOn: string | null }; record: { documentId: number; name: string; boxFileId: string | null } }>(
      `/api/facts/${factId}/verify`,
      { method: "POST", body: JSON.stringify(expiresOn ? { expiresOn } : {}) },
    ),
  verifyDocument: (docId: number, expiresOn?: string) =>
    request<{ ok: true; document: { id: number; name: string; expiresOn: string | null }; record: { documentId: number; name: string; boxFileId: string | null } }>(
      `/api/documents/${docId}/verify`,
      { method: "POST", body: JSON.stringify(expiresOn ? { expiresOn } : {}) },
    ),
  people: () => request<PeopleView>("/api/people"),
  invite: (email: string, role: Role) =>
    request<{ ok: true; invitation: { id: string; email: string; role: Role; state: string; expiresAt: string | null } }>(
      "/api/people/invite",
      { method: "POST", body: JSON.stringify({ email, role }) },
    ),
  changeRole: (personId: number, role: Role) =>
    request<{ ok: true; person: { id: number; name: string; role: Role }; previousRole: Role }>(
      `/api/people/${personId}/role`,
      { method: "PATCH", body: JSON.stringify({ role }) },
    ),
};

import { describe, expect, it } from "vitest";
import type { Hono } from "hono";
import { createApp, createContext, type AppContext } from "../server/src/app";
import { parseConfig } from "../server/src/config";
import { openDb, setSetting, type Db } from "../server/src/db";
import type { AppEnv } from "../server/src/auth/middleware";
import type { BoxService } from "../server/src/services/box";
import type { PineconeService } from "../server/src/services/pinecone";
import type { WorkOsAuth, WorkOsIdentity } from "../server/src/auth/workos";
import type { DeepgramService } from "../server/src/services/deepgram";
import { DeepgramError } from "../server/src/services/deepgram";
import { detectConflicts, insertDocument, insertFact, listDocuments, listFacts, listOpenConflicts } from "../server/src/services/facts";
import { chunkDocumentText, docChunkId } from "../server/src/services/retrieval";
import { classifySafety, queryTokens } from "../server/src/services/ask";
import { MAX_AUDIO_BYTES, SAFE_REFUSAL_MEDICAL_LEGAL } from "../shared/src/constants";

const APP_URL = "http://localhost:8080";
const GEN = "gen1";

class TestPinecone {
  upserts: Array<{ namespace: string; records: any[] }> = [];
  scoreOverride: number | null = null;
  tamperText = false;
  failSearch = false;
  calls = 0;
  constructor(private readonly db: Db) {}
  async upsertDocuments(namespace: string, records: any[]) {
    this.upserts.push({ namespace, records });
    return { upserted: records.length };
  }
  async searchDocuments(namespace: string, query: string, opts: any = {}) {
    this.calls += 1;
    if (this.failSearch) throw new Error("pinecone down");
    if (namespace !== "docs") return [];
    const qTokens = queryTokens(query);
    const hh = this.db.get<{ generation: string }>("SELECT generation FROM households WHERE id = 1")!;
    const chunks: any[] = [];
    for (const d of listDocuments(this.db, 1)) {
      for (const [i, text] of chunkDocumentText(d.extracted_text ?? "").entries()) {
        const lower = text.toLowerCase();
        const hits = qTokens.filter((t) => lower.includes(t)).length;
        const baseScore = hits > 0 ? 0.35 + (0.55 * hits) / Math.max(qTokens.length, 1) : 0;
        chunks.push({
          id: docChunkId(d.id, i),
          score: this.scoreOverride !== null ? this.scoreOverride : baseScore,
          text: this.tamperText && i === 0 ? "This sentence does not appear in any Box document at all." : text,
          metadata: {
            household_id: d.household_id,
            generation: hh.generation,
            sensitivity: d.sensitivity,
            doc_id: String(d.id),
            doc_name: d.name,
            category: d.category,
            kind: d.source === "record" ? "record" : "doc",
          },
        });
      }
    }
    return chunks
      .filter((c) => c.score > 0 && (!opts?.postFilter || opts.postFilter(c)))
      .sort((a, b) => b.score - a.score)
      .slice(0, opts?.topK ?? 5);
  }
  recordsIn(namespace: string) {
    return this.upserts.filter((u) => u.namespace === namespace).flatMap((u) => u.records);
  }
}

class FakeBox {
  files = new Map<string, { name: string; bytes: Buffer }>();
  uploads: Array<{ parent: string; name: string; mime: string }> = [];
  failUpload = false;
  private nextFile = 1;
  async ensureBaseFolders() {
    return { rootId: "root", vaultId: "vault", recordsId: "records-folder", drillsId: "drills-folder", cardsId: "cards-folder" };
  }
  async ensureFolder(name: string, parentId: string) {
    return { id: `${parentId}/${name}`, name, type: "folder" };
  }
  async uploadFile(parentId: string, name: string, bytes: Uint8Array, mime: string) {
    if (this.failUpload) throw new Error("box down");
    const id = `file_rec_${this.nextFile++}`;
    this.files.set(id, { name, bytes: Buffer.from(bytes) });
    this.uploads.push({ parent: parentId, name, mime });
    return { id, name };
  }
  async downloadFile(fileId: string) {
    const f = this.files.get(fileId);
    if (!f) throw new Error("not found");
    return { bytes: new Uint8Array(f.bytes), contentType: "text/plain" };
  }
}

class FakeJev {
  calls = 0;
  fail = false;
  supported = 0.96;
  answersQuestion = 0.94;
  prefer: string[] = [];
  overrideAnswers: Record<string, number> | null = null;
  lastState = "";
  async ask(state: string, questions: Record<string, any>) {
    this.calls += 1;
    this.lastState = state;
    if (this.fail) throw new Error("jev down");
    if (this.overrideAnswers) return { model: "fake-jev", answers: { ...this.overrideAnswers }, ms: 3 };
    const lines = state.split("\n").filter((l) => /^\[c\d+\]/.test(l));
    const anyMatch = this.prefer.length > 0 && lines.some((line) => this.prefer.some((p) => line.toLowerCase().includes(p.toLowerCase())));
    const answers: Record<string, number> = {
      supported: anyMatch ? this.supported : Math.min(this.supported, 0.2),
      answers_question: anyMatch ? this.answersQuestion : Math.min(this.answersQuestion, 0.2),
    };
    lines.forEach((line, i) => {
      answers[`c${i}`] = this.prefer.some((p) => line.toLowerCase().includes(p.toLowerCase())) ? 0.93 : 0.08;
    });
    for (const key of Object.keys(questions)) if (!(key in answers)) answers[key] = 0.05;
    return { model: "fake-jev", answers, ms: 3 };
  }
}

class FakeDeepgram {
  transcript = "Can Milo have cheese?";
  transcribeCalls: Array<{ bytes: number; mime: string }> = [];
  speakCalls: string[] = [];
  failTranscribe = false;
  failSpeak = false;
  async transcribe(audio: Uint8Array, contentType: string) {
    if (this.failTranscribe) throw new DeepgramError("upstream 502");
    this.transcribeCalls.push({ bytes: audio.byteLength, mime: contentType });
    return { transcript: this.transcript, ms: 110, durationSeconds: 2.4 };
  }
  async speak(text: string) {
    if (this.failSpeak) throw new DeepgramError("down");
    this.speakCalls.push(text);
    return { audio: new Uint8Array(Buffer.from("MP3DATA")), contentType: "audio/mpeg", ms: 60 };
  }
}

class FakeWorkOs {
  enabled = true;
  configuredOrganizationId = "org_demo";
  orgNames: Record<string, string> = { org_other: "Other House" };
  sessionIdentity: WorkOsIdentity | null = null;
  async getOrganizationName(orgId: string) {
    return this.orgNames[orgId] ?? null;
  }
  async authenticateSession(sealed: string) {
    return sealed === "sealed-test" ? this.sessionIdentity : null;
  }
  async getAuthorizationUrl() {
    return { url: "https://api.workos.com/x", state: "st", codeVerifier: "ver" };
  }
  async exchangeCode() {
    throw new Error("not used");
  }
  async sendInvitation() {
    throw new Error("not used");
  }
  async updateMembershipRole() {
    throw new Error("not used");
  }
  async revokeSession() {}
}

class Jar {
  cookies = new Map<string, string>();
  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
  }
  set(name: string, value: string) {
    this.cookies.set(name, value);
  }
  apply(res: Response) {
    const list: string[] = typeof (res.headers as any).getSetCookie === "function" ? (res.headers as any).getSetCookie() : [];
    for (const raw of list) {
      const [pair, ...attrs] = raw.split(";");
      const idx = pair.indexOf("=");
      if (idx < 0) continue;
      const name = pair.slice(0, idx).trim();
      const value = pair.slice(idx + 1).trim();
      const deleted = value === "" || attrs.some((a) => /^\s*max-age=0\s*$/i.test(a));
      if (deleted) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}

function seedDb(): Db {
  const db = openDb(":memory:");
  const now = "2026-12-27T00:00:00.000Z";
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (1, ?, 1, ?, ?)", "The Alvarez House", GEN, now);
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (2, ?, 0, ?, ?)", "Other House", "gen2", now);
  for (const [name, email, role, active] of [
    ["Maya Alvarez", "maya@alvarez.example", "owner", 1],
    ["Dev Alvarez", "dev@alvarez.example", "family", 1],
    ["Jules", "jules@alvarez.example", "sitter", 0],
  ] as const) {
    db.run("INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (1, ?, ?, ?, ?, ?, ?)", name, email, role, active, now, now);
  }
  db.run("INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (2, 'Dana Owner', 'dana@other.example', 'owner', 1, ?, ?)", now, now);
  const docs: Array<{ name: string; category: string; sensitivity: "household" | "family" | "owner_only"; box: string; text: string }> = [
    {
      name: "vet-record-milo.md",
      category: "pets",
      sensitivity: "household",
      box: "file_vet",
      text: "# Cedar Grove Animal Hospital — Patient Record\nPatient: Milo Alvarez (dog)\nRabies vaccination: given 2025-08-14; valid 3 years; expires 2027-08-14.\nDiet: no dairy.\nEmergency vet: Night Owl Animal Hospital — (555) 010-9111",
    },
    {
      name: "house-notes.md",
      category: "home",
      sensitivity: "household",
      box: "file_notes",
      text: "# House notes\n- Wi-Fi: network \"Juniper-3\"; guest password \"cocoa-42\"\n- Alarm: keypad code \"0420\"; disarm within 30 seconds.\n- Water main shutoff: front yard, left of the porch, under the blue valve cover.",
    },
    {
      name: "medication-list.md",
      category: "medical",
      sensitivity: "family",
      box: "file_meds",
      text: "# Medication list — Dev Alvarez\nLevothyroxine 50 mcg — one tablet every morning.\nRefrigeration: no refrigeration needed.",
    },
    {
      name: "passport-maya.md",
      category: "identity",
      sensitivity: "owner_only",
      box: "file_passport",
      text: "# Passport detail sheet — Maya Alvarez\nPassport number: X00000000\nExpires: 2027-04-15",
    },
    {
      name: "family-secret.md",
      category: "home",
      sensitivity: "family",
      box: "file_family_secret",
      text: "# Family finance\nBank contact line: (555) 010-9999.\nFamily code: JUNIPER-SECRET.",
    },
  ];
  for (const d of docs) {
    insertDocument(db, {
      householdId: 1,
      boxFileId: d.box,
      name: d.name,
      category: d.category,
      sensitivity: d.sensitivity,
      mime: "text/markdown",
      sha256: `sha-${d.name}`,
      extractedText: d.text,
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
  }
  setSetting(db, "box.records_id", "records-folder");
  return db;
}

function setup(rateOverrides: Record<string, string> = {}) {
  const config = parseConfig({
    APP_URL,
    SESSION_SECRET: "test-session-secret-0123456789abcdef",
    WORKOS_COOKIE_PASSWORD: "test-cookie-password-0123456789abcdef",
    WORKOS_CLIENT_ID: "client_test",
    WORKOS_ORGANIZATION_ID: "org_demo",
    WORKOS_CONNECTION_ID: "conn_workos",
    WORKOS_REDIRECT_URI: `${APP_URL}/auth/callback`,
    DEMO_MODE: "1",
    DATA_DIR: "./data-test-unused",
    ...rateOverrides,
  });
  const db = seedDb();
  const fake = new FakeWorkOs();
  const ctx: AppContext = createContext(config, { db, workos: fake as unknown as WorkOsAuth });
  const box = new FakeBox();
  const pinecone = new TestPinecone(db);
  const jev = new FakeJev();
  const deepgram = new FakeDeepgram();
  ctx.box = box as unknown as BoxService;
  ctx.pinecone = pinecone as unknown as PineconeService;
  ctx.jev = jev as any;
  ctx.deepgram = deepgram as unknown as DeepgramService;
  const app: Hono<AppEnv> = createApp(ctx);
  return { app, ctx, db, box, pinecone, jev, deepgram, fake };
}

async function csrf(app: Hono<AppEnv>, jar: Jar): Promise<string> {
  const res = await app.request("/api/csrf", { headers: jar.cookies.size ? { cookie: jar.header() } : {} });
  jar.apply(res);
  return ((await res.json()) as any).csrfToken;
}

async function call(app: Hono<AppEnv>, jar: Jar, method: string, path: string, opts: { json?: unknown; form?: FormData; headers?: Record<string, string>; origin?: string | null; csrf?: string | null } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (method !== "GET") {
    if (opts.origin !== null) headers.origin = opts.origin ?? APP_URL;
    const token = opts.csrf === undefined ? await csrf(app, jar) : opts.csrf;
    if (token) headers["x-csrf-token"] = token;
  }
  if (opts.json !== undefined) headers["content-type"] = "application/json";
  if (jar.cookies.size) headers.cookie = jar.header();
  const res = await app.request(path, { method, headers, body: opts.form ?? (opts.json !== undefined ? JSON.stringify(opts.json) : undefined) });
  jar.apply(res);
  return res;
}

async function demoJar(app: Hono<AppEnv>, view: "owner" | "sitter") {
  const jar = new Jar();
  const res = await call(app, jar, "POST", "/api/demo/session", { json: { view } });
  expect(res.status).toBe(200);
  return jar;
}

async function workosJar(app: Hono<AppEnv>, fake: FakeWorkOs, input: { id: string; email: string; name: string; org: string; role: "owner" | "family" | "sitter" }) {
  fake.sessionIdentity = {
    sessionId: `session_${input.id}`,
    user: { id: input.id, email: input.email, name: input.name },
    organizationId: input.org,
    roleSlug: input.role,
  };
  const jar = new Jar();
  jar.set("ap_workos", "sealed-test");
  expect((await call(app, jar, "GET", "/api/me")).status).toBe(200);
  return jar;
}

const familyJar = (app: Hono<AppEnv>, fake: FakeWorkOs) =>
  workosJar(app, fake, { id: "user_dev", email: "dev@alvarez.example", name: "Dev Alvarez", org: "org_demo", role: "family" });

function questionCount(db: Db): number {
  return db.get<{ n: number }>("SELECT COUNT(*) AS n FROM questions WHERE household_id = 1")!.n;
}

describe("T17 ask the house — grounded answers with verified citations", () => {
  it("answers from the top Box chunk with an extractive sentence and verified citation (sitter: Milo cheese)", async () => {
    const { app, db, jev } = setup();
    const sitter = await demoJar(app, "sitter");
    jev.prefer = ["no dairy"];
    const res = await call(app, sitter, "POST", "/api/ask", { json: { text: "Can Milo have cheese?" } });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe("answered");
    expect(body.kind).toBeUndefined();
    expect(body.question).toBe("Can Milo have cheese?");
    expect(body.answer).toBe("From the house's book: “Diet: no dairy.”");
    expect(body.citation).toMatchObject({
      documentId: 1,
      documentName: "vet-record-milo.md",
      boxFileId: "file_vet",
      quote: "Diet: no dairy.",
      quoteVerified: true,
      jev: { supported: 0.96, answers_question: 0.94 },
    });
    expect(body.citation.pineconeScore).toBeGreaterThanOrEqual(0.35);
    expect(typeof body.ms).toBe("number");
    expect(body.questionId).toBeNull();
    expect(questionCount(db)).toBe(0);
    expect(jev.lastState).toContain("Can Milo have cheese?");
    expect(jev.lastState).toContain("[c");
    const audit = db.get<any>("SELECT * FROM audit_events WHERE action = 'ask.answered' ORDER BY id DESC LIMIT 1");
    expect(audit).toMatchObject({ actor_role: "sitter", target: "1" });
    expect(audit.meta_json).not.toContain("cheese");
  });

  it("answers family/owner with role-visible family and owner-only documents", async () => {
    const { app, fake, jev } = setup();
    const family = await familyJar(app, fake);
    jev.prefer = ["refrigeration"];
    const fam = (await (await call(app, family, "POST", "/api/ask", { json: { text: "What medication does Dev take?" } })).json()) as any;
    expect(fam.status).toBe("answered");
    expect(fam.citation.documentName).toBe("medication-list.md");
    expect(fam.citation.quote).toBe("Refrigeration: no refrigeration needed.");
    expect(fam.citation.quoteVerified).toBe(true);

    const owner = await demoJar(app, "owner");
    jev.prefer = ["passport number"];
    const own = (await (await call(app, owner, "POST", "/api/ask", { json: { text: "What is Maya's passport number?" } })).json()) as any;
    expect(own.status).toBe("answered");
    expect(own.citation.documentName).toBe("passport-maya.md");
    expect(own.citation.quote).toBe("Passport number: X00000000");
  });
});

describe("T17 role visibility and refusals", () => {
  it("sitter and family cannot retrieve hidden documents and refusals never leak their contents", async () => {
    const { app, db, fake, jev } = setup();
    const sitter = await demoJar(app, "sitter");
    const s1 = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "What is the family code?" } })).json()) as any;
    expect(s1.status).toBe("refused");
    expect(s1.kind).toBe("unknown");
    expect(s1.citation).toBeNull();
    expect(s1.answer).toBe("Not in the house's book — I've asked Maya. I won't guess.");
    expect(s1.questionId).toEqual(expect.any(Number));
    const s1Json = JSON.stringify(s1);
    expect(s1Json).not.toContain("JUNIPER-SECRET");
    expect(s1Json).not.toContain("010-9999");
    expect(s1Json).not.toContain("family-secret");
    const callsAfterS1 = jev.calls; // sitter may hit a visible household chunk ("code" in keypad code); Jev refused it

    const s2 = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "What is Maya's passport number?" } })).json()) as any;
    expect(s2.status).toBe("refused");
    expect(JSON.stringify(s2)).not.toMatch(/X00000000|passport-maya|2027-04-15/);
    expect(jev.calls).toBe(callsAfterS1); // no visible match → Jev not called

    const family = await familyJar(app, fake);
    const fHidden = (await (await call(app, family, "POST", "/api/ask", { json: { text: "What is Maya's passport number?" } })).json()) as any;
    expect(fHidden.status).toBe("refused");
    expect(JSON.stringify(fHidden)).not.toMatch(/X00000000|passport-maya|2027-04-15/);
    expect(jev.calls).toBe(callsAfterS1);
    // Family can retrieve family-visible documents.
    jev.prefer = ["family code"];
    const fOk = (await (await call(app, family, "POST", "/api/ask", { json: { text: "What is the family code?" } })).json()) as any;
    expect(fOk.status).toBe("answered");
    expect(fOk.citation.documentName).toBe("family-secret.md");
    expect(fOk.citation.quote).toBe("Family code: JUNIPER-SECRET.");

    // Logged questions record the role and asker person (Jules for demo sitter).
    const rows = db.all<any>("SELECT * FROM questions WHERE household_id = 1 ORDER BY id");
    expect(rows.length).toBeGreaterThanOrEqual(2);
    const julesQ = rows.find((q) => q.text === "What is the family code?")!;
    expect(julesQ.asked_by_role).toBe("sitter");
    expect(julesQ.asked_by_person_id).toBe(3);
    expect(julesQ.status).toBe("open");
  });

  it("refuses + logs open questions for no match, low retrieval score, tampered citation and low Jev support", async () => {
    const { app, db, pinecone, jev } = setup();
    const sitter = await demoJar(app, "sitter");

    const gates = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where are the extra baby gates?" } })).json()) as any;
    expect(gates.status).toBe("refused");
    expect(gates.kind).toBe("unknown");
    expect(gates.questionId).toEqual(expect.any(Number));
    expect(questionCount(db)).toBe(1);
    const gatesAgain = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where are the extra baby gates?" } })).json()) as any;
    expect(gatesAgain.questionId).toBe(gates.questionId);
    expect(questionCount(db)).toBe(1); // same open question reused
    expect(db.get<any>("SELECT * FROM audit_events WHERE action = 'ask.refused' ORDER BY id DESC LIMIT 1").meta_json).toContain("no_match");

    // Low retrieval score (< 0.35 floor) → refused even though text matches.
    pinecone.scoreOverride = 0.2;
    const lowScore = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the water main shutoff?" } })).json()) as any;
    expect(lowScore.status).toBe("refused");
    expect(jev.calls).toBe(0);
    pinecone.scoreOverride = null;
    expect(questionCount(db)).toBe(2);

    // Tampered chunk not found in the Box document → citation unverified → refused, Jev never called.
    pinecone.tamperText = true;
    const tampered = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the water main shutoff?" } })).json()) as any;
    expect(tampered.status).toBe("refused");
    expect(jev.calls).toBe(0);
    pinecone.tamperText = false;
    expect(questionCount(db)).toBe(2); // same open question text ("water main shutoff") is reused, not duplicated

    // Jev gates: supported >= 0.85 and answers_question >= 0.80 both required.
    jev.prefer = ["water main shutoff"];
    jev.supported = 0.5;
    const lowSupported = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the water main shutoff?" } })).json()) as any;
    expect(lowSupported.status).toBe("refused");
    expect(lowSupported.kind).toBe("unknown");
    jev.supported = 0.96;
    jev.answersQuestion = 0.5;
    const lowAnswers = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the water main shutoff?" } })).json()) as any;
    expect(lowAnswers.status).toBe("refused");
    expect(questionCount(db)).toBe(2);
    jev.answersQuestion = 0.94;
    const ok = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the water main shutoff?" } })).json()) as any;
    expect(ok.status).toBe("answered");
    expect(ok.citation.documentName).toBe("house-notes.md");
    expect(ok.citation.quote).toBe("Water main shutoff: front yard, left of the porch, under the blue valve cover.");
    expect(questionCount(db)).toBe(2);
  });

  it("safely refuses medical, legal and emergency questions without retrieval or logging", async () => {
    const { app, db, jev } = setup();
    const sitter = await demoJar(app, "sitter");
    const before = questionCount(db);
    for (const text of [
      "My chest hurts and I can't breathe — what should I do?",
      "I have a fever — should I take Tylenol?",
      "Can I sue my landlord?",
    ]) {
      const res = await call(app, sitter, "POST", "/api/ask", { json: { text } });
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.status).toBe("refused");
      expect(body.kind).toBe("safety");
      expect(body.answer).toBe(SAFE_REFUSAL_MEDICAL_LEGAL);
      expect(body.citation).toBeNull();
      expect(body.questionId).toBeNull();
    }
    expect(jev.calls).toBe(0);
    expect(questionCount(db)).toBe(before);
    const safetyAudit = db.all<any>("SELECT * FROM audit_events WHERE action = 'ask.safety_refused'");
    expect(safetyAudit.length).toBe(3);
    // Household questions are not misclassified.
    expect(classifySafety("Can Milo have cheese?")).toBeNull();
    expect(classifySafety("What medication does Dev take?")).toBeNull();
    expect(classifySafety("What is Sam's allergy?")).toBeNull();
    expect(classifySafety("Who can collect Sam from school?")).toBeNull();
    expect(classifySafety("What is Maya's passport number?")).toBeNull();
    expect(classifySafety("Who is Milo's emergency vet?")).toBeNull();
    expect(classifySafety("What is the emergency plumber's phone number?")).toBeNull();
    expect(classifySafety("Where is the emergency contact list?")).toBeNull();
    expect(classifySafety("Should I call 911?")).toBe("emergency");
  });

  it("handles degraded retrieval/Jev cleanly and enforces auth/CSRF", async () => {
    const { app, db, pinecone, jev } = setup();
    const sitter = await demoJar(app, "sitter");
    jev.fail = true;
    jev.prefer = ["water main shutoff"];
    const noJev = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the water main shutoff?" } })).json()) as any;
    expect(noJev.status).toBe("refused");
    expect(noJev.kind).toBe("degraded");
    expect(noJev.answer).toMatch(/unavailable/i);
    expect(noJev.questionId).toBeNull();
    jev.fail = false;

    pinecone.failSearch = true;
    const noSearch = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the water main shutoff?" } })).json()) as any;
    expect(noSearch.status).toBe("refused");
    expect(noSearch.kind).toBe("degraded");
    pinecone.failSearch = false;
    expect(questionCount(db)).toBe(0);

    expect((await call(app, new Jar(), "POST", "/api/ask", { json: { text: "hi" } })).status).toBe(401);
    expect((await call(app, sitter, "POST", "/api/ask", { json: { text: "hi" }, csrf: null })).status).toBe(403);
    expect((await call(app, sitter, "POST", "/api/ask", { json: { text: "" } })).status).toBe(400);
    expect((await call(app, sitter, "POST", "/api/ask", { json: { text: "x".repeat(501) } })).status).toBe(400);
    expect((await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the water main shutoff?" } })).status).toBe(200);
  });
});

describe("T17 audio questions, optional TTS and rate limits", () => {
  function audioForm(bytes: Uint8Array | string, mime = "audio/webm;codecs=opus", durationMs?: number) {
    const form = new FormData();
    const part = typeof bytes === "string" ? bytes : (new Uint8Array(bytes).buffer as ArrayBuffer);
    form.set("audio", new File([part], "question.webm", { type: mime }));
    if (durationMs !== undefined) form.set("durationMs", String(durationMs));
    return form;
  }

  it("accepts a spoken question (transcribes with Deepgram, answers with citation) and optional TTS", async () => {
    const { app, db, deepgram, jev } = setup();
    const sitter = await demoJar(app, "sitter");
    jev.prefer = ["no dairy"];
    const res = await call(app, sitter, "POST", "/api/ask", { form: audioForm(new Uint8Array([1, 2, 3, 4]), "audio/webm;codecs=opus", 2500) });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as any;
    expect(deepgram.transcribeCalls).toEqual([{ bytes: 4, mime: "audio/webm;codecs=opus" }]);
    expect(body.transcript).toBe("Can Milo have cheese?");
    expect(body.question).toBe("Can Milo have cheese?");
    expect(body.status).toBe("answered");
    expect(body.citation.documentName).toBe("vet-record-milo.md");
    expect(body.citation.quote).toBe("Diet: no dairy.");
    expect(body.timings.audioMs).toEqual(expect.any(Number));
    expect(deepgram.speakCalls).toHaveLength(0);
    expect(questionCount(db)).toBe(0);

    // Optional TTS in JSON request → audio base64 + TTS timing.
    const tts = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Can Milo have cheese?", tts: true } })).json()) as any;
    expect(tts.status).toBe("answered");
    expect(tts.audio).toEqual({ contentType: "audio/mpeg", base64: Buffer.from("MP3DATA").toString("base64") });
    expect(deepgram.speakCalls[0]).toBe("From the house's book: “Diet: no dairy.”");
    expect(tts.timings.ttsMs).toEqual(expect.any(Number));

    // TTS failure still returns the grounded answer.
    deepgram.failSpeak = true;
    const ttsFail = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Can Milo have cheese?", tts: true } })).json()) as any;
    expect(ttsFail.status).toBe("answered");
    expect(ttsFail.audio).toBeUndefined();
    expect(ttsFail.ttsError).toMatch(/playback failed/i);
  });

  it("validates audio questions and degrades when transcription fails", async () => {
    const { app, deepgram } = setup();
    const sitter = await demoJar(app, "sitter");
    const big = await call(app, sitter, "POST", "/api/ask", { form: audioForm(new Uint8Array(MAX_AUDIO_BYTES + 1)) });
    expect(big.status).toBe(413);
    const badMime = await call(app, sitter, "POST", "/api/ask", { form: audioForm("hello", "text/plain") });
    expect(badMime.status).toBe(400);
    expect(((await badMime.json()) as any).error.code).toBe("unsupported_audio");
    const tooLong = await call(app, sitter, "POST", "/api/ask", { form: audioForm("abcd", "audio/webm", 61000) });
    expect(tooLong.status).toBe(400);
    const empty = await call(app, sitter, "POST", "/api/ask", { form: audioForm(new Uint8Array(0)) });
    expect(empty.status).toBe(400);
    deepgram.failTranscribe = true;
    const failed = await call(app, sitter, "POST", "/api/ask", { form: audioForm("abcd") });
    expect(failed.status).toBe(502);
    const err = (await failed.json()) as any;
    expect(err.error.code).toBe("transcribe_failed");
    expect(err.error.message).toMatch(/type your question instead/i);
  });

  it("rate limits ask per IP with 429 + Retry-After", async () => {
    const { app, jev } = setup({ RATE_ASK_PER_HOUR_PER_IP: "2", RATE_ASK_GLOBAL_PER_DAY: "50" });
    const sitter = await demoJar(app, "sitter");
    jev.prefer = ["water main shutoff"];
    const headers = { "x-forwarded-for": "203.0.113.55" };
    for (let i = 0; i < 2; i++) {
      const r = await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the water main shutoff?" }, headers });
      expect(r.status).toBe(200);
    }
    const limited = await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the water main shutoff?" }, headers });
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as any).error.code).toBe("rate_limited");
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
  });
});

describe("T17 owner inbox and learning loop", () => {
  it("logs an unknown question, lets the owner answer it, and answers the same question with the new citation", async () => {
    const { app, db, fake, jev, box, pinecone } = setup();
    const sitter = await demoJar(app, "sitter");
    const q = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where are the extra baby gates?" } })).json()) as any;
    expect(q.status).toBe("refused");
    const questionId = q.questionId as number;

    // Only the owner can read the inbox; family/sitter/unauth are blocked.
    expect((await call(app, sitter, "GET", "/api/questions")).status).toBe(403);
    const family = await familyJar(app, fake);
    expect((await call(app, family, "GET", "/api/questions")).status).toBe(403);
    expect((await call(app, new Jar(), "GET", "/api/questions")).status).toBe(401);

    const owner = await demoJar(app, "owner");
    const inbox = (await (await call(app, owner, "GET", "/api/questions")).json()) as any;
    expect(inbox.open).toBe(1);
    expect(inbox.questions[0]).toMatchObject({
      id: questionId,
      text: "Where are the extra baby gates?",
      askedByRole: "sitter",
      askedByName: "Jules",
      status: "open",
      answerText: null,
    });

    // Family/sitter cannot answer; validation fails cleanly.
    expect((await call(app, family, "POST", `/api/questions/${questionId}/answer`, { json: { text: "garage" } })).status).toBe(403);
    expect((await call(app, sitter, "POST", `/api/questions/${questionId}/answer`, { json: { text: "garage" } })).status).toBe(403);
    expect((await call(app, owner, "POST", `/api/questions/${questionId}/answer`, { json: { text: "" } })).status).toBe(400);
    expect((await call(app, owner, "POST", `/api/questions/${questionId}/answer`, { json: { text: "garage", visibility: "public" } })).status).toBe(400);
    expect((await call(app, owner, "POST", "/api/questions/9999/answer", { json: { text: "garage" } })).status).toBe(404);
    expect((await call(app, new Jar(), "POST", `/api/questions/${questionId}/answer`, { json: { text: "garage" } })).status).toBe(401);

    // Box failure leaves the question open and creates no fact.
    const factsBefore = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM facts")!.n;
    box.failUpload = true;
    const failed = await call(app, owner, "POST", `/api/questions/${questionId}/answer`, {
      json: { text: "The extra baby gates are in the garage, behind the bikes.", visibility: "household" },
    });
    expect(failed.status).toBe(502);
    expect(((await failed.json()) as any).error.code).toBe("box_unavailable");
    expect(db.get<any>("SELECT status, answer_text FROM questions WHERE id = ?", questionId)).toMatchObject({ status: "open", answer_text: null });
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM facts")!.n).toBe(factsBefore);
    box.failUpload = false;

    const answerText = "The extra baby gates are in the garage, behind the bikes.";
    const res = await call(app, owner, "POST", `/api/questions/${questionId}/answer`, { json: { text: answerText, visibility: "household" } });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as any;
    expect(body.ok).toBe(true);
    expect(body.question).toMatchObject({ id: questionId, status: "answered", answerText, answeredAt: expect.any(String) });
    expect(body.question.answerFactId).toEqual(expect.any(Number));
    expect(body.fact).toMatchObject({
      id: body.question.answerFactId,
      predicate: `answer_q${questionId}`,
      value: answerText,
      sensitivity: "household",
      documentName: expect.stringMatching(/^record-answer-q/),
    });
    expect(body.record.name).toBe(body.fact.documentName);
    expect(body.fact.boxFileId).toBe(body.record.boxFileId);
    const factRow = db.get<any>("SELECT * FROM facts WHERE id = ?", body.fact.id);
    expect(factRow).toMatchObject({ source_kind: "owner", quote: answerText, status: "active", source_document_id: body.record.documentId });
    const recDoc = db.get<any>("SELECT * FROM documents WHERE id = ?", body.record.documentId);
    expect(recDoc).toMatchObject({ source: "record", category: "records", sensitivity: "household" });
    expect(recDoc.extracted_text).toContain("Where are the extra baby gates?");
    expect(recDoc.extracted_text).toContain(answerText);
    expect(recDoc.extracted_text).toContain("Owner answer recorded by Maya Alvarez");
    const audit = db.get<any>("SELECT * FROM audit_events WHERE action = 'question.answered' ORDER BY id DESC LIMIT 1");
    expect(audit).toMatchObject({ actor_role: "owner", target: String(questionId) });
    expect(JSON.parse(audit.meta_json)).toMatchObject({ factId: body.fact.id, visibility: "household", recordDocId: body.record.documentId });
    expect(audit.meta_json).not.toContain("baby gates are in the garage");
    expect(pinecone.recordsIn("docs").some((r) => r.metadata.doc_id === String(body.record.documentId))).toBe(true);
    expect(pinecone.recordsIn("facts").some((r) => r.metadata.fact_id === String(body.fact.id))).toBe(true);

    // Already answered → 409; inbox reflects it.
    const again409 = await call(app, owner, "POST", `/api/questions/${questionId}/answer`, { json: { text: "second answer" } });
    expect(again409.status).toBe(409);
    expect(((await again409.json()) as any).error.code).toBe("question_closed");
    const inbox2 = (await (await call(app, owner, "GET", "/api/questions")).json()) as any;
    expect(inbox2.open).toBe(0);
    expect(inbox2.questions.find((x: any) => x.id === questionId)).toMatchObject({ status: "answered", answerText });

    // Same question asked again by the sitter is now answered from the new Box record, with no new open question.
    jev.prefer = ["baby gates are in the garage"];
    const askedAgain = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where are the extra baby gates?" } })).json()) as any;
    expect(askedAgain.status).toBe("answered");
    expect(askedAgain.citation.documentName).toBe(body.fact.documentName);
    expect(askedAgain.citation.quote).toContain("baby gates are in the garage");
    expect(askedAgain.citation.quoteVerified).toBe(true);
    expect(askedAgain.answer).toBe(`From the house's book: “${askedAgain.citation.quote}”`);
    expect(questionCount(db)).toBe(1);
  });

  it("keeps family-visibility answers hidden from sitters and scopes inboxes by household", async () => {
    const { app, db, fake, jev } = setup();
    const sitter = await demoJar(app, "sitter");
    const q = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the lemonade stand?" } })).json()) as any;
    expect(q.status).toBe("refused");
    const questionId = q.questionId as number;
    const owner = await demoJar(app, "owner");
    const answerText = "The lemonade stand is in the garage by the bikes.";
    const ans = (await (await call(app, owner, "POST", `/api/questions/${questionId}/answer`, { json: { text: answerText, visibility: "family" } })).json()) as any;
    expect(ans.question.status).toBe("answered");
    expect(ans.fact.sensitivity).toBe("family");

    // Sitter still refused (family-visible record hidden) and the refusal leaks nothing.
    jev.prefer = ["lemonade"];
    const sAsk = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the lemonade stand?" } })).json()) as any;
    expect(sAsk.status).toBe("refused");
    expect(sAsk.kind).toBe("unknown");
    expect(JSON.stringify(sAsk)).not.toContain("lemonade stand is in the garage");
    expect(JSON.stringify(sAsk)).not.toContain(ans.fact.documentName);

    // Family can ask and gets the answered citation from the new record.
    jev.prefer = ["garage by the bikes"];
    const family = await familyJar(app, fake);
    const fAsk = (await (await call(app, family, "POST", "/api/ask", { json: { text: "Where is the lemonade stand?" } })).json()) as any;
    expect(fAsk.status).toBe("answered");
    expect(fAsk.citation.documentName).toBe(ans.fact.documentName);
    expect(fAsk.citation.quote).toContain(answerText);

    // Another household's owner cannot see or answer household 1's questions.
    const other = await workosJar(app, fake, { id: "user_dana", email: "dana@other.example", name: "Dana Owner", org: "org_other", role: "owner" });
    expect(((await (await call(app, other, "GET", "/api/questions")).json()) as any).questions).toEqual([]);
    expect((await call(app, other, "POST", `/api/questions/${questionId}/answer`, { json: { text: "nope" } })).status).toBe(404);
  });
});


describe("T18 household, proof and ICE card routes", () => {
  function configureConnectors(ctx: AppContext) {
    Object.assign(ctx.config, {
      boxRootFolderId: "root",
      pineconeConnectionId: "conn_pc",
      typesafeConnectionId: "conn_jev",
      openrouterConnectionId: "conn_or",
      deepgramConnectionId: "conn_dg",
    });
    ctx.gateway.has = () => true;
  }

  function addCardFacts(db: Db) {
    const now = Date.now();
    const fresh = new Date(now - 10 * 86400000).toISOString();
    const stale = new Date(now - 400 * 86400000).toISOString();
    const docs = Object.fromEntries(listDocuments(db, 1).map((d) => [d.name, d]));
    const vet = docs["vet-record-milo.md"];
    const meds = docs["medication-list.md"];
    const notes = docs["house-notes.md"];
    const pp = docs["passport-maya.md"];
    const f = (input: Parameters<typeof insertFact>[1]) => insertFact(db, input);
    f({ householdId: 1, subject: "Rosa Alvarez", predicate: "emergency_contact", value: "(555) 010-5501", sensitivity: "household", sourceKind: "document", sourceDocumentId: vet.id, boxFileId: vet.box_file_id, quote: "Rosa", verifiedAt: fresh });
    f({ householdId: 1, subject: "Henderson family", predicate: "emergency_contact", value: "(555) 010-6622", sensitivity: "household", sourceKind: "document", sourceDocumentId: vet.id, boxFileId: vet.box_file_id, quote: "Henderson", verifiedAt: stale });
    f({ householdId: 1, subject: "Sam", predicate: "allergy", value: "severe peanut allergy", sensitivity: "household", sourceKind: "document", sourceDocumentId: meds.id, boxFileId: meds.box_file_id, quote: "peanut", verifiedAt: fresh });
    f({ householdId: 1, subject: "Dev", predicate: "medication", value: "levothyroxine 50 mcg every morning", sensitivity: "family", sourceKind: "document", sourceDocumentId: meds.id, boxFileId: meds.box_file_id, quote: "Levothyroxine", verifiedAt: fresh });
    f({ householdId: 1, subject: "House", predicate: "water_shutoff", value: "front yard, left of the porch, under the blue valve cover", sensitivity: "household", sourceKind: "document", sourceDocumentId: notes.id, boxFileId: notes.box_file_id, quote: "Water main", verifiedAt: fresh });
    f({ householdId: 1, subject: "Maya", predicate: "passport_expiry", value: "PRIVATE-PASSPORT-VALUE", sensitivity: "owner_only", sourceKind: "document", sourceDocumentId: pp.id, boxFileId: pp.box_file_id, quote: "Expires", verifiedAt: fresh });
  }

  it("GET /api/household requires a session, scopes by role, reports watch and degraded connectors", async () => {
    const { app, ctx } = setup();
    expect((await call(app, new Jar(), "GET", "/api/household")).status).toBe(401);
    configureConnectors(ctx);
    setSetting(ctx.db, "demo.household_id", "1");
    ctx.db.run("INSERT INTO watch_runs (household_id, started_at, findings_json) VALUES (1, ?, ?)", "2026-12-27T13:00:00.000Z", JSON.stringify([{ kind: "doc_expiring" }, { kind: "contact_stale" }]));

    const owner = await demoJar(app, "owner");
    const res = await call(app, owner, "GET", "/api/household");
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ name: "The Alvarez House", isDemo: true, viewerRole: "owner", demoMode: true });
    expect(body.people.length).toBe(3);
    expect(body.counts.documents).toBe(5);
    expect(body.watch).toMatchObject({ lastRunAt: "2026-12-27T13:00:00.000Z", findingsCount: 0, lastError: null });
    // Proper watch findings are returned to the owner (malformed legacy JSON is ignored safely).
    ctx.db.run("DELETE FROM watch_runs WHERE household_id = 1");
    ctx.db.run(
      "INSERT INTO watch_runs (household_id, started_at, findings_json) VALUES (1, ?, ?)",
      "2026-12-27T13:00:00.000Z",
      JSON.stringify([
        { id: "document:1", kind: "document_expiring", severity: "warning", title: "Expires in 10 days", detail: "renters-insurance.md · expires 2027-01-06", refId: 1, daysLeft: 10 },
        { id: "contact:2", kind: "contact_stale", severity: "warning", title: "Emergency contact needs re-verification", detail: "Henderson family · last verified 2024-09-10", refId: 2, daysStale: 400 },
      ]),
    );
    const withFindings = (await (await call(app, owner, "GET", "/api/household")).json()) as any;
    expect(withFindings.watch).toMatchObject({ lastRunAt: "2026-12-27T13:00:00.000Z", findingsCount: 2, lastError: null });
    expect(withFindings.watch.findings.map((f: any) => f.id)).toEqual(["document:1", "contact:2"]);
    expect(body.degraded).toEqual([]);

    // A missing connector surfaces a plain-language degraded reason that says what still works.
    (ctx.config as any).deepgramConnectionId = "";
    const degraded = (await (await call(app, owner, "GET", "/api/household")).json()) as any;
    expect(degraded.degraded.length).toBe(1);
    expect(degraded.degraded[0].service).toBe("Deepgram");
    expect(degraded.degraded[0].detail).toMatch(/Typed questions and typed answers still work/);

    // Sitter gets the household name and its own role only — no people, documents or fact counts.
    const sitter = await demoJar(app, "sitter");
    const s = (await (await call(app, sitter, "GET", "/api/household")).json()) as any;
    expect(s.viewerRole).toBe("sitter");
    expect(s.people).toEqual([]);
    expect(s.counts).toEqual({ documents: 0, facts: 0, openQuestions: 0 });
    expect(JSON.stringify(s)).not.toContain("Maya");
    expect(JSON.stringify(s)).not.toContain("Dev");
  });

  it("GET /api/proof is public, uses committed evidence, and never exposes connection IDs or secrets", async () => {
    const { app, ctx } = setup();
    Object.assign(ctx.config, {
      boxRootFolderId: "root",
      boxConnectionId: "conn_box_SECRET_abc",
      pineconeConnectionId: "conn_pc_SECRET_def",
      typesafeConnectionId: "conn_jev_SECRET_ghi",
      openrouterConnectionId: "conn_or_SECRET_jkl",
      deepgramConnectionId: "conn_dg_SECRET_mno",
      workosConnectionId: "conn_workos_SECRET_pqr",
      agentmailConnectionId: "conn_mail_SECRET_stu",
    });
    ctx.gateway.has = () => true;
    const res = await call(app, new Jar(), "GET", "/api/proof");
    expect(res.status).toBe(200);
    const proof = (await res.json()) as any;
    expect(proof.connectors.map((c: any) => c.service)).toEqual(["Box", "Pinecone", "TypeSafe Jev", "OpenRouter", "Deepgram", "WorkOS", "AgentMail"]);
    expect(proof.connectors.every((c: any) => c.configured && /no key on the Sprite or in the repo/.test(c.keyLocation))).toBe(true);
    const metricNames = proof.metrics.map((m: any) => m.metric);
    expect(metricNames).toEqual(["False-ready", "UNMET recall", "UNKNOWN correctness", "Citation accuracy", "Fix-flip exactness", "Drill latency"]);
    expect(proof.decidingTest).toMatchObject({
      overallPass: true,
      heldoutPass: true,
      tuningPass: true,
      fixflipPass: true,
      heldoutCommit: expect.stringMatching(/^[0-9a-f]{7,}$/),
    });
    expect(proof.decidingTest.missedKeys).toEqual(["D4.2"]);
    expect(proof.decidingTest.historyCount).toBeGreaterThanOrEqual(16);
    expect(proof.metrics[0].assemblyPoint).toContain("0 held-out");
    const raw = JSON.stringify(proof);
    for (const secret of ["conn_box_SECRET_abc", "conn_pc_SECRET_def", "conn_jev_SECRET_ghi", "conn_or_SECRET_jkl", "conn_dg_SECRET_mno", "conn_workos_SECRET_pqr", "conn_mail_SECRET_stu"]) {
      expect(raw).not.toContain(secret);
    }
    expect(raw).not.toMatch(/sk_[A-Za-z0-9]/);
    expect(proof.evidenceLinks.some((e: any) => e.path === "evidence/deciding-test.json" && e.url.startsWith("https://github.com/PhiBao/assembly-point/blob/main/"))).toBe(true);
    expect(proof.thresholds).toMatchObject({ jevSatisfiesMet: 0.85, contactVerifiedDays: 365 });
    expect(proof.spend).toMatchObject({ spriteSpendLimitUsd: 15, guardrailUsd: 50 });
  });

  it("GET /api/card builds a role-scoped emergency card with verified-contact freshness", async () => {
    const { app, ctx, fake, db } = setup();
    expect((await call(app, new Jar(), "GET", "/api/card")).status).toBe(401);
    addCardFacts(db);

    const owner = await demoJar(app, "owner");
    const res = await call(app, owner, "GET", "/api/card");
    expect(res.status).toBe(200);
    const card = (await res.json()) as any;
    expect(card.householdName).toBe("The Alvarez House");
    expect(card.viewerRole).toBe("owner");
    expect(card.contacts.map((c: any) => [c.name, c.fresh])).toEqual([["Rosa Alvarez", true], ["Henderson family", false]]);
    const keys = card.sections.map((s: any) => s.key);
    expect(keys).toEqual(expect.arrayContaining(["allergies", "pets", "home"]));
    expect(JSON.stringify(card.sections)).toContain("levothyroxine 50 mcg every morning");
    expect(card.sections.find((s: any) => s.key === "allergies").lines.join(" ")).toContain("severe peanut allergy");
    expect(card.sections.find((s: any) => s.key === "pets").lines.join(" ")).toContain("no dairy");
    expect(card.scopeNote).toMatch(/Owner view/);
    expect(card.askUrl).toBe(`${APP_URL}/ask`);

    // Family sees family facts but not owner-only facts, and its scope note says so.
    const family = await familyJar(app, fake);
    const fam = (await (await call(app, family, "GET", "/api/card")).json()) as any;
    expect(fam.viewerRole).toBe("family");
    expect(JSON.stringify(fam)).toContain("levothyroxine 50 mcg every morning");
    expect(JSON.stringify(fam)).not.toContain("PRIVATE-PASSPORT-VALUE");
    expect(fam.scopeNote).toMatch(/Family view/);

    // Sitter card omits family + owner-only facts and documents and states its scope plainly.
    const sitter = await demoJar(app, "sitter");
    const sit = (await (await call(app, sitter, "GET", "/api/card")).json()) as any;
    expect(sit.viewerRole).toBe("sitter");
    const sitRaw = JSON.stringify(sit);
    expect(sitRaw).not.toContain("levothyroxine");
    expect(sitRaw).not.toContain("PRIVATE-PASSPORT-VALUE");
    expect(sitRaw).toContain("severe peanut allergy");
    expect(sitRaw).toContain("no dairy");
    expect(sit.scopeNote).toMatch(/Sitter view/);
    expect(sit.contacts.map((c: any) => [c.name, c.fresh])).toEqual([["Rosa Alvarez", true], ["Henderson family", false]]);
  });
});


describe("T27.1 conflict-aware Ask, card and D1.4", () => {
  function addPhoneConflict(db: Db) {
    const d1 = insertDocument(db, {
      householdId: 1,
      boxFileId: "box_ped_record",
      name: "pediatric-record-2026.md",
      category: "medical",
      sensitivity: "household",
      mime: "text/markdown",
      sha256: "sha_ped",
      extractedText: "Riverbend Pediatrics\nPediatrician: Dr. Priya Shah — (555) 010-2233",
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
    const d2 = insertDocument(db, {
      householdId: 1,
      boxFileId: "box_allergy_plan",
      name: "allergy-action-plan.md",
      category: "medical",
      sensitivity: "household",
      mime: "text/markdown",
      sha256: "sha_allergy",
      extractedText: "Sam's Allergy Action Plan\nContact: pediatrician Dr. Priya Shah at (555) 010-2299.",
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
    const f1 = insertFact(db, {
      householdId: 1,
      subject: "Sam",
      predicate: "pediatrician_phone",
      value: "(555) 010-2233",
      category: "medical",
      sensitivity: "household",
      sourceKind: "document",
      sourceDocumentId: d1.id,
      boxFileId: d1.box_file_id,
      quote: "Pediatrician: Dr. Priya Shah — (555) 010-2233",
      verifiedAt: "2026-11-18T00:00:00.000Z",
    });
    const f2 = insertFact(db, {
      householdId: 1,
      subject: "Sam",
      predicate: "pediatrician_phone",
      value: "(555) 010-2299",
      category: "medical",
      sensitivity: "household",
      sourceKind: "document",
      sourceDocumentId: d2.id,
      boxFileId: d2.box_file_id,
      quote: "Contact: pediatrician Dr. Priya Shah at (555) 010-2299.",
      verifiedAt: "2025-03-01T00:00:00.000Z",
    });
    detectConflicts(db, 1);
    return { f1, f2, d1, d2 };
  }

  it("blocks an open conflict for every phrasing and role; only the owner sees both sources", async () => {
    const { app, db, deepgram, jev } = setup();
    addPhoneConflict(db);
    const sitter = await demoJar(app, "sitter");
    const owner = await demoJar(app, "owner");
    const phrasings = [
      "What is Sam's pediatrician phone number?",
      "Who is Sam's doctor, and what's the number?",
      "What's the phone number for Sam's pediatrician?",
    ];
    for (const q of phrasings) {
      const res = await call(app, sitter, "POST", "/api/ask", { json: { text: q } });
      expect(res.status).toBe(200);
      const body = (await res.json()) as any;
      expect(body.status).toBe("refused");
      expect(body.kind).toBe("conflict");
      expect(body.answer).not.toMatch(/010-/);
      expect(body.questionId).toBeNull();
      expect(body.conflicts ?? []).toEqual([]);
      const raw = JSON.stringify(body);
      expect(raw).not.toContain("2233");
      expect(raw).not.toContain("2299");
      expect(raw).not.toContain("pediatric-record-2026");
      expect(raw).not.toContain("allergy-action-plan");
      expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM questions WHERE household_id = 1")!.n).toBe(0);
    }
    // Audio ask uses the same conflict gate (no guessing from speech).
    deepgram.transcript = "What is Sam's pediatrician phone number?";
    const form = new FormData();
    form.set("audio", new File([new Uint8Array([1, 2, 3, 4])], "q.webm", { type: "audio/webm" }));
    const audioRes = await call(app, sitter, "POST", "/api/ask", { form });
    expect(audioRes.status).toBe(200);
    const audioBody = (await audioRes.json()) as any;
    expect(audioBody.kind).toBe("conflict");
    expect(audioBody.answer).not.toMatch(/010-/);
    expect(JSON.stringify(audioBody)).not.toContain("2233");

    // Owner gets both sources/values but still no chosen number in the answer field.
    for (const q of phrasings) {
      const res = await call(app, owner, "POST", "/api/ask", { json: { text: q } });
      const body = (await res.json()) as any;
      expect(body.kind).toBe("conflict");
      expect(body.answer).not.toMatch(/010-/);
      expect(body.conflicts).toHaveLength(1);
      const options = body.conflicts[0].options;
      expect(options.map((o: any) => o.value).sort()).toEqual(["(555) 010-2233", "(555) 010-2299"]);
      expect(options.find((o: any) => o.value.includes("2233"))).toMatchObject({ documentName: "pediatric-record-2026.md" });
      expect(options.find((o: any) => o.value.includes("2299"))).toMatchObject({ documentName: "allergy-action-plan.md" });
      expect(options.every((o: any) => typeof o.quote === "string" && o.quote.length > 3)).toBe(true);
    }
    expect(jev.calls).toBe(0);
  });

  it("serves only the chosen value from the resolved record across Ask and speech after either resolution", async () => {
    for (const choice of ["2233", "2299"] as const) {
      const { app, db, jev } = setup();
      const { f1, f2 } = addPhoneConflict(db);
      const owner = await demoJar(app, "owner");
      const sitter = await demoJar(app, "sitter");
      const winner = choice === "2233" ? f1 : f2;
      const loser = choice === "2233" ? f2 : f1;
      const conflict = listOpenConflicts(db, 1).find((c) => c.predicate === "pediatrician_phone")!;
      const resolve = await call(app, owner, "POST", `/api/facts/${winner.id}/resolve-conflict`, { json: { conflictId: conflict.id } });
      expect(resolve.status, await resolve.clone().text()).toBe(200);
      jev.prefer = [choice];
      const res = await call(app, sitter, "POST", "/api/ask", { json: { text: "What is Sam's pediatrician phone number?" } });
      expect(res.status, await res.clone().text()).toBe(200);
      const body = (await res.json()) as any;
      expect(body.status).toBe("answered");
      expect(body.answer).toContain(winner.value);
      expect(body.answer).not.toContain(loser.value);
      expect(JSON.stringify(body)).not.toContain(loser.value);
      expect(body.citation.documentName).toMatch(/^record-conflict-pediatrician[-_]phone-/);
      expect(body.citation.quoteVerified).toBe(true); // quote is from the resolved record document
      expect(body.citation.quote).toContain(winner.value);
      // A second phrasing also returns only the chosen value.
      const alt = (await (await call(app, owner, "POST", "/api/ask", { json: { text: "Who is Sam's doctor and what's the number?" } })).json()) as any;
      expect(alt.status).toBe("answered");
      expect(alt.answer).toContain(winner.value);
      expect(JSON.stringify(alt)).not.toContain(loser.value);
      // TTS path is the same answer text; ask with tts returns audio and the chosen number only.
      jev.prefer = [choice];
      const spoken = (await (await call(app, owner, "POST", "/api/ask", { json: { text: "What is Sam's pediatrician phone number?", tts: true } })).json()) as any;
      expect(spoken.answer).toContain(winner.value);
      expect(spoken.answer).not.toContain(loser.value);
      expect(spoken.audio?.contentType).toBe("audio/mpeg");
    }
  });

  it("excludes conflicted facts from the ICE card until resolved, then shows only the chosen value", async () => {
    const { app, db } = setup();
    const d1 = insertDocument(db, { householdId: 1, boxFileId: "box_c1", name: "contact-a.md", category: "contacts", sensitivity: "household", mime: "text/markdown", sha256: "sha_a", extractedText: "Emergency contact: Rosa Alvarez — (555) 010-5501", status: "parsed", source: "fixture", uploadedBy: "seed" });
    const d2 = insertDocument(db, { householdId: 1, boxFileId: "box_c2", name: "contact-b.md", category: "contacts", sensitivity: "household", mime: "text/markdown", sha256: "sha_b", extractedText: "Emergency contact: Rosa Alvarez — (555) 010-5599", status: "parsed", source: "fixture", uploadedBy: "seed" });
    const f1 = insertFact(db, { householdId: 1, subject: "Rosa Alvarez", predicate: "emergency_contact", value: "(555) 010-5501", sensitivity: "household", sourceKind: "document", sourceDocumentId: d1.id, boxFileId: d1.box_file_id, quote: "Emergency contact: Rosa Alvarez — (555) 010-5501", verifiedAt: new Date().toISOString() });
    const f2 = insertFact(db, { householdId: 1, subject: "Rosa Alvarez", predicate: "emergency_contact", value: "(555) 010-5599", sensitivity: "household", sourceKind: "document", sourceDocumentId: d2.id, boxFileId: d2.box_file_id, quote: "Emergency contact: Rosa Alvarez — (555) 010-5599", verifiedAt: new Date().toISOString() });
    detectConflicts(db, 1);
    const owner = await demoJar(app, "owner");
    const sitter = await demoJar(app, "sitter");
    const before = (await (await call(app, owner, "GET", "/api/card")).json()) as any;
    expect(JSON.stringify(before)).not.toContain("010-5501");
    expect(JSON.stringify(before)).not.toContain("010-5599");
    expect(before.contacts).toEqual([]);
    const beforeSit = (await (await call(app, sitter, "GET", "/api/card")).json()) as any;
    expect(JSON.stringify(beforeSit)).not.toContain("010-55");
    const conflict = listOpenConflicts(db, 1).find((c) => c.predicate === "emergency_contact")!;
    const resolve = await call(app, owner, "POST", `/api/facts/${f2.id}/resolve-conflict`, { json: { conflictId: conflict.id } });
    expect(resolve.status).toBe(200);
    const after = (await (await call(app, owner, "GET", "/api/card")).json()) as any;
    expect(after.contacts).toEqual([expect.objectContaining({ name: "Rosa Alvarez", phone: "(555) 010-5599", fresh: true })]);
    expect(JSON.stringify(after)).not.toContain("010-5501");
    const afterSit = (await (await call(app, sitter, "GET", "/api/card")).json()) as any;
    expect(afterSit.contacts).toEqual([expect.objectContaining({ name: "Rosa Alvarez", phone: "(555) 010-5599" })]);
  });

  it("D1.4 no longer hardcodes the preferred phone number in its requirement text", async () => {
    const { getDrill } = await import("../shared/src/drills");
    const req = getDrill("hospital-overnight")!.requirements.find((r) => r.key === "D1.4")!;
    const text = JSON.stringify(req);
    expect(text).not.toContain("010-2233");
    expect(text).not.toContain("010-2299");
    expect(req.fixKind).toBe("resolve-conflict");
  });
});


describe("T27.2 role-filtered handoff — pickup adults, epinephrine locations, card and pending claims", () => {
  function addHandoffFamily(db: Db) {
    const pickup = insertDocument(db, {
      householdId: 1,
      boxFileId: "box_pickup",
      name: "pickup-authorization.md",
      category: "school",
      sensitivity: "household",
      mime: "text/markdown",
      sha256: "sha_pickup",
      extractedText:
        "Riverbend Elementary — Authorized Pickup Form (2026–2027)\nStudent: Sam Alvarez, Grade 3\nDate signed: 2026-08-22\nAuthorized adults:\n- Maya Alvarez (mother)\n- Dev Alvarez (father)\n- Rosa Alvarez (grandmother)\nOffice phone: (555) 010-8811",
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
    const allergy = insertDocument(db, {
      householdId: 1,
      boxFileId: "box_allergy_plan",
      name: "allergy-action-plan.md",
      category: "medical",
      sensitivity: "household",
      mime: "text/markdown",
      sha256: "sha_allergy",
      extractedText:
        "# Sam's Allergy Action Plan (2025-03)\nCondition: severe peanut allergy.\nMedication: epinephrine auto-injector (0.15 mg). Locations: kitchen cabinet and school health office.",
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
    const meds = insertDocument(db, {
      householdId: 1,
      boxFileId: "box_pickup_meds",
      name: "medication-list.md",
      category: "medical",
      sensitivity: "family",
      mime: "text/markdown",
      sha256: "sha_pickup_meds",
      extractedText: "Medication list — Dev Alvarez: levothyroxine 50 mcg every morning.",
      status: "parsed",
      source: "fixture",
      uploadedBy: "seed",
    });
    insertFact(db, {
      householdId: 1,
      subject: "Sam",
      predicate: "allergy",
      value: "severe peanut allergy",
      category: "medical",
      sensitivity: "household",
      sourceKind: "document",
      sourceDocumentId: allergy.id,
      boxFileId: allergy.box_file_id,
      quote: "Condition: severe peanut allergy.",
      verifiedAt: "2026-11-18T00:00:00.000Z",
    });
    insertFact(db, {
      householdId: 1,
      subject: "Dev",
      predicate: "medication",
      value: "levothyroxine 50 mcg every morning",
      category: "medical",
      sensitivity: "family",
      sourceKind: "document",
      sourceDocumentId: meds.id,
      boxFileId: meds.box_file_id,
      quote: "levothyroxine 50 mcg every morning",
      verifiedAt: "2026-11-18T00:00:00.000Z",
    });
    return { pickup, allergy, meds };
  }

  it("answers pickup questions from the signed list with exact source quote and handles helper-specific 'Can Jules collect?' without implying yes", async () => {
    const { app, db, jev, pinecone } = setup();
    addHandoffFamily(db);
    const sitter = await demoJar(app, "sitter");
    const jevBefore = jev.calls;
    const pineBefore = pinecone.calls;
    const res = await call(app, sitter, "POST", "/api/ask", { json: { text: "Which adults can pick up Sam at Riverbend Elementary?" } });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe("answered");
    expect(body.answer).toContain("Maya Alvarez (mother)");
    expect(body.answer).toContain("Dev Alvarez (father)");
    expect(body.answer).toContain("Rosa Alvarez (grandmother)");
    expect(body.citation).toMatchObject({ documentName: "pickup-authorization.md", quoteVerified: true, extraction: "structured" });
    expect(body.citation.quote).toContain("Maya Alvarez");
    expect(jev.calls).toBe(jevBefore); // deterministic handoff field, no model guess
    expect(pinecone.calls).toBe(pineBefore);

    const helper = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Can Jules collect Sam from school?" } })).json()) as any;
    expect(helper.status).toBe("answered");
    expect(helper.answer).toContain("Jules is not on the signed pickup list");
    expect(helper.answer).not.toMatch(/Jules is authorized/i);
    expect(helper.citation.documentName).toBe("pickup-authorization.md");
    expect(JSON.stringify(helper)).not.toContain("Jules (sitter)");
  });

  it("answers epinephrine location questions with both locations and exact quote", async () => {
    const { app, db } = setup();
    addHandoffFamily(db);
    const sitter = await demoJar(app, "sitter");
    const res = await call(app, sitter, "POST", "/api/ask", { json: { text: "Where is the epinephrine auto-injector kept?" } });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as any;
    expect(body.status).toBe("answered");
    expect(body.answer).toContain("kitchen cabinet");
    expect(body.answer).toContain("school health office");
    expect(body.citation).toMatchObject({ documentName: "allergy-action-plan.md", quoteVerified: true, extraction: "structured" });
    expect(body.citation.quote).toMatch(/Locations: kitchen cabinet and school health office/i);
  });

  it("puts the full signed pickup list and both epinephrine locations on the card, scoped by role", async () => {
    const { app, db } = setup();
    addHandoffFamily(db);
    const owner = await demoJar(app, "owner");
    const sitter = await demoJar(app, "sitter");
    const ownerCard = (await (await call(app, owner, "GET", "/api/card")).json()) as any;
    const pickupSec = ownerCard.sections.find((s: any) => s.key === "pickup");
    expect(pickupSec).toBeTruthy();
    expect(pickupSec.lines.join(" | ")).toContain("Maya Alvarez");
    expect(pickupSec.lines.join(" | ")).toContain("Dev Alvarez");
    expect(pickupSec.lines.join(" | ")).toContain("Rosa Alvarez");
    expect(pickupSec.sources).toContain("pickup-authorization.md");
    const medSec = ownerCard.sections.find((s: any) => s.key === "allergies");
    expect(medSec.lines.join(" | ")).toContain("Sam: severe peanut allergy");
    expect(medSec.lines.join(" | ")).toContain("Epinephrine auto-injectors: kitchen cabinet; school health office");
    expect(medSec.lines.join(" | ")).toContain("Dev: levothyroxine");

    const sitterCard = (await (await call(app, sitter, "GET", "/api/card")).json()) as any;
    const sMed = sitterCard.sections.find((s: any) => s.key === "allergies");
    expect(sMed.lines.join(" | ")).toContain("Sam: severe peanut allergy");
    expect(sMed.lines.join(" | ")).toContain("kitchen cabinet");
    expect(sMed.lines.join(" | ")).toContain("school health office");
    expect(sMed.lines.join(" | ")).not.toContain("levothyroxine");
    expect(sitterCard.sections.find((s: any) => s.key === "pickup").lines.join(" | ")).toContain("Rosa Alvarez");
  });

  it("keeps an owner-stated pickup claim pending: Ask refuses to imply permission until a signed form exists", async () => {
    const { app, db } = setup();
    const owner = await demoJar(app, "owner");
    const sitter = await demoJar(app, "sitter");
    // No signed pickup authorization on file yet — only an owner note recorded in the book.
    const add = await call(app, owner, "POST", "/api/facts", {
      json: {
        subject: "Sam",
        predicate: "pickup_authorized",
        value: "Jules is authorized to collect Sam from school",
        quote: "Jules is authorized to collect Sam from school",
        category: "school",
        sensitivity: "household",
      },
    });
    expect(add.status, await add.clone().text()).toBe(201);
    const before = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Can Jules collect Sam from school?" } })).json()) as any;
    expect(before.status).toBe("refused");
    expect(before.kind).toBe("unknown");
    expect(before.answer).not.toMatch(/yes|authorized to collect/i);
    expect(before.answer).toMatch(/won't guess/i);

    // Uploading a signed authorization naming the sitter makes the helper answer explicit.
    const form = new FormData();
    form.set(
      "file",
      new File(
        [
          "Riverbend Elementary — Authorized Pickup Form\nDate signed: 2026-12-01\nAuthorized adults:\n- Maya Alvarez (mother)\n- Dev Alvarez (father)\n- Rosa Alvarez (grandmother)\n- Jules (sitter)\n",
        ],
        "signed-pickup-authorization.md",
        { type: "text/markdown" },
      ),
    );
    form.set("category", "school");
    form.set("sensitivity", "household");
    const upload = await call(app, owner, "POST", "/api/documents", { form });
    expect(upload.status, await upload.clone().text()).toBe(201);
    const after = (await (await call(app, sitter, "POST", "/api/ask", { json: { text: "Can Jules collect Sam from school?" } })).json()) as any;
    expect(after.status).toBe("answered");
    expect(after.answer).toContain("Jules is on the signed pickup list");
    expect(after.citation.documentName).toBe("signed-pickup-authorization.md");
  });
});

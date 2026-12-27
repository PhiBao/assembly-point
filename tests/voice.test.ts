import { describe, expect, it } from "vitest";
import type { Hono } from "hono";
import { createApp, createContext, type AppContext } from "../server/src/app";
import { parseConfig } from "../server/src/config";
import { openDb, type Db } from "../server/src/db";
import type { AppEnv } from "../server/src/auth/middleware";
import type { WorkOsAuth } from "../server/src/auth/workos";
import { DeepgramError, DeepgramService } from "../server/src/services/deepgram";
import { MAX_AUDIO_BYTES } from "../shared/src/constants";

const APP_URL = "http://localhost:8080";

class FakeDeepgram {
  transcribeCalls: Array<{ bytes: number; contentType: string }> = [];
  speakCalls: string[] = [];
  transcript = "The go-bag is in the hall closet with water, flashlights and batteries.";
  failTranscribe = false;
  failSpeak = false;
  async transcribe(audio: Uint8Array, contentType: string) {
    if (this.failTranscribe) throw new DeepgramError("upstream 502");
    this.transcribeCalls.push({ bytes: audio.byteLength, contentType });
    return { transcript: this.transcript, ms: 120, durationSeconds: 3.2 };
  }
  async speak(text: string) {
    if (this.failSpeak) throw new DeepgramError("upstream down");
    this.speakCalls.push(text);
    return { audio: new Uint8Array(Buffer.from("ID3-fake-mp3-audio")), contentType: "audio/mpeg", ms: 80 };
  }
}

class Jar {
  cookies = new Map<string, string>();
  header() {
    return [...this.cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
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
  db.run("INSERT INTO households (id, name, is_demo, generation, created_at) VALUES (1, ?, 1, ?, ?)", "The Alvarez House", "gen1", now);
  for (const [name, email, role, active] of [
    ["Maya Alvarez", "maya@alvarez.example", "owner", 1],
    ["Dev Alvarez", "dev@alvarez.example", "family", 1],
    ["Jules", "jules@alvarez.example", "sitter", 0],
  ] as const) {
    db.run("INSERT INTO people (household_id, display_name, email, role, active, verified_at, created_at) VALUES (1, ?, ?, ?, ?, ?, ?)", name, email, role, active, now, now);
  }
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
  const ctx: AppContext = createContext(config, { db, workos: { enabled: false } as unknown as WorkOsAuth });
  const deepgram = new FakeDeepgram();
  ctx.deepgram = deepgram as unknown as DeepgramService;
  const app: Hono<AppEnv> = createApp(ctx);
  return { app, ctx, db, deepgram };
}

async function csrf(app: Hono<AppEnv>, jar: Jar): Promise<string> {
  const res = await app.request("/api/csrf", { headers: jar.cookies.size ? { cookie: jar.header() } : {} });
  jar.apply(res);
  return ((await res.json()) as any).csrfToken;
}

async function call(app: Hono<AppEnv>, jar: Jar, method: string, path: string, opts: { json?: unknown; form?: FormData; headers?: Record<string, string>; origin?: string | null; csrfToken?: string | null } = {}) {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) };
  if (method !== "GET") {
    headers.origin = opts.origin === null ? "" : opts.origin ?? APP_URL;
    const token = opts.csrfToken === undefined ? await csrf(app, jar) : opts.csrfToken;
    if (token) headers["x-csrf-token"] = token;
  }
  if (opts.json !== undefined) headers["content-type"] = "application/json";
  if (jar.cookies.size) headers.cookie = jar.header();
  if (headers.origin === "") delete headers.origin;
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

function audioForm(bytes: Uint8Array | string, mime = "audio/webm;codecs=opus", durationMs?: number) {
  const form = new FormData();
  const part = typeof bytes === "string" ? bytes : (new Uint8Array(bytes).buffer as ArrayBuffer);
  form.set("audio", new File([part], "clip.webm", { type: mime }));
  if (durationMs !== undefined) form.set("durationMs", String(durationMs));
  return form;
}

describe("T16 voice routes", () => {
  it("transcribes multipart audio for any signed-in/demo role without storing it", async () => {
    const { app, db, deepgram } = setup();
    const sitter = await demoJar(app, "sitter");
    const before = {
      docs: db.get<{ n: number }>("SELECT COUNT(*) AS n FROM documents")!.n,
      facts: db.get<{ n: number }>("SELECT COUNT(*) AS n FROM facts")!.n,
      audit: db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events")!.n,
    };
    const audio = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]);
    const res = await call(app, sitter, "POST", "/api/voice/transcribe", { form: audioForm(audio, "audio/webm;codecs=opus", 3200) });
    expect(res.status, await res.clone().text()).toBe(200);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ ok: true, transcript: deepgram.transcript, durationSeconds: 3.2 });
    expect(deepgram.transcribeCalls).toEqual([{ bytes: 8, contentType: "audio/webm;codecs=opus" }]);
    // No audio/text persisted or audited.
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM documents")!.n).toBe(before.docs);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM facts")!.n).toBe(before.facts);
    expect(db.get<{ n: number }>("SELECT COUNT(*) AS n FROM audit_events")!.n).toBe(before.audit);
    // Auth/CSRF/origin.
    expect((await call(app, new Jar(), "POST", "/api/voice/transcribe", { form: audioForm(audio) })).status).toBe(401);
    expect((await call(app, sitter, "POST", "/api/voice/transcribe", { form: audioForm(audio), csrfToken: null })).status).toBe(403);
    expect((await call(app, sitter, "POST", "/api/voice/transcribe", { form: audioForm(audio), origin: "https://evil.example" })).status).toBe(403);
  });

  it("validates audio presence, size, type and duration; degrades cleanly when Deepgram fails", async () => {
    const { app, deepgram } = setup();
    const owner = await demoJar(app, "owner");
    const missing = new FormData();
    missing.set("durationMs", "1000");
    let res = await call(app, owner, "POST", "/api/voice/transcribe", { form: missing });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe("missing_audio");

    res = await call(app, owner, "POST", "/api/voice/transcribe", { form: audioForm(new Uint8Array(0)) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe("empty_audio");

    res = await call(app, owner, "POST", "/api/voice/transcribe", { form: audioForm("hello", "text/plain") });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe("unsupported_audio");

    res = await call(app, owner, "POST", "/api/voice/transcribe", { form: audioForm(new Uint8Array(MAX_AUDIO_BYTES + 1)) });
    expect(res.status).toBe(413);
    expect(((await res.json()) as any).error.code).toBe("too_large");

    res = await call(app, owner, "POST", "/api/voice/transcribe", { form: audioForm("sound", "audio/webm", 61000) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as any).error.code).toBe("too_long");

    deepgram.failTranscribe = true;
    res = await call(app, owner, "POST", "/api/voice/transcribe", { form: audioForm("sound", "audio/webm") });
    expect(res.status).toBe(502);
    const err = (await res.json()) as any;
    expect(err.error.code).toBe("transcribe_failed");
    expect(err.error.message).toMatch(/type your answer instead/i);
  });

  it("speaks text as audio/mpeg and validates input and failures", async () => {
    const { app, deepgram } = setup();
    const owner = await demoJar(app, "owner");
    const res = await call(app, owner, "POST", "/api/voice/speak", { json: { text: "Saved. Re-running the drill." } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("audio/mpeg");
    expect(res.headers.get("cache-control")).toBe("no-store");
    const bytes = Buffer.from(await res.arrayBuffer());
    expect(bytes.toString()).toBe("ID3-fake-mp3-audio");
    expect(res.headers.get("content-length")).toBe(String(bytes.length));
    expect(deepgram.speakCalls).toEqual(["Saved. Re-running the drill."]);

    for (const body of [{ text: "" }, { text: "x".repeat(601) }, {}, { text: 123 }]) {
      const bad = await call(app, owner, "POST", "/api/voice/speak", { json: body });
      expect(bad.status).toBe(400);
    }
    deepgram.failSpeak = true;
    const failed = await call(app, owner, "POST", "/api/voice/speak", { json: { text: "hello" } });
    expect(failed.status).toBe(502);
    const err = (await failed.json()) as any;
    expect(err.error.code).toBe("speak_failed");
    expect(err.error.message).toMatch(/browser's voice/i);
    expect((await call(app, new Jar(), "POST", "/api/voice/speak", { json: { text: "hello" } })).status).toBe(401);
  });

  it("rate limits per IP per hour and globally per day with 429 + Retry-After", async () => {
    const { app } = setup({
      RATE_SPEAK_PER_HOUR_PER_IP: "2",
      RATE_SPEAK_GLOBAL_PER_DAY: "50",
      RATE_VOICE_PER_HOUR_PER_IP: "1",
      RATE_VOICE_GLOBAL_PER_DAY: "50",
    });
    const owner = await demoJar(app, "owner");
    for (let i = 0; i < 2; i++) {
      const r = await call(app, owner, "POST", "/api/voice/speak", { json: { text: `chunk ${i}` }, headers: { "x-forwarded-for": "203.0.113.10" } });
      expect(r.status).toBe(200);
    }
    const limited = await call(app, owner, "POST", "/api/voice/speak", { json: { text: "one too many" }, headers: { "x-forwarded-for": "203.0.113.10" } });
    expect(limited.status).toBe(429);
    expect(((await limited.json()) as any).error.code).toBe("rate_limited");
    expect(Number(limited.headers.get("retry-after"))).toBeGreaterThan(0);
    // Another IP still has its own speak budget.
    const otherIp = await call(app, owner, "POST", "/api/voice/speak", { json: { text: "other ip" }, headers: { "x-forwarded-for": "203.0.113.11" } });
    expect(otherIp.status).toBe(200);

    // Voice transcribe: 1/hour/IP.
    const t1 = await call(app, owner, "POST", "/api/voice/transcribe", { form: audioForm("a", "audio/webm"), headers: { "x-forwarded-for": "203.0.113.10" } });
    expect(t1.status).toBe(200);
    const t2 = await call(app, owner, "POST", "/api/voice/transcribe", { form: audioForm("b", "audio/webm"), headers: { "x-forwarded-for": "203.0.113.10" } });
    expect(t2.status).toBe(429);
  });

  it("enforces the global daily speak limit across IPs", async () => {
    const { app } = setup({ RATE_SPEAK_PER_HOUR_PER_IP: "10", RATE_SPEAK_GLOBAL_PER_DAY: "1" });
    const owner = await demoJar(app, "owner");
    const first = await call(app, owner, "POST", "/api/voice/speak", { json: { text: "first" }, headers: { "x-forwarded-for": "203.0.113.20" } });
    expect(first.status).toBe(200);
    const second = await call(app, owner, "POST", "/api/voice/speak", { json: { text: "second" }, headers: { "x-forwarded-for": "203.0.113.21" } });
    expect(second.status).toBe(429);
    expect(((await second.json()) as any).error.code).toBe("rate_limited");
  });
});

describe("T16 DeepgramService (gateway contract, mocked)", () => {
  function service() {
    const calls: Array<{ route: string; path: string; opts: any }> = [];
    const gw = {
      request: async (route: string, path: string, opts: any) => {
        calls.push({ route, path, opts });
        if (path.startsWith("v1/listen")) {
          return {
            json: {
              results: { channels: [{ alternatives: [{ transcript: "The go-bag is in the hall closet." }] }] },
              metadata: { duration: 4.2 },
            },
            bytes: new Uint8Array(0),
            contentType: "application/json",
            ms: 100,
          };
        }
        return { json: null, bytes: new Uint8Array(Buffer.from("mp3bytes")), contentType: "audio/mpeg", ms: 90 };
      },
    };
    return { svc: new DeepgramService(gw as any, "nova-3", "aura-2-thalia-en"), calls };
  }

  it("calls /v1/listen?model=nova-3&smart_format=true and /v1/speak?model=aura-2-thalia-en", async () => {
    const { svc, calls } = service();
    const result = await svc.transcribe(new Uint8Array([1, 2, 3]), "audio/webm;codecs=opus");
    expect(result).toEqual({ transcript: "The go-bag is in the hall closet.", ms: expect.any(Number), durationSeconds: 4.2 });
    expect(calls[0].route).toBe("deepgram");
    expect(calls[0].path).toBe("v1/listen?model=nova-3&smart_format=true");
    expect(calls[0].opts).toMatchObject({ method: "POST", headers: { "content-type": "audio/webm" } });
    expect(Buffer.from(calls[0].opts.body).toString("hex")).toBe("010203");

    const speech = await svc.speak("  Hello from the house.  ");
    expect(Buffer.from(speech.audio).toString()).toBe("mp3bytes");
    expect(speech.contentType).toBe("audio/mpeg");
    expect(calls[1].path).toBe("v1/speak?model=aura-2-thalia-en");
    expect(calls[1].opts.body).toEqual({ text: "Hello from the house." });
  });

  it("rejects oversized, empty, unsupported or overlong inputs before calling the gateway", async () => {
    const { svc, calls } = service();
    await expect(svc.transcribe(new Uint8Array(0), "audio/webm")).rejects.toBeInstanceOf(DeepgramError);
    await expect(svc.transcribe(new Uint8Array(11), "video/mp4")).rejects.toThrow(/unsupported audio type/);
    await expect(svc.transcribe(new Uint8Array(MAX_AUDIO_BYTES + 1), "audio/webm")).rejects.toThrow(/too large/);
    await expect(svc.speak("")).rejects.toThrow(/1\.\.600/);
    await expect(svc.speak("x".repeat(601))).rejects.toThrow(/1\.\.600/);
    expect(calls).toHaveLength(0);
  });
});

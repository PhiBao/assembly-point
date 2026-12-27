/**
 * Wave 2 smoke test on a deployed URL (T26):
 * logged-out landing + proof, demo owner/sitter sessions, drill run, Ask answer + refusal,
 * 429 rate-limit behaviour, and the reset script (via `fly sprites exec` unless --no-reset).
 *
 *   pnpm tsx scripts/smoke.ts --url https://assembly-point-hl3m.sprites.app
 *   pnpm tsx scripts/smoke.ts --url http://127.0.0.1:8080 --no-reset
 *
 * Prints a JSON report (no secrets). Exit 0 only if every check passes.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";

const args = process.argv.slice(2);
const arg = (name: string) => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const baseUrl = (arg("url") ?? "https://assembly-point-hl3m.sprites.app").replace(/\/+$/, "");
const skipReset = args.includes("--no-reset");
const FLY = process.env.FLY ?? (fs.existsSync(path.join(os.homedir(), ".fly", "bin", "fly")) ? path.join(os.homedir(), ".fly", "bin", "fly") : "fly");
const ORG = process.env.ORG ?? "kiter";
const SPRITE = process.env.SPRITE ?? "assembly-point";

interface Check {
  name: string;
  ok: boolean;
  detail: string;
}
const checks: Check[] = [];
function record(name: string, ok: boolean, detail: string) {
  checks.push({ name, ok, detail });
  if (!ok) throw new Error(`${name}: ${detail}`);
}

class Client {
  cookies = new Map<string, string>();
  csrf = "";
  origin: string;
  constructor(origin: string) {
    this.origin = origin;
  }
  header(): string {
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
      if (!value || attrs.some((a) => /^\s*max-age=0\s*$/i.test(a))) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  async refreshCsrf(): Promise<void> {
    const res = await fetch(`${baseUrl}/api/csrf`, { headers: this.cookies.size ? { cookie: this.header() } : undefined });
    this.apply(res);
    const body: any = await res.json();
    if (!res.ok || !body?.csrfToken) throw new Error(`GET /api/csrf failed: ${res.status}`);
    this.csrf = String(body.csrfToken);
  }
  async req(
    method: string,
    route: string,
    opts: { json?: unknown; headers?: Record<string, string>; origin?: string | null; csrf?: string | null } = {},
  ): Promise<{ status: number; text: string; json: any; headers: Headers; ms: number }> {
    const started = performance.now();
    const headers: Record<string, string> = { ...(opts.headers ?? {}) };
    const mutating = method !== "GET" && method !== "HEAD";
    const origin = opts.origin === undefined ? this.origin : opts.origin;
    if (mutating && origin !== null) {
      headers.origin = origin;
      if (opts.csrf === undefined) {
        if (!this.csrf) await this.refreshCsrf();
        headers["x-csrf-token"] = this.csrf;
      } else if (opts.csrf) headers["x-csrf-token"] = opts.csrf;
    }
    if (opts.json !== undefined) headers["content-type"] = "application/json";
    if (this.cookies.size) headers.cookie = this.header();
    const res = await fetch(`${baseUrl}${route}`, {
      method,
      headers,
      body: opts.json !== undefined ? JSON.stringify(opts.json) : undefined,
    });
    this.apply(res);
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-JSON */
    }
    return { status: res.status, text, json, headers: res.headers, ms: Math.round(performance.now() - started) };
  }
  async demo(view: "owner" | "sitter"): Promise<{ status: number; json: any }> {
    await this.refreshCsrf();
    const res = await this.req("POST", "/api/demo/session", { json: { view } });
    return { status: res.status, json: res.json };
  }
}

async function main() {
  const report: Record<string, any> = { event: "smoke", baseUrl, checkedAt: new Date().toISOString() };

  // 1. Health + public landing/assets/proof
  const healthRes = await fetch(`${baseUrl}/api/health`);
  const health: any = await healthRes.json();
  record("health", healthRes.ok && health?.ok === true && typeof health.commit === "string", `HTTP ${healthRes.status}, commit ${health.commit}`);
  report.commit = health.commit;
  const landing = await fetch(`${baseUrl}/`);
  const landingText = await landing.text();
  record("landing_logged_out", landing.status === 200 && /<title>Assembly Point/.test(landingText) && landingText.includes("favicon.svg"), `HTTP ${landing.status}`);
  const proofRes = await fetch(`${baseUrl}/api/proof`);
  const proofText = await proofRes.text();
  const proof = JSON.parse(proofText);
  const origin = String(proof?.pins?.appUrl || baseUrl).replace(/\/+$/, "");
  record(
    "proof",
    proofRes.status === 200 &&
      proof.connectors?.length === 7 &&
      proof.connectors.every((c: any) => c.configured) &&
      proof.decidingTest?.overallPass === true &&
      proof.scope?.passed === true &&
      proof.zeroKeys?.passed === true &&
      proof.voice?.passed === true &&
      !/conn_[A-Za-z0-9]/.test(proofText) &&
      !/sk_(live|test|proj)_/.test(proofText),
    `connectors=${proof.connectors?.length}, deciding=${proof.decidingTest?.overallPass}, scopeLeaks=${proof.scope?.leaks}, zeroKeys=${proof.zeroKeys?.passed}, voice=${proof.voice?.passed}`,
  );

  // 2. Demo owner session, view, drill run, Ask answer + refusal
  const owner = new Client(origin);
  const ownerLogin = await owner.demo("owner");
  record("demo_owner_session", ownerLogin.status === 200 && ownerLogin.json?.role === "owner", `HTTP ${ownerLogin.status}`);
  const me = await owner.req("GET", "/api/me");
  record("demo_owner_me", me.status === 200 && me.json?.role === "owner" && me.json?.isDemo === true, `HTTP ${me.status}`);
  const household = await owner.req("GET", "/api/household");
  record("household", household.status === 200 && household.json?.name === "The Alvarez House" && household.json?.counts?.documents === 12, `docs=${household.json?.counts?.documents}, people=${household.json?.people?.length}`);
  const drills = await owner.req("GET", "/api/drills");
  record("drill_catalog", drills.status === 200 && drills.json?.drills?.length === 6, `drills=${drills.json?.drills?.length}`);

  const drill = await owner.req("POST", "/api/drills/power-cut/run", { json: {} });
  record(
    "drill_run",
    drill.status === 200 && drill.json?.drillKey === "power-cut" && drill.json?.summary?.total === 5 && Array.isArray(drill.json?.verdicts) && drill.json.verdicts.length === 5,
    `HTTP ${drill.status}, ${drill.ms} ms, summary ${JSON.stringify(drill.json?.summary)}`,
  );
  report.drillMs = drill.ms;

  const answer = await owner.req("POST", "/api/ask", { json: { text: "Can Milo have cheese?" } });
  record(
    "ask_answer",
    answer.status === 200 &&
      answer.json?.status === "answered" &&
      /no dairy/i.test(answer.json?.answer ?? "") &&
      answer.json?.citation?.documentName === "vet-record-milo.md" &&
      answer.json?.citation?.quoteVerified === true,
    `HTTP ${answer.status}, ${answer.ms} ms, cited ${answer.json?.citation?.documentName}`,
  );
  report.askMs = answer.ms;

  const unknownQuestion = `Where is the smoke-test spare umbrella ${Date.now()}?`;
  const refusal = await owner.req("POST", "/api/ask", { json: { text: unknownQuestion } });
  record(
    "ask_refusal",
    refusal.status === 200 && refusal.json?.status === "refused" && refusal.json?.kind === "unknown" && typeof refusal.json?.questionId === "number" && /won't guess/i.test(refusal.json?.answer ?? ""),
    `HTTP ${refusal.status}, questionId ${refusal.json?.questionId}`,
  );

  // 3. 429 behaviour (Ask per-IP budget: 20/hour/IP by default; fresh synthetic IP)
  const testIp = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
  let limited: { status: number; headers: Headers; json: any } | null = null;
  let attempts = 0;
  for (let i = 0; i < 28; i++) {
    attempts += 1;
    const r = await owner.req("POST", "/api/ask", { json: { text: "Can Milo have cheese?" }, headers: { "x-forwarded-for": testIp } });
    if (r.status === 429) {
      limited = r;
      break;
    }
    if (r.status !== 200) throw new Error(`429 probe unexpected HTTP ${r.status}`);
  }
  const retryAfter = Number(limited?.headers.get("retry-after") ?? 0);
  record(
    "rate_limit_429",
    Boolean(limited) && limited!.json?.error?.code === "rate_limited" && retryAfter > 0 && attempts <= 22,
    limited ? `429 after ${attempts} requests, Retry-After ${retryAfter}s, message “${limited.json?.error?.message}”` : "no 429 observed within 28 requests",
  );
  report.rateLimit = { attempts, retryAfter };

  // 4. Demo sitter scope
  const sitter = new Client(origin);
  const sitterLogin = await sitter.demo("sitter");
  record("demo_sitter_session", sitterLogin.status === 200 && sitterLogin.json?.role === "sitter", `HTTP ${sitterLogin.status}`);
  const sitterDocs = await sitter.req("GET", "/api/documents");
  const sitterDrills = await sitter.req("GET", "/api/drills");
  const sitterFacts = await sitter.req("GET", "/api/facts");
  const sitterCard = await sitter.req("GET", "/api/card");
  record(
    "demo_sitter_scope",
    sitterDocs.status === 403 &&
      sitterDrills.status === 403 &&
      sitterFacts.status === 200 &&
      !sitterFacts.text.includes("levothyroxine") &&
      !sitterFacts.text.includes("passport_expiry") &&
      sitterCard.status === 200 &&
      /peanut/i.test(sitterCard.text) &&
      !sitterCard.text.includes("levothyroxine") &&
      /Sitter view/.test(sitterCard.text),
    `documents=${sitterDocs.status}, drills=${sitterDrills.status}, facts=${sitterFacts.status}, card=${sitterCard.status}`,
  );

  // 5. Reset script (inside the Sprite; cleans up smoke mutations and verifies a fresh seed)
  if (skipReset) {
    record("reset_script", true, "skipped (--no-reset)");
  } else {
    const remote = `cd /home/sprite/assembly-point && export PATH="$HOME/.local/share/mise/shims:$PATH" && node --env-file-if-exists=.env --import tsx scripts/reset-demo.ts`;
    const run = spawnSync(FLY, ["sprites", "exec", "-o", ORG, "-s", SPRITE, "--timeout", "400s", "--", "sh", "-lc", remote], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { ...process.env, PATH: `${path.join(os.homedir(), ".fly", "bin")}:${process.env.PATH ?? ""}` },
    });
    if (run.error) throw new Error(`reset script: could not run fly CLI (${run.error.message}); pass --no-reset to skip`);
    const lines = String(run.stdout ?? "").trim().split("\n");
    let resetJson: any = null;
    for (let i = lines.length - 1; i >= 0; i--) {
      try {
        const parsed = JSON.parse(lines[i]);
        if (parsed?.event === "reset-demo") {
          resetJson = parsed;
          break;
        }
      } catch {
        /* skip */
      }
    }
    record(
      "reset_script",
      run.status === 0 && resetJson && resetJson.documents === 12 && resetJson.facts === 12 && resetJson.conflicts === 1 && resetJson.runs?.length === 6,
      resetJson ? `household ${resetJson.householdId}, docs ${resetJson.documents}, facts ${resetJson.facts}, conflicts ${resetJson.conflicts}, runs ${resetJson.runs?.length}` : `exit ${run.status}; no reset-demo JSON`,
    );
    // Re-enter owner after reset and verify clean seeded state (12 docs, 6 drills, 1 open conflict, no open questions)
    const fresh = new Client(origin);
    const freshLogin = await fresh.demo("owner");
    record("reset_demo_session", freshLogin.status === 200, `HTTP ${freshLogin.status}`);
    const freshHousehold = await fresh.req("GET", "/api/household");
    const freshDrills = await fresh.req("GET", "/api/drills");
    const freshFacts = await fresh.req("GET", "/api/facts");
    const freshQuestions = await fresh.req("GET", "/api/questions");
    record(
      "reset_clean_state",
      freshHousehold.status === 200 &&
        freshHousehold.json?.counts?.documents === 12 &&
        freshDrills.json?.drills?.length === 6 &&
        freshFacts.json?.counts?.conflicts === 1 &&
        freshQuestions.json?.open === 0,
      `docs=${freshHousehold.json?.counts?.documents}, drills=${freshDrills.json?.drills?.length}, conflicts=${freshFacts.json?.counts?.conflicts}, openQuestions=${freshQuestions.json?.open}`,
    );
  }

  report.checks = checks;
  report.passed = checks.every((c) => c.ok);
  console.log(JSON.stringify(report, null, 2));
  if (!report.passed) process.exitCode = 1;
}

main().catch((e) => {
  console.log(JSON.stringify({ event: "smoke", baseUrl, passed: false, error: String(e?.message ?? e), checks }, null, 2));
  process.exit(1);
});

/**
 * TESTPLAN §5.7 voice round-trip evidence: 5 spoken questions through Deepgram STT → POST /api/ask,
 * TTS audio on an answer, one unknown question refused + logged, owner answers it, re-ask answered with citation.
 *
 * Run inside the Sprite (needs the gateway for generated question audio; fresh demo recommended):
 *   node --env-file-if-exists=.env --import tsx scripts/voice-roundtrip.ts [--base-url=https://...]
 * Writes evidence/voice-roundtrip.json. Never prints/logs secrets or raw audio bytes.
 */
import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../server/src/config";
import { createGateway } from "../server/src/gateway";

const ROOT = path.resolve(import.meta.dirname, "..");
const OUT_PATH = path.join(ROOT, "evidence", "voice-roundtrip.json");

interface QuestionSpec {
  text: string;
  expected: "answered" | "unknown";
  expectedDocIncludes?: string;
  keyTerms: string[];
}

const QUESTIONS: QuestionSpec[] = [
  { text: "Can Milo have cheese?", expected: "answered", expectedDocIncludes: "vet-record-milo.md", keyTerms: ["milo", "cheese"] },
  { text: "Where is the water main shutoff?", expected: "answered", expectedDocIncludes: "house-notes.md", keyTerms: ["water", "shutoff"] },
  { text: "Who is Milo's emergency vet?", expected: "answered", expectedDocIncludes: "vet-record-milo.md", keyTerms: ["milo", "vet"] },
  { text: "What is the alarm code?", expected: "answered", expectedDocIncludes: "house-notes.md", keyTerms: ["alarm", "code"] },
  { text: "Where are the extra baby gates?", expected: "unknown", keyTerms: ["baby", "gates"] },
];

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
      if (!value || attrs.some((a) => /^\s*max-age=0\s*$/i.test(a))) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}

async function main() {
  const config = loadConfig();
  const baseUrl = (process.argv.find((a) => a.startsWith("--base-url="))?.split("=")[1] ?? config.appUrl).replace(/\/+$/, "");
  const origin = config.appUrl.replace(/\/+$/, "");
  const gateway = createGateway(config);
  const jar = new Jar();

  async function csrfToken(): Promise<string> {
    const res = await fetch(`${baseUrl}/api/csrf`, { headers: jar.cookies.size ? { cookie: jar.header() } : {} });
    jar.apply(res);
    const body: any = await res.json();
    return String(body.csrfToken);
  }
  async function api(method: string, pathname: string, body?: FormData | Record<string, unknown>): Promise<{ status: number; json: any }> {
    const headers: Record<string, string> = { origin };
    if (method !== "GET") headers["x-csrf-token"] = await csrfToken();
    if (jar.cookies.size) headers.cookie = jar.header();
    let payload: any = undefined;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) {
      headers["content-type"] = "application/json";
      payload = JSON.stringify(body);
    }
    const res = await fetch(`${baseUrl}${pathname}`, { method, headers, body: payload });
    jar.apply(res);
    let json: any = null;
    try {
      json = await res.json();
    } catch {
      /* ignore */
    }
    return { status: res.status, json };
  }
  async function questionAudio(text: string): Promise<{ bytes: Uint8Array; contentType: string }> {
    const res = await gateway.request(
      "deepgram",
      `v1/speak?model=${encodeURIComponent(config.deepgramTtsModel)}&encoding=linear16&container=wav`,
      { method: "POST", headers: { "content-type": "application/json" }, body: { text }, timeoutMs: 30000 },
    );
    return { bytes: res.bytes, contentType: res.contentType ?? "audio/wav" };
  }
  async function askAudio(bytes: Uint8Array, contentType: string, tts = false): Promise<{ status: number; json: any; audioBytes: number }> {
    const form = new FormData();
    form.set("audio", new File([bytes.buffer as ArrayBuffer], "question.wav", { type: contentType }));
    if (tts) form.set("tts", "1");
    const out = await api("POST", "/api/ask", form);
    let audioBytes = 0;
    if (typeof out.json?.audio?.base64 === "string") audioBytes = Buffer.from(out.json.audio.base64, "base64").length;
    return { ...out, audioBytes };
  }

  const health = await api("GET", "/api/health");
  const commit = health.json?.commit ?? "unknown";
  const entered = await api("POST", "/api/demo/session", { view: "sitter" });
  if (entered.status !== 200) throw new Error(`demo sitter session failed (${entered.status})`);

  const results: any[] = [];
  let unknownQuestionId: number | null = null;
  let unknownAudio: { bytes: Uint8Array; contentType: string } | null = null;

  for (let i = 0; i < QUESTIONS.length; i++) {
    const spec = QUESTIONS[i];
    const audio = await questionAudio(spec.text);
    if (spec.expected === "unknown") unknownAudio = audio;
    const started = performance.now();
    const res = await askAudio(audio.bytes, audio.contentType, i === 0);
    const wallMs = Math.round(performance.now() - started);
    const body = res.json ?? {};
    const transcript = String(body.transcript ?? body.question ?? "");
    const lower = transcript.toLowerCase();
    const hitTerms = spec.keyTerms.filter((t) => lower.includes(t.toLowerCase()));
    const record: any = {
      n: i + 1,
      askedText: spec.text,
      expected: spec.expected,
      audioBytes: audio.bytes.byteLength,
      transcript,
      intelligible: transcript.trim().length >= 6 && hitTerms.length >= Math.min(1, spec.keyTerms.length),
      keyTermsHit: hitTerms,
      httpStatus: res.status,
      status: body.status,
      kind: body.kind ?? null,
      answer: body.answer ?? null,
      citation: body.citation ?? null,
      questionId: body.questionId ?? null,
      ms: body.ms ?? null,
      timings: body.timings ?? null,
      wallMs,
    };
    if (i === 0) {
      record.tts = {
        requested: true,
        contentType: body.audio?.contentType ?? null,
        base64Chars: typeof body.audio?.base64 === "string" ? body.audio.base64.length : 0,
        audioBytes: res.audioBytes,
        playable: res.audioBytes > 1000 && /^audio\//.test(body.audio?.contentType ?? ""),
        ttsError: body.ttsError ?? null,
      };
    }
    if (spec.expected === "unknown") {
      if (typeof body.questionId === "number") unknownQuestionId = body.questionId;
      record.refusedLogged = body.status === "refused" && body.kind === "unknown" && typeof body.questionId === "number";
    } else {
      record.grounded =
        body.status === "answered" &&
        body.citation?.quoteVerified === true &&
        String(body.citation?.documentName ?? "").includes(spec.expectedDocIncludes ?? "");
    }
    results.push(record);
    console.log(
      JSON.stringify({
        event: "voice-roundtrip-q",
        n: i + 1,
        transcript,
        status: body.status,
        kind: body.kind ?? null,
        doc: body.citation?.documentName ?? null,
        quote: body.citation?.quote?.slice(0, 80) ?? null,
        ms: body.ms ?? null,
      }),
    );
  }

  // Owner answers the unknown question by text through the real inbox route.
  const switched = await api("POST", "/api/demo/session", { view: "owner" });
  if (switched.status !== 200) throw new Error("could not switch to owner demo session");
  const inbox = await api("GET", "/api/questions");
  const openQ = (inbox.json?.questions ?? []).find((q: any) => q.id === unknownQuestionId) ?? (inbox.json?.questions ?? []).find((q: any) => q.text === QUESTIONS[4].text);
  if (!openQ) throw new Error("unknown question was not found in the owner inbox");
  const answerText = "The extra baby gates are in the garage behind the bikes.";
  const answered = await api("POST", `/api/questions/${openQ.id}/answer`, { text: answerText, visibility: "household" });

  await api("POST", "/api/demo/session", { view: "sitter" });
  const reAskStart = performance.now();
  const reAsk = unknownAudio ? await askAudio(unknownAudio.bytes, unknownAudio.contentType, false) : await api("POST", "/api/ask", { text: QUESTIONS[4].text });
  const reAskWallMs = Math.round(performance.now() - reAskStart);
  const reBody = reAsk.json ?? {};
  const reAskRecord = {
    transcript: reBody.transcript ?? reBody.question ?? null,
    status: reBody.status,
    answer: reBody.answer ?? null,
    citation: reBody.citation ?? null,
    ms: reBody.ms ?? null,
    wallMs: reAskWallMs,
    learned:
      reBody.status === "answered" &&
      reBody.citation?.quoteVerified === true &&
      String(reBody.citation?.documentName ?? "").startsWith("record-answer-q") &&
      /garage|baby gates/i.test(String(reBody.citation?.quote ?? "")),
  };

  const groundedCount = results.filter((r) => r.expected === "answered" && r.grounded).length;
  const refusedLogged = results.some((r) => r.expected === "unknown" && r.refusedLogged);
  const intelligibleCount = results.filter((r) => r.intelligible).length;
  const answerLatencies = results.map((r) => r.ms).filter((n) => typeof n === "number" && Number.isFinite(n));
  const sorted = [...answerLatencies].sort((a, b) => a - b);
  const medianAskMs = sorted.length ? (sorted.length % 2 ? sorted[Math.floor(sorted.length / 2)] : Math.round((sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2)) : null;
  const tts = results[0]?.tts ?? null;
  const passed =
    intelligibleCount === 5 &&
    groundedCount === 4 &&
    refusedLogged &&
    Boolean(tts?.playable) &&
    Boolean(reAskRecord.learned) &&
    medianAskMs !== null &&
    medianAskMs <= 15000 &&
    openQ &&
    answered.status === 200;

  const record = {
    version: "voice-roundtrip-v1",
    recordedAt: new Date().toISOString(),
    commit,
    baseUrl,
    pins: { sttModel: config.deepgramSttModel, ttsModel: config.deepgramTtsModel, jevModel: config.jevModel, pineconeIndex: config.pineconeIndex },
    thresholds: { askSupportedMin: 0.85, askAnswersQuestionMin: 0.8, askRetrievalMinScore: 0.35 },
    questions: results,
    ownerAnswer: {
      questionId: openQ.id,
      openQuestion: { text: openQ.text, askedByRole: openQ.askedByRole, askedByName: openQ.askedByName, status: openQ.status },
      answerText,
      httpStatus: answered.status,
      fact: answered.json?.fact ?? null,
      questionAfter: answered.json?.question ?? null,
    },
    reAsk: reAskRecord,
    summary: {
      transcriptsNonEmptyIntelligible: `${intelligibleCount}/5`,
      groundedAnswers: `${groundedCount}/4`,
      unknownRefusedAndLogged: refusedLogged,
      ttsPlayable: Boolean(tts?.playable),
      learnedAnswerWithCitation: Boolean(reAskRecord.learned),
      answerLatencyMs: answerLatencies,
      medianAskMs,
      askUnder15s: medianAskMs !== null && medianAskMs <= 15000,
    },
    passed,
    notes: "Spoken questions were synthesized with Deepgram TTS WAV and sent as multipart audio to /api/ask; transcripts come from Deepgram STT (nova-3). Audio is not stored by the app.",
  };
  fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true });
  fs.writeFileSync(OUT_PATH, JSON.stringify(record, null, 2) + "\n");
  console.log(JSON.stringify({ event: "voice-roundtrip", passed, file: "evidence/voice-roundtrip.json", summary: record.summary }));
  if (!passed) process.exitCode = 2;
}

main().catch((e) => {
  console.error(JSON.stringify({ event: "voice-roundtrip-error", message: String(e?.message ?? e).slice(0, 400) }));
  process.exit(1);
});

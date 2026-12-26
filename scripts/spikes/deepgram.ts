/**
 * T06 spike — Deepgram connector: HTTP TTS then prerecorded STT through the Sprites gateway.
 * Run inside the Sprite: cd /home/sprite/assembly-point && node --env-file-if-exists=.env --import tsx scripts/spikes/deepgram.ts
 * Never prints keys/connection IDs. Audio stays in memory/tmp, never committed.
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const ROOT = path.resolve(import.meta.dirname, "../..");
const envFile = path.join(ROOT, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

const GW = process.env.GATEWAY_BASE ?? "http://sprite.internal/v1/gateway";
const CONN = need("DEEPGRAM_CONNECTION_ID");
const STT_MODEL = process.env.DEEPGRAM_STT_MODEL ?? "nova-3";
const TTS_MODEL = process.env.DEEPGRAM_TTS_MODEL ?? "aura-2-thalia-en";
const base = `${GW}/deepgram/${CONN}`;

async function tts(text: string, query: string): Promise<{ status: number; ms: number; buf: Buffer; contentType: string | null }> {
  const started = performance.now();
  const res = await fetch(`${base}/v1/speak?${query}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
    signal: AbortSignal.timeout(30000),
  });
  const buf = Buffer.from(await res.arrayBuffer());
  const ms = Math.round(performance.now() - started);
  if (!res.ok) {
    throw new Error(`TTS HTTP ${res.status}: ${buf.toString("utf8").slice(0, 200)}`);
  }
  return { status: res.status, ms, buf, contentType: res.headers.get("content-type") };
}

async function stt(audio: Buffer, contentType: string): Promise<{ status: number; ms: number; transcript: string; raw: any }> {
  const started = performance.now();
  const res = await fetch(`${base}/v1/listen?model=${encodeURIComponent(STT_MODEL)}&smart_format=true`, {
    method: "POST",
    headers: { "Content-Type": contentType },
    body: new Uint8Array(audio),
    signal: AbortSignal.timeout(60000),
  });
  const text = await res.text();
  const ms = Math.round(performance.now() - started);
  let raw: any = null;
  try {
    raw = JSON.parse(text);
  } catch {
    /* ignore */
  }
  if (!res.ok) throw new Error(`STT HTTP ${res.status}: ${text.slice(0, 200)}`);
  const transcript: string =
    raw?.results?.channels?.[0]?.alternatives?.[0]?.transcript ??
    raw?.results?.channels?.[0]?.alternatives?.[0]?.paragraphs?.transcript ??
    "";
  return { status: res.status, ms, transcript: String(transcript), raw };
}

async function main() {
  const out: any = { started: new Date().toISOString(), sttModel: STT_MODEL, ttsModel: TTS_MODEL };
  const line = "Assembly Point is checking the house. If Sam is in the hospital, call Rosa at five five five, zero one zero, five five zero one.";

  // 1. TTS as WAV so Deepgram STT can transcribe the exact bytes
  const wav = await tts(line, `model=${encodeURIComponent(TTS_MODEL)}&encoding=linear16&container=wav`);
  out.ttsWav = { status: wav.status, ms: wav.ms, bytes: wav.buf.length, contentType: wav.contentType };
  console.log("TTS_WAV", JSON.stringify(out.ttsWav));

  // 2. STT on that WAV
  const heard = await stt(wav.buf, wav.contentType?.split(";")[0] || "audio/wav");
  out.stt = {
    status: heard.status,
    ms: heard.ms,
    transcript: heard.transcript,
    hasAssemblyPoint: /assembly point/i.test(heard.transcript),
    hasSam: /\bsam\b/i.test(heard.transcript),
    hasRosa: /\brosa\b/i.test(heard.transcript),
    responseKeys: heard.raw && typeof heard.raw === "object" ? Object.keys(heard.raw) : [],
    duration: heard.raw?.metadata?.duration ?? null,
  };
  console.log("STT", JSON.stringify(out.stt));

  // 3. TTS as MP3 (what the app will play in browsers)
  const mp3 = await tts("Not in the house's book. Asked Maya.", `model=${encodeURIComponent(TTS_MODEL)}`);
  out.ttsMp3 = { status: mp3.status, ms: mp3.ms, bytes: mp3.buf.length, contentType: mp3.contentType };
  console.log("TTS_MP3", JSON.stringify(out.ttsMp3));

  // keep a tiny local sample out of the repo for manual listening (not committed)
  try {
    const tmp = path.join(os.tmpdir(), "ap-deepgram-sample.wav");
    fs.writeFileSync(tmp, wav.buf);
    out.sampleTmpPath = tmp;
  } catch {
    /* ignore */
  }

  out.pass = Boolean(out.ttsWav.status === 200 && out.stt.status === 200 && out.stt.transcript.length > 20 && out.ttsMp3.status === 200);
  console.log("SPIKE_RESULT " + JSON.stringify(out));
  process.exitCode = out.pass ? 0 : 1;
}

main().catch((e) => {
  console.log("DEEPGRAM FAIL " + String(e?.message ?? e).replace(/[A-Za-z0-9_\-]{36,}/g, "***"));
  process.exit(1);
});

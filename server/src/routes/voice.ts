import { z } from "zod";
import type { Hono } from "hono";
import type { AppContext } from "../app";
import { rolesRequired, type AppEnv } from "../auth/middleware";
import { MAX_AUDIO_BYTES, MAX_AUDIO_SECONDS } from "../../../shared/src/constants";
import { DeepgramError } from "../services/deepgram";
import { GatewayError } from "../gateway";
import { clientIpFromHeaders } from "../middleware/ratelimit";

const SpeakSchema = z.object({ text: z.string().trim().min(1).max(600) });

function rateLimited(c: any, retryAfterSeconds: number) {
  c.header("Retry-After", String(retryAfterSeconds));
  return c.json(
    { error: { code: "rate_limited", message: "Too many voice requests right now. Please wait a bit or type your answer instead." } },
    429,
  );
}

export function registerVoiceRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  // Prerecorded speech-to-text (multipart "audio"; <= 2 MB / 60 s; no audio retained).
  app.post("/api/voice/transcribe", async (c) => {
    const auth = rolesRequired(c, ["owner", "family", "sitter"]);
    if (auth instanceof Response) return auth;
    const ip = clientIpFromHeaders({
      "x-forwarded-for": c.req.header("x-forwarded-for"),
      "x-real-ip": c.req.header("x-real-ip"),
    });
    const limit = ctx.rateLimits.hit(
      "voice",
      ip,
      { perHourPerIp: ctx.config.rateLimits.voicePerHourPerIp, perDayGlobal: ctx.config.rateLimits.voiceGlobalPerDay },
    );
    if (!limit.allowed) return rateLimited(c, limit.retryAfterSeconds);

    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      return c.json({ error: { code: "invalid_request", message: "Send audio as multipart form data (field: audio)." } }, 400);
    }
    const entry = form.get("audio");
    if (!entry || typeof entry === "string") {
      return c.json({ error: { code: "missing_audio", message: "No audio was sent." } }, 400);
    }
    const file = entry as File;
    if (file.size > MAX_AUDIO_BYTES) {
      return c.json({ error: { code: "too_large", message: "Audio is limited to 2 MB (about 60 seconds)." } }, 413);
    }
    const durationRaw = Number(form.get("durationMs"));
    if (Number.isFinite(durationRaw) && durationRaw > MAX_AUDIO_SECONDS * 1000) {
      return c.json({ error: { code: "too_long", message: "Keep voice answers under 60 seconds." } }, 400);
    }
    const mime = (file.type || "audio/webm").split(";")[0].trim().toLowerCase();
    if (!mime.startsWith("audio/")) {
      return c.json({ error: { code: "unsupported_audio", message: "That audio format isn't supported." } }, 400);
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      return c.json({ error: { code: "invalid_request", message: "The audio could not be read." } }, 400);
    }
    if (bytes.byteLength === 0) {
      return c.json({ error: { code: "empty_audio", message: "No audio was captured. Try again or type your answer." } }, 400);
    }
    try {
      // Audio lives only in memory for this request; nothing is written to disk or logged.
      const result = await ctx.deepgram.transcribe(bytes, file.type || mime);
      return c.json({ ok: true, transcript: result.transcript, ms: result.ms, durationSeconds: result.durationSeconds });
    } catch (e: any) {
      if (e instanceof DeepgramError && /unsupported audio type/i.test(e.message)) {
        return c.json({ error: { code: "unsupported_audio", message: "That audio format isn't supported." } }, 400);
      }
      return c.json(
        { error: { code: "transcribe_failed", message: "Voice input could not be transcribed right now. Type your answer instead." } },
        502,
      );
    }
  });

  // Text-to-speech (<= 600 chars) returning audio/mpeg. Rate limited per IP + globally per day.
  app.post("/api/voice/speak", async (c) => {
    const auth = rolesRequired(c, ["owner", "family", "sitter"]);
    if (auth instanceof Response) return auth;
    const ip = clientIpFromHeaders({
      "x-forwarded-for": c.req.header("x-forwarded-for"),
      "x-real-ip": c.req.header("x-real-ip"),
    });
    const limit = ctx.rateLimits.hit(
      "speak",
      ip,
      { perHourPerIp: ctx.config.rateLimits.speakPerHourPerIp, perDayGlobal: ctx.config.rateLimits.speakGlobalPerDay },
    );
    if (!limit.allowed) return rateLimited(c, limit.retryAfterSeconds);

    const body = await c.req.json().catch(() => null);
    const parsed = SpeakSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: { code: "invalid_request", message: "Text to speak must be 1–600 characters." } }, 400);
    }
    try {
      const result = await ctx.deepgram.speak(parsed.data.text);
      return c.body(Buffer.from(result.audio), 200, {
        "Content-Type": result.contentType || "audio/mpeg",
        "Content-Length": String(result.audio.byteLength),
        "Cache-Control": "no-store",
      });
    } catch {
      return c.json(
        { error: { code: "speak_failed", message: "Voice playback failed. Use your browser's voice or read the text instead." } },
        502,
      );
    }
  });
}

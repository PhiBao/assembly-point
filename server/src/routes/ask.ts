import { z } from "zod";
import type { Hono } from "hono";
import type { AppContext } from "../app";
import { rolesRequired, type AppEnv } from "../auth/middleware";
import { AskError, askHouse, type AskActor, type AskDeps } from "../services/ask";
import { clientIpFromHeaders, consumeLlmBudget } from "../middleware/ratelimit";
import { MAX_AUDIO_BYTES, MAX_AUDIO_SECONDS } from "../../../shared/src/constants";

const JsonAskSchema = z.object({
  text: z.string().trim().min(1).max(500),
  tts: z.boolean().optional(),
});

export function registerAskRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  // Ask the house (any role; demo sessions allowed): JSON {text, tts?} or multipart audio (+ optional text, tts, durationMs).
  app.post("/api/ask", async (c) => {
    const auth = rolesRequired(c, ["owner", "family", "sitter"]);
    if (auth instanceof Response) return auth;
    const ip = clientIpFromHeaders({
      "x-forwarded-for": c.req.header("x-forwarded-for"),
      "x-real-ip": c.req.header("x-real-ip"),
    });
    const limit = ctx.rateLimits.hit("ask", ip, {
      perHourPerIp: ctx.config.rateLimits.askPerHourPerIp,
      perDayGlobal: ctx.config.rateLimits.askGlobalPerDay,
    });
    if (!limit.allowed) {
      c.header("Retry-After", String(limit.retryAfterSeconds));
      return c.json(
        { error: { code: "rate_limited", message: "Too many questions right now. Please wait a bit and try again." } },
        429,
      );
    }

    const contentType = (c.req.header("content-type") ?? "").toLowerCase();
    let question = "";
    let tts = false;
    let transcript: string | undefined;
    let audioMs: number | undefined;
    if (contentType.startsWith("multipart/form-data")) {
      let form: FormData;
      try {
        form = await c.req.formData();
      } catch {
        return c.json({ error: { code: "invalid_request", message: "Send the question as JSON or multipart form data." } }, 400);
      }
      tts = form.get("tts") === "1" || form.get("tts") === "true";
      const audioEntry = form.get("audio");
      const textField = form.get("text");
      if (audioEntry && typeof audioEntry !== "string") {
        const file = audioEntry as File;
        if (file.size > MAX_AUDIO_BYTES) {
          return c.json({ error: { code: "too_large", message: "Audio is limited to 2 MB (about 60 seconds)." } }, 413);
        }
        const durationRaw = Number(form.get("durationMs"));
        if (Number.isFinite(durationRaw) && durationRaw > MAX_AUDIO_SECONDS * 1000) {
          return c.json({ error: { code: "too_long", message: "Keep voice questions under 60 seconds." } }, 400);
        }
        const mime = (file.type || "audio/webm").split(";")[0].trim().toLowerCase();
        if (!mime.startsWith("audio/")) {
          return c.json({ error: { code: "unsupported_audio", message: "That audio format isn't supported." } }, 400);
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.byteLength === 0) {
          return c.json({ error: { code: "empty_audio", message: "No audio was captured. Try again or type your question." } }, 400);
        }
        const t0 = performance.now();
        try {
          const result = await ctx.deepgram.transcribe(bytes, file.type || mime);
          transcript = result.transcript;
          audioMs = Math.round(performance.now() - t0);
          question = result.transcript.trim();
        } catch {
          return c.json(
            { error: { code: "transcribe_failed", message: "Voice input could not be transcribed right now — type your question instead." } },
            502,
          );
        }
      } else if (typeof textField === "string") {
        question = textField.trim();
      }
    } else {
      const body = await c.req.json().catch(() => null);
      const parsed = JsonAskSchema.safeParse(body);
      if (!parsed.success) {
        return c.json({ error: { code: "invalid_request", message: "Ask a question (up to 500 characters)." } }, 400);
      }
      question = parsed.data.text;
      tts = Boolean(parsed.data.tts);
    }
    if (!question) return c.json({ error: { code: "invalid_request", message: "Ask a question first." } }, 400);
    if (question.length > 500) return c.json({ error: { code: "invalid_request", message: "Keep questions under 500 characters." } }, 400);

    // Global daily LLM/Jev call budget (D16) — one Ask consumes one Jev grounding call.
    const llmBudget = consumeLlmBudget(ctx);
    if (!llmBudget.allowed) {
      c.header("Retry-After", String(llmBudget.retryAfterSeconds));
      return c.json(
        { error: { code: "rate_limited", message: "The house's daily fact-check budget is used up. Try again tomorrow (UTC)." } },
        429,
      );
    }

    const actor: AskActor = {
      householdId: auth.householdId,
      role: auth.role,
      isDemo: auth.isDemo,
      personId: auth.personId,
      displayName: auth.displayName,
    };
    const deps: AskDeps = {
      db: ctx.db,
      config: ctx.config,
      retriever: ctx.pinecone,
      decision: ctx.jev,
      deepgram: ctx.deepgram,
    };
    try {
      const result = await askHouse(deps, actor, { question, tts });
      return c.json({
        ...result,
        ...(transcript !== undefined ? { transcript } : {}),
        ...(audioMs !== undefined ? { timings: { ...(result.timings ?? {}), audioMs } } : {}),
      });
    } catch (e: any) {
      if (e instanceof AskError) return c.json({ error: { code: e.code, message: e.message } }, e.status as any);
      return c.json({ error: { code: "ask_failed", message: "The house couldn't answer that right now." } }, 500);
    }
  });
}

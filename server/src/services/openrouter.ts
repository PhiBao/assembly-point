import { Gateway, GatewayError } from "../gateway";

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

export interface ChatAttempt {
  model: string;
  ok: boolean;
  status: number | null;
  ms?: number;
  reason?: string;
}

export interface ChatResult {
  content: string;
  modelUsed: string;
  attempts: ChatAttempt[];
  ms: number;
}

export class ModelOutputError extends Error {
  readonly attempts: ChatAttempt[];
  constructor(message: string, attempts: ChatAttempt[]) {
    super(message);
    this.name = "ModelOutputError";
    this.attempts = attempts;
  }
}

function stripCodeFence(s: string): string {
  const t = s.trim();
  const m = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  return m ? m[1].trim() : t;
}

const TRANSIENT_STATUS = new Set([402, 404, 408, 429, 500, 502, 503, 504]);

/**
 * OpenRouter managed connector (chat completions). Free models only.
 * Tries the pinned primary model then fallback models on 429/404/5xx/network or invalid JSON.
 */
export class OpenRouterService {
  private readonly models: string[];
  private readonly timeoutMs: number;

  constructor(
    private readonly gw: Gateway,
    options: { primaryModel: string; fallbackModels?: string[]; timeoutMs?: number },
  ) {
    this.models = [...new Set([options.primaryModel, ...(options.fallbackModels ?? [])].filter(Boolean))];
    this.timeoutMs = options.timeoutMs ?? 45000;
  }

  get modelList(): string[] {
    return [...this.models];
  }

  private async rawCompletion(model: string, messages: ChatMessage[], opts: { temperature?: number; json?: boolean }): Promise<{ content: string; ms: number }> {
    const res = await this.gw.request("openrouter", "v1/chat/completions", {
      method: "POST",
      body: {
        model,
        messages,
        temperature: opts.temperature ?? 0,
        ...(opts.json ? { response_format: { type: "json_object" } } : {}),
      },
      timeoutMs: this.timeoutMs,
      retry: false,
    });
    const content: string = res.json?.choices?.[0]?.message?.content ?? "";
    if (!content) throw new ModelOutputError("empty content", [{ model, ok: false, status: res.status, ms: res.ms, reason: "empty_content" }]);
    return { content, ms: res.ms };
  }

  async chat(messages: ChatMessage[], opts: { temperature?: number } = {}): Promise<ChatResult> {
    const attempts: ChatAttempt[] = [];
    const started = performance.now();
    for (const model of this.models) {
      try {
        const { content, ms } = await this.rawCompletion(model, messages, { temperature: opts.temperature ?? 0 });
        attempts.push({ model, ok: true, status: 200, ms });
        return { content, modelUsed: model, attempts, ms: Math.round(performance.now() - started) };
      } catch (e) {
        if (e instanceof ModelOutputError) {
          attempts.push(...e.attempts);
          continue;
        }
        if (e instanceof GatewayError && (e.status === null || TRANSIENT_STATUS.has(e.status))) {
          attempts.push({ model, ok: false, status: e.status, reason: e.code });
          continue;
        }
        throw e;
      }
    }
    throw new ModelOutputError("all OpenRouter models failed", attempts);
  }

  async chatJson<T>(messages: ChatMessage[], validate: (value: unknown) => T): Promise<{ value: T; result: ChatResult }> {
    const attempts: ChatAttempt[] = [];
    const started = performance.now();
    let lastValidationError = "";
    for (const model of this.models) {
      try {
        const { content, ms } = await this.rawCompletion(model, messages, { json: true });
        try {
          const parsed = JSON.parse(stripCodeFence(content));
          const value = validate(parsed);
          attempts.push({ model, ok: true, status: 200, ms });
          return {
            value,
            result: { content, modelUsed: model, attempts, ms: Math.round(performance.now() - started) },
          };
        } catch (e: any) {
          lastValidationError = String(e?.message ?? e).slice(0, 120);
          attempts.push({ model, ok: false, status: 200, ms, reason: `invalid_output: ${lastValidationError}` });
        }
      } catch (e) {
        if (e instanceof ModelOutputError) {
          attempts.push(...e.attempts);
          continue;
        }
        if (e instanceof GatewayError && (e.status === null || TRANSIENT_STATUS.has(e.status))) {
          attempts.push({ model, ok: false, status: e.status, reason: e.code });
          continue;
        }
        throw e;
      }
    }
    throw new ModelOutputError(
      lastValidationError ? `model output failed validation: ${lastValidationError}` : "all OpenRouter models failed",
      attempts,
    );
  }
}

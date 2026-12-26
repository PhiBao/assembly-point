import { Gateway } from "../gateway";

export class JevParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JevParseError";
  }
}

export type JevQuestionInput = string | { instructions: string; criteria?: { true: string; false: string } };

export interface JevResult {
  model: string;
  answers: Record<string, number>;
  ms: number;
  usage?: { input_tokens?: number; output_tokens?: number };
}

/** TypeSafeAI Jev (`/v1/systemone`) through the Sprites connector gateway. Noul answers are probabilities in [0,1]. */
export class JevService {
  constructor(
    private readonly gw: Gateway,
    private readonly model: string,
    private readonly timeoutMs = 20000,
  ) {}

  async ask(state: string, questions: Record<string, JevQuestionInput>): Promise<JevResult> {
    const names = Object.keys(questions);
    if (names.length === 0) throw new JevParseError("no questions");
    const payloadQuestions: Record<string, { type: "noul"; instructions: string; criteria?: { true: string; false: string } }> = {};
    for (const name of names) {
      const q = questions[name];
      if (typeof q === "string") {
        payloadQuestions[name] = { type: "noul", instructions: q };
      } else {
        payloadQuestions[name] = {
          type: "noul",
          instructions: q.instructions,
          ...(q.criteria ? { criteria: q.criteria } : {}),
        };
      }
    }
    const started = performance.now();
    const res = await this.gw.request("typesafe", "v1/systemone", {
      method: "POST",
      body: { model: this.model, state, questions: payloadQuestions },
      timeoutMs: this.timeoutMs,
    });
    const ms = Math.round(performance.now() - started);
    const answers: Record<string, number> = {};
    for (const name of names) {
      const raw = res.json?.answers?.[name]?.noul;
      const n = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 1) throw new JevParseError(`invalid noul value for ${name}`);
      answers[name] = n;
    }
    return {
      model: String(res.json?.model ?? this.model),
      answers,
      ms,
      usage: res.json?.usage,
    };
  }
}

/**
 * In-memory fixed-window rate limiter for the Sprites single-instance deployment.
 * T21 extends this to every limited route; T16 uses it for voice transcribe/speak.
 */
export interface RateLimitSpec {
  perHourPerIp: number;
  perDayGlobal: number;
}

export interface RateLimitResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export class RateLimiter {
  private readonly ipBuckets = new Map<string, Bucket>();
  private readonly globalBuckets = new Map<string, Bucket>();

  hit(rule: string, ip: string, spec: RateLimitSpec, now = Date.now()): RateLimitResult {
    const hourStart = Math.floor(now / HOUR_MS) * HOUR_MS;
    const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
    const ipKey = `${rule}:${ip}`;
    const globalKey = `${rule}:${dayStart}`;

    let ipBucket = this.ipBuckets.get(ipKey);
    if (!ipBucket || ipBucket.resetAt <= now) {
      ipBucket = { count: 0, resetAt: hourStart + HOUR_MS };
      this.ipBuckets.set(ipKey, ipBucket);
    }
    let globalBucket = this.globalBuckets.get(globalKey);
    if (!globalBucket || globalBucket.resetAt <= now) {
      globalBucket = { count: 0, resetAt: dayStart + DAY_MS };
      this.globalBuckets.set(globalKey, globalBucket);
    }
    if (ipBucket.count >= spec.perHourPerIp) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((ipBucket.resetAt - now) / 1000)) };
    }
    if (globalBucket.count >= spec.perDayGlobal) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((globalBucket.resetAt - now) / 1000)) };
    }
    ipBucket.count += 1;
    globalBucket.count += 1;
    this.prune(now);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  /** Consume only the global daily bucket for a rule (no per-IP bucket). */
  hitGlobal(rule: string, perDayGlobal: number, now = Date.now()): RateLimitResult {
    const dayStart = Math.floor(now / DAY_MS) * DAY_MS;
    const globalKey = `${rule}:${dayStart}`;
    let globalBucket = this.globalBuckets.get(globalKey);
    if (!globalBucket || globalBucket.resetAt <= now) {
      globalBucket = { count: 0, resetAt: dayStart + DAY_MS };
      this.globalBuckets.set(globalKey, globalBucket);
    }
    if (globalBucket.count >= perDayGlobal) {
      return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil((globalBucket.resetAt - now) / 1000)) };
    }
    globalBucket.count += 1;
    this.prune(now);
    return { allowed: true, retryAfterSeconds: 0 };
  }

  private prune(now: number): void {
    if (this.ipBuckets.size > 4000) {
      for (const [key, bucket] of this.ipBuckets) if (bucket.resetAt <= now) this.ipBuckets.delete(key);
    }
    if (this.globalBuckets.size > 400) {
      for (const [key, bucket] of this.globalBuckets) if (bucket.resetAt <= now) this.globalBuckets.delete(key);
    }
  }
}

/** Best-effort client IP from proxy headers (Sprites terminates TLS and forwards). */
export function clientIpFromHeaders(headers: Record<string, string | undefined>): string {
  const xff = headers["x-forwarded-for"];
  if (xff) return xff.split(",")[0].trim().slice(0, 64) || "unknown";
  const real = headers["x-real-ip"];
  if (real) return real.trim().slice(0, 64) || "unknown";
  return "local";
}

export class LlmBudgetExceededError extends Error {
  readonly retryAfterSeconds: number;
  constructor(retryAfterSeconds: number) {
    super("Daily LLM/Jev call budget exhausted");
    this.name = "LlmBudgetExceededError";
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/** Consume one unit from the global daily LLM/Jev call budget (D16: 400/day, configurable). */
export function consumeLlmBudget(ctx: {
  rateLimits: RateLimiter;
  config: { rateLimits: { llmGlobalPerDay: number } };
}): RateLimitResult {
  return ctx.rateLimits.hitGlobal("llm", ctx.config.rateLimits.llmGlobalPerDay);
}

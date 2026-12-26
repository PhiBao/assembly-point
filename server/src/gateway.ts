import type { AppConfig } from "./config";

export type GatewayRouteName = "box" | "pinecone" | "deepgram" | "openrouter" | "typesafe" | "agentmail" | "workos";

export interface GatewayRoute {
  segment: string;
  connectionId: string;
}

export class GatewayError extends Error {
  readonly status: number | null;
  readonly code: string;
  readonly retryable: boolean;
  readonly bodySnippet: string;
  constructor(
    message: string,
    opts: { status?: number | null; code: string; retryable?: boolean; bodySnippet?: string },
  ) {
    super(message);
    this.name = "GatewayError";
    this.status = opts.status ?? null;
    this.code = opts.code;
    this.retryable = Boolean(opts.retryable);
    this.bodySnippet = opts.bodySnippet ?? "";
  }
}

export class MissingConnectorError extends GatewayError {
  constructor(routeName: string) {
    super(`connector not configured: ${routeName}`, { status: null, code: "connector_not_configured", retryable: false });
    this.name = "MissingConnectorError";
  }
}

export interface GatewayResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  contentType: string | null;
  bytes: Uint8Array;
  text: string | null;
  json: any | null;
  ms: number;
}

export interface GatewayRequestOptions {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  headers?: Record<string, string>;
  body?: any;
  timeoutMs?: number;
  retry?: boolean;
}

export interface GatewayOptions {
  baseUrl: string;
  routes: Record<string, GatewayRoute>;
  fetchImpl?: typeof fetch;
  defaultTimeoutMs?: number;
  retryDelayMs?: number;
}

const RETRYABLE_STATUS = new Set([429, 500, 502, 503, 504]);

export function sanitizeSnippet(text: string): string {
  return text
    .replace(/sk_[A-Za-z0-9_-]+/g, "sk_***")
    .replace(/fm2_[A-Za-z0-9_-]+/g, "fm2_***")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer ***")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 200);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class Gateway {
  private readonly baseUrl: string;
  private readonly routes: Record<string, GatewayRoute>;
  private readonly fetchImpl: typeof fetch;
  private readonly defaultTimeoutMs: number;
  private readonly retryDelayMs: number;

  constructor(opts: GatewayOptions) {
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.routes = opts.routes;
    this.fetchImpl = opts.fetchImpl ?? ((...args) => fetch(...args));
    this.defaultTimeoutMs = opts.defaultTimeoutMs ?? 25000;
    this.retryDelayMs = opts.retryDelayMs ?? 350;
  }

  has(routeName: string): boolean {
    const r = this.routes[routeName];
    return Boolean(r && r.connectionId);
  }

  private resolve(routeName: string): GatewayRoute {
    const route = this.routes[routeName];
    if (!route || !route.connectionId) throw new MissingConnectorError(routeName);
    return route;
  }

  url(routeName: string, apiPath: string): string {
    const route = this.resolve(routeName);
    const p = apiPath.replace(/^\/+/, "");
    if (/^https?:\/\//i.test(p) || p.includes("..")) throw new Error("invalid gateway path");
    return `${this.baseUrl}/${route.segment}/${route.connectionId}/${p}`;
  }

  async request(routeName: string, apiPath: string, opts: GatewayRequestOptions = {}): Promise<GatewayResponse> {
    const url = this.url(routeName, apiPath);
    const method = opts.method ?? "GET";
    const timeoutMs = opts.timeoutMs ?? this.defaultTimeoutMs;
    const maxAttempts = opts.retry === false ? 1 : 2;

    const headers = new Headers(opts.headers ?? {});
    let body: any = opts.body;
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    const isBinary = body instanceof Uint8Array || body instanceof ArrayBuffer || (typeof Blob !== "undefined" && body instanceof Blob);
    if (body !== undefined && body !== null && typeof body === "object" && !isForm && !isBinary) {
      body = JSON.stringify(body);
      if (!headers.has("content-type")) headers.set("content-type", "application/json");
    } else if (typeof body === "string" && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }

    let lastError: GatewayError | null = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      const started = performance.now();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      let res: Response;
      try {
        res = await this.fetchImpl(url, { method, headers, body, signal: controller.signal });
      } catch (e: any) {
        clearTimeout(timer);
        const aborted = controller.signal.aborted || e?.name === "AbortError" || e?.name === "TimeoutError";
        const err = new GatewayError(
          aborted ? `Gateway request timed out after ${timeoutMs}ms (${routeName})` : `Gateway network error (${routeName})`,
          { status: null, code: aborted ? "timeout" : "network_error", retryable: !aborted },
        );
        if (!aborted && attempt < maxAttempts) {
          lastError = err;
          await sleep(this.retryDelayMs);
          continue;
        }
        throw err;
      }
      clearTimeout(timer);
      const ms = Math.round(performance.now() - started);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const contentType = res.headers.get("content-type");
      if (!res.ok) {
        const raw = new TextDecoder().decode(bytes);
        const snippet = sanitizeSnippet(raw);
        const retryable = RETRYABLE_STATUS.has(res.status);
        const err = new GatewayError(`Gateway HTTP ${res.status} (${routeName})`, {
          status: res.status,
          code: `http_${res.status}`,
          retryable,
          bodySnippet: snippet,
        });
        if (retryable && attempt < maxAttempts) {
          lastError = err;
          const retryAfter = Number(res.headers.get("retry-after"));
          const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 2000) : this.retryDelayMs;
          await sleep(wait);
          continue;
        }
        throw err;
      }
      const looksText = !contentType || /json|text|xml|javascript|charset/i.test(contentType);
      let text: string | null = null;
      let json: any = null;
      if (looksText) {
        text = new TextDecoder().decode(bytes);
        try {
          json = JSON.parse(text);
        } catch {
          if (bytes.length && (bytes[0] === 0x7b || bytes[0] === 0x5b)) json = null;
        }
      }
      return { status: res.status, ok: true, headers: res.headers, contentType, bytes, text, json, ms };
    }
    throw lastError ?? new GatewayError(`Gateway request failed (${routeName})`, { code: "unknown", retryable: false });
  }
}

export function routesFromConfig(config: AppConfig): Record<GatewayRouteName, GatewayRoute> {
  return {
    box: { segment: "box", connectionId: config.boxConnectionId },
    pinecone: { segment: "pinecone", connectionId: config.pineconeConnectionId },
    deepgram: { segment: "deepgram", connectionId: config.deepgramConnectionId },
    openrouter: { segment: "openrouter", connectionId: config.openrouterConnectionId },
    typesafe: { segment: "typesafe", connectionId: config.typesafeConnectionId },
    agentmail: { segment: "agentmail", connectionId: config.agentmailConnectionId },
    workos: { segment: "custom_api", connectionId: config.workosConnectionId },
  };
}

export function createGateway(config: AppConfig, fetchImpl?: typeof fetch): Gateway {
  return new Gateway({ baseUrl: config.gatewayBase, routes: routesFromConfig(config), fetchImpl });
}

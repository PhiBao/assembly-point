import { describe, expect, it } from "vitest";
import { ConfigError, KeyGuardError, assertNoProviderKeys, findForbiddenProviderEnv, parseConfig } from "../server/src/config";

const base = {
  APP_URL: "https://assembly.example.sprites.app",
  SESSION_SECRET: "s".repeat(32),
  WORKOS_COOKIE_PASSWORD: "p".repeat(32),
  WATCH_TOKEN: "watch-token-123",
};

describe("provider key guard", () => {
  it("allows local secrets, connector IDs, model names and unrelated system env", () => {
    const env = {
      ...base,
      PATH: "/usr/bin",
      CAAS_ARTIFACTORY_READER_PASSWORD: "harness-secret",
      DEEPGRAM_CONNECTION_ID: "conn_dg",
      OPENROUTER_CONNECTION_ID: "conn_or",
      OPENROUTER_MODEL: "nvidia/nemotron-3.5-super-vl:free",
      OPENROUTER_FALLBACK_MODELS: "nvidia/nemotron-3.5-lightning:free",
      BOX_ROOT_FOLDER_ID: "123",
      PINECONE_INDEX: "assembly-point",
      WORKOS_CLIENT_ID: "client_123",
      WORKOS_CONNECTION_ID: "conn_wos",
      JEV_MODEL: "jev-latest",
    };
    expect(findForbiddenProviderEnv(env)).toEqual([]);
    expect(() => assertNoProviderKeys(env)).not.toThrow();
  });

  it.each([
    "DEEPGRAM_API_KEY",
    "BOX_API_KEY",
    "BOX_CLIENT_SECRET",
    "PINECONE_API_KEY",
    "OPENROUTER_API_KEY",
    "TYPESAFE_API_KEY",
    "OLLAMA_API_KEY",
    "AGENTMAIL_API_KEY",
    "WORKOS_API_KEY",
    "WORKOS_CLAIM_TOKEN",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "BOX_ACCESS_TOKEN",
    "AGENTMAIL_TOKEN",
    "DEEPGRAM_PASSWORD",
  ])("rejects forbidden env name %s without echoing its value", (name) => {
    const env = { ...base, [name]: "sk_live_do_not_leak_123456" };
    expect(findForbiddenProviderEnv(env)).toContain(name);
    let err: unknown;
    try {
      assertNoProviderKeys(env);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(KeyGuardError);
    expect((err as Error).message).toContain(name);
    expect((err as Error).message).not.toContain("sk_live_do_not_leak_123456");
  });

  it("parseConfig fails closed on forbidden provider keys", () => {
    expect(() => parseConfig({ ...base, APP_URL: "https://x.sprites.app", DEEPGRAM_API_KEY: "abc12345" })).toThrow(KeyGuardError);
    expect(() => parseConfig({ ...base, APP_URL: "https://x.sprites.app", OPENROUTER_API_KEY: "abc12345" })).toThrow(KeyGuardError);
  });
});

describe("config parsing", () => {
  it("applies pinned defaults", () => {
    const c = parseConfig(base);
    expect(c.port).toBe(8080);
    expect(c.appUrl).toBe("https://assembly.example.sprites.app");
    expect(c.demoMode).toBe(true);
    expect(c.watchEmail).toBe(false);
    expect(c.gatewayBase).toBe("http://sprite.internal/v1/gateway");
    expect(c.pineconeIndex).toBe("assembly-point");
    expect(c.pineconeNamespaces).toEqual({ docs: "docs", facts: "facts", answers: "answers", drills: "drills" });
    expect(c.deepgramSttModel).toBe("nova-3");
    expect(c.deepgramTtsModel).toBe("aura-2-thalia-en");
    expect(c.openrouterModel).toBe("nvidia/nemotron-3.5-super-vl:free");
    expect(c.openrouterFallbackModels).toEqual(["nvidia/nemotron-3.5-lightning:free"]);
    expect(c.jevModel).toBe("jev-latest");
    expect(c.workosRedirectUri).toBe("https://assembly.example.sprites.app/auth/callback");
    expect(c.rateLimits.voicePerHourPerIp).toBe(20);
    expect(c.rateLimits.llmGlobalPerDay).toBe(400);
  });

  it("normalizes trailing slashes and parses fallback model lists", () => {
    const c = parseConfig({
      ...base,
      APP_URL: "https://x.sprites.app/",
      GATEWAY_BASE: "http://gw.local/v1/gateway///",
      OPENROUTER_FALLBACK_MODELS: " a/free , b/free ,, ",
      RATE_ASK_PER_HOUR_PER_IP: "7",
      DEMO_MODE: "0",
      WATCH_EMAIL: "1",
      OWNER_EMAIL: "owner@example.com",
    });
    expect(c.appUrl).toBe("https://x.sprites.app");
    expect(c.gatewayBase).toBe("http://gw.local/v1/gateway");
    expect(c.openrouterFallbackModels).toEqual(["a/free", "b/free"]);
    expect(c.rateLimits.askPerHourPerIp).toBe(7);
    expect(c.demoMode).toBe(false);
    expect(c.watchEmail).toBe(true);
    expect(c.ownerEmail).toBe("owner@example.com");
  });

  it("reports missing/invalid fields by name without values", () => {
    let err: unknown;
    try {
      parseConfig({ APP_URL: "not-a-url", SESSION_SECRET: "short", WORKOS_COOKIE_PASSWORD: "p".repeat(32) });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(ConfigError);
    const msg = (err as Error).message;
    expect(msg).toContain("APP_URL");
    expect(msg).toContain("SESSION_SECRET");
    expect(msg).not.toContain("not-a-url");
    expect(msg).not.toContain("short");
  });
});

import { describe, expect, it } from "vitest";
import { Gateway, GatewayError, MissingConnectorError, sanitizeSnippet } from "../server/src/gateway";
import { parseConfig } from "../server/src/config";

type Call = { url: string; init: any };

function makeGateway(responder: (call: Call, index: number) => Response, routes?: Record<string, { segment: string; connectionId: string }>) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: any, init: any) => {
    const call = { url: String(url), init };
    calls.push(call);
    return responder(call, calls.length - 1);
  }) as unknown as typeof fetch;
  const gw = new Gateway({
    baseUrl: "http://gw.test/v1/gateway/",
    routes: routes ?? {
      box: { segment: "box", connectionId: "conn_box" },
      pinecone: { segment: "pinecone", connectionId: "conn_pc" },
      workos: { segment: "custom_api", connectionId: "conn_workos" },
      deepgram: { segment: "deepgram", connectionId: "conn_dg" },
      agentmail: { segment: "agentmail", connectionId: "" },
    },
    fetchImpl,
    retryDelayMs: 0,
    defaultTimeoutMs: 1000,
  });
  return { gw, calls };
}

describe("Gateway", () => {
  it("builds the Sprites gateway URL, sends JSON, parses JSON and adds no credentials", async () => {
    const { gw, calls } = makeGateway(() => new Response(JSON.stringify({ entries: [{ id: "1" }] }), { status: 200, headers: { "content-type": "application/json" } }));
    const res = await gw.request("box", "/2.0/folders/0/items?fields=id", { method: "POST", body: { name: "Vault", parent: { id: "0" } }, headers: { "x-test": "1" } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://gw.test/v1/gateway/box/conn_box/2.0/folders/0/items?fields=id");
    expect(calls[0].init.method).toBe("POST");
    const headers = new Headers(calls[0].init.headers);
    expect(headers.get("content-type")).toBe("application/json");
    expect(headers.get("x-test")).toBe("1");
    expect(headers.get("authorization")).toBeNull();
    expect(JSON.parse(calls[0].init.body)).toEqual({ name: "Vault", parent: { id: "0" } });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ entries: [{ id: "1" }] });
    expect(res.ms).toBeGreaterThanOrEqual(0);
  });

  it("passes binary bodies/responses without text coercion", async () => {
    const { gw, calls } = makeGateway(() => new Response(new Uint8Array([1, 2, 3, 4]), { status: 200, headers: { "content-type": "audio/mpeg" } }));
    const res = await gw.request("deepgram", "v1/speak?model=aura-2-thalia-en", { method: "POST", headers: { "content-type": "application/json" }, body: { text: "hi" } });
    expect(calls[0].url).toBe("http://gw.test/v1/gateway/deepgram/conn_dg/v1/speak?model=aura-2-thalia-en");
    expect(res.contentType).toBe("audio/mpeg");
    expect(res.text).toBeNull();
    expect(Array.from(res.bytes)).toEqual([1, 2, 3, 4]);
  });

  it("retries once on a transient 502 and then succeeds", async () => {
    const { gw, calls } = makeGateway((_call, idx) =>
      idx === 0
        ? new Response(JSON.stringify({ error: "could not resolve upstream" }), { status: 502, headers: { "content-type": "application/json" } })
        : new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const res = await gw.request("pinecone", "indexes");
    expect(calls).toHaveLength(2);
    expect(res.json).toEqual({ ok: true });
  });

  it("does not retry a 400 and throws a sanitized GatewayError", async () => {
    const { gw, calls } = makeGateway(
      () => new Response(JSON.stringify({ error: "bad key sk_test_SUPERSECRET123 Bearer abc.def" }), { status: 400, headers: { "content-type": "application/json" } }),
    );
    let caught: any = null;
    try {
      await gw.request("box", "2.0/folders/0/items");
    } catch (e) {
      caught = e;
    }
    expect(calls).toHaveLength(1);
    expect(caught).toBeInstanceOf(GatewayError);
    expect(caught.status).toBe(400);
    expect(caught.code).toBe("http_400");
    expect(caught.retryable).toBe(false);
    expect(caught.bodySnippet).toContain("sk_***");
    expect(caught.bodySnippet).not.toContain("SUPERSECRET123");
    expect(caught.message).not.toContain("SUPERSECRET123");
  });

  it("treats network errors as retryable once", async () => {
    let n = 0;
    const fetchImpl = (async () => {
      n += 1;
      if (n === 1) throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ ok: 1 }), { status: 200, headers: { "content-type": "application/json" } });
    }) as unknown as typeof fetch;
    const gw = new Gateway({ baseUrl: "http://gw", routes: { box: { segment: "box", connectionId: "c" } }, fetchImpl, retryDelayMs: 0 });
    const res = await gw.request("box", "x");
    expect(n).toBe(2);
    expect(res.json).toEqual({ ok: 1 });
  });

  it("fails closed for unconfigured connectors without calling fetch", async () => {
    const { gw, calls } = makeGateway(() => new Response("{}"));
    expect(gw.has("agentmail")).toBe(false);
    await expect(gw.request("agentmail", "v0/inboxes")).rejects.toBeInstanceOf(MissingConnectorError);
    await expect(gw.request("nope", "x")).rejects.toMatchObject({ code: "connector_not_configured" });
    expect(calls).toHaveLength(0);
  });

  it("rejects absolute or traversal paths", () => {
    const { gw } = makeGateway(() => new Response("{}"));
    expect(() => gw.url("box", "https://evil.example/x")).toThrow(/invalid gateway path/);
    expect(() => gw.url("box", "../other")).toThrow(/invalid gateway path/);
  });

  it("routes WorkOS through the custom_api connector from config", () => {
    const cfg = parseConfig({
      APP_URL: "https://example.sprites.app",
      SESSION_SECRET: "s".repeat(32),
      WORKOS_COOKIE_PASSWORD: "p".repeat(32),
      WATCH_TOKEN: "watch-token-123",
      WORKOS_CONNECTION_ID: "conn_workos",
    });
    const gw = new Gateway({
      baseUrl: cfg.gatewayBase,
      routes: {
        box: { segment: "box", connectionId: cfg.boxConnectionId },
        pinecone: { segment: "pinecone", connectionId: cfg.pineconeConnectionId },
        deepgram: { segment: "deepgram", connectionId: cfg.deepgramConnectionId },
        openrouter: { segment: "openrouter", connectionId: cfg.openrouterConnectionId },
        typesafe: { segment: "typesafe", connectionId: cfg.typesafeConnectionId },
        agentmail: { segment: "agentmail", connectionId: cfg.agentmailConnectionId },
        workos: { segment: "custom_api", connectionId: cfg.workosConnectionId },
      },
    });
    expect(gw.url("workos", "organizations")).toBe("http://sprite.internal/v1/gateway/custom_api/conn_workos/organizations");
  });

  it("sanitizes snippets", () => {
    const s = sanitizeSnippet("Authorization: Bearer sk_live_ABC.def FM2_TOKEN_X fm2_abcd1234 sk_proj_999");
    expect(s).not.toMatch(/sk_live_ABC/);
    expect(s).not.toMatch(/fm2_abcd1234/);
    expect(s).not.toContain("sk_proj_999");
  });
});

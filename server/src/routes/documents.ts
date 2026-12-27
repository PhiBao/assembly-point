import type { Hono } from "hono";
import type { AppContext } from "../app";
import { rolesRequired, type AppEnv } from "../auth/middleware";
import type { AuthSession } from "../auth/service";
import { MAX_DOC_BYTES } from "../../../shared/src/constants";
import { clientIpFromHeaders, consumeLlmBudget } from "../middleware/ratelimit";
import {
  downloadVaultDocument,
  listVaultDocuments,
  reprocessVaultDocument,
  uploadVaultDocument,
  VaultError,
  type VaultActor,
  type VaultDeps,
} from "../services/vault";

function vaultDeps(ctx: AppContext): VaultDeps {
  return ctx as unknown as VaultDeps;
}

function vaultActor(auth: AuthSession): VaultActor {
  return { householdId: auth.householdId, role: auth.role, isDemo: auth.isDemo, displayName: auth.displayName };
}

function errorResponse(c: any, e: unknown) {
  if (e instanceof VaultError) return c.json({ error: { code: e.code, message: e.message } }, e.status as any);
  throw e;
}

function uploadGate(c: any, ctx: AppContext): Response | null {
  const ip = clientIpFromHeaders({
    "x-forwarded-for": c.req.header("x-forwarded-for"),
    "x-real-ip": c.req.header("x-real-ip"),
  });
  const limit = ctx.rateLimits.hit("upload", ip, {
    perHourPerIp: ctx.config.rateLimits.uploadPerHourPerIp,
    perDayGlobal: ctx.config.rateLimits.uploadGlobalPerDay,
  });
  if (!limit.allowed) {
    c.header("Retry-After", String(limit.retryAfterSeconds));
    return c.json(
      { error: { code: "rate_limited", message: "Too many uploads right now. Please wait a bit and try again." } },
      429,
    );
  }
  const budget = consumeLlmBudget(ctx);
  if (!budget.allowed) {
    c.header("Retry-After", String(budget.retryAfterSeconds));
    return c.json(
      { error: { code: "rate_limited", message: "The house's daily extraction budget is used up. Try again tomorrow (UTC)." } },
      429,
    );
  }
  return null;
}

export function registerDocumentRoutes(app: Hono<AppEnv>, ctx: AppContext): void {
  // Role-scoped vault list (owner: everything; family: household + family; sitter: 403).
  app.get("/api/documents", (c) => {
    const auth = rolesRequired(c, ["owner", "family"]);
    if (auth instanceof Response) return auth;
    const view = listVaultDocuments(vaultDeps(ctx), vaultActor(auth));
    c.header("Cache-Control", "no-store");
    return c.json(view);
  });

  // Multipart upload to Box Vault/<category>, with text extraction, quote-verified facts and Pinecone indexing.
  app.post("/api/documents", async (c) => {
    const auth = rolesRequired(c, ["owner", "family"]);
    if (auth instanceof Response) return auth;
    const gated = uploadGate(c, ctx);
    if (gated) return gated;
    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      return c.json({ error: { code: "invalid_request", message: "Send the document as multipart form data." } }, 400);
    }
    const entry = form.get("file");
    if (!entry || typeof entry === "string") {
      return c.json({ error: { code: "missing_file", message: "Choose a document to upload." } }, 400);
    }
    const file = entry as File;
    if (file.size > MAX_DOC_BYTES) {
      return c.json({ error: { code: "too_large", message: "Documents are limited to 1 MB." } }, 413);
    }
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      return c.json({ error: { code: "invalid_request", message: "The uploaded file could not be read." } }, 400);
    }
    try {
      const result = await uploadVaultDocument(vaultDeps(ctx), vaultActor(auth), {
        originalName: typeof file.name === "string" ? file.name : "document",
        bytes,
        category: String(form.get("category") ?? "other"),
        sensitivity: String(form.get("sensitivity") ?? "household"),
      });
      return c.json(result, 201);
    } catch (e) {
      return errorResponse(c, e);
    }
  });

  // Box download proxy (no Box tokens or URLs exposed; role-scoped; owner-only docs hidden from family).
  app.get("/api/documents/:id/download", async (c) => {
    const auth = rolesRequired(c, ["owner", "family"]);
    if (auth instanceof Response) return auth;
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: { code: "invalid_request", message: "Document id is required." } }, 400);
    try {
      const { doc, bytes } = await downloadVaultDocument(vaultDeps(ctx), vaultActor(auth), id);
      const asciiName = (doc.name || "document").replace(/[^A-Za-z0-9._ -]/g, "_");
      return c.body(Buffer.from(bytes), 200, {
        "Content-Type": doc.mime ?? "application/octet-stream",
        "Content-Disposition": `attachment; filename="${asciiName}"`,
        "Content-Length": String(bytes.length),
        "Cache-Control": "private, no-store",
        "X-Content-Type-Options": "nosniff",
      });
    } catch (e) {
      return errorResponse(c, e);
    }
  });

  // Re-run extraction + indexing for an uploaded document (owner/family; household-scoped).
  app.post("/api/documents/:id/reprocess", async (c) => {
    const auth = rolesRequired(c, ["owner", "family"]);
    if (auth instanceof Response) return auth;
    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id)) return c.json({ error: { code: "invalid_request", message: "Document id is required." } }, 400);
    const gated = uploadGate(c, ctx);
    if (gated) return gated;
    try {
      const result = await reprocessVaultDocument(vaultDeps(ctx), vaultActor(auth), id);
      return c.json({ ok: true, ...result });
    } catch (e) {
      return errorResponse(c, e);
    }
  });
}

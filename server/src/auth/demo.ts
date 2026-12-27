import type { Role } from "../../../shared/src/types";
import { DEMO_COOKIE } from "./cookies";
import { randomId, sealJson, unsealJson } from "./tokens";

export { DEMO_COOKIE };
export const DEMO_VIEWS = ["owner", "sitter"] as const;
export type DemoView = (typeof DEMO_VIEWS)[number];
export const DEMO_SESSION_MS = 12 * 60 * 60 * 1000; // 12 hours

export interface DemoTokenPayload {
  typ: "demo";
  /** household id (demo household only) */
  h: number;
  /** person row id (Maya for owner view, Jules for sitter view) */
  p: number;
  view: DemoView;
  role: Role;
  jti: string;
  iat: number;
  exp: number;
}

const VALID_ROLES: readonly Role[] = ["owner", "family", "sitter"];

export function createDemoToken(input: {
  householdId: number;
  personId: number;
  view: DemoView;
  role: Role;
  secret: string;
  now?: number;
}): { token: string; payload: DemoTokenPayload } {
  const now = input.now ?? Date.now();
  const payload: DemoTokenPayload = {
    typ: "demo",
    h: input.householdId,
    p: input.personId,
    view: input.view,
    role: input.role,
    jti: randomId(12),
    iat: now,
    exp: now + DEMO_SESSION_MS,
  };
  return { token: sealJson(payload, input.secret), payload };
}

export function readDemoToken(token: string | undefined | null, secret: string, now = Date.now()): DemoTokenPayload | null {
  const p = unsealJson<DemoTokenPayload>(token, secret);
  if (!p || p.typ !== "demo") return null;
  if (typeof p.h !== "number" || typeof p.p !== "number" || typeof p.exp !== "number") return null;
  if (p.exp <= now) return null;
  if (p.view !== "owner" && p.view !== "sitter") return null;
  if (!VALID_ROLES.includes(p.role)) return null;
  if ((p.view === "owner" && p.role !== "owner") || (p.view === "sitter" && p.role !== "sitter")) return null;
  return p;
}

import { z } from "zod";
import { RATE_LIMIT_DEFAULTS } from "../../shared/src/constants";

export class KeyGuardError extends Error {
  readonly offending: string[];
  constructor(offending: string[]) {
    super(`Forbidden provider credential environment variables present: ${offending.join(", ")}`);
    this.name = "KeyGuardError";
    this.offending = offending;
  }
}

export class ConfigError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`Invalid configuration: ${issues.join("; ")}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

/** Local secrets allowed in Sprite/local env. All provider credentials must live in Sprites connectors. */
export const ALLOWED_LOCAL_SECRETS = ["SESSION_SECRET", "WORKOS_COOKIE_PASSWORD", "WATCH_TOKEN"] as const;

const PROVIDER_PREFIXES = [
  "BOX_",
  "PINECONE_",
  "DEEPGRAM_",
  "OLLAMA_",
  "TYPESAFE_",
  "JEV_",
  "AGENTMAIL_",
  "OPENROUTER_",
  "OPENAI_",
  "ANTHROPIC_",
  "WORKOS_",
];
const FORBIDDEN_SUFFIX = /(_API_KEY|_ACCESS_TOKEN|_REFRESH_TOKEN|_PRIVATE_KEY|_CLIENT_SECRET|_SECRET|_TOKEN|_PASSWORD|_KEY)$/i;

/** Returns the names (never values) of provider credentials that must not be present. */
export function findForbiddenProviderEnv(env: Record<string, string | undefined>): string[] {
  const offending: string[] = [];
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) continue;
    if ((ALLOWED_LOCAL_SECRETS as readonly string[]).includes(key)) continue;
    if (!PROVIDER_PREFIXES.some((p) => key.startsWith(p))) continue;
    if (FORBIDDEN_SUFFIX.test(key)) offending.push(key);
  }
  return offending.sort();
}

export function assertNoProviderKeys(env: Record<string, string | undefined>): void {
  const offending = findForbiddenProviderEnv(env);
  if (offending.length > 0) throw new KeyGuardError(offending);
}

const optionalConn = z.string().trim().optional().default("");

const rawSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(8080),
  NODE_ENV: z.enum(["development", "test", "production"]).default("production"),
  APP_URL: z.string().url(),
  DATA_DIR: z.string().min(1).default("./data"),
  SESSION_SECRET: z.string().min(16, "SESSION_SECRET must be at least 16 characters"),
  DEMO_MODE: z.enum(["0", "1"]).default("1"),
  ISOLATE_HOUSEHOLDS: z.enum(["0", "1"]).default("0"),
  WATCH_TOKEN: z.string().min(8, "WATCH_TOKEN must be at least 8 characters").default("watch-dev-token"),
  OWNER_EMAIL: z.union([z.string().email(), z.literal("")]).optional().default(""),
  WATCH_EMAIL: z.enum(["0", "1"]).default("0"),

  GATEWAY_BASE: z.string().url().default("http://sprite.internal/v1/gateway"),

  BOX_CONNECTION_ID: optionalConn,
  BOX_ROOT_FOLDER_ID: optionalConn,
  PINECONE_CONNECTION_ID: optionalConn,
  PINECONE_INDEX: z.string().min(1).default("assembly-point"),
  PINECONE_NS_DOCS: z.string().min(1).default("docs"),
  PINECONE_NS_FACTS: z.string().min(1).default("facts"),
  PINECONE_NS_ANSWERS: z.string().min(1).default("answers"),
  PINECONE_NS_DRILLS: z.string().min(1).default("drills"),
  DEEPGRAM_CONNECTION_ID: optionalConn,
  DEEPGRAM_STT_MODEL: z.string().min(1).default("nova-3"),
  DEEPGRAM_TTS_MODEL: z.string().min(1).default("aura-2-thalia-en"),

  OPENROUTER_CONNECTION_ID: optionalConn,
  OPENROUTER_MODEL: z.string().min(1).default("nvidia/nemotron-3.5-super-vl:free"),
  OPENROUTER_FALLBACK_MODELS: z.string().default("nvidia/nemotron-3.5-lightning:free"),

  TYPESAFE_CONNECTION_ID: optionalConn,
  JEV_MODEL: z.string().min(1).default("jev-latest"),
  AGENTMAIL_CONNECTION_ID: optionalConn,

  WORKOS_CONNECTION_ID: optionalConn,
  WORKOS_CLIENT_ID: optionalConn,
  /** WorkOS organization bound to this household (one household per org); optional. */
  WORKOS_ORGANIZATION_ID: optionalConn,
  WORKOS_COOKIE_PASSWORD: z.string().min(16, "WORKOS_COOKIE_PASSWORD must be at least 16 characters").default("dev-cookie-password-change-me"),
  WORKOS_REDIRECT_URI: z.string().url().optional(),

  // Optional rate-limit overrides (numbers; defaults from shared constants)
  RATE_VOICE_PER_HOUR_PER_IP: z.coerce.number().int().min(1).optional(),
  RATE_VOICE_GLOBAL_PER_DAY: z.coerce.number().int().min(1).optional(),
  RATE_SPEAK_PER_HOUR_PER_IP: z.coerce.number().int().min(1).optional(),
  RATE_SPEAK_GLOBAL_PER_DAY: z.coerce.number().int().min(1).optional(),
  RATE_ASK_PER_HOUR_PER_IP: z.coerce.number().int().min(1).optional(),
  RATE_ASK_GLOBAL_PER_DAY: z.coerce.number().int().min(1).optional(),
  RATE_DRILL_PER_HOUR_PER_IP: z.coerce.number().int().min(1).optional(),
  RATE_DRILL_GLOBAL_PER_DAY: z.coerce.number().int().min(1).optional(),
  RATE_UPLOAD_PER_HOUR_PER_IP: z.coerce.number().int().min(1).optional(),
  RATE_UPLOAD_GLOBAL_PER_DAY: z.coerce.number().int().min(1).optional(),
  RATE_LLM_GLOBAL_PER_DAY: z.coerce.number().int().min(1).optional(),
});

export interface RateLimits {
  voicePerHourPerIp: number;
  voiceGlobalPerDay: number;
  speakPerHourPerIp: number;
  speakGlobalPerDay: number;
  askPerHourPerIp: number;
  askGlobalPerDay: number;
  drillPerHourPerIp: number;
  drillGlobalPerDay: number;
  uploadPerHourPerIp: number;
  uploadGlobalPerDay: number;
  llmGlobalPerDay: number;
}

export interface AppConfig {
  port: number;
  nodeEnv: "development" | "test" | "production";
  appUrl: string;
  dataDir: string;
  sessionSecret: string;
  demoMode: boolean;
  isolateHouseholds: boolean;
  watchToken: string;
  ownerEmail: string;
  watchEmail: boolean;
  gatewayBase: string;
  boxConnectionId: string;
  boxRootFolderId: string;
  pineconeConnectionId: string;
  pineconeIndex: string;
  pineconeNamespaces: { docs: string; facts: string; answers: string; drills: string };
  deepgramConnectionId: string;
  deepgramSttModel: string;
  deepgramTtsModel: string;
  openrouterConnectionId: string;
  openrouterModel: string;
  openrouterFallbackModels: string[];
  typesafeConnectionId: string;
  jevModel: string;
  agentmailConnectionId: string;
  workosConnectionId: string;
  workosClientId: string;
  workosOrganizationId: string;
  workosCookiePassword: string;
  workosRedirectUri: string;
  rateLimits: RateLimits;
}

/**
 * Parse and validate config. Runs the key guard first so a misplaced provider key fails closed.
 * Does not require connector IDs at parse time (injected env-specific tests); services check on use.
 */
export function parseConfig(env: Record<string, string | undefined>): AppConfig {
  assertNoProviderKeys(env);
  const parsed = rawSchema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new ConfigError(issues);
  }
  const e = parsed.data;
  const rateLimits: RateLimits = {
    voicePerHourPerIp: e.RATE_VOICE_PER_HOUR_PER_IP ?? RATE_LIMIT_DEFAULTS.voicePerHourPerIp,
    voiceGlobalPerDay: e.RATE_VOICE_GLOBAL_PER_DAY ?? RATE_LIMIT_DEFAULTS.voiceGlobalPerDay,
    speakPerHourPerIp: e.RATE_SPEAK_PER_HOUR_PER_IP ?? RATE_LIMIT_DEFAULTS.speakPerHourPerIp,
    speakGlobalPerDay: e.RATE_SPEAK_GLOBAL_PER_DAY ?? RATE_LIMIT_DEFAULTS.speakGlobalPerDay,
    askPerHourPerIp: e.RATE_ASK_PER_HOUR_PER_IP ?? RATE_LIMIT_DEFAULTS.askPerHourPerIp,
    askGlobalPerDay: e.RATE_ASK_GLOBAL_PER_DAY ?? RATE_LIMIT_DEFAULTS.askGlobalPerDay,
    drillPerHourPerIp: e.RATE_DRILL_PER_HOUR_PER_IP ?? RATE_LIMIT_DEFAULTS.drillPerHourPerIp,
    drillGlobalPerDay: e.RATE_DRILL_GLOBAL_PER_DAY ?? RATE_LIMIT_DEFAULTS.drillGlobalPerDay,
    uploadPerHourPerIp: e.RATE_UPLOAD_PER_HOUR_PER_IP ?? RATE_LIMIT_DEFAULTS.uploadPerHourPerIp,
    uploadGlobalPerDay: e.RATE_UPLOAD_GLOBAL_PER_DAY ?? RATE_LIMIT_DEFAULTS.uploadGlobalPerDay,
    llmGlobalPerDay: e.RATE_LLM_GLOBAL_PER_DAY ?? RATE_LIMIT_DEFAULTS.llmGlobalPerDay,
  };
  const appUrl = e.APP_URL.replace(/\/+$/, "");
  return {
    port: e.PORT,
    nodeEnv: e.NODE_ENV,
    appUrl,
    dataDir: e.DATA_DIR,
    sessionSecret: e.SESSION_SECRET,
    demoMode: e.DEMO_MODE === "1",
    isolateHouseholds: e.ISOLATE_HOUSEHOLDS === "1",
    watchToken: e.WATCH_TOKEN,
    ownerEmail: e.OWNER_EMAIL,
    watchEmail: e.WATCH_EMAIL === "1",
    gatewayBase: e.GATEWAY_BASE.replace(/\/+$/, ""),
    boxConnectionId: e.BOX_CONNECTION_ID,
    boxRootFolderId: e.BOX_ROOT_FOLDER_ID,
    pineconeConnectionId: e.PINECONE_CONNECTION_ID,
    pineconeIndex: e.PINECONE_INDEX,
    pineconeNamespaces: { docs: e.PINECONE_NS_DOCS, facts: e.PINECONE_NS_FACTS, answers: e.PINECONE_NS_ANSWERS, drills: e.PINECONE_NS_DRILLS },
    deepgramConnectionId: e.DEEPGRAM_CONNECTION_ID,
    deepgramSttModel: e.DEEPGRAM_STT_MODEL,
    deepgramTtsModel: e.DEEPGRAM_TTS_MODEL,
    openrouterConnectionId: e.OPENROUTER_CONNECTION_ID,
    openrouterModel: e.OPENROUTER_MODEL,
    openrouterFallbackModels: e.OPENROUTER_FALLBACK_MODELS.split(",").map((s) => s.trim()).filter(Boolean),
    typesafeConnectionId: e.TYPESAFE_CONNECTION_ID,
    jevModel: e.JEV_MODEL,
    agentmailConnectionId: e.AGENTMAIL_CONNECTION_ID,
    workosConnectionId: e.WORKOS_CONNECTION_ID,
    workosClientId: e.WORKOS_CLIENT_ID,
    workosOrganizationId: e.WORKOS_ORGANIZATION_ID,
    workosCookiePassword: e.WORKOS_COOKIE_PASSWORD,
    workosRedirectUri: e.WORKOS_REDIRECT_URI ?? `${appUrl}/auth/callback`,
    rateLimits,
  };
}

export function loadConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  return parseConfig(env);
}

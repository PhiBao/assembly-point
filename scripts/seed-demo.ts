/**
 * Seed the synthetic Alvarez House demo household.
 * Run inside the Sprite: node --env-file-if-exists=.env --import tsx scripts/seed-demo.ts [--force]
 * Idempotent: without --force an existing demo household is left as-is.
 */
import { loadConfig } from "../server/src/config";
import { openDb } from "../server/src/db";
import { createContext } from "../server/src/app";
import { seedDemo } from "../server/src/services/demo";

async function main() {
  const config = loadConfig();
  const db = openDb(config.dataDir);
  const ctx = createContext(config, { db });
  const force = process.argv.includes("--force");
  const summary = await seedDemo(ctx, { force });
  console.log(JSON.stringify({ event: "seed-demo", ...summary }));
  db.close();
}

main().catch((e) => {
  console.error(JSON.stringify({ event: "seed-demo-error", message: String(e?.message ?? e).slice(0, 400) }));
  process.exit(1);
});

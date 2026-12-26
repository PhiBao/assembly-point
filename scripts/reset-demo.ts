/**
 * Reset the synthetic Alvarez House demo household to the seeded state.
 * Run inside the Sprite: node --env-file-if-exists=.env --import tsx scripts/reset-demo.ts
 * Wipes demo DB rows and creates a fresh generation (old Pinecone records are ignored by generation filter);
 * Box fixture files are reused by name. Box connector cannot delete old generated record files.
 */
import { loadConfig } from "../server/src/config";
import { openDb } from "../server/src/db";
import { createContext } from "../server/src/app";
import { resetDemo } from "../server/src/services/demo";

async function main() {
  const config = loadConfig();
  const db = openDb(config.dataDir);
  const ctx = createContext(config, { db });
  const summary = await resetDemo(ctx);
  console.log(JSON.stringify({ event: "reset-demo", ...summary }));
  db.close();
}

main().catch((e) => {
  console.error(JSON.stringify({ event: "reset-demo-error", message: String(e?.message ?? e).slice(0, 400) }));
  process.exit(1);
});

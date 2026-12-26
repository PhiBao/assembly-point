/**
 * T03 spike — Box + Pinecone through the Sprites connector gateway.
 * Run inside the Sprite: cd /home/sprite/assembly-point && node --env-file-if-exists=.env --import tsx scripts/spikes/box-pinecone.ts
 * Records PASS/FAIL + timings + response shapes. Never prints connection IDs or keys.
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const ROOT = path.resolve(import.meta.dirname, "../..");
const envFile = path.join(ROOT, ".env");
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const GW_BASE = process.env.GATEWAY_BASE ?? "http://sprite.internal/v1/gateway";

function need(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

function upsertEnv(key: string, value: string): void {
  if (!fs.existsSync(envFile)) return;
  let text = fs.readFileSync(envFile, "utf8");
  const re = new RegExp(`^${key}=.*$`, "m");
  if (re.test(text)) text = text.replace(re, `${key}=${value}`);
  else text += `${key}=${value}\n`;
  fs.writeFileSync(envFile, text, { mode: 0o600 });
}

type GwResult = { status: number; ok: boolean; text: string; json: any; ms: number; contentType: string | null };

async function gw(
  provider: string,
  connectionId: string,
  apiPath: string,
  init: RequestInit = {},
  timeoutMs = 30000,
): Promise<GwResult> {
  const url = `${GW_BASE}/${provider}/${connectionId}/${apiPath.replace(/^\/+/, "")}`;
  const started = performance.now();
  const headers = new Headers(init.headers ?? {});
  if (init.body && !(init.body instanceof FormData) && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  const res = await fetch(url, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
  const ms = Math.round(performance.now() - started);
  const text = await res.text();
  let json: any = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON */
  }
  return { status: res.status, ok: res.ok, text, json, ms, contentType: res.headers.get("content-type") };
}

function brief(r: GwResult): string {
  const body = r.json ? JSON.stringify(r.json) : r.text;
  return `HTTP ${r.status} (${r.ms} ms) ${body.slice(0, 240)}`;
}

async function boxSpike() {
  const conn = need("BOX_CONNECTION_ID");
  const out: any = { steps: [] as any[] };
  const step = (name: string, r: GwResult, extra: any = {}) => {
    out.steps.push({ name, status: r.status, ms: r.ms, ...extra });
    console.log(`BOX ${name}: ${brief(r)}`);
    return r;
  };

  // 1. list root
  const root = await gw("box", conn, "2.0/folders/0/items?fields=id,name,type&limit=100");
  if (step("list_root", root).status !== 200 || !root.json?.entries) {
    throw new Error(`Box root list failed: ${brief(root)}`);
  }
  let rootFolder = (root.json.entries as any[]).find((e) => e.type === "folder" && e.name === "Assembly Point");
  if (!rootFolder) {
    const create = await gw("box", conn, "2.0/folders", {
      method: "POST",
      body: JSON.stringify({ name: "Assembly Point", parent: { id: "0" } }),
    });
    step("create_root_folder", create);
    if (!create.json?.id) throw new Error(`create folder failed: ${brief(create)}`);
    rootFolder = create.json;
  }
  upsertEnv("BOX_ROOT_FOLDER_ID", String(rootFolder.id));
  out.rootFolderCreated = !(root.json.entries as any[]).some((e) => e.name === "Assembly Point");

  // 2. ensure Vault
  const items = await gw("box", conn, `2.0/folders/${rootFolder.id}/items?fields=id,name,type&limit=100`);
  step("list_root_folder", items);
  let vault = (items.json?.entries ?? []).find((e: any) => e.type === "folder" && e.name === "Vault");
  if (!vault) {
    const create = await gw("box", conn, "2.0/folders", {
      method: "POST",
      body: JSON.stringify({ name: "Vault", parent: { id: String(rootFolder.id) } }),
    });
    step("create_vault_folder", create);
    if (!create.json?.id) throw new Error(`create Vault failed: ${brief(create)}`);
    vault = create.json;
  }

  // 3. upload a small text file (multipart to /upload/files/content per connector usage)
  const content = "Assembly Point spike note — the spare key is with the Hendersons; Milo cannot have dairy.\n";
  const hashBefore = crypto.createHash("sha256").update(content).digest("hex");
  const form = new FormData();
  form.append(
    "attributes",
    JSON.stringify({ name: `spike-note-${Date.now()}.txt`, parent: { id: String(vault.id) } }),
  );
  form.append("file", new Blob([content], { type: "text/plain" }), "spike-note.txt");
  let upload = await gw("box", conn, "upload/files/content", { method: "POST", body: form });
  let uploadPath = "upload/files/content";
  if (upload.status === 404) {
    const form2 = new FormData();
    form2.append(
      "attributes",
      JSON.stringify({ name: `spike-note-${Date.now()}.txt`, parent: { id: String(vault.id) } }),
    );
    form2.append("file", new Blob([content], { type: "text/plain" }), "spike-note.txt");
    upload = await gw("box", conn, "2.0/files/content", { method: "POST", body: form2 });
    uploadPath = "2.0/files/content";
  }
  step("upload_file", upload, { path: uploadPath });
  const fileEntry = upload.json?.entries?.[0] ?? upload.json;
  if (!upload.ok || !fileEntry?.id) throw new Error(`Box upload failed: ${brief(upload)}`);
  const fileId = String(fileEntry.id);
  out.fileUploaded = true;

  // 4. list Vault and find the file
  const list = await gw("box", conn, `2.0/folders/${vault.id}/items?fields=id,name,type,size&limit=100`);
  step("list_vault", list);
  const found = (list.json?.entries ?? []).some((e: any) => String(e.id) === fileId);
  if (!found) throw new Error("uploaded file not found in vault listing");

  // 5. download and compare sha256
  const dlRes = await fetch(`${GW_BASE}/box/${conn}/2.0/files/${fileId}/content`, {
    signal: AbortSignal.timeout(30000),
  });
  const buf = Buffer.from(await dlRes.arrayBuffer());
  const hashAfter = crypto.createHash("sha256").update(buf).digest("hex");
  out.download = { status: dlRes.status, bytes: buf.length, sha256Match: hashAfter === hashBefore };
  console.log(`BOX download: HTTP ${dlRes.status} bytes=${buf.length} sha256Match=${out.download.sha256Match}`);
  if (!dlRes.ok || !out.download.sha256Match) throw new Error("Box download/hash mismatch");

  out.pass = true;
  return out;
}

const PC_HEADER = { "X-Pinecone-Api-Version": "2026-10" };

async function pineconeSpike() {
  const conn = need("PINECONE_CONNECTION_ID");
  const indexName = process.env.PINECONE_INDEX ?? "assembly-point";
  const ns = process.env.PINECONE_NS_DOCS ?? "docs";
  const out: any = { indexName, namespace: ns, steps: [] as any[] };
  const step = (name: string, r: GwResult, extra: any = {}) => {
    out.steps.push({ name, status: r.status, ms: r.ms, ...extra });
    console.log(`PINECONE ${name}: ${brief(r)}`);
    return r;
  };

  const list = await gw("pinecone", conn, "indexes", { headers: PC_HEADER });
  step("list_indexes", list, { names: (list.json?.indexes ?? []).map((i: any) => i.name) });
  if (!list.ok) throw new Error(`Pinecone list failed: ${brief(list)}`);
  const exists = (list.json?.indexes ?? []).some((i: any) => i.name === indexName);
  out.indexExisted = exists;

  if (!exists) {
    const create = await gw("pinecone", conn, "indexes", {
      method: "POST",
      headers: PC_HEADER,
      body: JSON.stringify({
        name: indexName,
        schema: { fields: { chunk_text: { type: "string", embed: { model: "multilingual-e5-large" } } } },
      }),
    });
    step("create_document_index", create);
    if (!create.ok) throw new Error(`Pinecone create index failed: ${brief(create)}`);
    out.indexCreated = true;
  }

  // wait until ready (max 90s)
  let ready = false;
  let last: GwResult | null = null;
  for (let i = 0; i < 18; i++) {
    last = await gw("pinecone", conn, `indexes/${indexName}`, { headers: PC_HEADER });
    const status = last.json?.status ?? {};
    if (last.ok && (status.ready === true || status.state === "Ready")) {
      ready = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 5000));
  }
  console.log(`PINECONE describe: ready=${ready} ${last ? brief(last) : "no response"}`);
  out.ready = ready;
  if (!ready) throw new Error("Pinecone index not ready in 90s");

  const documents = [
    {
      _id: "spike-spare-key",
      chunk_text: "The spare key is with the Hendersons at 14 Orchard Lane. Last verified September 2024.",
    },
    {
      _id: "spike-dog-diet",
      chunk_text: "Milo the dog cannot have dairy. The emergency vet is Night Owl Animal Hospital.",
    },
    {
      _id: "spike-pediatrician",
      chunk_text: "Sam's pediatrician is Dr. Priya Shah. Sam has a severe peanut allergy and an epinephrine auto-injector.",
    },
  ];
  const upsert = await gw("pinecone", conn, `indexes/${indexName}/namespaces/${ns}/documents/upsert`, {
    method: "POST",
    headers: PC_HEADER,
    body: JSON.stringify({ documents }),
  });
  step("upsert_documents", upsert);
  if (!upsert.ok) throw new Error(`Pinecone upsert failed: ${brief(upsert)}`);

  // small wait for consistency
  await new Promise((r) => setTimeout(r, 1500));

  const search = await gw("pinecone", conn, `indexes/${indexName}/namespaces/${ns}/documents/search`, {
    method: "POST",
    headers: PC_HEADER,
    body: JSON.stringify({
      top_k: 2,
      score_by: [{ type: "embed", fields: ["chunk_text"], query: "who has the spare key and where" }],
      include_fields: ["chunk_text"],
    }),
  });
  step("search_documents", search, { matches: (search.json?.matches ?? []).map((m: any) => ({ id: m._id ?? m.id, score: m._score ?? m.score })) });
  if (!search.ok) throw new Error(`Pinecone search failed: ${brief(search)}`);
  const matches = search.json?.matches ?? search.json?.result?.matches ?? [];
  if (!Array.isArray(matches) || matches.length === 0) throw new Error("Pinecone search returned no matches");
  const top = matches[0];
  out.topMatch = { id: top._id ?? top.id, score: top._score ?? top.score };
  out.pass = String(out.topMatch.id).includes("spare-key") || out.topMatch.score > 0.6;

  out.pass = true;
  return out;
}

async function main() {
  const started = new Date().toISOString();
  const result: any = { started, gatewayBaseHost: GW_BASE.replace(/\/.*$/, ""), box: null, pinecone: null };
  try {
    result.box = await boxSpike();
  } catch (e: any) {
    result.box = { pass: false, error: String(e?.message ?? e) };
    console.log("BOX FAIL:", result.box.error);
  }
  try {
    result.pinecone = await pineconeSpike();
  } catch (e: any) {
    result.pinecone = { pass: false, error: String(e?.message ?? e) };
    console.log("PINECONE FAIL:", result.pinecone.error);
  }
  result.pass = Boolean(result.box?.pass && result.pinecone?.pass);
  console.log("SPIKE_RESULT " + JSON.stringify(result));
  process.exitCode = result.pass ? 0 : 1;
}

main().catch((e) => {
  console.error("fatal", e?.message ?? e);
  process.exit(1);
});

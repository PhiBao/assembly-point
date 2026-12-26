import { Gateway, GatewayError } from "../gateway";

export interface PineconeRecord {
  id: string;
  text: string;
  metadata: Record<string, string | number | boolean>;
}

export interface PineconeMatch {
  id: string;
  score: number;
  text: string;
  metadata: Record<string, any>;
}

export interface SearchOptions {
  topK?: number;
  filter?: Record<string, any>;
  includeFields?: string[];
  /** Defense-in-depth post filter applied to every match. */
  postFilter?: (match: PineconeMatch) => boolean;
}

const PC_HEADERS = { "X-Pinecone-Api-Version": "2026-10" };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Pinecone document index through the Sprites connector gateway (integrated multilingual-e5-large embeddings). */
export class PineconeService {
  constructor(
    private readonly gw: Gateway,
    private readonly indexName: string,
    private readonly timeoutMs = 20000,
  ) {}

  private base(): string {
    return `indexes/${encodeURIComponent(this.indexName)}`;
  }

  async listIndexNames(): Promise<string[]> {
    const res = await this.gw.request("pinecone", "indexes", { headers: PC_HEADERS, timeoutMs: this.timeoutMs });
    return (res.json?.indexes ?? []).map((i: any) => String(i.name));
  }

  async ensureIndex(maxWaitMs = 90000): Promise<{ name: string; created: boolean; host?: string }> {
    const names = await this.listIndexNames();
    let created = false;
    if (!names.includes(this.indexName)) {
      const res = await this.gw.request("pinecone", "indexes", {
        method: "POST",
        headers: PC_HEADERS,
        body: {
          name: this.indexName,
          schema: { fields: { chunk_text: { type: "string", embed: { model: "multilingual-e5-large" } } } },
        },
        timeoutMs: Math.max(this.timeoutMs, 30000),
      });
      created = true;
      if (!res.json?.name) throw new Error("Pinecone create index returned no name");
    }
    const started = Date.now();
    let host: string | undefined;
    while (Date.now() - started < maxWaitMs) {
      const res = await this.gw.request("pinecone", this.base(), { headers: PC_HEADERS, retry: false, timeoutMs: 10000 });
      const status = res.json?.status ?? {};
      if (res.json?.host) host = String(res.json.host);
      if (status.ready === true || status.state === "Ready") {
        if (created) await sleep(6000);
        return { name: this.indexName, created, host };
      }
      await sleep(3000);
    }
    throw new Error("Pinecone index did not become ready in time");
  }

  async upsertDocuments(namespace: string, records: PineconeRecord[]): Promise<{ upserted: number }> {
    let total = 0;
    for (let i = 0; i < records.length; i += 90) {
      const batch = records.slice(i, i + 90);
      const body = {
        documents: batch.map((r) => ({ _id: r.id, chunk_text: r.text, ...r.metadata })),
      };
      const path = `${this.base()}/namespaces/${encodeURIComponent(namespace)}/documents/upsert`;
      try {
        const res = await this.gw.request("pinecone", path, {
          method: "POST",
          headers: PC_HEADERS,
          body,
          timeoutMs: Math.max(this.timeoutMs, 30000),
        });
        total += Number(res.json?.upserted_count ?? batch.length);
      } catch (e) {
        // New document indexes can briefly fail with 502 "could not resolve the upstream target".
        if (e instanceof GatewayError && e.status === 502) {
          await sleep(5000);
          const res = await this.gw.request("pinecone", path, {
            method: "POST",
            headers: PC_HEADERS,
            body,
            timeoutMs: Math.max(this.timeoutMs, 30000),
            retry: false,
          });
          total += Number(res.json?.upserted_count ?? batch.length);
        } else {
          throw e;
        }
      }
    }
    return { upserted: total };
  }

  async searchDocuments(namespace: string, query: string, opts: SearchOptions = {}): Promise<PineconeMatch[]> {
    const body: Record<string, any> = {
      top_k: opts.topK ?? 5,
      score_by: [{ type: "embed", fields: ["chunk_text"], query }],
      include_fields: opts.includeFields ?? ["chunk_text"],
    };
    if (opts.filter) body.filter = opts.filter;
    const res = await this.gw.request(
      "pinecone",
      `${this.base()}/namespaces/${encodeURIComponent(namespace)}/documents/search`,
      { method: "POST", headers: PC_HEADERS, body, timeoutMs: this.timeoutMs },
    );
    const rawMatches: any[] = res.json?.matches ?? res.json?.result?.matches ?? [];
    const matches: PineconeMatch[] = rawMatches.map((m: any) => {
      const { _id, id, _score, score, chunk_text, ...meta } = m;
      const metadata: Record<string, any> = { ...meta };
      if (chunk_text !== undefined) metadata.chunk_text = chunk_text;
      return {
        id: String(_id ?? id ?? ""),
        score: Number(_score ?? score ?? 0),
        text: String(chunk_text ?? m.chunk_text ?? ""),
        metadata,
      };
    });
    return opts.postFilter ? matches.filter(opts.postFilter) : matches;
  }
}

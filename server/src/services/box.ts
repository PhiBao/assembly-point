import { Gateway } from "../gateway";
import { BOX_FOLDERS } from "../../../shared/src/constants";

export interface BoxItem {
  id: string;
  name: string;
  type: "file" | "folder" | string;
  size?: number;
}

export interface BaseFolders {
  rootId: string;
  vaultId: string;
  recordsId: string;
  drillsId: string;
  cardsId: string;
}

/** Box through the Sprites connector gateway. No delete/share operations (connector does not forward them). */
export class BoxService {
  constructor(
    private readonly gw: Gateway,
    private readonly rootFolderId: string,
    private readonly timeoutMs = 25000,
  ) {}

  get configured(): boolean {
    return Boolean(this.rootFolderId);
  }

  async listItems(folderId: string): Promise<BoxItem[]> {
    const res = await this.gw.request(
      "box",
      `2.0/folders/${encodeURIComponent(folderId)}/items?fields=id,name,type,size&limit=100`,
      { timeoutMs: this.timeoutMs },
    );
    const entries = res.json?.entries;
    if (!Array.isArray(entries)) throw new Error("Box list returned an unexpected response");
    return entries.map((e: any) => ({ id: String(e.id), name: String(e.name), type: String(e.type), size: e.size }));
  }

  async createFolder(name: string, parentId: string): Promise<BoxItem> {
    const res = await this.gw.request("box", "2.0/folders", {
      method: "POST",
      body: { name, parent: { id: parentId } },
      timeoutMs: this.timeoutMs,
    });
    if (!res.json?.id) throw new Error("Box create folder returned no id");
    return { id: String(res.json.id), name: String(res.json.name ?? name), type: "folder" };
  }

  async ensureFolder(name: string, parentId: string): Promise<BoxItem> {
    const items = await this.listItems(parentId);
    const found = items.find((i) => i.type === "folder" && i.name === name);
    if (found) return found;
    return this.createFolder(name, parentId);
  }

  async ensureBaseFolders(): Promise<BaseFolders> {
    if (!this.rootFolderId) throw new Error("BOX_ROOT_FOLDER_ID is not configured");
    const vault = await this.ensureFolder(BOX_FOLDERS.vault, this.rootFolderId);
    const records = await this.ensureFolder(BOX_FOLDERS.records, this.rootFolderId);
    const drills = await this.ensureFolder(BOX_FOLDERS.drills, this.rootFolderId);
    const cards = await this.ensureFolder(BOX_FOLDERS.cards, this.rootFolderId);
    return {
      rootId: this.rootFolderId,
      vaultId: vault.id,
      recordsId: records.id,
      drillsId: drills.id,
      cardsId: cards.id,
    };
  }

  async uploadFile(parentId: string, fileName: string, bytes: Uint8Array, mime: string): Promise<{ id: string; name: string }> {
    const form = new FormData();
    form.append("attributes", JSON.stringify({ name: fileName, parent: { id: parentId } }));
    form.append("file", new Blob([Buffer.from(bytes)], { type: mime || "application/octet-stream" }), fileName);
    const res = await this.gw.request("box", "upload/files/content", {
      method: "POST",
      body: form,
      timeoutMs: Math.max(this.timeoutMs, 30000),
    });
    const entry = res.json?.entries?.[0] ?? res.json;
    if (!entry?.id) throw new Error("Box upload returned no file id");
    return { id: String(entry.id), name: String(entry.name ?? fileName) };
  }

  async downloadFile(fileId: string): Promise<{ bytes: Uint8Array; contentType: string | null }> {
    const res = await this.gw.request("box", `2.0/files/${encodeURIComponent(fileId)}/content`, {
      timeoutMs: Math.max(this.timeoutMs, 30000),
    });
    return { bytes: res.bytes, contentType: res.contentType };
  }
}

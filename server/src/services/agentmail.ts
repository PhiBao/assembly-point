import { Gateway } from "../gateway";

export interface AgentMailInbox {
  id: string;
  address?: string;
}

/** AgentMail through the Sprites connector gateway. Used only for the optional owner digest (T20); never demo. */
export class AgentMailService {
  constructor(
    private readonly gw: Gateway,
    private readonly timeoutMs = 20000,
  ) {}

  async listInboxes(): Promise<AgentMailInbox[]> {
    const res = await this.gw.request("agentmail", "v0/inboxes", { timeoutMs: this.timeoutMs });
    const raw = res.json?.inboxes ?? res.json?.data ?? (Array.isArray(res.json) ? res.json : []);
    return raw
      .map((x: any) => ({ id: String(x.inbox_id ?? x.id ?? ""), address: x.address ?? x.email }))
      .filter((x: AgentMailInbox) => x.id);
  }

  async sendMessage(inboxId: string, to: string, subject: string, text: string): Promise<{ id: string | null }> {
    const res = await this.gw.request("agentmail", `v0/inboxes/${encodeURIComponent(inboxId)}/messages/send`, {
      method: "POST",
      body: { to: [to], subject, text },
      timeoutMs: this.timeoutMs,
    });
    return { id: res.json?.message_id ?? res.json?.id ?? null };
  }
}

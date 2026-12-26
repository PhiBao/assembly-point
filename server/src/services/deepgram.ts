import { Gateway } from "../gateway";
import { MAX_AUDIO_BYTES } from "../../../shared/src/constants";

const ALLOWED_AUDIO_TYPES = ["audio/webm", "audio/wav", "audio/x-wav", "audio/mpeg", "audio/mp3", "audio/ogg", "audio/mp4"];

export class DeepgramError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeepgramError";
  }
}

export interface TranscriptResult {
  transcript: string;
  ms: number;
  durationSeconds: number | null;
}

export interface SpeechResult {
  audio: Uint8Array;
  contentType: string;
  ms: number;
}

/** Deepgram prerecorded STT + HTTP TTS through the Sprites connector gateway (no realtime WebSocket). */
export class DeepgramService {
  constructor(
    private readonly gw: Gateway,
    private readonly sttModel: string,
    private readonly ttsModel: string,
    private readonly timeoutMs = 30000,
  ) {}

  async transcribe(audio: Uint8Array, contentType: string): Promise<TranscriptResult> {
    if (audio.byteLength === 0) throw new DeepgramError("empty audio");
    if (audio.byteLength > MAX_AUDIO_BYTES) throw new DeepgramError("audio too large");
    const mime = (contentType || "audio/wav").split(";")[0].trim().toLowerCase();
    if (!ALLOWED_AUDIO_TYPES.includes(mime)) throw new DeepgramError(`unsupported audio type: ${mime}`);
    const started = performance.now();
    const res = await this.gw.request(
      "deepgram",
      `v1/listen?model=${encodeURIComponent(this.sttModel)}&smart_format=true`,
      {
        method: "POST",
        headers: { "content-type": mime },
        body: audio,
        timeoutMs: this.timeoutMs,
      },
    );
    const ms = Math.round(performance.now() - started);
    const alt = res.json?.results?.channels?.[0]?.alternatives?.[0];
    const transcript = String(alt?.transcript ?? "").trim();
    if (!transcript) throw new DeepgramError("no transcript returned");
    return { transcript, ms, durationSeconds: res.json?.metadata?.duration ?? null };
  }

  async speak(text: string): Promise<SpeechResult> {
    const trimmed = text.trim();
    if (trimmed.length === 0 || trimmed.length > 600) throw new DeepgramError("text must be 1..600 characters");
    const started = performance.now();
    const res = await this.gw.request("deepgram", `v1/speak?model=${encodeURIComponent(this.ttsModel)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: { text: trimmed },
      timeoutMs: this.timeoutMs,
    });
    const ms = Math.round(performance.now() - started);
    const contentType = res.contentType ?? "audio/mpeg";
    if (res.bytes.byteLength === 0) throw new DeepgramError("empty speech response");
    return { audio: res.bytes, contentType, ms };
  }
}

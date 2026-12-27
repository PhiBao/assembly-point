export interface RecordingResult {
  blob: Blob;
  durationMs: number;
  mime: string;
}

const MIME_CANDIDATES = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg;codecs=opus"];

export function voiceCaptureSupported(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof MediaRecorder !== "undefined" &&
    Boolean(navigator.mediaDevices && typeof navigator.mediaDevices.getUserMedia === "function")
  );
}

/** Thin MediaRecorder wrapper: press-and-hold or toggle recording into a Blob, max ~60 s enforced by UI. */
export class VoiceRecorder {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  private startedAt = 0;

  get recording(): boolean {
    return this.recorder?.state === "recording";
  }

  async start(): Promise<void> {
    if (!voiceCaptureSupported()) throw new Error("unsupported");
    if (this.recorder && this.recorder.state !== "inactive") return;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    const mimeType = MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m));
    this.recorder = mimeType ? new MediaRecorder(this.stream, { mimeType }) : new MediaRecorder(this.stream);
    this.chunks = [];
    this.recorder.ondataavailable = (event) => {
      if (event.data && event.data.size > 0) this.chunks.push(event.data);
    };
    this.recorder.start();
    this.startedAt = performance.now();
  }

  async stop(): Promise<RecordingResult> {
    const rec = this.recorder;
    const stream = this.stream;
    if (!rec) throw new Error("not_recording");
    const durationMs = Math.max(1, Math.round(performance.now() - this.startedAt));
    const cleanup = () => {
      stream?.getTracks().forEach((t) => t.stop());
      this.stream = null;
      this.recorder = null;
      this.chunks = [];
    };
    const promise = new Promise<RecordingResult>((resolve, reject) => {
      rec.onstop = () => {
        const mime = rec.mimeType || this.chunks[0]?.type || "audio/webm";
        const blob = new Blob(this.chunks, { type: mime });
        cleanup();
        resolve({ blob, durationMs, mime });
      };
      rec.onerror = () => {
        cleanup();
        reject(new Error("recording_failed"));
      };
    });
    try {
      if (rec.state !== "inactive") rec.stop();
      else cleanup();
    } catch {
      cleanup();
      throw new Error("recording_failed");
    }
    return promise;
  }

  cancel(): void {
    try {
      if (this.recorder && this.recorder.state !== "inactive") {
        this.recorder.onstop = null;
        this.recorder.stop();
      }
    } catch {
      /* ignore */
    }
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.recorder = null;
    this.chunks = [];
  }
}

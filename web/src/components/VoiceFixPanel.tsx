import { useEffect, useRef, useState } from "react";
import { containsAllKeywords } from "@shared/text";
import { api, ApiError } from "../lib/api";
import type { RecordingResult } from "../lib/recorder";
import { MicButton } from "./MicButton";

/**
 * Fix-by-voice panel: microphone → Deepgram transcript → editable confirmation → save to the house.
 * Typed fallback is always available; if transcription fails the typed route keeps working.
 * "Read aloud" uses Deepgram TTS (audio/mpeg) and falls back to the browser's speechSynthesis with a visible notice.
 */
export function VoiceFixPanel({
  prompt,
  fixHint,
  requiredFields,
  busy,
  busyLabel,
  onSubmit,
  onCancel,
}: {
  prompt: string;
  fixHint: string;
  /** Field-complete tokens checked after transcript/typing; missing ones are requested before saving. */
  requiredFields?: string[];
  busy?: boolean;
  busyLabel?: string;
  onSubmit: (text: string, sourceKind: "voice" | "text") => void | Promise<void>;
  onCancel: () => void;
}) {
  const [text, setText] = useState("");
  const [sourceKind, setSourceKind] = useState<"voice" | "text">("text");
  const [phase, setPhase] = useState<"idle" | "transcribing" | "confirm">("idle");
  const [error, setError] = useState<string | null>(null);
  const [speakState, setSpeakState] = useState<"idle" | "loading" | "playing" | "degraded">("idle");
  const [speakNote, setSpeakNote] = useState<string | null>(null);
  const missingFields = (requiredFields ?? []).filter((f) => !containsAllKeywords(text, [f]));
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const urlRef = useRef<string | null>(null);

  useEffect(() => {
    return () => {
      audioRef.current?.pause();
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      try {
        window.speechSynthesis?.cancel();
      } catch {
        /* ignore */
      }
    };
  }, []);

  async function onRecorded(result: RecordingResult) {
    setError(null);
    setPhase("transcribing");
    try {
      const res = await api.transcribeAudio(result.blob, result.durationMs);
      setText(res.transcript);
      setSourceKind("voice");
      setPhase("confirm");
    } catch (e: any) {
      setPhase("idle");
      const message = e instanceof ApiError ? e.message : "Voice input failed.";
      setError(`${message} You can type your answer below.`);
    }
  }

  async function speakAloud() {
    const textToSpeak = `${prompt} ${fixHint}`.trim().slice(0, 600);
    setSpeakNote(null);
    setSpeakState("loading");
    try {
      const blob = await api.speakText(textToSpeak);
      const url = URL.createObjectURL(blob);
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
      urlRef.current = url;
      const audio = new Audio(url);
      audioRef.current = audio;
      audio.onended = () => setSpeakState("idle");
      await audio.play();
      setSpeakState("playing");
    } catch {
      setSpeakState("degraded");
      try {
        const synth = window.speechSynthesis;
        if (synth && typeof SpeechSynthesisUtterance !== "undefined") {
          synth.cancel();
          synth.speak(new SpeechSynthesisUtterance(textToSpeak));
          setSpeakNote("Deepgram voice is unavailable right now — using your browser's voice instead.");
        } else {
          setSpeakNote("Voice playback is unavailable right now — read the prompt above.");
        }
      } catch {
        setSpeakNote("Voice playback is unavailable right now — read the prompt above.");
      }
    }
  }

  return (
    <div className="voice-panel stack" role="group" aria-label="Fix by voice or text">
      <p className="sr-only" role="status" aria-live="polite">
        {sourceKind === "voice" && text ? "Transcript ready. Check what we heard, edit it if needed, then save to the house." : ""}
      </p>
      <div className="row" style={{ alignItems: "flex-start" }}>
        <p className="muted" style={{ flex: 1, minWidth: 200 }}>
          {prompt}
        </p>
        <button
          type="button"
          className="mini-btn"
          disabled={busy || speakState === "loading" || speakState === "playing"}
          onClick={() => void speakAloud()}
        >
          {speakState === "loading" ? "Loading voice…" : speakState === "playing" ? "Playing…" : speakState === "degraded" ? "Play with browser voice" : "Read aloud"}
        </button>
      </div>
      {speakNote && (
        <p className="notice" role="status" data-voice-tts="fallback">
          {speakNote}
        </p>
      )}
      <MicButton disabled={Boolean(busy) || phase === "transcribing"} onRecorded={onRecorded} onError={(m) => setError(m)} />
      {phase === "transcribing" && (
        <p className="muted" role="status">
          Transcribing with Deepgram…
        </p>
      )}
      {error && (
        <div className="banner-error" role="alert" data-voice-error="true">
          {error}
        </div>
      )}
      <label className="field" style={{ width: "100%" }}>
        <span className="eyebrow">
          {sourceKind === "voice" && text ? "Check what we heard — edit it if needed, then save" : "Or type your answer"}
        </span>
        <textarea
          rows={2}
          value={text}
          disabled={Boolean(busy) || phase === "transcribing"}
          onChange={(e) => {
            setText(e.target.value);
            setSourceKind("text");
          }}
          placeholder={fixHint}
          aria-label="Answer text"
        />
      </label>
      {text.trim().length > 0 && missingFields.length > 0 && (
        <p className="notice voice-missing" role="status" data-voice-missing="true">
          Still missing: <strong>{missingFields.join(", ")}</strong>. Add {missingFields.length === 1 ? "it" : "them"} above
          {phase === "confirm" ? " after checking the transcript" : ""} before saving.
        </p>
      )}
      <div className="row" style={{ justifyContent: "flex-start" }}>
        <button
          type="button"
          className="btn btn-primary"
          disabled={Boolean(busy) || phase === "transcribing" || !text.trim() || missingFields.length > 0}
          onClick={() => void onSubmit(text.trim(), sourceKind)}
        >
          {busy ? busyLabel ?? "Saving…" : "Save to the house"}
        </button>
        <button type="button" className="btn btn-secondary" disabled={Boolean(busy)} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  );
}

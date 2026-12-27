import { useEffect, useRef, useState } from "react";
import { VoiceRecorder, voiceCaptureSupported, type RecordingResult } from "../lib/recorder";
import { VoiceWave } from "./VoiceWave";

/**
 * Press-and-hold microphone (pointer + Space/Enter hold) plus a toggle button for keyboard/screen-reader use.
 * Never blocks the fix flow: permission or capture errors call onError so a typed answer can be used instead.
 */
export function MicButton({
  onRecorded,
  onError,
  disabled = false,
}: {
  onRecorded: (result: RecordingResult) => void | Promise<void>;
  onError: (message: string) => void;
  disabled?: boolean;
}) {
  const recorderRef = useRef<VoiceRecorder | null>(null);
  const holdActiveRef = useRef(false);
  const [recording, setRecording] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const supported = voiceCaptureSupported();

  useEffect(() => {
    if (!recording) return;
    const started = Date.now();
    const id = window.setInterval(() => {
      const s = Math.floor((Date.now() - started) / 1000);
      setSeconds(s);
      if (s >= 60) void stopInternal();
    }, 250);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording]);

  async function startInternal(hold: boolean) {
    if (disabled || recorderRef.current) return;
    if (!supported) {
      onError("This browser can't record audio. Type your answer below instead.");
      return;
    }
    holdActiveRef.current = hold;
    const recorder = new VoiceRecorder();
    try {
      await recorder.start();
      if (hold && !holdActiveRef.current) {
        recorder.cancel();
        return;
      }
      recorderRef.current = recorder;
      setSeconds(0);
      setRecording(true);
    } catch (e: any) {
      holdActiveRef.current = false;
      const denied = e?.name === "NotAllowedError" || e?.name === "SecurityError";
      onError(denied ? "Microphone permission was denied. Allow the mic or type your answer below." : "Could not start recording. Type your answer below.");
    }
  }

  async function stopInternal() {
    const recorder = recorderRef.current;
    recorderRef.current = null;
    holdActiveRef.current = false;
    setRecording(false);
    if (!recorder) return;
    try {
      const result = await recorder.stop();
      await onRecorded(result);
    } catch {
      onError("Recording failed. Type your answer below.");
    }
  }

  function cancelInternal() {
    holdActiveRef.current = false;
    recorderRef.current?.cancel();
    recorderRef.current = null;
    setRecording(false);
  }

  return (
    <div className="mic-controls">
      <span className="mic-hold">
        <button
          type="button"
          className={`mic-btn${recording ? " mic-recording" : ""}`}
          disabled={disabled}
          aria-pressed={recording}
          aria-label={recording ? "Recording — release to stop" : "Hold to record your answer"}
          onPointerDown={(e) => {
            e.preventDefault();
            void startInternal(true);
          }}
          onPointerUp={() => {
            if (recorderRef.current) void stopInternal();
          }}
          onPointerLeave={() => {
            if (holdActiveRef.current && recorderRef.current) void stopInternal();
          }}
          onPointerCancel={() => cancelInternal()}
          onKeyDown={(e) => {
            if ((e.key === " " || e.key === "Enter") && !e.repeat) {
              e.preventDefault();
              void startInternal(true);
            }
          }}
          onKeyUp={(e) => {
            if ((e.key === " " || e.key === "Enter") && holdActiveRef.current) {
              e.preventDefault();
              if (recorderRef.current) void stopInternal();
            }
          }}
        >
          <svg viewBox="0 0 24 24" width="26" height="26" aria-hidden="true" focusable="false">
            <rect x="9" y="3" width="6" height="11" rx="3" fill="none" stroke="currentColor" strokeWidth="1.7" />
            <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3M8.5 21h7" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
          </svg>
        </button>
        <span className="mic-state-label" aria-hidden="true">
          {recording ? "Release to stop" : "Hold to talk"}
        </span>
      </span>
      <button
        type="button"
        className="mini-btn"
        disabled={disabled}
        aria-label={recording ? "Stop recording" : "Start recording (toggle mode)"}
        onClick={() => {
          if (recording || recorderRef.current) void stopInternal();
          else void startInternal(false);
        }}
      >
        {recording ? "Stop" : "Toggle record"}
      </button>
      <VoiceWave active={recording} />
      {recording && <span className="mono muted">{seconds}s / 60s</span>}
    </div>
  );
}

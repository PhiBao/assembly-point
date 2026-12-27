export function VoiceWave({ active }: { active: boolean }) {
  return (
    <span className={`voice-wave${active ? " active" : ""}`} aria-hidden="true">
      {Array.from({ length: 7 }).map((_, i) => (
        <span key={i} className="voice-bar" style={{ animationDelay: `${i * 90}ms` }} />
      ))}
    </span>
  );
}

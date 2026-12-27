export type StampTone = "met" | "unmet" | "unknown";

export function verdictLabel(status: string): string {
  return status === "met" ? "MET" : status === "unmet" ? "UNMET" : "UNKNOWN";
}

export function Stamp({
  tone,
  label,
  className,
}: {
  /** Visual tone ("met" pine, "unmet" red, "unknown" amber). */
  tone: StampTone;
  label: string;
  className?: string;
}) {
  return <span className={`stamp stamp-${tone}${className ? ` ${className}` : ""}`}>{label}</span>;
}

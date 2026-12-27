/** Assembly Point wordmark: Fraunces 600 by default; compact uppercase Archivo for tight spaces. */
export function Wordmark({
  compact = false,
  className,
}: {
  compact?: boolean;
  className?: string;
}) {
  if (compact) {
    return <span className={`wordmark-compact${className ? ` ${className}` : ""}`}>Assembly Point</span>;
  }
  return <span className={`brand-word${className ? ` ${className}` : ""}`}>Assembly Point</span>;
}

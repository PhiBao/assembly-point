/** Assembly Point mark: four inward-pointing arrows around a solid centre dot on an ink field. */
export function Mark({
  size = 32,
  className,
  title,
}: {
  size?: number;
  className?: string;
  title?: string;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 64 64"
      width={size}
      height={size}
      className={className}
      role={title ? "img" : undefined}
      aria-label={title}
      aria-hidden={title ? undefined : true}
      focusable="false"
    >
      {title && <title>{title}</title>}
      <rect x="2" y="2" width="60" height="60" rx="14" fill="#1C2521" />
      <g fill="none" stroke="#F3EEE2" strokeWidth="4.4" strokeLinecap="round" strokeLinejoin="round">
        <path d="M14.5 14.5 L24.5 24.5" />
        <path d="M24.5 16.5 V24.5 H16.5" />
        <path d="M49.5 14.5 L39.5 24.5" />
        <path d="M39.5 16.5 V24.5 H47.5" />
        <path d="M14.5 49.5 L24.5 39.5" />
        <path d="M16.5 39.5 H24.5 V47.5" />
        <path d="M49.5 49.5 L39.5 39.5" />
        <path d="M47.5 39.5 H39.5 V47.5" />
      </g>
      <circle cx="32" cy="32" r="6.5" fill="#D2472B" />
    </svg>
  );
}

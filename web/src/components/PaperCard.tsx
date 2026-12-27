import type { HTMLAttributes, ReactNode } from "react";

/** Paper card surface used across the cabinet, drill sheet, vault and people screens. */
export function PaperCard({
  children,
  className,
  ...rest
}: HTMLAttributes<HTMLElement> & { children: ReactNode }) {
  return (
    <section className={`card${className ? ` ${className}` : ""}`} {...rest}>
      {children}
    </section>
  );
}

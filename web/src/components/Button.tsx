import type { ButtonHTMLAttributes, ReactNode } from "react";
import { Link } from "react-router-dom";

export type ButtonVariant = "primary" | "secondary" | "quiet";

const classNameFor = (variant: ButtonVariant, className?: string) =>
  `${variant === "quiet" ? "quiet-btn" : `btn btn-${variant}`}${className ? ` ${className}` : ""}`;

export function Button({
  variant = "secondary",
  className,
  children,
  type = "button",
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: ButtonVariant; children: ReactNode }) {
  return (
    <button type={type} className={classNameFor(variant, className)} {...rest}>
      {children}
    </button>
  );
}

export function ButtonLink({
  to,
  href,
  variant = "secondary",
  className,
  children,
}: {
  to?: string;
  href?: string;
  variant?: ButtonVariant;
  className?: string;
  children: ReactNode;
}) {
  const cls = classNameFor(variant, className);
  if (to) {
    return (
      <Link to={to} className={cls}>
        {children}
      </Link>
    );
  }
  return (
    <a href={href} className={cls}>
      {children}
    </a>
  );
}

import type { ReactNode } from "react";

export function Banner({
  tone = "info",
  children,
  role,
}: {
  tone?: "info" | "degraded" | "error";
  children: ReactNode;
  role?: "status" | "alert";
}) {
  return (
    <div className={`banner banner-${tone}`} role={role ?? (tone === "error" ? "alert" : "status")}>
      {children}
    </div>
  );
}

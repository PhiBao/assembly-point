import type { Role } from "@shared/types";

export function RoleChip({ name, role }: { name?: string | null; role: Role }) {
  const first = name ? name.trim().split(/\s+/)[0] : "";
  const label = `${first ? `${first} · ` : ""}${role}`;
  return <span className="role-chip">{label}</span>;
}

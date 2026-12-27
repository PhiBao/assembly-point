/** Group identical conflict values so the UI shows each distinct value once with all source provenance. */
export function conflictValueKey(value: string): string {
  const t = value.trim().toLowerCase().replace(/\s+/g, " ");
  const digits = t.replace(/\D/g, "");
  if (digits.length >= 7 && digits.length <= 15 && /^[\d\s()+\-.]+$/.test(t)) return `phone:${digits}`;
  return t;
}

export interface ConflictValueGroup<T extends { value: string }> {
  key: string;
  value: string;
  facts: T[];
}

export function groupConflictFacts<T extends { value: string }>(facts: T[]): ConflictValueGroup<T>[] {
  const groups: ConflictValueGroup<T>[] = [];
  const byKey = new Map<string, ConflictValueGroup<T>>();
  for (const fact of facts) {
    const key = conflictValueKey(fact.value);
    let group = byKey.get(key);
    if (!group) {
      group = { key, value: fact.value, facts: [] };
      byKey.set(key, group);
      groups.push(group);
    }
    group.facts.push(fact);
  }
  return groups;
}

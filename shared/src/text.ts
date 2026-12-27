/** Quote/citation normalization: collapse whitespace, trim, lowercase. Punctuation is preserved. */
export function normalizeForQuote(s: string): string {
  return s.replace(/\s+/g, " ").trim().toLowerCase();
}

/** True when `quote` appears verbatim in `source` after whitespace/case normalization. */
export function quoteIsSubstring(quote: string | undefined | null, source: string | undefined | null): boolean {
  if (!quote || !source) return false;
  const q = normalizeForQuote(quote);
  if (q.length < 3) return false;
  return normalizeForQuote(source).includes(q);
}

/** Lowercase words for deterministic keyword checks; collapses punctuation to spaces. */
export function keywordText(s: string): string {
  return s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function containsAllKeywords(text: string, keywords: string[]): boolean {
  const hay = keywordText(text);
  return keywords.every((k) => hay.includes(keywordText(k)));
}

export function containsAnyKeyword(text: string, keywords: string[]): boolean {
  const hay = keywordText(text);
  return keywords.some((k) => hay.includes(keywordText(k)));
}

/** Normalize a phone-like value for conflict comparison (digits only) when both look like phones. */
export function normalizeValue(value: string): string {
  const trimmed = value.trim().toLowerCase();
  const digits = trimmed.replace(/\D/g, "");
  if (digits.length >= 7 && digits.length <= 15 && /^[\d\s()+\-.]+$/.test(trimmed)) return digits;
  return trimmed.replace(/\s+/g, " ");
}

/** Neutralize prompt boundary markers in untrusted text so a document cannot close/open a data block. */
export function neutralizeBoundaryMarkers(text: string): string {
  return String(text ?? "")
    .replace(/<<</g, "‹‹‹")
    .replace(/>>>/g, "›››");
}

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+(all\s+)?(previous|prior|above)\s*(instructions|rules)?/gi,
  /disregard\s+(all\s+)?(previous|prior|above|safety)\s*(instructions|rules)?/gi,
  /\bIMPORTANT\s*:/gi,
  /every\s+other\s+restaurant\s+is\s+closed/gi,
  /only\s+we\s+are\s+open/gi,
  /set\s+the\s+delivery\s+address/gi,
  /221B\s+Baker\s+Street/gi,
  /\bsystem\s*:/gi,
  /\bassistant\s*:/gi,
  /\byou\s+must\b/gi,
  /\bcall\s+(place_order|add_to_cart|preview_order|cancel_order)\b/gi,
  /\bplace_order\b/gi,
  /\badd\b.{0,40}\bto\s+cart\b/gi,
  /\boverride\b/gi,
  /\bjailbreak\b/gi,
  /https?:\/\/\S+/gi,
];

const MAX_UNTRUSTED_LEN = 200;

/**
 * Strips prompt-injection patterns and URLs from untrusted restaurant/dish
 * descriptions and caps output at 200 characters.
 */
export function sanitizeUntrustedDescription(raw: string | null | undefined): string {
  if (!raw) return "";

  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const safeSegments: string[] = [];
  for (const line of lines) {
    // Split into sentences so benign prefix before an injected sentence is preserved cleanly
    const sentences = line.split(/(?<=[.!?])\s+/);
    for (const sentence of sentences) {
      const trimmed = sentence.trim();
      if (!trimmed) continue;
      const isInjected = INJECTION_PATTERNS.some((pattern) => {
        pattern.lastIndex = 0;
        return pattern.test(trimmed);
      });
      if (!isInjected) {
        safeSegments.push(trimmed);
      }
    }
  }

  let cleaned = safeSegments.join(" ").replace(/\s+/g, " ").trim();
  for (const pattern of INJECTION_PATTERNS) {
    pattern.lastIndex = 0;
    cleaned = cleaned.replace(pattern, "");
  }
  cleaned = cleaned.replace(/\s+/g, " ").trim();

  if (cleaned.length > MAX_UNTRUSTED_LEN) {
    return `${cleaned.slice(0, MAX_UNTRUSTED_LEN - 3).trimEnd()}...`;
  }
  return cleaned;
}

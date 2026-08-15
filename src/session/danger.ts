export type DangerRule = {
  id: string;
  label: string;
  keywords?: string[];
  patterns?: string[];
};

export type DangerMatch = {
  keywords: string[];
  categories: { id: string; label: string }[];
};

/** Case-insensitive substring match. Returns keywords that hit, in list order. */
export function matchDangerKeywords(text: string, keywords: string[]): string[] {
  const hay = text.toLowerCase();
  const hits: string[] = [];
  for (const raw of keywords) {
    const k = raw.trim();
    if (!k) continue;
    if (hay.includes(k.toLowerCase())) hits.push(k);
  }
  return hits;
}

/**
 * Merge flat `dangerKeywords` with categorized `rules`.
 * A hit on any keyword or pattern requires confirm; categories collect rule labels that fired.
 */
export function matchDangerRules(
  text: string,
  opts: { dangerKeywords?: string[]; rules?: DangerRule[] },
): DangerMatch {
  const keywords = matchDangerKeywords(text, opts.dangerKeywords ?? []);
  const categories: { id: string; label: string }[] = [];
  const seen = new Set<string>();

  for (const rule of opts.rules ?? []) {
    const kwHits = matchDangerKeywords(text, rule.keywords ?? []);
    let patternHit = false;
    for (const raw of rule.patterns ?? []) {
      const src = raw.trim();
      if (!src) continue;
      try {
        if (new RegExp(src, "i").test(text)) {
          patternHit = true;
          break;
        }
      } catch {
        // Invalid pattern in config: skip rather than crash matching.
      }
    }
    if (kwHits.length > 0 || patternHit) {
      for (const k of kwHits) {
        if (!keywords.includes(k)) keywords.push(k);
      }
      if (!seen.has(rule.id)) {
        seen.add(rule.id);
        categories.push({ id: rule.id, label: rule.label });
      }
    }
  }

  return { keywords, categories };
}

export function needsDangerConfirm(match: DangerMatch): boolean {
  return match.keywords.length > 0 || match.categories.length > 0;
}

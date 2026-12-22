import type { ModelDefinition } from '@dynamic/protocol';

/**
 * Normalize a model name/ID into a canonical sorted set of lowercase tokens so
 * "Claude Opus 4.6" matches "Claude 4.6 Opus", "GPT-5.2 Codex" matches "GPT 5.2 Codex",
 * and LiveBench IDs like "claude-4-sonnet-20250514-base" match "Claude Sonnet 4",
 * while NEVER falsely matching different version numbers (e.g. 4.5 != 4.6 != 5.5).
 */
export function normalizeModelMatchTokens(raw: string): string[] {
  const cleaned = raw
    .toLowerCase()
    .replace(/^(anthropic|openai|google|antigravity|deepseek|meta-llama|qwen)[:/]\s*/g, '')
    .replace(/\([^)]*\)/g, ' ')
    // Strip LiveBench thinking/effort variant suffixes (e.g. "-thinking-32k", "-base", "-high-effort")
    .replace(/-(?:base|thinking(?:-\d+k)?|high|medium|low|effort)\b/g, ' ')
    // Normalize dotted/hyphenated version pairs like 4-5 -> 4.5
    .replace(/\b(\d)-(\d)\b/g, '$1.$2')
    .replace(/\bpreview\b/g, ' ')
    .replace(/\binstruct\b/g, ' ')
    .replace(/\bcli\b/g, ' ')
    .replace(/[^a-z0-9.]+/g, ' ')
    .trim();

  if (!cleaned) return [];
  const tokens = cleaned
    .split(/\s+/)
    .filter((t) => t.length > 0 && !/^\d{8}$/.test(t));

  return [...new Set(tokens)].sort();
}

export function modelMatchesExternalLabel(
  model: Pick<ModelDefinition, 'id' | 'name' | 'cliModelId'>,
  externalLabel: string,
): boolean {
  const label = externalLabel.trim();
  if (!label) return false;
  const targetTokens = normalizeModelMatchTokens(label);
  if (targetTokens.length === 0) return false;

  const candidates = [model.name, model.cliModelId ?? '', model.id].filter(Boolean);
  for (const cand of candidates) {
    const candTokens = normalizeModelMatchTokens(cand);
    if (
      candTokens.length === targetTokens.length &&
      candTokens.every((t, idx) => t === targetTokens[idx])
    ) {
      return true;
    }
  }
  return false;
}

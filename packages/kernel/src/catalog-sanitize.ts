import type {
  ModelDefinition,
  ModelPrice,
  ReasoningEffort,
  WorkspaceSnapshot,
} from '@dynamic/protocol';

export const CANONICAL_EFFORT_ORDER: readonly ReasoningEffort[] = [
  'none',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
];

const STALE_ANTIGRAVITY_NOTE = 'Antigravity ACP 实装模型';

const EFFORT_ALIAS_MAP: Record<string, ReasoningEffort> = {
  none: 'none',
  off: 'none',
  disabled: 'none',
  minimal: 'low',
  low: 'low',
  medium: 'medium',
  med: 'medium',
  high: 'high',
  xhigh: 'xhigh',
  'extra high': 'xhigh',
  'extra-high': 'xhigh',
  extra_high: 'xhigh',
  max: 'max',
  maximum: 'max',
};

export interface ModelRemapTarget {
  nextId: string;
  inferredEffort?: ReasoningEffort;
}

export interface SanitizeCatalogModelsResult {
  models: ModelDefinition[];
  remap: Map<string, ModelRemapTarget>;
}

export interface ParsedModelBaseName {
  baseName: string;
  normalizedKey: string;
  inferredEffort?: ReasoningEffort;
  hasEffortSuffix: boolean;
}

export function normalizeModelBaseKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function isAntigravityModel(model: { id?: string; vendor?: string }): boolean {
  return (
    model.vendor === 'antigravity' ||
    (typeof model.id === 'string' && model.id.startsWith('antigravity/'))
  );
}

function parseEffortToken(raw: string): ReasoningEffort | undefined {
  const normalized = raw.trim().toLowerCase().replace(/\s+/g, ' ');
  return EFFORT_ALIAS_MAP[normalized];
}

/**
 * Strips a trailing reasoning-effort suffix from a model display name or ID
 * (e.g. `Gemini Neon (High)` -> `Gemini Neon`, effort `'high'`), while strictly
 * preserving non-effort parenthesized names such as `Orchestrator (Neon)` and
 * `Orchestrator (Carbon)`.
 */
export function parseModelEffortSuffix(
  nameOrId: string,
  fallbackId?: string,
): ParsedModelBaseName {
  const trimmed = nameOrId.trim();

  // 1. Check parenthesized suffix on display name: e.g. "Gemini Neon (High)"
  const parenMatch = /\s*\(([^()]+)\)\s*$/.exec(trimmed);
  if (parenMatch) {
    const effort = parseEffortToken(parenMatch[1]);
    if (effort) {
      const baseName = trimmed.slice(0, parenMatch.index).trim();
      return {
        baseName: baseName || trimmed,
        normalizedKey: normalizeModelBaseKey(baseName || trimmed),
        inferredEffort: effort,
        hasEffortSuffix: true,
      };
    }
    // Non-effort parenthesized suffix (e.g. "Orchestrator (Neon)") -> keep intact!
    return {
      baseName: trimmed,
      normalizedKey: normalizeModelBaseKey(trimmed),
      hasEffortSuffix: false,
    };
  }

  // 2. Check trailing effort token on ID when display name had no parenthesized effort
  if (fallbackId) {
    const rawIdPart = fallbackId.includes('/')
      ? fallbackId.slice(fallbackId.indexOf('/') + 1)
      : fallbackId;
    const idParenMatch = /\s*\(([^()]+)\)\s*$/.exec(rawIdPart.trim());
    if (idParenMatch) {
      const effort = parseEffortToken(idParenMatch[1]);
      if (effort) {
        return {
          baseName: trimmed,
          normalizedKey: normalizeModelBaseKey(trimmed),
          inferredEffort: effort,
          hasEffortSuffix: true,
        };
      }
    }
    const idSuffixMatch =
      /[-_\s]+(extra[-_\s]high|xhigh|medium|med|high|minimal|low|none|off|disabled|maximum|max)$/i.exec(
        rawIdPart.trim(),
      );
    if (idSuffixMatch) {
      const effort = parseEffortToken(idSuffixMatch[1]);
      if (effort) {
        // Also strip matching trailing effort word from display name if present
        const nameSuffixMatch =
          /\s+(extra[-_\s]high|xhigh|medium|med|high|minimal|low|none|off|disabled|maximum|max)$/i.exec(
            trimmed,
          );
        const baseName =
          nameSuffixMatch && parseEffortToken(nameSuffixMatch[1]) === effort
            ? trimmed.slice(0, nameSuffixMatch.index).trim()
            : trimmed;
        return {
          baseName: baseName || trimmed,
          normalizedKey: normalizeModelBaseKey(baseName || trimmed),
          inferredEffort: effort,
          hasEffortSuffix: true,
        };
      }
    }
  }

  return {
    baseName: trimmed,
    normalizedKey: normalizeModelBaseKey(trimmed),
    hasEffortSuffix: false,
  };
}

function sanitizeModelNote(note: unknown): string {
  if (typeof note !== 'string') return '';
  return note.trim() === STALE_ANTIGRAVITY_NOTE ? '' : note;
}

function sortEfforts(efforts: Iterable<ReasoningEffort>): ReasoningEffort[] {
  const set = new Set<ReasoningEffort>(efforts);
  return CANONICAL_EFFORT_ORDER.filter((e) => set.has(e));
}

/**
 * Sanitizes a catalog's model list:
 * - Clears legacy `'Antigravity ACP 实装模型'` notes on all models.
 * - Deduplicates Antigravity effort-suffixed model entries into clean base models
 *   while preserving non-effort parenthesized names (e.g. `Orchestrator (Neon)`).
 * - Returns the deduplicated model list and a remap table for collapsed model IDs.
 */
export function sanitizeCatalogModels(
  models: readonly ModelDefinition[],
): SanitizeCatalogModelsResult {
  const remap = new Map<string, ModelRemapTarget>();

  interface GroupEntry {
    model: ModelDefinition;
    parsed: ParsedModelBaseName;
  }

  const antigravityGroups = new Map<string, GroupEntry[]>();
  const outputSlots: Array<
    { kind: 'direct'; model: ModelDefinition } | { kind: 'group'; key: string }
  > = [];

  for (const rawModel of models) {
    const model: ModelDefinition = {
      ...structuredClone(rawModel),
      note: sanitizeModelNote(rawModel.note),
    };

    if (!isAntigravityModel(model)) {
      outputSlots.push({ kind: 'direct', model });
      continue;
    }

    const parsed = parseModelEffortSuffix(model.name, model.id);
    const key = parsed.normalizedKey || normalizeModelBaseKey(model.id);

    let group = antigravityGroups.get(key);
    if (!group) {
      group = [];
      antigravityGroups.set(key, group);
      outputSlots.push({ kind: 'group', key });
    }
    group.push({ model, parsed });
  }

  const sanitized: ModelDefinition[] = [];

  for (const slot of outputSlots) {
    if (slot.kind === 'direct') {
      sanitized.push(slot.model);
      continue;
    }

    const group = antigravityGroups.get(slot.key);
    if (!group || group.length === 0) continue;

    // 1. Choose surviving entry:
    //    - Prefer an existing base entry (no effort suffix)
    //    - Otherwise prefer medium -> high -> first
    const baseEntry = group.find((g) => !g.parsed.hasEffortSuffix);
    const chosen =
      baseEntry ??
      group.find((g) => g.parsed.inferredEffort === 'medium') ??
      group.find((g) => g.parsed.inferredEffort === 'high') ??
      group[0];

    const survivor = structuredClone(chosen.model);
    if (!baseEntry) {
      survivor.name = chosen.parsed.baseName;
    }

    // 2. Prefer a real non-empty note and contextWindow across the group if survivor lacks one
    if (!survivor.note || survivor.note.trim() === '') {
      const richNote = group.find((g) => g.model.note && g.model.note.trim() !== '')?.model.note;
      if (richNote) {
        survivor.note = richNote;
      }
    }
    if (survivor.contextWindow === undefined) {
      const richCtx = group.find((g) => g.model.contextWindow !== undefined)?.model.contextWindow;
      if (richCtx !== undefined) {
        survivor.contextWindow = richCtx;
      }
    }

    // 3. Merge all discovered supportedEfforts across the group in canonical order
    const effortSet = new Set<ReasoningEffort>();
    for (const entry of group) {
      if (Array.isArray(entry.model.supportedEfforts)) {
        for (const eff of entry.model.supportedEfforts) {
          if (CANONICAL_EFFORT_ORDER.includes(eff)) {
            effortSet.add(eff);
          }
        }
      }
      if (entry.parsed.inferredEffort) {
        effortSet.add(entry.parsed.inferredEffort);
      }
    }
    if (effortSet.size > 0) {
      survivor.supportedEfforts = sortEfforts(effortSet);
    }

    // 4. Record remaps for every collapsed entry (and inferred effort if suffixed)
    for (const entry of group) {
      if (entry.model.id !== survivor.id || entry.parsed.inferredEffort !== undefined) {
        remap.set(entry.model.id, {
          nextId: survivor.id,
          ...(entry.parsed.inferredEffort ? { inferredEffort: entry.parsed.inferredEffort } : {}),
        });
      }
    }

    sanitized.push(survivor);
  }

  return { models: sanitized, remap };
}

/**
 * Applies model ID remaps across settings, bots, routing rules, threads,
 * sessions, schedules, and modelPrices on a snapshot-like object (used by both
 * live `catalog.synced` projection and `migrateLegacySnapshot` boot hydration).
 */
export function applyModelRemapsToSnapshot(
  snapshot: Record<string, unknown>,
  remap: Map<string, ModelRemapTarget>,
): void {
  if (remap.size === 0) return;

  // 1. settings.mainModel, settings.mainEffort, settings.hiddenModels, settings.review.model
  if (
    snapshot.settings &&
    typeof snapshot.settings === 'object' &&
    !Array.isArray(snapshot.settings)
  ) {
    const settings = snapshot.settings as Record<string, unknown>;
    if (typeof settings.mainModel === 'string') {
      const target = remap.get(settings.mainModel);
      if (target) {
        const idChanged = target.nextId !== settings.mainModel;
        settings.mainModel = target.nextId;
        if (target.inferredEffort && (idChanged || !settings.mainEffort)) {
          settings.mainEffort = target.inferredEffort;
        }
      }
    }

    if (settings.preferredModels && typeof settings.preferredModels === 'object') {
      const preferred = settings.preferredModels as Record<string, unknown>;
      for (const key of ['main', 'review']) {
        const target = typeof preferred[key] === 'string' ? remap.get(preferred[key]) : undefined;
        if (target) preferred[key] = target.nextId;
      }
    }

    if (Array.isArray(settings.hiddenModels)) {
      const deduped = new Set<string>();
      for (const rawId of settings.hiddenModels) {
        if (typeof rawId !== 'string') continue;
        deduped.add(remap.get(rawId)?.nextId ?? rawId);
      }
      settings.hiddenModels = Array.from(deduped);
    }

    if (
      settings.review &&
      typeof settings.review === 'object' &&
      !Array.isArray(settings.review)
    ) {
      const review = settings.review as Record<string, unknown>;
      if (typeof review.model === 'string') {
        const target = remap.get(review.model);
        if (target) review.model = target.nextId;
      }
    }
  }

  // 2. bots[*].workStyle.model
  if (snapshot.bots && typeof snapshot.bots === 'object' && !Array.isArray(snapshot.bots)) {
    for (const bot of Object.values(snapshot.bots as Record<string, unknown>)) {
      if (!bot || typeof bot !== 'object') continue;
      const ws = (bot as Record<string, unknown>).workStyle;
      if (ws && typeof ws === 'object' && !Array.isArray(ws)) {
        const wsRec = ws as Record<string, unknown>;
        if (typeof wsRec.model === 'string') {
          const target = remap.get(wsRec.model);
          if (target) wsRec.model = target.nextId;
        }
      }
    }
  }

  // 3. routingRules[*].manualModel (and legacy .model if present)
  if (
    snapshot.routingRules &&
    typeof snapshot.routingRules === 'object' &&
    !Array.isArray(snapshot.routingRules)
  ) {
    for (const rule of Object.values(snapshot.routingRules as Record<string, unknown>)) {
      if (!rule || typeof rule !== 'object') continue;
      const rec = rule as Record<string, unknown>;
      if (typeof rec.manualModel === 'string' && rec.manualModel !== 'auto') {
        const target = remap.get(rec.manualModel);
        if (target) {
          rec.manualModel = target.nextId;
          if (target.inferredEffort && !rec.effort) {
            rec.effort = target.inferredEffort;
          }
        }
      }
      if (typeof rec.model === 'string' && rec.model !== 'auto') {
        const target = remap.get(rec.model);
        if (target) {
          rec.model = target.nextId;
        }
      }
    }
  }

  // 4. threads[*].model
  if (Array.isArray(snapshot.threads)) {
    for (const thread of snapshot.threads) {
      if (!thread || typeof thread !== 'object') continue;
      const rec = thread as Record<string, unknown>;
      if (typeof rec.model === 'string') {
        const target = remap.get(rec.model);
        if (target) rec.model = target.nextId;
      }
    }
  }

  // 5. sessions[*].model (+ preserve inferredEffort if session.effort unset)
  if (Array.isArray(snapshot.sessions)) {
    for (const session of snapshot.sessions) {
      if (!session || typeof session !== 'object') continue;
      const rec = session as Record<string, unknown>;
      if (typeof rec.model === 'string') {
        const target = remap.get(rec.model);
        if (target) {
          rec.model = target.nextId;
          if (target.inferredEffort && !rec.effort) {
            rec.effort = target.inferredEffort;
          }
        }
      }
    }
  }

  // 6. schedules[*].model
  if (Array.isArray(snapshot.schedules)) {
    for (const schedule of snapshot.schedules) {
      if (!schedule || typeof schedule !== 'object') continue;
      const rec = schedule as Record<string, unknown>;
      if (typeof rec.model === 'string') {
        const target = remap.get(rec.model);
        if (target) {
          rec.model = target.nextId;
          if (target.inferredEffort && !rec.effort) {
            rec.effort = target.inferredEffort;
          }
        }
      }
    }
  }

  // 7. modelPrices[oldId] -> modelPrices[nextId]
  if (
    snapshot.modelPrices &&
    typeof snapshot.modelPrices === 'object' &&
    !Array.isArray(snapshot.modelPrices)
  ) {
    const prices = snapshot.modelPrices as Record<string, ModelPrice>;
    for (const [oldId, target] of remap.entries()) {
      if (oldId === target.nextId) continue;
      const oldPrice = prices[oldId];
      if (oldPrice) {
        if (!prices[target.nextId]) {
          prices[target.nextId] = {
            ...structuredClone(oldPrice),
            modelId: target.nextId,
          };
        }
        delete prices[oldId];
      }
    }
  }
}

/**
 * Sanitizes Antigravity models and remaps all stale model references in-place
 * on a snapshot-like object.
 */
export function sanitizeAntigravityModelsInSnapshot(
  snapshot: Record<string, unknown>,
): Map<string, ModelRemapTarget> {
  if (!Array.isArray(snapshot.models)) {
    return new Map();
  }
  const { models, remap } = sanitizeCatalogModels(snapshot.models as ModelDefinition[]);
  snapshot.models = models;
  applyModelRemapsToSnapshot(snapshot, remap);
  return remap;
}

/**
 * Finds an eligible model matching a stale model ID by stripped base name
 * (e.g. `antigravity/Gemini Neon (High)` -> `antigravity/Gemini Neon`),
 * preferring models with the same vendor/provider prefix when available.
 */
export function matchModelByStrippedBaseName(
  staleModelId: string,
  eligibleModels: readonly ModelDefinition[],
): { model: ModelDefinition; inferredEffort?: ReasoningEffort } | undefined {
  if (!staleModelId || eligibleModels.length === 0) return undefined;

  const prefix = staleModelId.includes('/')
    ? staleModelId.slice(0, staleModelId.indexOf('/')).toLowerCase()
    : '';
  const rawNamePart = staleModelId.includes('/')
    ? staleModelId.slice(staleModelId.indexOf('/') + 1)
    : staleModelId;
  const parsedStale = parseModelEffortSuffix(rawNamePart, staleModelId);
  if (!parsedStale.normalizedKey) return undefined;

  const matchesModel = (m: ModelDefinition): boolean => {
    const parsedName = parseModelEffortSuffix(m.name, m.id);
    if (parsedName.normalizedKey === parsedStale.normalizedKey) return true;
    const rawId = m.id.includes('/') ? m.id.slice(m.id.indexOf('/') + 1) : m.id;
    const parsedId = parseModelEffortSuffix(rawId, m.id);
    return parsedId.normalizedKey === parsedStale.normalizedKey;
  };

  // Prefer same prefix / vendor first
  if (prefix) {
    const sameVendor = eligibleModels.find((m) => {
      const mPrefix = m.id.includes('/') ? m.id.slice(0, m.id.indexOf('/')).toLowerCase() : '';
      return (mPrefix === prefix || m.vendor.toLowerCase() === prefix) && matchesModel(m);
    });
    if (sameVendor) {
      return {
        model: sameVendor,
        ...(parsedStale.inferredEffort ? { inferredEffort: parsedStale.inferredEffort } : {}),
      };
    }
  }

  const anyMatch = eligibleModels.find(matchesModel);
  if (anyMatch) {
    return {
      model: anyMatch,
      ...(parsedStale.inferredEffort ? { inferredEffort: parsedStale.inferredEffort } : {}),
    };
  }
  return undefined;
}

export type SnapshotForSanitize = WorkspaceSnapshot;

import type { ModelBenchmark, ModelDefinition } from '@dynamic/protocol';
import { parquetReadObjects } from 'hyparquet';
import { modelMatchesExternalLabel } from './model-match.js';

/**
 * LMArena's official leaderboard dataset (CC-BY-4.0), refreshed about daily. It is the public board
 * that covers vision, long inputs and math for current models, which LiveBench and SWE-bench do not.
 */
export const ARENA_SOURCE_LABEL = 'LMArena Official';
export const ARENA_PAGE_URL = 'https://lmarena.ai/leaderboard';

const ARENA_HOSTS = ['https://huggingface.co', 'https://hf-mirror.com'];

export type ArenaBoard = 'text' | 'text_factuality' | 'vision' | 'document' | 'webdev';

export interface ArenaRow {
  model_name: string;
  rating: number;
  category: string;
  leaderboard_publish_date?: string;
}

interface ArenaSpec {
  id: string;
  board: ArenaBoard;
  category: string;
  name: string;
  what: string;
  domain: string;
}

export const ARENA_SPECS: ArenaSpec[] = [
  { id: 'arena-code', board: 'text', category: 'coding', name: 'Arena 编程', what: '真人盲评：编程类对话', domain: 'code' },
  { id: 'webdev', board: 'webdev', category: 'overall', name: 'WebDev Arena', what: '真人盲评：做网页和界面', domain: 'front' },
  { id: 'arena-vision', board: 'vision', category: 'overall', name: 'Arena 视觉', what: '真人盲评：看图、截图和图表', domain: 'vision' },
  { id: 'arena-expert', board: 'text', category: 'expert', name: 'Arena 专家问题', what: '真人盲评：各领域专家级难题', domain: 'reason' },
  { id: 'arena-math', board: 'text', category: 'math', name: 'Arena 数学', what: '真人盲评：数学问题', domain: 'math' },
  { id: 'arena-long', board: 'text', category: 'longer_query', name: 'Arena 长输入', what: '真人盲评：很长的输入', domain: 'long' },
  { id: 'arena-document', board: 'document', category: 'overall', name: 'Arena 文档', what: '真人盲评：读文档回答问题', domain: 'long' },
  { id: 'arena-fact', board: 'text_factuality', category: 'overall', name: 'Arena 事实', what: '真人盲评，并按事实是否准确修正', domain: 'fact' },
];

export const ARENA_BOARDS: ArenaBoard[] = [...new Set(ARENA_SPECS.map((s) => s.board))];

export async function parseArenaParquet(buffer: ArrayBuffer): Promise<ArenaRow[]> {
  const rows = await parquetReadObjects({
    file: buffer,
    columns: ['model_name', 'rating', 'category', 'leaderboard_publish_date'],
  });
  return rows.filter(
    (r) =>
      typeof r.model_name === 'string' &&
      typeof r.category === 'string' &&
      typeof r.rating === 'number' &&
      Number.isFinite(r.rating),
  ) as unknown as ArenaRow[];
}

export async function fetchArenaBoard(
  board: ArenaBoard,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<ArenaRow[]> {
  let lastError: unknown;
  for (const host of ARENA_HOSTS) {
    try {
      const response = await fetchImpl(
        `${host}/datasets/lmarena-ai/leaderboard-dataset/resolve/main/${board}/latest-00000-of-00001.parquet`,
        { headers: { 'User-Agent': 'Dynamic-ADE/0.1' }, signal: AbortSignal.timeout(timeoutMs) },
      );
      if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
      return await parseArenaParquet(await response.arrayBuffer());
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError;
}

/** A model listed at several efforts keeps its best rating. Unlisted models stay blank. */
export function buildArenaBenchmarks(
  boards: Partial<Record<ArenaBoard, ArenaRow[]>>,
  models: ModelDefinition[],
  fetchedAt: string,
): Array<{ domain: string; bench: ModelBenchmark }> {
  const out: Array<{ domain: string; bench: ModelBenchmark }> = [];
  for (const spec of ARENA_SPECS) {
    const rows = boards[spec.board]?.filter((r) => r.category === spec.category) ?? [];
    const scores: Record<string, number> = {};
    for (const row of rows) {
      for (const model of models) {
        if (!modelMatchesExternalLabel(model, row.model_name)) continue;
        const rating = Math.round(row.rating);
        if (scores[model.id] === undefined || rating > scores[model.id]) scores[model.id] = rating;
      }
    }
    if (Object.keys(scores).length === 0) continue;
    const published = rows[0]?.leaderboard_publish_date;
    out.push({
      domain: spec.domain,
      bench: {
        id: spec.id,
        name: spec.name,
        what: spec.what,
        src: ARENA_SOURCE_LABEL,
        cohort: published ? `LMArena ${published}` : 'LMArena',
        unit: 'Elo',
        scores,
        sourceUrl: ARENA_PAGE_URL,
        fetchedAt,
        verified: true,
      },
    });
  }
  return out;
}

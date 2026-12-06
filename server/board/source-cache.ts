// Fork (Board): os detalhes de um card na fonte, guardados em item_source_cache para que pedir de novo (o modal, a
// Iris, uma sessão de agente) não chame o az/glab toda vez.
//
// A cópia vale enquanto o card não muda na fonte: o sync atualiza items.updated_at (System.ChangedDate no Azure,
// updated_at no GitLab, que um comentário novo também mexe), e uma cópia lida para essa data ou depois ainda vale.
// Senão, ou quando pedem (`refresh`), só este card é lido de novo. Se a fonte não responde agora, vai a última cópia
// com o erro.
import type { ItemSourceResponse } from '../../shared/board';
import { getItem, type ItemRow } from './cards';
import { BoardError, type BoardCtx } from './ctx';
import { json, type BoardDb } from './db';
import { azureMarkdown } from './rich-text';
import { fetchSourceDetails, type SourceDetails } from './source-details';

export interface CachedDetails {
  details: SourceDetails;
  fetchedAt: string;
  /** false = lido da fonte agora. */
  cached: boolean;
  /** A fonte falhou: esta é a última cópia guardada. */
  error?: string;
}

const time = (iso: string | null | undefined): number => {
  const t = Date.parse(iso ?? '');
  return Number.isNaN(t) ? 0 : t;
};

// Uma leitura por card de cada vez: o modal e um agente pedindo juntos dividem a mesma. Por banco, para dois quadros
// no mesmo processo (os testes) não se misturarem.
const reading = new WeakMap<BoardDb, Map<string, Promise<CachedDetails | null>>>();

interface CacheDbRow {
  fetched_for: string;
  fetched_at: string;
  details: string;
}

const cacheRow = (ctx: BoardCtx, itemId: string): CacheDbRow | undefined =>
  ctx.db.get<CacheDbRow>('SELECT fetched_for, fetched_at, details FROM item_source_cache WHERE item_id = ?', itemId);

export function getCachedDetails(ctx: BoardCtx, item: ItemRow): CachedDetails | null {
  const row = cacheRow(ctx, item.id);
  const details = row ? json<SourceDetails | null>(row.details, null) : null;
  return row && details ? { details, fetchedAt: row.fetched_at, cached: true } : null;
}

const holds = (ctx: BoardCtx, item: ItemRow): boolean => {
  const row = cacheRow(ctx, item.id);
  return !!row && time(row.fetched_for) >= time(item.updatedAt);
};

/** null: um card local (não há o que ler). Lança se a fonte falha e não há cópia guardada. */
export async function getSourceDetails(ctx: BoardCtx, item: ItemRow, opts: { refresh?: boolean } = {}): Promise<CachedDetails | null> {
  if (item.source === 'local') return null;
  if (!opts.refresh && holds(ctx, item)) {
    const kept = getCachedDetails(ctx, item);
    if (kept) return kept;
  }

  let byItem = reading.get(ctx.db);
  if (!byItem) reading.set(ctx.db, (byItem = new Map()));
  const running = byItem.get(item.id);
  if (running) return running;
  const inFlight = byItem;
  const read = (async (): Promise<CachedDetails | null> => {
    try {
      const details = await fetchSourceDetails(ctx, item);
      if (!details) return null;
      const fetchedAt = ctx.now().toISOString();
      // A data da própria fonte quando ela tem uma: uma cópia lida depois do último sync continua valendo depois do próximo.
      const fetchedFor = time(details.changedAt) >= time(item.updatedAt) ? details.changedAt : item.updatedAt;
      ctx.db.run(
        `INSERT INTO item_source_cache (item_id, fetched_for, fetched_at, details) VALUES (?, ?, ?, ?)
         ON CONFLICT(item_id) DO UPDATE SET fetched_for = excluded.fetched_for, fetched_at = excluded.fetched_at, details = excluded.details`,
        item.id,
        fetchedFor,
        fetchedAt,
        JSON.stringify(details),
      );
      return { details, fetchedAt, cached: false };
    } catch (err) {
      const kept = getCachedDetails(ctx, item);
      if (!kept) throw err;
      return { ...kept, error: err instanceof Error ? err.message : String(err) };
    }
  })().finally(() => inFlight.delete(item.id));
  byItem.set(item.id, read);
  return read;
}

/** O `refresh` da query das rotas (?refresh=1): 1, true ou sim. */
export const wantsRefresh = (value: string | null | undefined): boolean => /^(1|true|sim)$/i.test(value ?? '');

/** O texto do 502 quando a fonte não responde e não há cópia guardada. */
export const sourceUnavailable = (err: unknown): BoardError =>
  new BoardError(502, `não foi possível ler da fonte agora: ${err instanceof Error ? err.message : String(err)}`);

/**
 * GET /items/:id/source[?refresh=1] — os comentários e os vínculos do card na fonte, para o modal. Só leitura: nada vai
 * para a fonte. 404 se o card não existe; 502 se a fonte não responde e não há cópia guardada.
 */
export async function itemSourceResponse(ctx: BoardCtx, id: string, opts: { refresh?: boolean } = {}): Promise<ItemSourceResponse> {
  const item = getItem(ctx, id);
  if (!item) throw new BoardError(404, `card não encontrado: ${id}`);
  let got: CachedDetails | null;
  try {
    got = await getSourceDetails(ctx, item, opts);
  } catch (err) {
    throw sourceUnavailable(err);
  }
  if (!got) return { available: false, reason: 'Card local: não tem comentários nem vínculos numa fonte.' };
  return {
    available: true,
    comments: got.details.comments.map((c) => (item.source === 'azure' && c.format === 'markdown' ? { ...c, content: azureMarkdown(c.content) } : c)),
    links: got.details.links,
    fetchedAt: got.fetchedAt,
    cached: got.cached,
    ...(got.error && { error: got.error }),
    ...(got.details.note && { note: got.details.note }),
  };
}

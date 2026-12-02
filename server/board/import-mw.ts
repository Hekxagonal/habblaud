// Fork (Board): a importação, uma vez só, do banco do My Workflow (data/workflow.db), de onde o quadro veio. As tabelas
// do núcleo têm os mesmos nomes e colunas, então é uma cópia direta (ATTACH + INSERT ... SELECT), fora:
//  - app_settings: só `autoSync` e `syncIntervals`, com as chaves dos intervalos trocadas pelas daqui;
//  - local_status_options: as cores do antd viram as do quadro (BOARD_COLORS);
//  - sync_runs: a fonte "timelog" vira a do plugin de horas, e ficam só as últimas rodadas de cada fonte/origem.
// As tabelas de horas (time_entries) e de entregas (mr_deliveries) não entram: os plugins importam as deles.
//
// O banco do My Workflow é aberto só para leitura; nada é escrito nele.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { BoardColor } from '../../shared/board';
import { BoardError, isObj, type BoardCtx } from './ctx';
import { json } from './db';

/** Quantas rodadas de sync de cada fonte/origem são trazidas. */
const SYNC_RUNS_KEPT = 200;

// As chaves dos intervalos do sync automático: as do My Workflow -> as do quadro.
const INTERVAL_KEYS: Record<string, string> = {
  cards: 'cards',
  pendingMr: 'openMrs',
  hours: 'p:horas:horas',
  pipelines: 'job:entrega:pipelines',
};

// As cores do antd (as da paleta e as de estado) -> as do quadro. O que não está aqui vira "gray".
const ANTD_COLORS: Record<string, BoardColor> = {
  default: 'gray',
  gray: 'gray',
  grey: 'gray',
  red: 'red',
  error: 'red',
  volcano: 'orange',
  orange: 'orange',
  warning: 'orange',
  gold: 'gold',
  yellow: 'gold',
  lime: 'green',
  green: 'green',
  success: 'green',
  cyan: 'cyan',
  blue: 'blue',
  geekblue: 'blue',
  processing: 'blue',
  purple: 'purple',
  magenta: 'magenta',
  pink: 'magenta',
};

const ITEM_COLUMNS = [
  'id', 'source', 'origin', 'ref', 'title', 'url', 'project', 'project_short', 'roles', 'type', 'source_state', 'source_status',
  'source_status_mapped', 'priority', 'tags', 'iteration', 'checklist_done', 'checklist_total', 'created_at', 'updated_at', 'raw',
  'first_seen_at', 'synced_at', 'missing_since', 'linked_repo_ids', 'links_checked_for', 'context', 'parent_id',
];
const MR_COLUMNS = [
  'id', 'source', 'origin', 'ref', 'title', 'description', 'url', 'project', 'repo', 'status', 'source_state', 'draft', 'author', 'roles',
  'reviewers', 'source_branch', 'target_branch', 'merge_status', 'links', 'created_at', 'updated_at', 'closed_at', 'synced_at', 'merge_commit',
];

// As tabelas copiadas coluna por coluna, na ordem em que entram (items antes das que apontam para ela). `where` filtra
// as linhas da origem.
const COPIES: { table: string; columns: string[]; where?: string }[] = [
  { table: 'items', columns: ITEM_COLUMNS },
  {
    table: 'item_local',
    columns: [
      'item_id', 'pinned', 'hidden', 'note', 'manual_status', 'manual_status_at', 'repo_folder', 'agent', 'agent_cleared_at',
      'agent_repo_folder', 'notes_inbox', 'analysis',
    ],
    where: 'item_id IN (SELECT id FROM mw.items)',
  },
  { table: 'item_source_cache', columns: ['item_id', 'fetched_for', 'fetched_at', 'details'], where: 'item_id IN (SELECT id FROM mw.items)' },
  { table: 'mr_comments_cache', columns: ['mr_id', 'fetched_for', 'fetched_at', 'comments'] },
  { table: 'repos', columns: ['folder', 'abs_path', 'remote_url', 'remote_key', 'scanned_at'] },
  { table: 'azure_repos', columns: ['id', 'org', 'project', 'name', 'remote_key', 'fetched_at'] },
  { table: 'status_map', columns: ['source', 'source_state', 'source_status'] },
  { table: 'merge_requests', columns: MR_COLUMNS },
];

// Apagadas antes de copiar (item_local e item_source_cache antes de items). Sem `force` o quadro está vazio de cards,
// mas o que nasce com o banco (o mapa de status e as opções padrão) ainda sai para dar lugar ao que vem.
const CLEARED = [
  'item_local', 'item_source_cache', 'items', 'mr_comments_cache', 'repos', 'repo_rules', 'azure_repos', 'status_map', 'local_status_options',
  'merge_requests', 'sync_runs',
];

export interface ImportOptions {
  /** Substitui o que houver no quadro (sem isto, um quadro que já tem cards recusa a importação). */
  force?: boolean;
}

export interface ImportResult {
  /** Quantas linhas entraram em cada tabela. */
  tables: Record<string, number>;
}

/**
 * Importa um banco do My Workflow para um quadro vazio. Recusa (409) se o quadro já tem cards, a não ser com
 * `force`, que troca tudo numa transação só. 400 se o arquivo não existe ou não é um banco do My Workflow.
 */
export function importFromMyWorkflow(ctx: BoardCtx, file: string, opts: ImportOptions = {}): ImportResult {
  const source = resolve(file);
  if (!existsSync(source)) throw new BoardError(400, `arquivo não encontrado: ${source}`);
  if (ctx.db.file !== ':memory:' && resolve(ctx.db.file) === source) throw new BoardError(400, 'este é o banco do próprio quadro');
  const existing = ctx.db.get<{ n: number }>('SELECT count(*) AS n FROM items')?.n ?? 0;
  if (existing > 0 && !opts.force) {
    throw new BoardError(409, `o quadro já tem ${existing} cards: a importação é para um quadro vazio (mande "force": true para substituir tudo)`);
  }

  // O ATTACH não roda dentro de uma transação: primeiro anexa, depois abre a transação. Só leitura (mode=ro); num Node
  // que não entenda o endereço file:, anexa pelo caminho (daqui só saem SELECTs nele, de qualquer jeito).
  try {
    ctx.db.run('ATTACH DATABASE ? AS mw', `${pathToFileURL(source).href}?mode=ro`);
  } catch {
    try {
      ctx.db.run('ATTACH DATABASE ? AS mw', source);
    } catch (err) {
      throw new BoardError(400, `não foi possível abrir ${source}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  try {
    let present: Set<string>;
    try {
      present = new Set(ctx.db.all<{ name: string }>("SELECT name FROM mw.sqlite_master WHERE type = 'table'").map((r) => r.name));
    } catch (err) {
      throw new BoardError(400, `${source} não é um banco SQLite: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (!present.has('items') || !present.has('item_local')) throw new BoardError(400, `${source} não é um banco do My Workflow (sem a tabela items)`);

    try {
      return ctx.db.tx(() => copyAll(ctx, present));
    } catch (err) {
      if (err instanceof BoardError) throw err;
      // Um banco de uma versão antiga (coluna que falta) ou com dado quebrado: nada entrou (a transação voltou atrás).
      throw new BoardError(400, `a importação falhou e nada foi mudado: ${err instanceof Error ? err.message : String(err)}`);
    }
  } finally {
    try {
      ctx.db.exec('DETACH DATABASE mw');
    } catch (err) {
      ctx.log.warn(`quadro: não foi possível soltar o banco importado: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
}

function copyAll(ctx: BoardCtx, present: Set<string>): ImportResult {
  const tables: Record<string, number> = {};
  // Uma tabela que o banco de origem não tem (versão antiga) fica como está aqui.
  for (const table of CLEARED) if (present.has(table)) ctx.db.run(`DELETE FROM ${table}`);

  for (const { table, columns, where } of COPIES) {
    if (!present.has(table)) continue;
    const list = columns.join(', ');
    tables[table] = ctx.db.run(`INSERT INTO ${table} (${list}) SELECT ${list} FROM mw.${table}${where ? ` WHERE ${where}` : ''}`).changes;
  }

  // As regras de pasta ganham ids novos, na mesma ordem.
  if (present.has('repo_rules')) {
    tables.repo_rules = ctx.db.run('INSERT INTO repo_rules (source, match, folder, position) SELECT source, match, folder, position FROM mw.repo_rules ORDER BY position, id').changes;
  }

  if (present.has('local_status_options')) {
    const color = `CASE lower(trim(color)) ${Object.entries(ANTD_COLORS)
      .map(([antd, board]) => `WHEN '${antd}' THEN '${board}'`)
      .join(' ')} ELSE 'gray' END`;
    tables.local_status_options = ctx.db.run(`INSERT INTO local_status_options (label, color, position) SELECT label, ${color}, position FROM mw.local_status_options`).changes;
  }

  if (present.has('app_settings')) tables.app_settings = copySettings(ctx);

  if (present.has('sync_runs')) {
    // Só as últimas rodadas de cada fonte/origem, na ordem em que aconteceram (os ids são dados de novo).
    tables.sync_runs = ctx.db.run(
      `INSERT INTO sync_runs (source, origin, started_at, finished_at, ok, error, count, inserted, updated, missing)
       SELECT CASE source WHEN 'timelog' THEN 'p:horas:horas' ELSE source END, origin, started_at, finished_at, ok, error, count, inserted, updated, missing
       FROM (SELECT *, row_number() OVER (PARTITION BY source, origin ORDER BY started_at DESC, id DESC) AS recent FROM mw.sync_runs)
       WHERE recent <= ? ORDER BY id`,
      SYNC_RUNS_KEPT,
    ).changes;
  }
  return { tables };
}

// Só as duas preferências que o quadro também tem. As outras chaves que o quadro já guardar ficam como estão.
function copySettings(ctx: BoardCtx): number {
  let count = 0;
  const put = (key: string, value: string) => {
    ctx.db.run('INSERT INTO app_settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value);
    count++;
  };
  const read = (key: string) => ctx.db.get<{ value: string }>('SELECT value FROM mw.app_settings WHERE key = ?', key)?.value;

  const autoSync = json<unknown>(read('autoSync'), undefined);
  if (typeof autoSync === 'boolean') put('autoSync', JSON.stringify(autoSync));

  const saved = json<unknown>(read('syncIntervals'), undefined);
  if (isObj(saved)) {
    const intervals: Record<string, number> = {};
    for (const [from, to] of Object.entries(INTERVAL_KEYS)) {
      const seconds = saved[from];
      if (typeof seconds === 'number' && Number.isFinite(seconds) && seconds > 0) intervals[to] = seconds;
    }
    if (Object.keys(intervals).length) put('syncIntervals', JSON.stringify(intervals));
  }
  return count;
}

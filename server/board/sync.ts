// Fork (Board): o sync dos cards. Cada fonte/origem (a organização do Azure DevOps, cada host do GitLab) grava os
// cards que devolveu, marca os que sumiram (`missing_since`) e deixa uma linha em `sync_runs` por tentativa. É dessas
// linhas que sai quando cada fonte sincroniza de novo sozinha (o fim da última rodada boa mais o intervalo).
//
// Chamado só pelo serviço de sync (server/board/sync-service.ts).
import type { BoardSource, NormalizedItem, SourceResult } from '../../shared/board';
import type { BoardCtx } from './ctx';
import { refreshRepoData, type RepoRefreshSummary } from './repos-sync';
import { loadStatusMapper } from './settings';
import { runSourceJob, sourceJobs, type SourceJob, type SourceOutcome } from './sources';

export interface SourceSyncSummary {
  source: BoardSource;
  origin: string;
  ok: boolean;
  error: string | null;
  /** Ex.: Azure limitado aos últimos 30 dias. */
  note?: string;
  count: number;
  inserted: number;
  updated: number;
  missing: number;
  durationMs: number;
}

// --- sync_runs -------------------------------------------------------------------------------------------------------

interface SyncRunRow {
  id: number;
  source: string;
  origin: string;
  started_at: string;
  finished_at: string | null;
  ok: number | null;
  error: string | null;
  count: number | null;
  inserted: number | null;
  updated: number | null;
  missing: number | null;
}

/** Uma linha de `sync_runs`. `ok` null = ainda rodando (ou o servidor caiu no meio). */
export interface SyncRun {
  id: number;
  source: string;
  origin: string;
  startedAt: string;
  finishedAt: string | null;
  ok: boolean | null;
  error: string | null;
  count: number | null;
  inserted: number | null;
  updated: number | null;
  missing: number | null;
}

const toRun = (r: SyncRunRow): SyncRun => ({
  id: Number(r.id),
  source: r.source,
  origin: r.origin,
  startedAt: r.started_at,
  finishedAt: r.finished_at,
  ok: r.ok === null ? null : Number(r.ok) === 1,
  error: r.error,
  count: r.count,
  inserted: r.inserted,
  updated: r.updated,
  missing: r.missing,
});

export interface SyncRunStats {
  count?: number;
  inserted?: number;
  updated?: number;
  missing?: number;
}

const abortMessage = (signal: AbortSignal | undefined): string => (signal?.reason instanceof Error ? signal.reason.message : 'sync cancelado');

export interface OpenSyncRun {
  id: number;
  /** O tempo da fonte acabou (ou o sync foi cancelado): a linha já ficou como falha, e o resultado atrasado é jogado fora. */
  aborted(): boolean;
  abortMessage(): string;
  /** Fecha a linha. Depois de abortada, não muda mais nada. */
  close(result: { ok: boolean; error?: string | null } & SyncRunStats, finishedAt?: string): void;
}

/**
 * Abre uma linha em `sync_runs` (uma por fonte/origem por tentativa). Se o `signal` abortar no meio, a linha fica como
 * falha na hora. Também serve às fontes dos plugins (`source` = "p:<plugin>:<fonte>").
 */
export function openSyncRun(ctx: BoardCtx, source: string, origin: string, signal?: AbortSignal): OpenSyncRun {
  const id = ctx.db.run('INSERT INTO sync_runs (source, origin, started_at) VALUES (?, ?, ?)', source, origin, ctx.now().toISOString()).lastInsertRowid;
  let closed = false;
  const markAborted = () => {
    if (closed) return;
    closed = true;
    ctx.db.run('UPDATE sync_runs SET finished_at = ?, ok = 0, error = ? WHERE id = ?', ctx.now().toISOString(), abortMessage(signal), id);
  };
  if (signal?.aborted) markAborted();
  else signal?.addEventListener('abort', markAborted, { once: true });

  return {
    id,
    aborted: () => signal?.aborted ?? false,
    abortMessage: () => abortMessage(signal),
    close: (result, finishedAt = ctx.now().toISOString()) => {
      signal?.removeEventListener('abort', markAborted);
      if (closed) return;
      closed = true;
      ctx.db.run(
        'UPDATE sync_runs SET finished_at = ?, ok = ?, error = ?, count = ?, inserted = ?, updated = ?, missing = ? WHERE id = ?',
        finishedAt,
        result.ok ? 1 : 0,
        result.ok ? null : (result.error ?? 'falhou'),
        result.count ?? null,
        result.inserted ?? null,
        result.updated ?? null,
        result.missing ?? null,
        id,
      );
    },
  };
}

// --- Gravação dos cards ----------------------------------------------------------------------------------------------

// O que a fonte manda. Fora disto ficam `first_seen_at` (só na primeira vez) e `linked_repo_ids` / `links_checked_for`
// (dos links do Azure, server/board/sources/azure-links.ts): num card que já existe, não mudam.
const SOURCE_COLUMNS = [
  'source',
  'origin',
  'ref',
  'title',
  'url',
  'project',
  'project_short',
  'roles',
  'context',
  'parent_id',
  'type',
  'source_state',
  'source_status',
  'source_status_mapped',
  'priority',
  'tags',
  'iteration',
  'checklist_done',
  'checklist_total',
  'created_at',
  'updated_at',
  'raw',
  'synced_at',
  'missing_since',
];

const UPSERT_SQL = `INSERT INTO items (id, ${SOURCE_COLUMNS.join(', ')}, first_seen_at)
  VALUES (${['?', ...SOURCE_COLUMNS.map(() => '?'), '?'].join(', ')})
  ON CONFLICT(id) DO UPDATE SET ${SOURCE_COLUMNS.map((c) => `${c} = excluded.${c}`).join(', ')}`;

interface BeforeRow {
  id: string;
  updated_at: string;
  source_state: string;
  source_status: string;
  title: string;
  missing_since: string | null;
}

/**
 * Grava os cards de uma fonte/origem e marca os que ela não devolve mais. Só conta mudança de verdade: `updated` = os
 * cards cujo dado da fonte mudou (ou que voltaram depois de sumir); `missing` = os marcados como sumidos agora.
 */
export function saveResult(ctx: BoardCtx, result: SourceResult, now: string): { inserted: number; updated: number; missing: number } {
  return ctx.db.tx(() => {
    const before = new Map(
      ctx.db
        .all<BeforeRow>('SELECT id, updated_at, source_state, source_status, title, missing_since FROM items WHERE source = ? AND origin = ?', result.source, result.origin)
        .map((r) => [r.id, r]),
    );

    for (const item of result.items) {
      ctx.db.run(
        UPSERT_SQL,
        item.id,
        item.source,
        item.origin,
        item.ref,
        item.title,
        item.url,
        item.project,
        item.projectShort,
        JSON.stringify(item.roles),
        item.context ? 1 : 0,
        item.parentId,
        item.type,
        item.sourceState,
        item.sourceStatus,
        item.sourceStatusMapped ? 1 : 0,
        item.priority,
        JSON.stringify(item.tags),
        item.iteration,
        item.checklist?.done ?? null,
        item.checklist?.total ?? null,
        item.createdAt,
        item.updatedAt,
        item.raw === undefined ? null : JSON.stringify(item.raw),
        now,
        null,
        now,
      );
    }

    const seen = new Set(result.items.map((i) => i.id));
    const missingIds = [...before.keys()].filter((id) => !seen.has(id));
    for (const id of missingIds) ctx.db.run('UPDATE items SET missing_since = ? WHERE id = ? AND missing_since IS NULL', now, id);

    let inserted = 0;
    let updated = 0;
    for (const item of result.items) {
      const old = before.get(item.id);
      if (!old) inserted++;
      else if (old.missing_since || old.updated_at !== item.updatedAt || old.source_state !== item.sourceState || old.source_status !== item.sourceStatus || old.title !== item.title) {
        updated++;
      }
    }
    const missing = missingIds.filter((id) => !before.get(id)?.missing_since).length;
    return { inserted, updated, missing };
  });
}

async function syncJob(ctx: BoardCtx, job: SourceJob, signal?: AbortSignal): Promise<SourceSyncSummary> {
  // Acabou o tempo: a linha fica como falha na hora, e o que a fonte devolver depois é jogado fora.
  const run = openSyncRun(ctx, job.source, job.origin, signal);
  const outcome: SourceOutcome = await runSourceJob(job);
  const finishedAt = ctx.now().toISOString();
  const base = { source: job.source, origin: job.origin, durationMs: outcome.durationMs };
  const failed = (error: string): SourceSyncSummary => ({ ...base, ok: false, error, count: 0, inserted: 0, updated: 0, missing: 0 });

  if (run.aborted()) return failed(run.abortMessage());
  if (!outcome.ok) {
    run.close({ ok: false, error: outcome.error }, finishedAt);
    return failed(outcome.error);
  }
  try {
    const stats = saveResult(ctx, outcome, finishedAt);
    run.close({ ok: true, count: outcome.items.length, ...stats }, finishedAt);
    return { ...base, ok: true, error: null, ...(outcome.note ? { note: outcome.note } : {}), count: outcome.items.length, ...stats };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    run.close({ ok: false, error }, finishedAt);
    return failed(error);
  }
}

/**
 * Todas as origens configuradas de uma fonte de cards (Azure: a organização; GitLab: cada host), em paralelo. Fonte
 * sem nada configurado devolve uma lista vazia.
 */
export async function syncCardSource(ctx: BoardCtx, source: BoardSource, signal?: AbortSignal): Promise<SourceSyncSummary[]> {
  const jobs = sourceJobs(ctx, ctx.config(), loadStatusMapper(ctx), source);
  return Promise.all(jobs.map((job) => syncJob(ctx, job, signal)));
}

/** As pastas locais e os links do Azure, depois das fontes de cards. */
export const refreshReposAfterSync = (ctx: BoardCtx, azureSynced: boolean): Promise<RepoRefreshSummary> => refreshRepoData(ctx, azureSynced);

// --- Quando sincroniza de novo ---------------------------------------------------------------------------------------

/** Depois de uma tentativa que falhou, o automático espera isto antes de tentar de novo. */
export const RETRY_AFTER_FAILURE_MS = 30 * 60_000;

/** O que `dueAt` olha de uma rodada. */
export interface RunTimes {
  startedAt: string;
  finishedAt: string | null;
  ok: boolean | null;
}

export type RunStatus = { last: RunTimes; lastOk: RunTimes | null } | null | undefined;

/**
 * Vence `intervalMs` depois do fim da última rodada boa (já, se nunca houve uma), mas não antes de 30 min depois de
 * uma tentativa que falhou. Em milissegundos (0 = já).
 */
export function dueAt(status: RunStatus, intervalMs: number): number {
  if (!status?.lastOk?.finishedAt) {
    return status && !status.last.ok ? Date.parse(status.last.startedAt) + RETRY_AFTER_FAILURE_MS : 0;
  }
  let due = Date.parse(status.lastOk.finishedAt) + intervalMs;
  if (!status.last.ok) due = Math.max(due, Date.parse(status.last.startedAt) + RETRY_AFTER_FAILURE_MS);
  return due;
}

export interface OriginRunStatus {
  /** O `source` da linha de sync_runs ("azure", "gitlab", "mr", "p:<plugin>:<fonte>"). */
  source: string;
  origin: string;
  last: SyncRun;
  lastOk: SyncRun | null;
}

/** A última rodada e a última rodada boa de cada origem, para os `source` de sync_runs dados. */
export function getRunStatuses(ctx: BoardCtx, runSources: string[]): OriginRunStatus[] {
  if (!runSources.length) return [];
  const marks = runSources.map(() => '?').join(', ');
  // Com MAX() e GROUP BY, o SQLite devolve as outras colunas da linha onde o máximo está.
  const columns = 'id, source, origin, finished_at, ok, error, count, inserted, updated, missing, MAX(started_at) AS started_at';
  const last = ctx.db.all<SyncRunRow>(`SELECT ${columns} FROM sync_runs WHERE source IN (${marks}) GROUP BY source, origin`, ...runSources);
  const lastOk = ctx.db.all<SyncRunRow>(`SELECT ${columns} FROM sync_runs WHERE source IN (${marks}) AND ok = 1 GROUP BY source, origin`, ...runSources);
  const okByKey = new Map(lastOk.map((r) => [`${r.source}\n${r.origin}`, toRun(r)]));
  return last.map((r) => ({ source: r.source, origin: r.origin, last: toRun(r), lastOk: okByKey.get(`${r.source}\n${r.origin}`) ?? null }));
}

export interface SourceSyncStatus {
  source: BoardSource;
  origin: string;
  last: SyncRun;
  lastOk: SyncRun | null;
}

/** A última rodada e a última rodada boa de cada fonte/origem de cards (os MRs e os plugins ficam fora). */
export function getSyncStatus(ctx: BoardCtx): SourceSyncStatus[] {
  return getRunStatuses(ctx, ['azure', 'gitlab', 'jira']).map((s) => ({ ...s, source: s.source as BoardSource }));
}

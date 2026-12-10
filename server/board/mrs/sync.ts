// Fork (Board): o sync dos merge requests. Cada fonte/origem troca só as linhas dela, então uma que falha nunca apaga
// a outra. Fica em `sync_runs` com a fonte "mr" e a origem "azure:<org>" / "gitlab:<host>" / "github:<dono>".
//
// O que depende de um time (ex.: acompanhar a entrega de um PR mergeado) não mora aqui: um plugin entra pelo
// `afterSync('mrs')` do serviço de sync, por uma tarefa própria e pelo `extras` de listMergeRequests
// (shared/board-plugin.ts `mrExtras`).
import type { MergeRequestsResponse, MergeRequestView, MrSource, MrSyncState } from '../../../shared/board';
import type { BoardCtx } from '../ctx';
import { bool, type BoardDb } from '../db';
import { fetchAzureMrs, fetchAzurePr } from './azure';
import { fetchGithubPr, fetchGithubPrs } from './github';
import { fetchGitlabMr, fetchGitlabMrs } from './gitlab';
import { errorMessage, insertMr, mapLimit, mrFromDb, upsertMr, type MergeRequestInsert, type MrDbRow } from './util';
import { getMrWriteRepos } from './write-list';

export const MR_SOURCE = 'mr';

interface Job {
  source: MrSource;
  origin: string;
  run: () => Promise<MergeRequestInsert[]>;
}

export interface MrSyncSummaryEntry {
  source: MrSource;
  origin: string;
  ok: boolean;
  error: string | null;
  count: number;
  /** MRs/PRs que não estavam guardados. */
  added: number;
  /** Já guardados, agora com atividade mais nova. */
  updated: number;
  /** Guardados antes e fora da lista agora (mais velhos que `mergeRequestDays`). */
  removed: number;
}
export type MrSyncSummary = MrSyncSummaryEntry[];

/** O que um runner do serviço de sync devolve (sync-service.ts `RunnerOutcome`), declarado aqui para não amarrar os arquivos. */
export interface MrSyncOutcome {
  ok: boolean;
  error?: string;
  note?: string;
  changed: { added: number; updated: number; removed: number } | number | null;
  detail?: unknown;
}

interface SyncRunDbRow {
  id: number;
  origin: string;
  started_at: string;
  finished_at: string | null;
  ok: number | null;
  error: string | null;
}

// O Azure pede um projeto por chamada: os projetos de onde vêm os meus cards.
const azureProjects = (ctx: BoardCtx): string[] => ctx.db.all<{ project: string }>("SELECT DISTINCT project FROM items WHERE source = 'azure'").map((r) => r.project);

function jobs(ctx: BoardCtx, signal: AbortSignal): Job[] {
  const config = ctx.config();
  const days = config.mergeRequestDays;
  const list: Job[] = [];
  if (config.azure) {
    const azure = config.azure;
    list.push({ source: 'azure', origin: azure.orgName, run: () => fetchAzureMrs(ctx, azure, azureProjects(ctx), days, signal) });
  }
  for (const host of config.gitlab) {
    list.push({ source: 'gitlab', origin: host.host, run: () => fetchGitlabMrs(ctx, host, days, signal) });
  }
  for (const account of config.github) {
    list.push({ source: 'github', origin: account.owner, run: () => fetchGithubPrs(ctx, account, days, signal) });
  }
  return list;
}

const runOrigin = (job: Pick<Job, 'source' | 'origin'>) => `${job.source}:${job.origin}`;

// O serviço de sync aborta com o motivo (ex.: o tempo esgotado). Um abort() sem motivo traz só o AbortError padrão.
const abortMessage = (signal: AbortSignal) => (signal.reason instanceof Error && signal.reason.name !== 'AbortError' ? signal.reason.message : 'sync cancelado');

async function runJob(ctx: BoardCtx, job: Job, signal: AbortSignal): Promise<MrSyncSummaryEntry> {
  const db = ctx.db;
  const iso = () => ctx.now().toISOString();
  const runId = db.run('INSERT INTO sync_runs (source, origin, started_at) VALUES (?, ?, ?)', MR_SOURCE, runOrigin(job), iso()).lastInsertRowid;
  const failed = (error: string): MrSyncSummaryEntry => ({ source: job.source, origin: job.origin, ok: false, error, count: 0, added: 0, updated: 0, removed: 0 });
  // Acabou o tempo (ou cancelaram): fica como falha na hora; uma lista que chegar depois é descartada.
  const markAborted = () => {
    db.run('UPDATE sync_runs SET finished_at = ?, ok = 0, error = ? WHERE id = ?', iso(), abortMessage(signal), runId);
  };
  if (signal.aborted) {
    markAborted();
    return failed(abortMessage(signal));
  }
  signal.addEventListener('abort', markAborted, { once: true });
  try {
    const rows = await job.run();
    if (signal.aborted) return failed(abortMessage(signal));
    const changes = db.tx(() => {
      const saved = db.all<{ id: string; updated_at: string; status: string }>('SELECT id, updated_at, status FROM merge_requests WHERE source = ? AND origin = ?', job.source, job.origin);
      const before = new Map(saved.map((r) => [r.id, r]));
      db.run('DELETE FROM merge_requests WHERE source = ? AND origin = ?', job.source, job.origin);
      for (const row of rows) insertMr(db, row);
      const ids = new Set(rows.map((r) => r.id));
      return {
        added: rows.filter((r) => !before.has(r.id)).length,
        updated: rows.filter((r) => {
          const old = before.get(r.id);
          return !!old && (old.updated_at !== r.updatedAt || old.status !== r.status);
        }).length,
        removed: [...before.keys()].filter((id) => !ids.has(id)).length,
      };
    });
    db.run(
      'UPDATE sync_runs SET finished_at = ?, ok = 1, count = ?, inserted = ?, updated = ?, missing = ? WHERE id = ?',
      iso(),
      rows.length,
      changes.added,
      changes.updated,
      changes.removed,
      runId,
    );
    return { source: job.source, origin: job.origin, ok: true, error: null, count: rows.length, ...changes };
  } catch (err) {
    if (signal.aborted) return failed(abortMessage(signal));
    const error = errorMessage(err);
    db.run('UPDATE sync_runs SET finished_at = ?, ok = 0, error = ? WHERE id = ?', iso(), error, runId);
    return failed(error);
  } finally {
    signal.removeEventListener('abort', markAborted);
  }
}

/**
 * O sync completo dos MRs/PRs, como runner do serviço de sync: todas as origens em paralelo. `detail` é o resumo por
 * origem (MrSyncSummary). Com o `signal` abortado, nada que chegar depois é gravado.
 */
export async function syncMergeRequests(ctx: BoardCtx, signal: AbortSignal): Promise<MrSyncOutcome> {
  const list = jobs(ctx, signal);
  if (!list.length) return { ok: true, changed: null, note: 'não configurado', detail: [] };
  const detail: MrSyncSummary = await Promise.all(list.map((job) => runJob(ctx, job, signal)));
  const done = detail.filter((d) => d.ok);
  return {
    ok: detail.every((d) => d.ok),
    error:
      detail
        .filter((d) => !d.ok)
        .map((d) => `${d.origin}: ${d.error}`)
        .join('; ') || undefined,
    changed: done.reduce((acc, d) => ({ added: acc.added + d.added, updated: acc.updated + d.updated, removed: acc.removed + d.removed }), {
      added: 0,
      updated: 0,
      removed: 0,
    }),
    detail,
  };
}

// --- Checagem frequente --------------------------------------------------------------------------------------------------
// Entre um sync completo e outro, só o que ainda se mexe é relido, um MR por vez: os MRs/PRs abertos. Uma fonte sem
// nenhum aberto não é chamada.

export interface FrequentCheckSummary {
  checked: number;
  errors: number;
}

async function doPendingMrSync(ctx: BoardCtx, signal: AbortSignal): Promise<FrequentCheckSummary> {
  const config = ctx.config();
  const open = ctx.db.all<MrDbRow>("SELECT * FROM merge_requests WHERE status = 'open'").map(mrFromDb);
  let errors = 0;

  await mapLimit(open, 4, async (mr) => {
    if (signal.aborted) return;
    try {
      let row: MergeRequestInsert | null = null;
      if (mr.source === 'azure') {
        // Só os PRs da organização configurada: o número de um PR de outra organização acharia outro PR nesta.
        if (config.azure && config.azure.orgName === mr.origin) row = await fetchAzurePr(ctx, config.azure, Number(mr.id.split(':').pop()), signal);
      } else if (mr.source === 'github') {
        // Só os repositórios que continuam na configuração: os outros o `gh api` nem pode ler.
        const account = config.github.find((g) => g.owner === mr.origin);
        if (account?.repos.includes(mr.repo)) row = await fetchGithubPr(ctx, account, mr.repo, Number(mr.ref.split('#').pop()), signal);
      } else {
        const host = config.gitlab.find((h) => h.host === mr.origin);
        if (host) row = await fetchGitlabMr(ctx, host, mr.project, Number(mr.ref.split('!').pop()), mr.repo, signal);
      }
      // Cancelado no meio: o que chegou tarde não é gravado.
      if (!row || signal.aborted) return;
      upsertMr(ctx.db, row);
    } catch (err) {
      if (signal.aborted) return;
      errors++;
      ctx.log.warn(`MR pendente ${mr.ref}: ${errorMessage(err)}`);
    }
  });
  return { checked: open.length, errors };
}

// Uma checagem por banco de cada vez: quem chama no meio de uma espera por ela.
const pending = new WeakMap<BoardDb, Promise<FrequentCheckSummary>>();

/** Como refreshOpenMergeRequests, devolvendo quantos MRs foram conferidos e quantos falharam. */
export function runPendingMrSync(ctx: BoardCtx, signal: AbortSignal): Promise<FrequentCheckSummary> {
  let running = pending.get(ctx.db);
  if (!running) {
    running = doPendingMrSync(ctx, signal).finally(() => pending.delete(ctx.db));
    pending.set(ctx.db, running);
  }
  return running;
}

export const isPendingMrSyncRunning = (ctx: BoardCtx): boolean => pending.has(ctx.db);

/**
 * Relê só os MRs/PRs abertos (barato: `az repos pr show` / `glab api …/merge_requests/<iid>` / `gh api …/pulls/<n>`,
 * um por um), para a tarefa periódica. Não roda junto com o sync completo dos MRs: quem agenda pula enquanto ele
 * estiver em andamento (ele já relê tudo isto). A falha de um MR vai para o log e não derruba os outros.
 */
export async function refreshOpenMergeRequests(ctx: BoardCtx, signal: AbortSignal): Promise<void> {
  await runPendingMrSync(ctx, signal);
}

// --- Leitura ---------------------------------------------------------------------------------------------------------------

/** A última tentativa e a última com sucesso, por origem. */
export function getMrSyncStatus(ctx: BoardCtx): { origin: string; last: SyncRunDbRow; lastOk: SyncRunDbRow | null }[] {
  const runs = ctx.db.all<SyncRunDbRow>(
    'SELECT id, origin, started_at, finished_at, ok, error FROM sync_runs WHERE source = ? ORDER BY started_at DESC, id DESC LIMIT 100',
    MR_SOURCE,
  );
  const byOrigin = new Map<string, { origin: string; last: SyncRunDbRow; lastOk: SyncRunDbRow | null }>();
  for (const run of runs) {
    const status = byOrigin.get(run.origin) ?? { origin: run.origin, last: run, lastOk: null };
    if (!status.lastOk && bool(run.ok)) status.lastOk = run;
    byOrigin.set(run.origin, status);
  }
  return [...byOrigin.values()];
}

export const mrSyncStates = (ctx: BoardCtx): MrSyncState[] =>
  getMrSyncStatus(ctx).map((s) => ({
    origin: s.origin,
    last: { startedAt: s.last.started_at, ok: s.last.ok === null ? null : bool(s.last.ok), error: s.last.error },
    lastOkAt: s.lastOk?.finished_at ?? null,
  }));

export interface ListMergeRequestsOptions {
  /** Um sync completo dos MRs está rodando (ou na fila) no serviço de sync. */
  running?: boolean;
  /** Os dados dos plugins: id do plugin -> id do MR -> dados (vão em `mr.plugins[<plugin>]`). */
  extras?: (mrs: MergeRequestView[]) => Record<string, Record<string, unknown>>;
}

/**
 * A lista para a tela e para a Iris (GET /api/board/merge-requests): os abertos primeiro e, em cada grupo, a atividade
 * mais recente em cima. Os cards ligados que estão guardados aqui usam a ref e o título do quadro e podem abrir os
 * detalhes nele (`stored`).
 */
export function listMergeRequests(ctx: BoardCtx, opts: ListMergeRequestsOptions = {}): MergeRequestsResponse {
  const rows = ctx.db.all<MrDbRow>('SELECT * FROM merge_requests ORDER BY updated_at DESC, id').map(mrFromDb);

  const linkIds = [...new Set(rows.flatMap((r) => r.links.map((l) => l.itemId)))];
  const stored = new Map<string, { id: string; ref: string; title: string }>();
  for (let i = 0; i < linkIds.length; i += 500) {
    const chunk = linkIds.slice(i, i + 500);
    const cards = ctx.db.all<{ id: string; ref: string; title: string }>(`SELECT id, ref, title FROM items WHERE id IN (${chunk.map(() => '?').join(', ')})`, ...chunk);
    for (const card of cards) stored.set(card.id, card);
  }

  const writeRepos = new Set(getMrWriteRepos(ctx).map((r) => r.toLowerCase()));
  const rank = (mr: MergeRequestView) => (mr.status === 'open' ? 0 : 1);
  const mergeRequests = rows
    .map(
      ({ links, ...mr }): MergeRequestView => ({
        ...mr,
        links: links.map((l) => {
          const card = stored.get(l.itemId);
          return { ...l, ref: card?.ref ?? l.ref, title: card?.title ?? l.title, stored: !!card };
        }),
        // Só os PRs do GitHub de um repositório da lista de escrita (write.ts).
        ...(mr.source === 'github' && writeRepos.has(mr.project.toLowerCase()) ? { writable: true } : {}),
      }),
    )
    .sort((a, b) => rank(a) - rank(b));

  if (opts.extras && mergeRequests.length) {
    try {
      for (const [pluginId, byMr] of Object.entries(opts.extras(mergeRequests))) {
        for (const mr of mergeRequests) {
          const data = byMr?.[mr.id];
          if (data !== undefined) (mr.plugins ??= {})[pluginId] = data;
        }
      }
    } catch (err) {
      // Um plugin com defeito não tira a lista do ar.
      ctx.log.warn(`MRs: os dados dos plugins falharam: ${errorMessage(err)}`);
    }
  }

  return { mergeRequests, days: ctx.config().mergeRequestDays, running: !!opts.running, syncs: mrSyncStates(ctx) };
}

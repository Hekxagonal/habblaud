// Fork (Board): o que os arquivos de MRs/PRs dividem: o MR como fica na tabela `merge_requests` (leitura e gravação),
// a conferência do JSON das CLIs e o `mapLimit`.
import { MR_SOURCES, type MergeRequestView, type MrLink, type MrReviewer, type MrRole, type MrSource, type MrStatus } from '../../../shared/board';
import { isObj } from '../ctx';
import { bool, json, type BoardDb } from '../db';

/** Um MR/PR como é gravado: os links ainda sem o `stored`, que só sai na leitura da lista (sync.ts). */
export type MergeRequestRow = Omit<MergeRequestView, 'links' | 'plugins' | 'writable'> & { links: MrLink[] };
export type MergeRequestInsert = MergeRequestRow;

/** Uma linha de `merge_requests` como o SQLite devolve. */
export interface MrDbRow {
  id: string;
  source: string;
  origin: string;
  ref: string;
  title: string;
  description: string | null;
  url: string;
  project: string;
  repo: string;
  status: string;
  source_state: string;
  draft: number;
  author: string;
  roles: string;
  reviewers: string;
  source_branch: string;
  target_branch: string;
  merge_status: string | null;
  links: string;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  synced_at: string;
  merge_commit: string | null;
  head_sha: string | null;
}

export function mrFromDb(row: MrDbRow): MergeRequestRow {
  return {
    id: row.id,
    source: MR_SOURCES.includes(row.source as MrSource) ? (row.source as MrSource) : 'azure',
    origin: row.origin,
    ref: row.ref,
    title: row.title,
    description: row.description,
    url: row.url,
    project: row.project,
    repo: row.repo,
    status: row.status as MrStatus,
    sourceState: row.source_state,
    draft: bool(row.draft),
    author: row.author,
    roles: json<MrRole[]>(row.roles, []),
    reviewers: json<MrReviewer[]>(row.reviewers, []),
    sourceBranch: row.source_branch,
    targetBranch: row.target_branch,
    mergeStatus: row.merge_status,
    links: json<MrLink[]>(row.links, []),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    closedAt: row.closed_at,
    syncedAt: row.synced_at,
    mergeCommit: row.merge_commit,
    headSha: row.head_sha ?? null,
  };
}

const MR_COLUMNS = [
  'id',
  'source',
  'origin',
  'ref',
  'title',
  'description',
  'url',
  'project',
  'repo',
  'status',
  'source_state',
  'draft',
  'author',
  'roles',
  'reviewers',
  'source_branch',
  'target_branch',
  'merge_status',
  'links',
  'created_at',
  'updated_at',
  'closed_at',
  'synced_at',
  'merge_commit',
  'head_sha',
];

const INSERT_MR = `INSERT INTO merge_requests (${MR_COLUMNS.join(', ')}) VALUES (${MR_COLUMNS.map(() => '?').join(', ')})`;
const UPSERT_MR = `${INSERT_MR} ON CONFLICT(id) DO UPDATE SET ${MR_COLUMNS.filter((c) => c !== 'id')
  .map((c) => `${c} = excluded.${c}`)
  .join(', ')}`;

// Na mesma ordem de MR_COLUMNS.
const mrParams = (mr: MergeRequestInsert): (string | number | null)[] => [
  mr.id,
  mr.source,
  mr.origin,
  mr.ref,
  mr.title,
  mr.description,
  mr.url,
  mr.project,
  mr.repo,
  mr.status,
  mr.sourceState,
  mr.draft ? 1 : 0,
  mr.author,
  JSON.stringify(mr.roles),
  JSON.stringify(mr.reviewers),
  mr.sourceBranch,
  mr.targetBranch,
  mr.mergeStatus,
  JSON.stringify(mr.links),
  mr.createdAt,
  mr.updatedAt,
  mr.closedAt,
  mr.syncedAt,
  mr.mergeCommit,
  mr.headSha ?? null,
];

export function insertMr(db: BoardDb, mr: MergeRequestInsert): void {
  db.run(INSERT_MR, ...mrParams(mr));
}

/** Grava o MR, trocando a linha que já existir com o mesmo id. */
export function upsertMr(db: BoardDb, mr: MergeRequestInsert): void {
  db.run(UPSERT_MR, ...mrParams(mr));
}

// --- Conferência do JSON das CLIs --------------------------------------------------------------------------------------
// No My Workflow o zod recusava uma resposta fora do formato. Aqui os campos obrigatórios são conferidos à mão: se
// faltar um, a leitura falha com o nome do campo (e o sync daquela origem fica com esse erro), em vez de gravar lixo.

const unexpected = (where: string, what: string): Error => new Error(`${where}: resposta fora do formato esperado (${what})`);

export function reqArr(v: unknown, where: string): unknown[] {
  if (!Array.isArray(v)) throw unexpected(where, 'não é uma lista');
  return v;
}

export function reqObj(v: unknown, where: string): Record<string, unknown> {
  if (!isObj(v)) throw unexpected(where, 'não é um objeto');
  return v;
}

export function reqStr(o: Record<string, unknown>, key: string, where: string): string {
  const v = o[key];
  if (typeof v !== 'string') throw unexpected(where, `sem o texto "${key}"`);
  return v;
}

export function reqNum(o: Record<string, unknown>, key: string, where: string): number {
  const v = o[key];
  if (typeof v !== 'number' || !Number.isFinite(v)) throw unexpected(where, `sem o número "${key}"`);
  return v;
}

/** Texto opcional: undefined quando não veio (ou veio null). */
export const optStr = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined);

export const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** Roda `fn` em `items` com no máximo `limit` chamadas ao mesmo tempo; mantém a ordem. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

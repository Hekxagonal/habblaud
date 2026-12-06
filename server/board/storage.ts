// Fork (Board): armazenamento: quanto o banco do quadro ocupa e o que dá para apagar com segurança.
//
// Nada aqui roda sozinho: a tela lista os candidatos e só apaga o que eu escolho e confirmo. Cada exclusão confere as
// regras de novo, então um id que deixou de ser candidato (voltou num sync, foi reaberto) é pulado.
//
//   cards       cards do Azure/GitLab que o sync não devolve mais (missing_since): fora da janela do sync (antigos e
//               fechados, ou que não são mais meus)
//   mrs         MRs fechados/mergeados mais velhos que a janela de MRs (mergeRequestDays), que ficam para trás quando um
//               sync de MRs falha (VPN desligada, por exemplo)
//   localCards  cards só locais criados há mais de LOCAL_DAYS dias
//
// As tabelas dos plugins (`p_<id>_*`) não são mexidas aqui: cada plugin cuida das dele.
import type { BoardSettingsResponse, BoardStorageResponse, CleanupCandidates, CleanupItem, CleanupKind } from '../../shared/board';
import { CLEANUP_KINDS } from '../../shared/board';
import { listCardRows, type ItemRow } from './cards';
import { BoardError, type BoardCtx } from './ctx';
import { SOURCE_LABEL, STATUS_LABEL } from './labels';
import { loadRepoContext, resolveRepoFolder, type RepoContext } from './repos';
import { readBody } from './validate';

export const LOCAL_DAYS = 30;

const daysAgo = (ctx: BoardCtx, days: number): number => ctx.now().getTime() - days * 86_400_000;

// Mais velho que o corte. Uma data que não dá para ler não conta como velha (nunca vira candidata por engano).
const before = (iso: string, cutoff: number): boolean => {
  const t = Date.parse(iso);
  return !Number.isNaN(t) && t < cutoff;
};

/** "gitlab.example.com" -> "GitLab EXAMPLE"; o Jira "runica" -> "Jira runica"; o Azure é só "Azure". */
export function sourceLabel(source: string, origin: string): string {
  if (source === 'gitlab') {
    const parts = origin.split('.');
    return `GitLab ${(parts.length > 2 ? parts[parts.length - 2]! : parts[0]!).toUpperCase()}`;
  }
  if (source === 'jira') return `Jira ${origin}`;
  return SOURCE_LABEL[source as keyof typeof SOURCE_LABEL] ?? source;
}

/** O tamanho do banco (com o WAL), as páginas livres e quantas linhas cada tabela tem. */
export function storageInfo(ctx: BoardCtx): BoardSettingsResponse['storage'] {
  const names = ctx.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").map((r) => r.name);
  const tables = names
    .map((name) => ({ name, rows: ctx.db.get<{ n: number }>(`SELECT count(*) AS n FROM "${name.replace(/"/g, '""')}"`)?.n ?? 0 }))
    .sort((a, b) => b.rows - a.rows || a.name.localeCompare(b.name));
  return { ...ctx.db.size(), tables };
}

// --- Candidatos ------------------------------------------------------------------------------------------------------

const cardRepo = (repos: RepoContext, item: ItemRow, local: { repoFolder: string | null; agentRepoFolder: string | null } | null): string | null =>
  resolveRepoFolder(item, { manual: local?.repoFolder ?? null, agent: local?.agentRepoFolder ?? null }, repos).folder;

function cardCandidates(ctx: BoardCtx, repos: RepoContext): CleanupItem[] {
  return listCardRows(ctx, "i.source <> 'local' AND i.missing_since IS NOT NULL").map(({ item, local }) => ({
    id: item.id,
    ref: item.ref,
    title: item.title,
    sourceKey: `${item.source}:${item.origin}`,
    sourceLabel: sourceLabel(item.source, item.origin),
    repo: cardRepo(repos, item, local),
    status: `${item.sourceState} (${STATUS_LABEL[item.sourceStatus] ?? item.sourceStatus})`,
    date: item.missingSince!,
  }));
}

interface MrDbRow {
  id: string;
  source: string;
  origin: string;
  ref: string;
  title: string;
  repo: string;
  status: string;
  updated_at: string;
}

function mrCandidates(ctx: BoardCtx): CleanupItem[] {
  const cutoff = daysAgo(ctx, ctx.config().mergeRequestDays);
  return ctx.db
    .all<MrDbRow>("SELECT id, source, origin, ref, title, repo, status, updated_at FROM merge_requests WHERE status <> 'open'")
    .filter((mr) => before(mr.updated_at, cutoff))
    .map((mr) => ({
      id: mr.id,
      ref: mr.ref,
      title: mr.title,
      sourceKey: `${mr.source}:${mr.origin}`,
      sourceLabel: sourceLabel(mr.source, mr.origin),
      repo: mr.repo,
      status: mr.status === 'merged' ? 'Mergeado' : 'Fechado',
      date: mr.updated_at,
    }));
}

function localCardCandidates(ctx: BoardCtx, repos: RepoContext): CleanupItem[] {
  const cutoff = daysAgo(ctx, LOCAL_DAYS);
  return listCardRows(ctx, "i.source = 'local'")
    .filter(({ item }) => before(item.createdAt, cutoff))
    .map(({ item, local }) => ({
      id: item.id,
      ref: item.ref,
      title: item.title,
      sourceKey: null,
      sourceLabel: 'Local',
      repo: cardRepo(repos, item, local),
      status: local?.hidden ? `${item.sourceState} · arquivado` : item.sourceState,
      date: item.createdAt,
    }));
}

// Os mais antigos primeiro (a tela pode reordenar).
function candidates(ctx: BoardCtx, kind: CleanupKind, repos = loadRepoContext(ctx)): CleanupItem[] {
  const list = kind === 'cards' ? cardCandidates(ctx, repos) : kind === 'mrs' ? mrCandidates(ctx) : localCardCandidates(ctx, repos);
  return list.sort((a, b) => (Date.parse(a.date) || 0) - (Date.parse(b.date) || 0) || a.id.localeCompare(b.id));
}

/** O que a tela recomenda apagar, com as fontes (para o filtro) e os prazos. Só lista: não apaga nada. */
export function cleanupCandidates(ctx: BoardCtx): CleanupCandidates {
  const config = ctx.config();
  const repos = loadRepoContext(ctx);
  return {
    sources: [
      ...(config.azure ? [{ key: `azure:${config.azure.orgName}`, label: 'Azure' }] : []),
      ...config.gitlab.map((h) => ({ key: `gitlab:${h.host}`, label: sourceLabel('gitlab', h.host) })),
      ...config.jira.map((j) => ({ key: `jira:${j.name}`, label: sourceLabel('jira', j.name) })),
    ],
    limits: { mrDays: config.mergeRequestDays, localDays: LOCAL_DAYS },
    candidates: {
      cards: candidates(ctx, 'cards', repos),
      mrs: candidates(ctx, 'mrs', repos),
      localCards: candidates(ctx, 'localCards', repos),
    },
  };
}

/** GET /storage — o uso do disco e o que a tela recomenda apagar. */
export function storageResponse(ctx: BoardCtx): BoardStorageResponse {
  return { ...storageInfo(ctx), ...cleanupCandidates(ctx) };
}

// --- Limpeza manual --------------------------------------------------------------------------------------------------

/**
 * Apaga os ids de um tipo, e só os que ainda são candidatos. Devolve quantos foram apagados. Nunca é chamado sozinho:
 * só pela rota, com o que foi escolhido na tela.
 */
export function cleanup(ctx: BoardCtx, kind: CleanupKind, ids: string[]): number {
  const allowed = new Set(candidates(ctx, kind).map((c) => c.id));
  const targets = [...new Set(ids)].filter((id) => allowed.has(id));
  if (!targets.length) return 0;

  ctx.db.tx(() => {
    for (let i = 0; i < targets.length; i += 200) {
      const chunk = targets.slice(i, i + 200);
      const marks = chunk.map(() => '?').join(', ');
      if (kind === 'mrs') {
        // Os comentários guardados do MR vão junto: sem o MR, ninguém mais os lê.
        ctx.db.run(`DELETE FROM mr_comments_cache WHERE mr_id IN (${marks})`, ...chunk);
        ctx.db.run(`DELETE FROM merge_requests WHERE id IN (${marks})`, ...chunk);
      } else {
        // item_source_cache sai pelo ON DELETE CASCADE; item_local é apagado à mão para não depender dele.
        ctx.db.run(`DELETE FROM item_local WHERE item_id IN (${marks})`, ...chunk);
        ctx.db.run(`DELETE FROM items WHERE id IN (${marks})`, ...chunk);
      }
    }
  });
  return targets.length;
}

/** POST /storage/cleanup — {kind, ids}: apaga os ids escolhidos de um tipo. Os que não são mais candidatos são pulados. */
export function cleanupResponse(ctx: BoardCtx, body: unknown): { deleted: number; skipped: number } {
  const b = readBody(body);
  const kind = b.oneOf('kind', CLEANUP_KINDS);
  const ids = b.textList('ids', { minItems: 1, maxItems: 5_000, min: 1 });
  const deleted = cleanup(ctx, kind, ids);
  return { deleted, skipped: ids.length - deleted };
}

/**
 * POST /storage/vacuum — "Compactar banco": devolve as páginas livres ao disco e esvazia o WAL. Manual também. 409 se
 * não dá agora (um sync gravando naquele momento não deixa o VACUUM pegar o lock).
 */
export function vacuum(ctx: BoardCtx): { before: number; after: number } {
  const size = () => ctx.db.size().dbBytes;
  const sizeBefore = size();
  try {
    ctx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    ctx.db.vacuum();
    ctx.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  } catch (err) {
    throw new BoardError(409, `Não foi possível compactar agora: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { before: sizeBefore, after: size() };
}

// Fork (Board): os comentários de um MR/PR na fonte (CLIs só de leitura), guardados em `mr_comments_cache` como os
// detalhes de um card (source-cache.ts): as notas do GitLab (sem as de sistema), as threads do PR do Azure DevOps
// (sem os comentários de sistema) e a conversa e as revisões do PR do GitHub, com o arquivo e a linha dos comentários
// de revisão de código.
//
// A cópia vale enquanto o MR não muda: o GitLab e o GitHub mexem no updated_at a cada comentário novo, então uma cópia
// lida para aquela data (ou depois) vale. No Azure o updatedAt daqui é só a data de fechamento ou de criação: a cópia
// de um PR aberto vale por AZURE_OPEN_TTL_MS, e a de um fechado vale se foi lida depois do fechamento.
import type { MrCommentsResponse, SourceComment } from '../../../shared/board';
import { asBool, asNum, asObj, asStrOrNull, BoardError, isObj, type BoardCtx } from '../ctx';
import { json, type BoardDb } from '../db';
import { fetchGithubComments } from './github';
import { errorMessage, mrFromDb, optStr, reqArr, reqObj, reqStr, type MergeRequestRow, type MrDbRow } from './util';

const AZURE_OPEN_TTL_MS = 15 * 60_000;

export interface CachedMrComments {
  comments: SourceComment[];
  fetchedAt: string;
  cached: boolean;
  error?: string;
}

interface CacheRow {
  mr_id: string;
  fetched_for: string;
  fetched_at: string;
  comments: string;
}

const time = (iso: string | null | undefined) => {
  const t = Date.parse(iso ?? '');
  return Number.isNaN(t) ? 0 : t;
};

async function gitlabComments(ctx: BoardCtx, mr: MergeRequestRow): Promise<SourceComment[]> {
  const where = 'glab api notes';
  const iid = mr.ref.split('!').pop()!;
  const notes: Record<string, unknown>[] = [];
  for (let page = 1; page <= 5; page++) {
    const endpoint = `projects/${encodeURIComponent(mr.project)}/merge_requests/${iid}/notes?sort=asc&per_page=100&page=${page}`;
    const batch = reqArr(await ctx.cli.json('glab', ['api', '--hostname', mr.origin, endpoint]), where).map((n) => reqObj(n, where));
    notes.push(...batch);
    if (batch.length < 100) break;
  }
  const comments: SourceComment[] = [];
  for (const n of notes) {
    const body = reqStr(n, 'body', where);
    const at = reqStr(n, 'created_at', where);
    const author = reqStr(reqObj(n.author, `${where} (author)`), 'name', `${where} (author)`);
    if (asBool(n.system) || !body.trim()) continue;
    const position = asObj(n.position);
    const path = asStrOrNull(position.new_path) ?? asStrOrNull(position.old_path);
    const line = asNum(position.new_line) ?? asNum(position.old_line);
    comments.push({
      author,
      at,
      format: 'markdown',
      content: body,
      context: path ? `${path}${line ? `:${line}` : ''}` : null,
      status: asBool(n.resolvable) ? (asBool(n.resolved) ? 'resolvido' : 'aberto') : null,
    });
  }
  return comments;
}

// A situação da thread do Azure, com as palavras da tela do Azure DevOps.
const THREAD_STATUS: Record<string, string> = {
  active: 'ativo',
  pending: 'pendente',
  fixed: 'resolvido',
  wontfix: 'não será corrigido',
  closed: 'fechado',
  bydesign: 'por design',
};

async function azureComments(ctx: BoardCtx, mr: MergeRequestRow): Promise<SourceComment[]> {
  const azure = ctx.config().azure;
  if (!azure) throw new Error('Azure DevOps não configurado');
  const where = 'az devops invoke pullRequestThreads';
  const id = mr.ref.split('!').pop()!;
  const out = await ctx.cli.json(
    'az',
    [
      'devops', 'invoke', '--org', azure.org, '--detect', 'false', '--output', 'json',
      '--http-method', 'GET', '--area', 'git', '--resource', 'pullRequestThreads', '--api-version', '7.1',
      '--route-parameters', `project=${mr.project}`, `repositoryId=${mr.repo}`, `pullRequestId=${id}`,
    ],
    { timeoutMs: 90_000 },
  );
  const comments: SourceComment[] = [];
  for (const item of reqArr(reqObj(out, where).value, where)) {
    const thread = reqObj(item, where);
    if (asBool(thread.isDeleted)) continue;
    const threadContext = asObj(thread.threadContext);
    const file = asStrOrNull(threadContext.filePath)?.replace(/^\//, '');
    const line = asNum(asObj(threadContext.rightFileStart).line) ?? asNum(asObj(threadContext.leftFileStart).line);
    const rawStatus = asStrOrNull(thread.status);
    const status = rawStatus ? (THREAD_STATUS[rawStatus.toLowerCase()] ?? rawStatus) : null;
    let first = true;
    for (const c of reqArr(thread.comments, `${where} (comments)`).filter(isObj)) {
      const content = optStr(c.content);
      if (asBool(c.isDeleted) || c.commentType === 'system' || !content?.trim()) continue;
      comments.push({
        author: optStr(asObj(c.author).displayName) ?? '?',
        at: reqStr(c, 'publishedDate', `${where} (comments)`),
        format: 'markdown',
        content,
        context: file ? `${file}${line ? `:${line}` : ''}` : null,
        // A situação da thread vai no primeiro comentário dela; as respostas não repetem.
        status: first ? status : null,
      });
      first = false;
    }
  }
  return comments.sort((a, b) => a.at.localeCompare(b.at));
}

function holds(ctx: BoardCtx, mr: MergeRequestRow, row: CacheRow): boolean {
  if (mr.source !== 'azure') return time(row.fetched_for) >= time(mr.updatedAt);
  if (mr.status !== 'open') return time(row.fetched_at) >= time(mr.closedAt ?? mr.updatedAt);
  return ctx.now().getTime() - time(row.fetched_at) < AZURE_OPEN_TTL_MS;
}

// As leituras em andamento, por banco: dois pedidos do mesmo MR ao mesmo tempo viram uma chamada só à fonte.
const reading = new WeakMap<BoardDb, Map<string, Promise<CachedMrComments>>>();

/** Os comentários do MR: a cópia guardada se ainda vale (e sem `refresh`), senão lê da fonte e guarda. */
export async function getMrComments(ctx: BoardCtx, mr: MergeRequestRow, opts: { refresh?: boolean } = {}): Promise<CachedMrComments> {
  const db = ctx.db;
  const row = db.get<CacheRow>('SELECT mr_id, fetched_for, fetched_at, comments FROM mr_comments_cache WHERE mr_id = ?', mr.id);
  const saved = row ? json<SourceComment[]>(row.comments, []) : [];
  if (row && !opts.refresh && holds(ctx, mr, row)) return { comments: saved, fetchedAt: row.fetched_at, cached: true };

  let inFlight = reading.get(db);
  if (!inFlight) reading.set(db, (inFlight = new Map()));
  const running = inFlight.get(mr.id);
  if (running) return running;
  const mine = inFlight;
  const read = (async (): Promise<CachedMrComments> => {
    try {
      const comments =
        mr.source === 'gitlab' ? await gitlabComments(ctx, mr) : mr.source === 'github' ? await fetchGithubComments(ctx, mr.project, Number(mr.ref.split('#').pop())) : await azureComments(ctx, mr);
      const fetchedAt = ctx.now().toISOString();
      db.run(
        `INSERT INTO mr_comments_cache (mr_id, fetched_for, fetched_at, comments) VALUES (?, ?, ?, ?)
         ON CONFLICT(mr_id) DO UPDATE SET fetched_for = excluded.fetched_for, fetched_at = excluded.fetched_at, comments = excluded.comments`,
        mr.id,
        mr.updatedAt,
        fetchedAt,
        JSON.stringify(comments),
      );
      return { comments, fetchedAt, cached: false };
    } catch (err) {
      // A fonte falhou: com uma cópia guardada, devolve a cópia e o erro; sem cópia, o erro sobe.
      if (!row) throw err;
      return { comments: saved, fetchedAt: row.fetched_at, cached: true, error: errorMessage(err) };
    }
  })().finally(() => mine.delete(mr.id));
  inFlight.set(mr.id, read);
  return read;
}

/** Um MR pelo id ("gitlab:gitlab.example.com:56050") ou pela ref ("loja-web!2413", sem diferenciar maiúsculas). */
export function findMr(ctx: BoardCtx, wanted: string): { mr: MergeRequestRow } | { candidates: MergeRequestRow[] } | null {
  const rows = ctx.db.all<MrDbRow>('SELECT * FROM merge_requests WHERE id = ? OR lower(ref) = ? ORDER BY updated_at DESC, id', wanted, wanted.toLowerCase()).map(mrFromDb);
  if (!rows.length) return null;
  const exact = rows.find((r) => r.id === wanted);
  if (exact) return { mr: exact };
  return rows.length === 1 ? { mr: rows[0]! } : { candidates: rows };
}

/**
 * GET /api/board/merge-requests/:idOrRef/comments[?refresh=1]: os comentários de um MR/PR na fonte, para o modal do MR
 * e para a Iris. Lança BoardError 404 (MR desconhecido), 409 com {candidates} (ref ambígua) e 502 (a fonte não
 * respondeu e não há cópia guardada). Com cópia guardada, a falha da fonte vem em `error` junto com a cópia.
 */
export async function mergeRequestComments(ctx: BoardCtx, idOrRef: string, refresh: boolean): Promise<MrCommentsResponse & { candidates?: unknown }> {
  const wanted = idOrRef.trim();
  const found = findMr(ctx, wanted);
  if (!found) throw new BoardError(404, `MR não encontrado: ${wanted} (só os MRs/PRs do sync aparecem aqui)`);
  if ('candidates' in found) {
    throw new BoardError(409, `"${wanted}" é ambíguo: use o id`, { candidates: found.candidates.map((m) => ({ id: m.id, ref: m.ref, title: m.title })) });
  }
  const { mr } = found;
  let got: CachedMrComments;
  try {
    got = await getMrComments(ctx, mr, { refresh });
  } catch (err) {
    throw new BoardError(502, `não foi possível ler da fonte agora: ${errorMessage(err)}`);
  }
  return {
    mr: { id: mr.id, ref: mr.ref, title: mr.title, url: mr.url, status: mr.status },
    comments: got.comments,
    fetchedAt: got.fetchedAt,
    cached: got.cached,
    ...(got.error ? { error: got.error } : {}),
  };
}

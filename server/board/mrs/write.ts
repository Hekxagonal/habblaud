// Fork (Board): a única escrita do quadro numa fonte: comentar, editar, revisar e mergear PRs do GitHub, e só nos
// repositórios que o usuário pôs na lista de escrita das configurações (write-list.ts). Os MRs do Azure DevOps e do
// GitLab continuam só de leitura.
//
// A lista é conferida aqui, lendo o banco na hora de cada pedido, e de novo no executor (cli.ts `ghWrite`), que também
// só deixa passar as operações conhecidas. Depois de escrever, o PR é relido da fonte e a cópia dos comentários é
// descartada, para a tela mostrar o resultado sem esperar o sync. Cada pedido, aceito ou não pelo GitHub, fica em
// `mr_writes`.
import type { MergeRequestView, MrMergeCheckResponse, MrWriteLogEntry, MrWriteOp, MrWriteResponse, MrWriteVia } from '../../../shared/board';
import { firstErrorLine, CliError, type GhWriteMethod } from '../cli';
import type { GithubConfig } from '../config';
import { asStrOrNull, BoardError, isObj, type BoardCtx } from '../ctx';
import { bool } from '../db';
import { findMr } from './comments';
import { fetchGithubPr } from './github';
import { errorMessage, mrFromDb, upsertMr, type MergeRequestRow, type MrDbRow } from './util';
import { isMrWritable } from './write-list';

/** O GitHub aceita até 65536 caracteres num comentário ou numa descrição. */
const MAX_TEXT = 60_000;
const MAX_TITLE = 256;
const LOGIN_RE = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const BRANCH_RE = /^[^\s~^:?*[\\\x00-\x1f\x7f]{1,250}$/;
const SHA_RE = /^[0-9a-f]{40}$/i;

interface Target {
  mr: MergeRequestRow;
  account: GithubConfig;
  /** "repos/<dono>/<repo>" */
  base: string;
  number: number;
}

const bad = (why: string): never => {
  throw new BoardError(400, why);
};

function bodyOf(raw: unknown): Record<string, unknown> {
  if (!isObj(raw)) throw new BoardError(400, 'o corpo tem que ser um objeto');
  return raw;
}

const viaOf = (b: Record<string, unknown>): MrWriteVia => (b.via === 'iris' ? 'iris' : 'page');

function text(v: unknown, name: string, max: number, opts: { empty?: boolean } = {}): string {
  if (typeof v !== 'string') return bad(`${name}: tem que ser um texto`);
  if (!opts.empty && !v.trim()) return bad(`${name}: não pode ficar vazio`);
  if (v.length > max) return bad(`${name}: até ${max} caracteres`);
  return v;
}

function logins(v: unknown, name: string): string[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > 15) return bad(`${name}: tem que ser uma lista de usuários do GitHub (até 15)`);
  return v.map((l, i) => {
    if (typeof l !== 'string' || !LOGIN_RE.test(l.trim())) return bad(`${name}[${i}]: não é um usuário do GitHub`);
    return l.trim();
  });
}

/**
 * O PR e a conta dele, se dá para escrever nele. Lança BoardError 404 (desconhecido), 409 (ref ambígua) e 403 (não é
 * do GitHub, ou o repositório não está na lista de escrita).
 */
function target(ctx: BoardCtx, idOrRef: string): Target {
  const wanted = idOrRef.trim();
  const found = findMr(ctx, wanted);
  if (!found) throw new BoardError(404, `MR não encontrado: ${wanted} (só os MRs/PRs do sync aparecem aqui)`);
  if ('candidates' in found) {
    throw new BoardError(409, `"${wanted}" é ambíguo: use o id`, { candidates: found.candidates.map((m) => ({ id: m.id, ref: m.ref, title: m.title })) });
  }
  const { mr } = found;
  if (mr.source !== 'github') throw new BoardError(403, `${mr.ref} é só de leitura: o quadro só escreve em PRs do GitHub de repositórios da lista de escrita`);
  const account = ctx.config().github.find((g) => g.owner === mr.origin && g.repos.includes(mr.repo));
  if (!account || !isMrWritable(ctx, mr.project)) {
    throw new BoardError(403, `repositório fora da lista de escrita: ${mr.project} (a lista fica na aba Configurações do quadro)`);
  }
  return { mr, account, base: `repos/${account.owner}/${mr.repo}`, number: Number(mr.ref.split('#').pop()) };
}

function log(ctx: BoardCtx, t: Target, op: MrWriteOp, via: MrWriteVia, detail: string, error: string | null): void {
  ctx.db.run(
    'INSERT INTO mr_writes (at, mr_id, ref, project, op, via, ok, error, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    ctx.now().toISOString(),
    t.mr.id,
    t.mr.ref,
    t.mr.project,
    op,
    via,
    error ? 0 : 1,
    error,
    detail.slice(0, 300),
  );
}

/** O MR como a lista o entrega, relido do banco. */
function view(ctx: BoardCtx, id: string): MergeRequestView {
  const row = ctx.db.get<MrDbRow>('SELECT * FROM merge_requests WHERE id = ?', id);
  if (!row) throw new BoardError(404, `MR não encontrado: ${id}`);
  const mr = mrFromDb(row);
  return { ...mr, links: mr.links.map((l) => ({ ...l, stored: !!ctx.db.get('SELECT 1 FROM items WHERE id = ?', l.itemId) })), writable: true };
}

/** Relê o PR do GitHub e descarta a cópia dos comentários. Se a releitura falhar, fica o que estava (o sync corrige). */
async function refresh(ctx: BoardCtx, t: Target): Promise<void> {
  ctx.db.run('DELETE FROM mr_comments_cache WHERE mr_id = ?', t.mr.id);
  try {
    upsertMr(ctx.db, await fetchGithubPr(ctx, t.account, t.mr.repo, t.number));
  } catch (err) {
    ctx.log.warn(`MR ${t.mr.ref}: a escrita foi feita, mas a releitura falhou: ${errorMessage(err)}`);
  }
}

interface Call {
  method: GhWriteMethod;
  path: string;
  body: unknown;
}

/** Faz as chamadas em ordem, registra o pedido e devolve o MR relido. Uma recusa do GitHub vira BoardError 502. */
async function perform(ctx: BoardCtx, t: Target, op: MrWriteOp, via: MrWriteVia, detail: string, calls: Call[]): Promise<MrWriteResponse> {
  let url: string | null = null;
  let done = 0;
  try {
    for (const call of calls) {
      const out = await ctx.cli.ghWrite(call.method, `${t.base}/${call.path}`, call.body, { timeoutMs: 60_000 });
      done++;
      url = (isObj(out) ? asStrOrNull(out.html_url) : null) ?? url;
    }
  } catch (err) {
    const why = err instanceof CliError && err.stderr ? firstErrorLine(err.stderr) || err.message : errorMessage(err);
    log(ctx, t, op, via, detail, why);
    // Com várias chamadas (edição com revisores), parte pode já ter sido aplicada: a tela precisa ver o estado real.
    if (done > 0) await refresh(ctx, t);
    throw new BoardError(502, `o GitHub recusou (${t.mr.ref}): ${why}`);
  }
  log(ctx, t, op, via, detail, null);
  await refresh(ctx, t);
  return { mr: view(ctx, t.mr.id), url };
}

/** POST /api/board/merge-requests/:id/comments: um comentário na conversa do PR, ou a resposta a um de revisão. */
export async function commentOnMr(ctx: BoardCtx, idOrRef: string, raw: unknown): Promise<MrWriteResponse> {
  const b = bodyOf(raw);
  const body = text(b.body, 'body', MAX_TEXT);
  const replyTo = b.replyTo;
  if (replyTo !== undefined && replyTo !== null && (typeof replyTo !== 'number' || !Number.isInteger(replyTo) || replyTo < 1)) bad('replyTo: tem que ser o id de um comentário de revisão');
  const t = target(ctx, idOrRef);
  const path = typeof replyTo === 'number' ? `pulls/${t.number}/comments/${replyTo}/replies` : `issues/${t.number}/comments`;
  return perform(ctx, t, 'comment', viaOf(b), typeof replyTo === 'number' ? `resposta ao comentário ${replyTo}` : 'comentário', [{ method: 'POST', path, body: { body } }]);
}

/** PATCH /api/board/merge-requests/:id: título, descrição, destino, fechar ou reabrir e os revisores pedidos. */
export async function editMr(ctx: BoardCtx, idOrRef: string, raw: unknown): Promise<MrWriteResponse> {
  const b = bodyOf(raw);
  const patch: Record<string, string> = {};
  if (b.title !== undefined) patch.title = text(b.title, 'title', MAX_TITLE).trim();
  if (b.description !== undefined) patch.body = text(b.description, 'description', MAX_TEXT, { empty: true });
  if (b.targetBranch !== undefined) {
    const branch = text(b.targetBranch, 'targetBranch', 250).trim();
    if (!BRANCH_RE.test(branch) || branch.includes('..')) bad('targetBranch: não é um nome de branch');
    patch.base = branch;
  }
  if (b.state !== undefined) {
    if (b.state !== 'open' && b.state !== 'closed') bad('state: tem que ser "open" ou "closed"');
    patch.state = b.state as string;
  }
  const add = logins(b.addReviewers, 'addReviewers');
  const remove = logins(b.removeReviewers, 'removeReviewers');
  if (!Object.keys(patch).length && !add.length && !remove.length) bad('nada para mudar: mande title, description, targetBranch, state, addReviewers ou removeReviewers');

  const t = target(ctx, idOrRef);
  if (t.mr.status === 'merged') throw new BoardError(409, `${t.mr.ref} já foi mergeado: não dá para editar o estado nem o destino`);
  const calls: Call[] = [];
  if (Object.keys(patch).length) calls.push({ method: 'PATCH', path: `pulls/${t.number}`, body: patch });
  if (add.length) calls.push({ method: 'POST', path: `pulls/${t.number}/requested_reviewers`, body: { reviewers: add } });
  if (remove.length) calls.push({ method: 'DELETE', path: `pulls/${t.number}/requested_reviewers`, body: { reviewers: remove } });
  const what = [...Object.keys(patch).map((k) => (k === 'body' ? 'descrição' : k === 'base' ? 'destino' : k === 'title' ? 'título' : patch.state === 'closed' ? 'fechar' : 'reabrir')), add.length ? `pedir ${add.join(', ')}` : '', remove.length ? `tirar ${remove.join(', ')}` : ''];
  return perform(ctx, t, 'edit', viaOf(b), what.filter(Boolean).join('; '), calls);
}

const REVIEW_EVENT = { approve: 'APPROVE', request_changes: 'REQUEST_CHANGES', comment: 'COMMENT' } as const;

/** POST /api/board/merge-requests/:id/review: aprovar, pedir mudanças ou só comentar, como uma revisão. */
export async function reviewMr(ctx: BoardCtx, idOrRef: string, raw: unknown): Promise<MrWriteResponse> {
  const b = bodyOf(raw);
  const event = typeof b.event === 'string' && b.event in REVIEW_EVENT ? (b.event as keyof typeof REVIEW_EVENT) : bad('event: tem que ser "approve", "request_changes" ou "comment"');
  // O GitHub exige texto para pedir mudanças e para comentar.
  const body = b.body === undefined || b.body === null || (event === 'approve' && b.body === '') ? null : text(b.body, 'body', MAX_TEXT);
  if (event !== 'approve' && !body) bad('body: escreva o texto da revisão');
  const t = target(ctx, idOrRef);
  if (t.mr.status !== 'open') throw new BoardError(409, `${t.mr.ref} não está aberto`);
  if (event !== 'comment' && t.mr.author.toLowerCase() === t.account.me.login.toLowerCase()) {
    throw new BoardError(409, `o GitHub não deixa aprovar nem pedir mudanças no próprio PR (${t.mr.ref} é seu): comente ou mergeie`);
  }
  return perform(ctx, t, 'review', viaOf(b), event === 'approve' ? 'aprovar' : event === 'request_changes' ? 'pedir mudanças' : 'comentar', [
    { method: 'POST', path: `pulls/${t.number}/reviews`, body: { event: REVIEW_EVENT[event], ...(body ? { body } : {}) } },
  ]);
}

/**
 * O workflow que grava o número da versão depois de cada merge (um commit na branch de destino e nas de baixo). Um
 * merge feito enquanto ele roda sai sem esse commit, ou briga com ele pela linha da versão.
 */
export const VERSION_WORKFLOW = 'versao.yml';
/** O GitHub leva alguns segundos para criar a execução depois de um merge: nesse tempo, o merge recente já bloqueia. */
const VERSION_RUN_GRACE_MS = 90_000;

/**
 * Por que o merge tem que esperar (null: pode ir): o repositório tem o workflow da versão e há uma execução dele que
 * ainda não terminou, em qualquer branch. Sem o workflow (404), nada bloqueia. Se não der para conferir, bloqueia.
 */
async function versionJobBlock(ctx: BoardCtx, t: Target): Promise<string | null> {
  let res: unknown;
  try {
    res = await ctx.cli.json('gh', ['api', `${t.base}/actions/workflows/${VERSION_WORKFLOW}/runs?per_page=30`], { timeoutMs: 20_000 });
  } catch (err) {
    if (err instanceof CliError && /404|not found/i.test(`${err.stderr} ${err.message}`)) return null;
    return `não deu para conferir o job da versão em ${t.mr.project}: ${err instanceof CliError ? firstErrorLine(err.stderr) || err.message : errorMessage(err)}`;
  }
  const runs = isObj(res) && Array.isArray(res.workflow_runs) ? res.workflow_runs.filter(isObj) : [];
  const active = runs.filter((r) => typeof r.status === 'string' && r.status !== 'completed');
  if (active.length) {
    const first = active[0]!;
    const name = asStrOrNull(first.name) ?? 'Versão';
    const what = asStrOrNull(first.display_title);
    return `o job "${name}" ainda está rodando em ${t.mr.project}${what ? ` (${what})` : ''}: o merge fica bloqueado até ele terminar`;
  }
  // Repositório que nunca rodou o workflow (a resposta não trouxe execuções): não há o que esperar.
  if (!runs.length) return null;
  // Um PR mergeado há instantes, ainda sem a execução dele: o job vai começar.
  let closed: unknown;
  try {
    closed = await ctx.cli.json('gh', ['api', `${t.base}/pulls?state=closed&sort=updated&direction=desc&per_page=10`], { timeoutMs: 20_000 });
  } catch (err) {
    return `não deu para conferir os merges recentes de ${t.mr.project}: ${err instanceof CliError ? firstErrorLine(err.stderr) || err.message : errorMessage(err)}`;
  }
  const now = ctx.now().getTime();
  const newestRun = Math.max(...runs.map((r) => Date.parse(asStrOrNull(r.created_at) ?? '') || 0));
  for (const pr of Array.isArray(closed) ? closed.filter(isObj) : []) {
    const merged = Date.parse(asStrOrNull(pr.merged_at) ?? '');
    if (!merged || now - merged > VERSION_RUN_GRACE_MS || newestRun >= merged) continue;
    return `o PR #${String(pr.number)} acabou de ser mergeado em ${t.mr.project} e o job da versão ainda vai começar: o merge fica bloqueado até ele terminar`;
  }
  return null;
}

/** GET /api/board/merge-requests/:id/merge-check: a tela pergunta antes de oferecer o merge. */
export async function mergeCheck(ctx: BoardCtx, idOrRef: string): Promise<MrMergeCheckResponse> {
  return { blocked: await versionJobBlock(ctx, target(ctx, idOrRef)) };
}

/**
 * POST /api/board/merge-requests/:id/merge: mergeia o PR (merge commit) na versão que a tela mostrou. Sem volta: só a
 * página chama, com `confirm: true`, e a Iris não tem como pedir. Se o PR ganhou commit depois, o GitHub recusa.
 */
export async function mergeMr(ctx: BoardCtx, idOrRef: string, raw: unknown): Promise<MrWriteResponse> {
  const b = bodyOf(raw);
  if (b.confirm !== true) bad('confirm: o merge não tem volta e precisa da confirmação da tela ({"confirm": true})');
  if (b.via !== undefined && b.via !== 'page') throw new BoardError(403, 'o merge só é pedido pela página do quadro');
  const sha = typeof b.sha === 'string' && SHA_RE.test(b.sha) ? b.sha.toLowerCase() : bad('sha: mande o commit da ponta do PR que a tela mostrou (headSha)');
  const t = target(ctx, idOrRef);
  if (t.mr.status !== 'open') throw new BoardError(409, `${t.mr.ref} não está aberto`);
  if (t.mr.draft) throw new BoardError(409, `${t.mr.ref} é um rascunho: marque como pronto no GitHub antes de mergear`);
  const blocked = await versionJobBlock(ctx, t);
  if (blocked) throw new BoardError(409, blocked);
  return perform(ctx, t, 'merge', 'page', `merge de ${sha.slice(0, 12)} em ${t.mr.targetBranch}`, [{ method: 'PUT', path: `pulls/${t.number}/merge`, body: { sha, merge_method: 'merge' } }]);
}

interface WriteDbRow {
  at: string;
  mr_id: string;
  ref: string;
  project: string;
  op: string;
  via: string;
  ok: number;
  error: string | null;
  detail: string | null;
}

/** GET /api/board/mr-writes: as últimas escritas pedidas, da mais nova para a mais antiga. */
export function listMrWrites(ctx: BoardCtx, limit = 50): { writes: MrWriteLogEntry[] } {
  const rows = ctx.db.all<WriteDbRow>('SELECT at, mr_id, ref, project, op, via, ok, error, detail FROM mr_writes ORDER BY id DESC LIMIT ?', Math.max(1, Math.min(200, limit)));
  return {
    writes: rows.map((r) => ({ at: r.at, mrId: r.mr_id, ref: r.ref, project: r.project, op: r.op as MrWriteOp, via: r.via as MrWriteVia, ok: bool(r.ok), error: r.error, detail: r.detail })),
  };
}

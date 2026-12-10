// Fork (Board): os pull requests dos repositórios do GitHub configurados (`github[]` do board.json): os abertos e os
// concluídos na janela, lidos pelo `gh api` (só GET: cli.ts). A lista de cada repositório traz quase tudo; o estado de
// merge e as revisões (os votos) só vêm por PR, então são lidos só para os abertos.
import type { MrLink, MrReviewer, MrRole, MrStatus, SourceComment } from '../../../shared/board';
import type { GithubConfig, JiraConfig } from '../config';
import { asBool, asNum, asObj, asStrOrNull, isObj, type BoardCtx } from '../ctx';
import { errorMessage, mapLimit, reqArr, reqNum, reqObj, reqStr, type MergeRequestInsert } from './util';

const PER_PAGE = 100;
const MAX_PAGES = 5;

interface Pr {
  id: number;
  number: number;
  title: string;
  body: string | null;
  /** open | closed */
  state: string;
  draft: boolean;
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  closed_at: string | null;
  author: string;
  assignees: string[];
  requested: string[];
  head: string;
  headSha: string | null;
  base: string;
  merge_commit_sha: string | null;
  /** clean | dirty | behind | blocked | unstable | draft | unknown: só vem na leitura de um PR. */
  mergeable_state: string | null;
  html_url: string;
}

interface Review {
  user: string;
  /** APPROVED | CHANGES_REQUESTED | COMMENTED | DISMISSED | PENDING */
  state: string;
}

const login = (v: unknown, where: string): string => reqStr(reqObj(v, where), 'login', where);
const logins = (v: unknown): string[] =>
  (Array.isArray(v) ? v : [])
    .filter(isObj)
    .map((u) => u.login)
    .filter((l): l is string => typeof l === 'string');

function parsePr(v: unknown, where: string): Pr {
  const o = reqObj(v, where);
  return {
    id: reqNum(o, 'id', where),
    number: reqNum(o, 'number', where),
    title: reqStr(o, 'title', where),
    body: asStrOrNull(o.body),
    state: reqStr(o, 'state', where),
    draft: asBool(o.draft),
    created_at: reqStr(o, 'created_at', where),
    updated_at: reqStr(o, 'updated_at', where),
    merged_at: asStrOrNull(o.merged_at),
    closed_at: asStrOrNull(o.closed_at),
    author: login(o.user, `${where} (user)`),
    assignees: logins(o.assignees),
    requested: logins(o.requested_reviewers),
    head: reqStr(reqObj(o.head, `${where} (head)`), 'ref', `${where} (head)`),
    headSha: asStrOrNull(asObj(o.head).sha),
    base: reqStr(reqObj(o.base, `${where} (base)`), 'ref', `${where} (base)`),
    merge_commit_sha: asStrOrNull(o.merge_commit_sha),
    mergeable_state: asStrOrNull(o.mergeable_state),
    html_url: reqStr(o, 'html_url', where),
  };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** As esperas antes de cada nova tentativa de uma leitura que o GitHub respondeu com 502, 503 ou 504. */
export const GITHUB_RETRY_MS = [500, 1500];

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

// O GitHub responde 503 de vez em quando ("No server is currently available"), e uma leitura que falha derruba o sync
// da conta inteira: tenta de novo antes de desistir.
async function api(ctx: BoardCtx, endpoint: string, signal?: AbortSignal): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await ctx.cli.json('gh', ['api', endpoint], { signal });
    } catch (err) {
      const delay = GITHUB_RETRY_MS[attempt];
      if (delay === undefined || signal?.aborted || !/\(HTTP 50[234]\)/.test(errorMessage(err))) throw err;
      await wait(delay);
    }
  }
}

/** Todos os PRs abertos de um repositório, por mais antigos que sejam. */
async function listOpenPrs(ctx: BoardCtx, owner: string, repo: string, signal?: AbortSignal): Promise<Pr[]> {
  const where = `gh api ${owner}/${repo}/pulls`;
  const all: Pr[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const out = await api(ctx, `repos/${owner}/${repo}/pulls?state=open&sort=updated&direction=desc&per_page=${PER_PAGE}&page=${page}`, signal);
    const batch = reqArr(out, where).map((pr) => parsePr(pr, where));
    all.push(...batch);
    if (batch.length < PER_PAGE) break;
  }
  return all;
}

/** Os PRs de um repositório mergeados ou fechados desde `since`. */
async function listDonePrs(ctx: BoardCtx, owner: string, repo: string, since: string, signal?: AbortSignal): Promise<Pr[]> {
  const where = `gh api ${owner}/${repo}/pulls`;
  const all: Pr[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const out = await api(ctx, `repos/${owner}/${repo}/pulls?state=closed&sort=updated&direction=desc&per_page=${PER_PAGE}&page=${page}`, signal);
    const batch = reqArr(out, where).map((pr) => parsePr(pr, where));
    // Vale a data em que o PR foi concluído: um comentário novo num PR antigo não o traz de volta.
    all.push(...batch.filter((pr) => (pr.merged_at ?? pr.closed_at ?? pr.updated_at) >= since));
    // A lista vem pela atividade, e ninguém foi concluído depois da última atividade: o primeiro sem atividade na
    // janela encerra a leitura.
    if (batch.length < PER_PAGE || batch.some((pr) => pr.updated_at < since)) break;
  }
  return all;
}

async function reviewsOf(ctx: BoardCtx, owner: string, repo: string, number: number, signal?: AbortSignal): Promise<Review[]> {
  const where = `gh api ${owner}/${repo}/pulls/${number}/reviews`;
  const out = await api(ctx, `repos/${owner}/${repo}/pulls/${number}/reviews?per_page=${PER_PAGE}`, signal);
  return reqArr(out, where)
    .filter(isObj)
    .filter((r) => isObj(r.user))
    .map((r) => ({ user: login(r.user, where), state: reqStr(r, 'state', where) }));
}

const VOTE: Record<string, string> = { APPROVED: 'aprovou', CHANGES_REQUESTED: 'pediu mudanças', COMMENTED: 'comentou' };

/**
 * Os revisores de um PR: quem foi pedido e ainda não revisou (sem voto) e a última revisão de cada pessoa. Um
 * comentário depois de aprovar não desfaz a aprovação; uma revisão dispensada volta a ficar sem voto. A revisão do
 * próprio autor (as respostas dele) não conta.
 */
export function githubReviewers(pr: Pick<Pr, 'author' | 'requested'>, reviews: Review[]): MrReviewer[] {
  const votes = new Map<string, { name: string; vote: string | null }>();
  for (const r of reviews) {
    if (same(r.user, pr.author) || r.state === 'PENDING') continue;
    const key = r.user.toLowerCase();
    const before = votes.get(key);
    if (r.state === 'COMMENTED' && before?.vote && before.vote !== VOTE.COMMENTED) continue;
    votes.set(key, { name: r.user, vote: r.state === 'DISMISSED' ? null : (VOTE[r.state] ?? r.state.toLowerCase()) });
  }
  // Pedido de novo depois de revisar: volta a estar esperando.
  for (const name of pr.requested) votes.set(name.toLowerCase(), { name, vote: null });
  return [...votes.values()].map((v) => ({ ...v, required: false }));
}

/**
 * As tasks do Jira que o PR cita (no título, na branch ou na descrição), pelas chaves dos espaços do site: "LOJA-12".
 * A que está guardada no quadro vira vínculo com o card; a que não está aponta para o Jira.
 */
export function jiraLinks(ctx: BoardCtx, jira: JiraConfig | undefined, pr: Pick<Pr, 'title' | 'head' | 'body'>): MrLink[] {
  if (!jira?.projects.length) return [];
  const re = new RegExp(`(?<![A-Za-z0-9])(${jira.projects.join('|')})-(\\d+)(?![A-Za-z0-9])`, 'gi');
  const keys = new Set<string>();
  for (const text of [pr.title, pr.head, pr.body ?? '']) for (const m of text.matchAll(re)) keys.add(`${m[1]!.toUpperCase()}-${m[2]}`);
  return [...keys].map((key) => {
    const card = ctx.db.get<{ id: string; title: string; type: string | null; source_state: string | null }>(
      "SELECT id, title, type, source_state FROM items WHERE source = 'jira' AND origin = ? AND ref = ?",
      jira.name,
      key,
    );
    return {
      itemId: card?.id ?? `jira:${jira.name}:key:${key}`,
      ref: key,
      title: card?.title ?? key,
      type: card?.type ?? null,
      state: card?.source_state ?? null,
      url: `https://${jira.site}/browse/${key}`,
    };
  });
}

function toRow(ctx: BoardCtx, cfg: GithubConfig, repo: string, pr: Pr, reviews: Review[], now: string): MergeRequestInsert {
  const me = cfg.me.login;
  const reviewers = githubReviewers(pr, reviews);
  const roles: MrRole[] = [];
  if (same(pr.author, me)) roles.push('author');
  if (reviewers.some((r) => same(r.name, me))) roles.push('reviewer');
  if (pr.assignees.some((a) => same(a, me))) roles.push('assignee');
  const status: MrStatus = pr.merged_at ? 'merged' : pr.state === 'closed' ? 'closed' : 'open';
  return {
    id: `github:${cfg.owner}:${pr.id}`,
    source: 'github',
    origin: cfg.owner,
    ref: `${repo}#${pr.number}`,
    title: pr.title,
    description: pr.body?.trim() || null,
    url: pr.html_url,
    project: `${cfg.owner}/${repo}`,
    repo,
    status,
    sourceState: pr.merged_at ? 'merged' : pr.state,
    draft: pr.draft,
    author: pr.author,
    roles,
    reviewers,
    sourceBranch: pr.head,
    targetBranch: pr.base,
    mergeStatus: status === 'open' ? pr.mergeable_state : null,
    mergeCommit: pr.merged_at ? pr.merge_commit_sha : null,
    headSha: pr.headSha,
    links: jiraLinks(
      ctx,
      ctx.config().jira.find((j) => j.name === cfg.jira),
      pr,
    ),
    createdAt: pr.created_at,
    updatedAt: pr.updated_at,
    closedAt: pr.merged_at ?? pr.closed_at ?? null,
    syncedAt: now,
  };
}

/** Um PR lido sozinho (com o estado de merge) e as revisões dele. */
async function readPr(ctx: BoardCtx, cfg: GithubConfig, repo: string, number: number, signal?: AbortSignal): Promise<MergeRequestInsert> {
  const [raw, reviews] = await Promise.all([api(ctx, `repos/${cfg.owner}/${repo}/pulls/${number}`, signal), reviewsOf(ctx, cfg.owner, repo, number, signal)]);
  return toRow(ctx, cfg, repo, parsePr(raw, `gh api ${cfg.owner}/${repo}/pulls/${number}`), reviews, ctx.now().toISOString());
}

/**
 * Os PRs de todos os repositórios da entrada: os abertos, todos, e os concluídos (mergeados ou fechados) nos últimos
 * `days` dias.
 */
export async function fetchGithubPrs(ctx: BoardCtx, cfg: GithubConfig, days: number, signal?: AbortSignal): Promise<MergeRequestInsert[]> {
  const since = new Date(ctx.now().getTime() - days * 86_400_000).toISOString().replace(/\.\d+Z$/, 'Z');
  const lists = await mapLimit(cfg.repos, 4, async (repo) => {
    const [open, done] = await Promise.all([listOpenPrs(ctx, cfg.owner, repo, signal), listDonePrs(ctx, cfg.owner, repo, since, signal)]);
    return { repo, prs: [...open, ...done] };
  });
  const all = lists.flatMap(({ repo, prs }) => prs.map((pr) => ({ repo, pr })));
  const now = ctx.now().toISOString();
  const rows = await mapLimit(all, 4, ({ repo, pr }) => (pr.state === 'open' ? readPr(ctx, cfg, repo, pr.number, signal) : Promise.resolve(toRow(ctx, cfg, repo, pr, [], now))));
  // Um PR concluído entre as duas listas pode vir nas duas: fica um só.
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

/** Um PR (repositório + número), para a checagem frequente dos abertos. */
export function fetchGithubPr(ctx: BoardCtx, cfg: GithubConfig, repo: string, number: number, signal?: AbortSignal): Promise<MergeRequestInsert> {
  return readPr(ctx, cfg, repo, number, signal);
}

// --- Comentários ---------------------------------------------------------------------------------------------------------

async function pages(ctx: BoardCtx, endpoint: string): Promise<Record<string, unknown>[]> {
  const all: Record<string, unknown>[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const batch = reqArr(await api(ctx, `${endpoint}?per_page=${PER_PAGE}&page=${page}`), `gh api ${endpoint}`).filter(isObj);
    all.push(...batch);
    if (batch.length < PER_PAGE) break;
  }
  return all;
}

/**
 * Os comentários de um PR (`project` = "dono/repo"): a conversa, os comentários de revisão (com arquivo e linha) e o
 * texto das revisões (com o voto), do mais antigo ao mais novo. Se a discussão foi resolvida o GitHub só diz pela API
 * GraphQL (POST), que o quadro não chama: fica sem situação.
 */
export async function fetchGithubComments(ctx: BoardCtx, project: string, number: number): Promise<SourceComment[]> {
  const base = `repos/${project}`;
  const [conversation, code, reviews] = await Promise.all([pages(ctx, `${base}/issues/${number}/comments`), pages(ctx, `${base}/pulls/${number}/comments`), pages(ctx, `${base}/pulls/${number}/reviews`)]);
  const author = (c: Record<string, unknown>) => asStrOrNull(asObj(c.user).login) ?? '?';
  const comments: SourceComment[] = [];
  for (const c of conversation) {
    const content = asStrOrNull(c.body);
    if (content?.trim()) comments.push({ author: author(c), at: reqStr(c, 'created_at', 'gh api issues/comments'), format: 'markdown', content, context: null, status: null });
  }
  for (const c of code) {
    const content = asStrOrNull(c.body);
    if (!content?.trim()) continue;
    const path = asStrOrNull(c.path);
    const line = asNum(c.line) ?? asNum(c.original_line);
    comments.push({ author: author(c), at: reqStr(c, 'created_at', 'gh api pulls/comments'), format: 'markdown', content, context: path ? `${path}${line ? `:${line}` : ''}` : null, status: null });
  }
  for (const r of reviews) {
    const content = asStrOrNull(r.body);
    const at = asStrOrNull(r.submitted_at);
    // Uma revisão sem texto é só o voto (já está nos revisores); a pendente ainda não foi enviada.
    if (!content?.trim() || !at) continue;
    const state = asStrOrNull(r.state) ?? '';
    comments.push({ author: author(r), at, format: 'markdown', content, context: null, status: state === 'COMMENTED' ? null : (VOTE[state] ?? null) });
  }
  return comments.sort((a, b) => a.at.localeCompare(b.at));
}

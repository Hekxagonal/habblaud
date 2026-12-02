// Fork (Board): meus merge requests do GitLab (autor, revisor ou atribuído) atualizados na janela, e as issues ligadas
// a cada um.
import type { MrLink, MrRole, MrStatus } from '../../../shared/board';
import type { GitlabHostConfig } from '../config';
import { asBool, asStrOrNull, isObj, type BoardCtx } from '../ctx';
import { shortProjectNames } from '../sources/gitlab';
import { mapLimit, optStr, reqArr, reqNum, reqObj, reqStr, type MergeRequestInsert } from './util';

const PER_PAGE = 100;
const MAX_PAGES = 5;

interface User {
  id: number;
  name: string;
  username: string;
}

interface Mr {
  id: number;
  iid: number;
  project_id: number;
  title: string;
  description: string | null;
  /** opened | merged | closed | locked */
  state: string;
  draft: boolean;
  created_at: string;
  updated_at: string;
  merged_at: string | null;
  closed_at: string | null;
  author: User;
  assignees: User[];
  reviewers: User[];
  source_branch: string;
  target_branch: string;
  detailed_merge_status: string | null;
  merge_commit_sha: string | null;
  squash_commit_sha: string | null;
  /** "grupo/projeto!12" */
  reference: string;
  web_url: string;
}

interface Issue {
  id: number;
  iid: number;
  title: string;
  state: string;
  web_url: string;
  issue_type?: string;
}

function parseUser(v: unknown, where: string): User {
  const o = reqObj(v, where);
  return { id: reqNum(o, 'id', where), name: reqStr(o, 'name', where), username: reqStr(o, 'username', where) };
}

const users = (v: unknown, where: string): User[] => (Array.isArray(v) ? v : []).filter(isObj).map((u) => parseUser(u, where));

function parseMr(v: unknown, where: string): Mr {
  const o = reqObj(v, where);
  return {
    id: reqNum(o, 'id', where),
    iid: reqNum(o, 'iid', where),
    project_id: reqNum(o, 'project_id', where),
    title: reqStr(o, 'title', where),
    description: asStrOrNull(o.description),
    state: reqStr(o, 'state', where),
    draft: asBool(o.draft),
    created_at: reqStr(o, 'created_at', where),
    updated_at: reqStr(o, 'updated_at', where),
    merged_at: asStrOrNull(o.merged_at),
    closed_at: asStrOrNull(o.closed_at),
    author: parseUser(o.author, `${where} (author)`),
    assignees: users(o.assignees, `${where} (assignees)`),
    reviewers: users(o.reviewers, `${where} (reviewers)`),
    source_branch: reqStr(o, 'source_branch', where),
    target_branch: reqStr(o, 'target_branch', where),
    detailed_merge_status: asStrOrNull(o.detailed_merge_status),
    merge_commit_sha: asStrOrNull(o.merge_commit_sha),
    squash_commit_sha: asStrOrNull(o.squash_commit_sha),
    reference: reqStr(reqObj(o.references, `${where} (references)`), 'full', `${where} (references)`),
    web_url: reqStr(o, 'web_url', where),
  };
}

function parseIssue(v: unknown, where: string): Issue {
  const o = reqObj(v, where);
  return {
    id: reqNum(o, 'id', where),
    iid: reqNum(o, 'iid', where),
    title: reqStr(o, 'title', where),
    state: reqStr(o, 'state', where),
    web_url: reqStr(o, 'web_url', where),
    issue_type: optStr(o.issue_type),
  };
}

const STATUS: Record<string, MrStatus> = { opened: 'open', merged: 'merged', closed: 'closed', locked: 'closed' };

async function fetchPages(ctx: BoardCtx, host: string, endpoint: string, signal?: AbortSignal): Promise<Mr[]> {
  const all: Mr[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const out = await ctx.cli.json('glab', ['api', '--hostname', host, `${endpoint}&per_page=${PER_PAGE}&page=${page}`], { signal });
    const batch = reqArr(out, 'glab api merge_requests').map((mr) => parseMr(mr, 'glab api merge_requests'));
    all.push(...batch);
    if (batch.length < PER_PAGE) break;
  }
  return all;
}

async function issues(ctx: BoardCtx, host: string, endpoint: string, signal?: AbortSignal): Promise<Issue[]> {
  const out = await ctx.cli.json('glab', ['api', '--hostname', host, endpoint], { signal });
  return reqArr(out, `glab api ${endpoint}`).map((i) => parseIssue(i, `glab api ${endpoint}`));
}

// ".../loja/web/-/issues/549" -> "web#549", como as refs do GitLab no quadro (closes_issues/related_issues não mandam
// `references`).
const issueRef = (issue: Issue) => {
  const project = issue.web_url.split('/-/')[0]!;
  return `${project.split('/').pop()}#${issue.iid}`;
};

// As issues que o MR fecha ou menciona, e a issue cujo número começa o nome da branch (o costume do GitLab:
// "549-ajusta-algo").
async function linkedIssues(ctx: BoardCtx, host: string, mr: Mr, signal?: AbortSignal): Promise<MrLink[]> {
  const base = `projects/${mr.project_id}/merge_requests/${mr.iid}`;
  const [closes, related] = await Promise.all([issues(ctx, host, `${base}/closes_issues`, signal), issues(ctx, host, `${base}/related_issues`, signal)]);
  const found = [...closes, ...related];

  const branchIid = /^(\d+)[-_]/.exec(mr.source_branch)?.[1];
  if (branchIid && !found.some((i) => i.iid === Number(branchIid))) {
    try {
      const endpoint = `projects/${mr.project_id}/issues/${branchIid}`;
      found.push(parseIssue(await ctx.cli.json('glab', ['api', '--hostname', host, endpoint], { signal }), `glab api ${endpoint}`));
    } catch {
      // Não existe essa issue no projeto: o número não era de uma issue.
    }
  }

  const byId = new Map(found.map((i) => [i.id, i]));
  return [...byId.values()].map((i) => {
    const type = i.issue_type ?? 'issue';
    return {
      itemId: `gitlab:${host}:${i.id}`,
      ref: issueRef(i),
      title: i.title,
      type: type.charAt(0).toUpperCase() + type.slice(1),
      state: i.state,
      url: i.web_url,
    };
  });
}

const projectPathOf = (mr: Mr) => mr.reference.slice(0, mr.reference.lastIndexOf('!'));

export async function fetchGitlabMrs(ctx: BoardCtx, cfg: GitlabHostConfig, days: number, signal?: AbortSignal): Promise<MergeRequestInsert[]> {
  const me = cfg.me.userId;
  const since = new Date(ctx.now().getTime() - days * 86_400_000).toISOString();
  const filter = `merge_requests?scope=all&state=all&updated_after=${since}`;
  const lists = await Promise.all([
    fetchPages(ctx, cfg.host, `${filter}&author_id=${me}`, signal),
    fetchPages(ctx, cfg.host, `${filter}&reviewer_id=${me}`, signal),
    fetchPages(ctx, cfg.host, `${filter}&assignee_id=${me}`, signal),
  ]);

  const byId = new Map<number, Mr>();
  for (const mr of lists.flat()) byId.set(mr.id, mr);
  const mrs = [...byId.values()];

  const links = await mapLimit(mrs, 4, (mr) => linkedIssues(ctx, cfg.host, mr, signal));
  const shortNames = shortProjectNames(mrs.map(projectPathOf));
  const now = ctx.now().toISOString();
  return mrs.map((mr, i) => {
    const project = projectPathOf(mr);
    return toRow(cfg, mr, links[i]!, shortNames.get(project) ?? project, now);
  });
}

/**
 * Um MR (caminho do projeto + iid), para a checagem frequente dos abertos. `repo` mantém o nome curto do projeto que o
 * sync completo escolheu.
 */
export async function fetchGitlabMr(ctx: BoardCtx, cfg: GitlabHostConfig, project: string, iid: number, repo: string, signal?: AbortSignal): Promise<MergeRequestInsert> {
  const endpoint = `projects/${encodeURIComponent(project)}/merge_requests/${iid}`;
  const mr = parseMr(await ctx.cli.json('glab', ['api', '--hostname', cfg.host, endpoint], { signal }), 'glab api merge_requests');
  return toRow(cfg, mr, await linkedIssues(ctx, cfg.host, mr, signal), repo, ctx.now().toISOString());
}

function toRow(cfg: GitlabHostConfig, mr: Mr, links: MrLink[], repo: string, now: string): MergeRequestInsert {
  const me = cfg.me.userId;
  const project = projectPathOf(mr);
  const roles: MrRole[] = [];
  if (mr.author.id === me) roles.push('author');
  if (mr.reviewers.some((r) => r.id === me)) roles.push('reviewer');
  if (mr.assignees.some((a) => a.id === me)) roles.push('assignee');
  return {
    id: `gitlab:${cfg.host}:${mr.id}`,
    source: 'gitlab',
    origin: cfg.host,
    ref: `${project.split('/').pop()}!${mr.iid}`,
    title: mr.title,
    description: mr.description?.trim() || null,
    url: mr.web_url,
    project,
    repo,
    status: STATUS[mr.state] ?? 'open',
    sourceState: mr.state,
    draft: mr.draft,
    author: mr.author.name,
    roles,
    reviewers: mr.reviewers.map((r) => ({ name: r.name, vote: null, required: false })),
    sourceBranch: mr.source_branch,
    targetBranch: mr.target_branch,
    mergeStatus: mr.detailed_merge_status,
    mergeCommit: mr.merge_commit_sha ?? mr.squash_commit_sha ?? null,
    links,
    createdAt: mr.created_at,
    updatedAt: mr.updated_at,
    closedAt: mr.merged_at ?? mr.closed_at ?? null,
    syncedAt: now,
  };
}

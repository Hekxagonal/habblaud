// Fork (Board): as issues de um host do GitLab, lidas com `glab api` (só GET) e normalizadas. O status e a prioridade
// saem das scoped labels que o host usa: os prefixos (`statusLabelPrefix`, `priorityLabelPrefix`) e o valor de cada
// prioridade (`priorityLabels`) ficam no board.json.
import type { NormalizedItem, Role, SourceResult } from '../../../shared/board';
import { CliError } from '../cli';
import type { GitlabHostConfig } from '../config';
import { asArr, asNum, asStr, isObj, type BoardCtx } from '../ctx';
import type { StatusMapper } from '../status';

const PER_PAGE = 100;
const MAX_PAGES = 20;

interface GitlabUser {
  id: number;
  username: string;
}

interface Issue {
  id: number;
  iid: number;
  title: string;
  state: string;
  labels: string[];
  webUrl: string;
  createdAt: string;
  updatedAt: string;
  issueType: string | null;
  author: GitlabUser;
  assignees: GitlabUser[];
  milestone: string | null;
  iteration: string | null;
  /** "grupo/sub/projeto#549" */
  reference: string;
  tasks: { count: number; completed: number } | null;
  raw: unknown;
}

function parseUser(v: unknown): GitlabUser | null {
  return isObj(v) && typeof v.id === 'number' && typeof v.username === 'string' ? { id: v.id, username: v.username } : null;
}

/**
 * Confere uma página de issues. Uma issue fora do formato derruba a consulta inteira: pular a issue faria o sync
 * marcar o card como sumido.
 */
function parseIssues(data: unknown, args: string[]): Issue[] {
  const bad = (why: string): never => {
    throw new CliError(`glab retornou JSON fora do formato esperado: ${why}`, 'glab', args);
  };
  if (!Array.isArray(data)) bad('a consulta não devolveu uma lista');
  return asArr(data).map((v, i) => {
    if (!isObj(v) || typeof v.id !== 'number' || typeof v.iid !== 'number') return bad(`issue ${i} sem id ou iid`);
    for (const field of ['title', 'state', 'web_url', 'created_at', 'updated_at']) {
      if (typeof v[field] !== 'string') bad(`issue ${v.id} sem ${field}`);
    }
    if (!Array.isArray(v.labels) || v.labels.some((l) => typeof l !== 'string')) bad(`issue ${v.id} sem labels`);
    const author = parseUser(v.author);
    if (!author) return bad(`issue ${v.id} sem author`);
    const reference = isObj(v.references) ? v.references.full : undefined;
    if (typeof reference !== 'string') return bad(`issue ${v.id} sem references.full`);
    const tcs = isObj(v.task_completion_status) ? v.task_completion_status : null;
    const count = tcs ? asNum(tcs.count) : null;
    const completed = tcs ? asNum(tcs.completed_count) : null;
    return {
      id: v.id,
      iid: v.iid,
      title: asStr(v.title),
      state: asStr(v.state),
      labels: v.labels as string[],
      webUrl: asStr(v.web_url),
      createdAt: asStr(v.created_at),
      updatedAt: asStr(v.updated_at),
      issueType: typeof v.issue_type === 'string' ? v.issue_type : null,
      author,
      assignees: asArr(v.assignees).flatMap((a) => parseUser(a) ?? []),
      milestone: isObj(v.milestone) && typeof v.milestone.title === 'string' ? v.milestone.title : null,
      iteration: isObj(v.iteration) && typeof v.iteration.title === 'string' ? v.iteration.title : null,
      reference,
      tasks: count !== null && completed !== null ? { count, completed } : null,
      raw: v,
    };
  });
}

// O `glab api --paginate` cola as listas uma na outra ("[...][...]"): a paginação é feita aqui.
async function fetchAllPages(ctx: BoardCtx, host: string, endpoint: string): Promise<Issue[]> {
  const all: Issue[] = [];
  for (let page = 1; page <= MAX_PAGES; page++) {
    const sep = endpoint.includes('?') ? '&' : '?';
    const args = ['api', '--hostname', host, `${endpoint}${sep}per_page=${PER_PAGE}&page=${page}`];
    const batch = parseIssues(await ctx.cli.json('glab', args), args);
    all.push(...batch);
    if (batch.length < PER_PAGE) break;
  }
  return all;
}

/** "grupo/sub/v2/frontend#549" -> o caminho sem o "#549". */
const projectPathOf = (issue: Issue): string => issue.reference.slice(0, issue.reference.lastIndexOf('#'));

/**
 * O menor fim do caminho (2 pedaços ou mais) que não se repete entre os projetos. Um pedaço de versão como "v2" nunca
 * abre o nome: "gestao/v2/frontend", não "v2/frontend".
 */
export function shortProjectNames(paths: string[]): Map<string, string> {
  const unique = [...new Set(paths)];
  const split = new Map(unique.map((p) => [p, p.split('/')]));
  const result = new Map<string, string>();

  for (const p of unique) {
    const segments = split.get(p)!;
    let n = Math.min(2, segments.length);
    const suffix = (k: number) => segments.slice(-k).join('/');
    const clashes = (k: number) => unique.some((other) => other !== p && split.get(other)!.slice(-k).join('/') === suffix(k));
    while (n < segments.length && (/^v\d+$/i.test(segments[segments.length - n]!) || clashes(n))) n++;
    result.set(p, suffix(n));
  }
  return result;
}

/** A primeira label que começa com o prefixo (sem diferenciar maiúsculas). */
const labelWithPrefix = (labels: string[], prefix: string | null): string | undefined => {
  const p = prefix?.trim().toLowerCase();
  return p ? labels.find((l) => l.toLowerCase().startsWith(p)) : undefined;
};

function normalize(issue: Issue, cfg: GitlabHostConfig, shortNames: Map<string, string>, mapStatus: StatusMapper): NormalizedItem {
  const project = projectPathOf(issue);
  const lastSegment = project.split('/').pop() ?? project;

  // O estado guardado é a label inteira ("Development::Em revisão"). Sem prefixo configurado: aberta ou fechada.
  const statusLabel = labelWithPrefix(issue.labels, cfg.statusLabelPrefix);
  const sourceState = issue.state === 'closed' ? 'closed' : (statusLabel ?? 'opened');
  const { status, mapped } = mapStatus('gitlab', sourceState);

  const priorityLabel = labelWithPrefix(issue.labels, cfg.priorityLabelPrefix);
  const priority = priorityLabel ? (cfg.priorityLabels[priorityLabel.slice(cfg.priorityLabelPrefix!.trim().length).trim().toLowerCase()] ?? null) : null;

  const roles: Role[] = [];
  if (issue.assignees.some((a) => a.id === cfg.me.userId)) roles.push('assignee');
  if (issue.author.id === cfg.me.userId) roles.push('author');

  const type = issue.issueType ?? 'issue';

  return {
    id: `gitlab:${cfg.host}:${issue.id}`,
    source: 'gitlab',
    origin: cfg.host,
    ref: `${lastSegment}#${issue.iid}`,
    title: issue.title,
    url: issue.webUrl,
    project,
    projectShort: shortNames.get(project) ?? project,
    roles,
    context: false,
    parentId: null,
    repoFolder: null,
    repoFolderSource: null,
    type: type.charAt(0).toUpperCase() + type.slice(1),
    sourceState,
    sourceStatus: status,
    sourceStatusMapped: mapped,
    priority,
    tags: issue.labels.filter((l) => l !== statusLabel && l !== priorityLabel),
    iteration: issue.milestone ?? issue.iteration ?? null,
    checklist: issue.tasks && issue.tasks.count > 0 ? { done: issue.tasks.completed, total: issue.tasks.count } : null,
    createdAt: issue.createdAt,
    updatedAt: issue.updatedAt,
    raw: issue.raw,
  };
}

export async function fetchGitlab(ctx: BoardCtx, cfg: GitlabHostConfig, doneWindowDays: number, mapStatus: StatusMapper): Promise<SourceResult> {
  const me = cfg.me.userId;
  const since = new Date(ctx.now().getTime() - doneWindowDays * 86_400_000).toISOString();

  const lists = await Promise.all([
    fetchAllPages(ctx, cfg.host, `issues?scope=all&assignee_id=${me}&state=opened`),
    fetchAllPages(ctx, cfg.host, `issues?scope=all&assignee_id=${me}&state=closed&updated_after=${since}`),
    fetchAllPages(ctx, cfg.host, `issues?scope=all&author_id=${me}&state=opened`),
  ]);

  // As três consultas se cruzam: fica uma cópia de cada issue.
  const byId = new Map<number, Issue>();
  for (const issue of lists.flat()) byId.set(issue.id, issue);
  const issues = [...byId.values()];

  const shortNames = shortProjectNames(issues.map(projectPathOf));
  return { source: 'gitlab', origin: cfg.host, items: issues.map((i) => normalize(i, cfg, shortNames, mapStatus)) };
}

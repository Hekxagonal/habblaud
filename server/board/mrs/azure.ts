// Fork (Board): meus pull requests do Azure DevOps (criados por mim ou em que sou revisor) com atividade na janela, e
// os work items ligados a cada um.
import type { MrLink, MrRole, MrStatus } from '../../../shared/board';
import type { AzureConfig } from '../config';
import { asBool, asNum, asObj, asStrOrNull, isObj, type BoardCtx } from '../ctx';
import { typePrefix } from '../sources/azure';
import { mapLimit, optStr, reqArr, reqNum, reqObj, reqStr, type MergeRequestInsert } from './util';

const TOP = 100;

interface Identity {
  displayName?: string;
  uniqueName?: string;
}

interface Pr {
  pullRequestId: number;
  title: string;
  description: string | null;
  /** active | completed | abandoned */
  status: string;
  isDraft: boolean;
  creationDate: string;
  closedDate: string | null;
  createdBy: Identity;
  reviewers: (Identity & { vote: number | null; isRequired: boolean })[];
  sourceRefName: string;
  targetRefName: string;
  mergeStatus: string | null;
  lastMergeCommit: string | null;
  repo: string;
  project: string;
}

const identity = (v: unknown): Identity => {
  const o = asObj(v);
  return { displayName: optStr(o.displayName), uniqueName: optStr(o.uniqueName) };
};

function parsePr(v: unknown, where: string): Pr {
  const o = reqObj(v, where);
  const repository = reqObj(o.repository, `${where} (repository)`);
  return {
    pullRequestId: reqNum(o, 'pullRequestId', where),
    title: reqStr(o, 'title', where),
    description: asStrOrNull(o.description),
    status: reqStr(o, 'status', where),
    isDraft: asBool(o.isDraft),
    creationDate: reqStr(o, 'creationDate', where),
    closedDate: asStrOrNull(o.closedDate),
    createdBy: identity(reqObj(o.createdBy, `${where} (createdBy)`)),
    reviewers: (Array.isArray(o.reviewers) ? o.reviewers : []).filter(isObj).map((r) => ({ ...identity(r), vote: asNum(r.vote), isRequired: asBool(r.isRequired) })),
    sourceRefName: reqStr(o, 'sourceRefName', where),
    targetRefName: reqStr(o, 'targetRefName', where),
    mergeStatus: asStrOrNull(o.mergeStatus),
    lastMergeCommit: asStrOrNull(asObj(o.lastMergeCommit).commitId),
    repo: reqStr(repository, 'name', `${where} (repository)`),
    project: reqStr(reqObj(repository.project, `${where} (repository.project)`), 'name', `${where} (repository.project)`),
  };
}

const STATUS: Record<string, MrStatus> = { active: 'open', completed: 'merged', abandoned: 'closed' };

// Votos do Azure: 10 aprovou, 5 aprovou com sugestões, -5 aguardando o autor, -10 rejeitou.
const VOTE: Record<number, string> = {
  10: 'aprovou',
  5: 'aprovou com sugestões',
  [-5]: 'aguardando autor',
  [-10]: 'rejeitou',
};

const branch = (ref: string) => ref.replace(/^refs\/heads\//, '');
const sameUser = (id: Identity | undefined, email: string) => id?.uniqueName?.toLowerCase() === email.toLowerCase();

async function listPrs(ctx: BoardCtx, cfg: AzureConfig, project: string, filter: '--creator' | '--reviewer', signal?: AbortSignal): Promise<Pr[]> {
  const out = await ctx.cli.json(
    'az',
    ['repos', 'pr', 'list', '--org', cfg.org, '--project', project, filter, cfg.me.email, '--status', 'all', '--top', String(TOP), '--output', 'json'],
    { timeoutMs: 60_000, signal },
  );
  return reqArr(out, 'az repos pr list').map((pr) => parsePr(pr, 'az repos pr list'));
}

async function linkedWorkItems(ctx: BoardCtx, cfg: AzureConfig, id: number, signal?: AbortSignal): Promise<MrLink[]> {
  const where = 'az repos pr work-item list';
  const out = await ctx.cli.json('az', ['repos', 'pr', 'work-item', 'list', '--org', cfg.org, '--id', String(id), '--output', 'json'], { signal });
  return reqArr(out, where).map((item) => {
    const wi = reqObj(item, where);
    const wiId = reqNum(wi, 'id', where);
    const fields = asObj(wi.fields);
    const type = optStr(fields['System.WorkItemType']) ?? null;
    return {
      itemId: `ado:${wiId}`,
      ref: `${type ? typePrefix(type, cfg.typePrefixes) : 'WI'}#${wiId}`,
      title: optStr(fields['System.Title']) ?? `Work item ${wiId}`,
      type,
      state: optStr(fields['System.State']) ?? null,
      url: `${cfg.org}/_workitems/edit/${wiId}`,
    };
  });
}

/** `projects`: os projetos do Azure de onde vêm os meus cards (o az pede um por chamada). */
export async function fetchAzureMrs(ctx: BoardCtx, cfg: AzureConfig, projects: string[], days: number, signal?: AbortSignal): Promise<MergeRequestInsert[]> {
  const since = ctx.now().getTime() - days * 86_400_000;
  // Uma lista por vez: foi em chamadas paralelas que o az trocou os acentos (ver cli.ts).
  const lists: Pr[][] = [];
  for (const p of projects) {
    lists.push(await listPrs(ctx, cfg, p, '--creator', signal));
    lists.push(await listPrs(ctx, cfg, p, '--reviewer', signal));
  }

  const byId = new Map<number, Pr>();
  for (const pr of lists.flat()) byId.set(pr.pullRequestId, pr);
  // Última atividade: quando fechou; se está aberto, quando foi criado.
  const prs = [...byId.values()].filter((pr) => Date.parse(pr.closedDate ?? pr.creationDate) >= since);

  const links = await mapLimit(prs, 4, (pr) => linkedWorkItems(ctx, cfg, pr.pullRequestId, signal));
  const now = ctx.now().toISOString();
  return prs.map((pr, i) => toRow(cfg, pr, links[i]!, now));
}

/** Um PR pelo id, para a checagem frequente dos abertos (sem lista, sem projeto). */
export async function fetchAzurePr(ctx: BoardCtx, cfg: AzureConfig, id: number, signal?: AbortSignal): Promise<MergeRequestInsert> {
  const out = await ctx.cli.json('az', ['repos', 'pr', 'show', '--org', cfg.org, '--id', String(id), '--output', 'json'], { signal });
  const pr = parsePr(out, 'az repos pr show');
  return toRow(cfg, pr, await linkedWorkItems(ctx, cfg, id, signal), ctx.now().toISOString());
}

function toRow(cfg: AzureConfig, pr: Pr, links: MrLink[], now: string): MergeRequestInsert {
  const roles: MrRole[] = [];
  if (sameUser(pr.createdBy, cfg.me.email)) roles.push('author');
  if (pr.reviewers.some((r) => sameUser(r, cfg.me.email))) roles.push('reviewer');
  return {
    id: `azure:${cfg.orgName}:${pr.pullRequestId}`,
    source: 'azure',
    origin: cfg.orgName,
    ref: `${pr.repo}!${pr.pullRequestId}`,
    title: pr.title,
    description: pr.description?.trim() || null,
    url: `${cfg.org}/${encodeURIComponent(pr.project)}/_git/${encodeURIComponent(pr.repo)}/pullrequest/${pr.pullRequestId}`,
    project: pr.project,
    repo: pr.repo,
    status: STATUS[pr.status] ?? 'open',
    sourceState: pr.status,
    draft: pr.isDraft,
    author: pr.createdBy.displayName ?? pr.createdBy.uniqueName ?? '?',
    roles,
    reviewers: pr.reviewers.map((r) => ({
      name: r.displayName ?? r.uniqueName ?? '?',
      vote: r.vote ? (VOTE[r.vote] ?? String(r.vote)) : null,
      required: r.isRequired,
    })),
    sourceBranch: branch(pr.sourceRefName),
    targetBranch: branch(pr.targetRefName),
    mergeStatus: pr.mergeStatus,
    mergeCommit: pr.status === 'completed' ? pr.lastMergeCommit : null,
    links,
    createdAt: pr.creationDate,
    updatedAt: pr.closedDate ?? pr.creationDate,
    closedAt: pr.closedDate,
    syncedAt: now,
  };
}

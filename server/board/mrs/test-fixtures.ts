// Fork (Board): dados de mentira para os testes dos MRs/PRs. Tudo aqui é inventado: a organização "acme", o projeto
// "Loja", os repositórios "loja-web" e "loja-api", Ana Souza (eu) e Bruno Lima, e o host gitlab.example.com.
import type { Cli } from '../cli';
import { createTestCtx, type TestCtx } from '../test-ctx';
import { insertMr, type MergeRequestInsert } from './util';

export const NOW = new Date('2026-12-01T12:00:00.000Z');
export const HOST = 'gitlab.example.com';
export const ORG = 'https://dev.azure.com/acme';
export const ME_EMAIL = 'ana.souza@acme.example';
export const ME_GITLAB_ID = 7;

export const CONFIG = {
  mergeRequestDays: 30,
  azure: { org: ORG, me: { name: 'Ana Souza', user: 'ana.souza', email: ME_EMAIL } },
  gitlab: [{ host: HOST, me: { name: 'Ana Souza', userId: ME_GITLAB_ID, username: 'ana.souza', email: ME_EMAIL } }],
};

export const ANA = { displayName: 'Ana Souza', uniqueName: ME_EMAIL };
export const BRUNO = { displayName: 'Bruno Lima', uniqueName: 'bruno.lima@acme.example' };
export const ANA_GL = { id: ME_GITLAB_ID, name: 'Ana Souza', username: 'ana.souza' };
export const BRUNO_GL = { id: 8, name: 'Bruno Lima', username: 'bruno.lima' };

/** Responde no lugar da CLI com um valor (vira JSON) ou lançando. undefined = comando que o teste não esperava. */
export type FakeCli = (cli: Cli, args: string[]) => unknown;

export function mrCtx(cli?: FakeCli, config: unknown = CONFIG): TestCtx {
  return createTestCtx({
    config,
    now: NOW,
    cli: async (name, args) => {
      const out = await cli?.(name, args);
      if (out === undefined) throw new Error(`comando inesperado no teste: ${name} ${args.join(' ')}`);
      return JSON.stringify(out);
    },
  });
}

/** O valor de uma flag ("--id" -> "101"). */
export const flag = (args: string[], name: string): string | undefined => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};

/** O endpoint de um `glab api --hostname <host> <endpoint>`. */
export const endpointOf = (args: string[]): string => args[3] ?? '';

const startsWith = (args: string[], prefix: string[]) => prefix.every((p, i) => args[i] === p);
export const isPrList = (args: string[]) => startsWith(args, ['repos', 'pr', 'list']);
export const isPrShow = (args: string[]) => startsWith(args, ['repos', 'pr', 'show']);
export const isPrWorkItems = (args: string[]) => startsWith(args, ['repos', 'pr', 'work-item', 'list']);
export const isPrThreads = (args: string[]) => startsWith(args, ['devops', 'invoke']);

/** Um PR como o `az repos pr list/show` devolve (só os campos lidos). */
export function azurePr(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    pullRequestId: 101,
    title: 'Ajusta o total do carrinho',
    description: '  Corrige o arredondamento do total.  ',
    status: 'active',
    isDraft: false,
    creationDate: '2026-11-20T10:00:00.000Z',
    closedDate: null,
    createdBy: ANA,
    reviewers: [{ ...BRUNO, vote: 10, isRequired: true }],
    sourceRefName: 'refs/heads/feature/carrinho',
    targetRefName: 'refs/heads/develop',
    mergeStatus: 'succeeded',
    lastMergeCommit: { commitId: 'a1b2c3' },
    repository: { name: 'loja-web', project: { name: 'Loja' } },
    ...over,
  };
}

/** Um work item como o `az repos pr work-item list` devolve. */
export const workItem = (id: number, type: string | undefined, title: string, state = 'Active') => ({
  id,
  fields: { 'System.Title': title, ...(type ? { 'System.WorkItemType': type } : {}), 'System.State': state },
});

/** Um MR como o `glab api merge_requests` devolve (só os campos lidos). */
export function gitlabMr(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 5001,
    iid: 12,
    project_id: 30,
    title: 'Corrige o cálculo do frete',
    description: 'Fecha a issue do frete.',
    state: 'opened',
    draft: false,
    created_at: '2026-11-25T09:00:00.000Z',
    updated_at: '2026-11-28T15:30:00.000Z',
    merged_at: null,
    closed_at: null,
    author: ANA_GL,
    assignees: [],
    reviewers: [BRUNO_GL],
    source_branch: 'corrige-frete',
    target_branch: 'main',
    detailed_merge_status: 'mergeable',
    merge_commit_sha: null,
    squash_commit_sha: null,
    references: { full: 'acme/loja/loja-api!12' },
    web_url: `https://${HOST}/acme/loja/loja-api/-/merge_requests/12`,
    ...over,
  };
}

/** Uma issue como o `glab api …/closes_issues` devolve. */
export const gitlabIssue = (id: number, iid: number, title: string, over: Record<string, unknown> = {}) => ({
  id,
  iid,
  title,
  state: 'opened',
  web_url: `https://${HOST}/acme/loja/loja-api/-/issues/${iid}`,
  issue_type: 'issue',
  ...over,
});

/** Um MR já guardado (linha de `merge_requests`). */
export function storedMr(over: Partial<MergeRequestInsert> = {}): MergeRequestInsert {
  return {
    id: 'azure:acme:101',
    source: 'azure',
    origin: 'acme',
    ref: 'loja-web!101',
    title: 'Ajusta o total do carrinho',
    description: null,
    url: `${ORG}/Loja/_git/loja-web/pullrequest/101`,
    project: 'Loja',
    repo: 'loja-web',
    status: 'open',
    sourceState: 'active',
    draft: false,
    author: 'Ana Souza',
    roles: ['author'],
    reviewers: [],
    sourceBranch: 'feature/carrinho',
    targetBranch: 'develop',
    mergeStatus: null,
    links: [],
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
    closedAt: null,
    syncedAt: '2026-11-30T08:00:00.000Z',
    mergeCommit: null,
    ...over,
  };
}

export function seedMr(ctx: TestCtx, over: Partial<MergeRequestInsert> = {}): MergeRequestInsert {
  const mr = storedMr(over);
  insertMr(ctx.db, mr);
  return mr;
}

/** Um MR do GitLab já guardado. */
export const storedGitlabMr = (over: Partial<MergeRequestInsert> = {}): Partial<MergeRequestInsert> => ({
  id: `gitlab:${HOST}:5001`,
  source: 'gitlab',
  origin: HOST,
  ref: 'loja-api!12',
  title: 'Corrige o cálculo do frete',
  url: `https://${HOST}/acme/loja/loja-api/-/merge_requests/12`,
  project: 'acme/loja/loja-api',
  repo: 'loja/loja-api',
  sourceState: 'opened',
  sourceBranch: 'corrige-frete',
  targetBranch: 'main',
  createdAt: '2026-11-25T09:00:00.000Z',
  updatedAt: '2026-11-28T15:30:00.000Z',
  ...over,
});

/** Um card guardado no quadro (linha mínima de `items`). */
export function seedItem(ctx: TestCtx, item: { id: string; source: 'azure' | 'gitlab'; ref: string; title: string; project: string; origin?: string }): void {
  ctx.db.run(
    `INSERT INTO items (id, source, origin, ref, title, url, project, project_short, roles, type, source_state, source_status, source_status_mapped, tags,
       created_at, updated_at, first_seen_at, synced_at)
     VALUES (?, ?, ?, ?, ?, '', ?, ?, '[]', 'Task', 'Active', 'doing', 1, '[]', ?, ?, ?, ?)`,
    item.id,
    item.source,
    item.origin ?? (item.source === 'azure' ? 'acme' : HOST),
    item.ref,
    item.title,
    item.project,
    item.project,
    NOW.toISOString(),
    NOW.toISOString(),
    NOW.toISOString(),
    NOW.toISOString(),
  );
}

export const mrRows = (ctx: TestCtx) => ctx.db.all<{ id: string; status: string; title: string; origin: string }>('SELECT id, status, title, origin FROM merge_requests ORDER BY id');

/** Uma promessa que o teste resolve quando quiser (para simular a CLI demorando). */
export function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (err: unknown) => void } {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

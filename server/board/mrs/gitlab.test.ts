// Fork (Board): os MRs do GitLab viram linhas de `merge_requests`: meu papel (autor, revisor, atribuído), o status, as
// issues ligadas (as que o MR fecha, as que menciona e a do número no começo da branch) e a paginação.
import { describe, expect, it } from 'vitest';
import { parseBoardConfig } from '../config';
import { fetchGitlabMr, fetchGitlabMrs } from './gitlab';
import { ANA_GL, BRUNO_GL, CONFIG, endpointOf, gitlabIssue, gitlabMr, HOST, mrCtx, NOW, type FakeCli } from './test-fixtures';

const host = parseBoardConfig(CONFIG).gitlab[0]!;

interface Lists {
  author?: unknown[];
  reviewer?: unknown[];
  assignee?: unknown[];
}

/** Responde as três listas (uma página só) e, para o resto, o que `other` disser (padrão: nenhuma issue). */
const cliWith = (lists: Lists, other: (endpoint: string) => unknown = () => []): FakeCli => (cli, args) => {
  if (cli !== 'glab') return undefined;
  const endpoint = endpointOf(args);
  if (endpoint.startsWith('merge_requests?')) {
    const page = Number(/[?&]page=(\d+)/.exec(endpoint)?.[1]);
    if (page !== 1) return [];
    if (endpoint.includes('&author_id=')) return lists.author ?? [];
    if (endpoint.includes('&reviewer_id=')) return lists.reviewer ?? [];
    if (endpoint.includes('&assignee_id=')) return lists.assignee ?? [];
  }
  return other(endpoint);
};

describe('fetchGitlabMrs', () => {
  it('normaliza um MR aberto: id, ref, projeto, nome curto, autor, revisores e datas', async () => {
    const ctx = mrCtx(cliWith({ author: [gitlabMr()] }));
    const [mr] = await fetchGitlabMrs(ctx, host, 30);
    expect(mr).toEqual({
      id: `gitlab:${HOST}:5001`,
      source: 'gitlab',
      origin: HOST,
      ref: 'loja-api!12',
      title: 'Corrige o cálculo do frete',
      description: 'Fecha a issue do frete.',
      url: `https://${HOST}/acme/loja/loja-api/-/merge_requests/12`,
      project: 'acme/loja/loja-api',
      repo: 'loja/loja-api',
      status: 'open',
      sourceState: 'opened',
      draft: false,
      author: 'Ana Souza',
      roles: ['author'],
      reviewers: [{ name: 'Bruno Lima', vote: null, required: false }],
      sourceBranch: 'corrige-frete',
      targetBranch: 'main',
      mergeStatus: 'mergeable',
      mergeCommit: null,
      links: [],
      createdAt: '2026-11-25T09:00:00.000Z',
      updatedAt: '2026-11-28T15:30:00.000Z',
      closedAt: null,
      syncedAt: NOW.toISOString(),
    });
  });

  it('pede os MRs atualizados na janela, onde sou autor, revisor ou atribuído, só com leitura', async () => {
    const ctx = mrCtx(cliWith({}));
    await fetchGitlabMrs(ctx, host, 30);
    const since = '2026-11-01T12:00:00.000Z';
    expect(ctx.calls.map((c) => endpointOf(c.args)).sort()).toEqual([
      `merge_requests?scope=all&state=all&updated_after=${since}&assignee_id=7&per_page=100&page=1`,
      `merge_requests?scope=all&state=all&updated_after=${since}&author_id=7&per_page=100&page=1`,
      `merge_requests?scope=all&state=all&updated_after=${since}&reviewer_id=7&per_page=100&page=1`,
    ]);
    for (const c of ctx.calls) expect(c.args.slice(0, 3)).toEqual(['api', '--hostname', HOST]);
  });

  it('dá os papéis: autor, revisor, atribuído, e junta as listas sem repetir', async () => {
    const mine = gitlabMr({ id: 1, iid: 1, references: { full: 'acme/loja/loja-api!1' } });
    const review = gitlabMr({ id: 2, iid: 2, author: BRUNO_GL, reviewers: [ANA_GL], references: { full: 'acme/loja/loja-api!2' } });
    const assigned = gitlabMr({ id: 3, iid: 3, author: BRUNO_GL, reviewers: [], assignees: [ANA_GL], references: { full: 'acme/loja/loja-api!3' } });
    const all = gitlabMr({ id: 4, iid: 4, reviewers: [ANA_GL, BRUNO_GL], assignees: [ANA_GL], references: { full: 'acme/loja/loja-api!4' } });
    const ctx = mrCtx(cliWith({ author: [mine, all], reviewer: [review, all], assignee: [assigned, all] }));
    const mrs = await fetchGitlabMrs(ctx, host, 30);
    expect(mrs.map((m) => [m.ref, m.author, m.roles])).toEqual([
      ['loja-api!1', 'Ana Souza', ['author']],
      ['loja-api!4', 'Ana Souza', ['author', 'reviewer', 'assignee']],
      ['loja-api!2', 'Bruno Lima', ['reviewer']],
      ['loja-api!3', 'Bruno Lima', ['assignee']],
    ]);
  });

  it('mapeia o status, a data de fechamento, o rascunho e o commit do merge', async () => {
    const ctx = mrCtx(
      cliWith({
        author: [
          gitlabMr({ id: 1, state: 'opened', draft: true }),
          gitlabMr({ id: 2, state: 'merged', merged_at: '2026-11-29T10:00:00.000Z', closed_at: null, merge_commit_sha: 'aaa111', squash_commit_sha: 'bbb222' }),
          gitlabMr({ id: 3, state: 'merged', merged_at: '2026-11-29T11:00:00.000Z', merge_commit_sha: null, squash_commit_sha: 'bbb222' }),
          gitlabMr({ id: 4, state: 'closed', closed_at: '2026-11-29T12:00:00.000Z', description: '  ' }),
          gitlabMr({ id: 5, state: 'locked' }),
          gitlabMr({ id: 6, state: 'outro' }),
        ],
      }),
    );
    const mrs = await fetchGitlabMrs(ctx, host, 30);
    expect(mrs.map((m) => [m.status, m.sourceState, m.draft, m.closedAt, m.mergeCommit])).toEqual([
      ['open', 'opened', true, null, null],
      ['merged', 'merged', false, '2026-11-29T10:00:00.000Z', 'aaa111'],
      ['merged', 'merged', false, '2026-11-29T11:00:00.000Z', 'bbb222'],
      ['closed', 'closed', false, '2026-11-29T12:00:00.000Z', null],
      ['closed', 'locked', false, null, null],
      ['open', 'outro', false, null, null],
    ]);
    expect(mrs[3]!.description).toBeNull();
  });

  it('liga as issues que o MR fecha e as que menciona, sem repetir, com a ref do projeto da issue', async () => {
    const closes = [gitlabIssue(900, 549, 'Frete errado no carrinho')];
    const related = [
      gitlabIssue(900, 549, 'Frete errado no carrinho'),
      gitlabIssue(901, 77, 'Tabela de frete', { state: 'closed', issue_type: 'incident', web_url: `https://${HOST}/acme/loja/loja-web/-/issues/77` }),
      gitlabIssue(902, 78, 'Sem tipo', { issue_type: undefined }),
    ];
    const ctx = mrCtx(cliWith({ author: [gitlabMr()] }, (endpoint) => (endpoint.endsWith('/closes_issues') ? closes : endpoint.endsWith('/related_issues') ? related : undefined)));
    const [mr] = await fetchGitlabMrs(ctx, host, 30);
    expect(mr!.links).toEqual([
      { itemId: `gitlab:${HOST}:900`, ref: 'loja-api#549', title: 'Frete errado no carrinho', type: 'Issue', state: 'opened', url: `https://${HOST}/acme/loja/loja-api/-/issues/549` },
      { itemId: `gitlab:${HOST}:901`, ref: 'loja-web#77', title: 'Tabela de frete', type: 'Incident', state: 'closed', url: `https://${HOST}/acme/loja/loja-web/-/issues/77` },
      { itemId: `gitlab:${HOST}:902`, ref: 'loja-api#78', title: 'Sem tipo', type: 'Issue', state: 'opened', url: `https://${HOST}/acme/loja/loja-api/-/issues/78` },
    ]);
    const asked = ctx.calls.map((c) => endpointOf(c.args)).filter((e) => e.startsWith('projects/'));
    expect(asked.sort()).toEqual(['projects/30/merge_requests/12/closes_issues', 'projects/30/merge_requests/12/related_issues']);
  });

  it('liga a issue do número que começa a branch, quando ela existe no projeto', async () => {
    const byBranch = (endpoint: string) => {
      if (endpoint === 'projects/30/issues/549') return gitlabIssue(900, 549, 'Frete errado no carrinho');
      if (endpoint === 'projects/30/issues/12') throw new Error('glab saiu com código 1: 404 Not Found');
      return [];
    };
    const ctx = mrCtx(
      cliWith(
        {
          author: [
            gitlabMr({ id: 1, source_branch: '549-corrige-frete' }),
            // O número não é de uma issue: fica sem link, sem erro.
            gitlabMr({ id: 2, source_branch: '12_ajuste' }),
            // Número no meio do nome não conta.
            gitlabMr({ id: 3, source_branch: 'ajuste-549' }),
          ],
        },
        byBranch,
      ),
    );
    const mrs = await fetchGitlabMrs(ctx, host, 30);
    expect(mrs.map((m) => m.links.map((l) => l.ref))).toEqual([['loja-api#549'], [], []]);
    expect(ctx.calls.map((c) => endpointOf(c.args)).filter((e) => e.includes('/issues/')).sort()).toEqual(['projects/30/issues/12', 'projects/30/issues/549']);
  });

  it('não busca a issue da branch quando o MR já a fecha', async () => {
    const ctx = mrCtx(cliWith({ author: [gitlabMr({ source_branch: '549-corrige-frete' })] }, (endpoint) => (endpoint.endsWith('/closes_issues') ? [gitlabIssue(900, 549, 'Frete errado')] : [])));
    const [mr] = await fetchGitlabMrs(ctx, host, 30);
    expect(mr!.links.map((l) => l.itemId)).toEqual([`gitlab:${HOST}:900`]);
    expect(ctx.calls.some((c) => endpointOf(c.args).includes('/issues/549'))).toBe(false);
  });

  it('segue as páginas enquanto elas vêm cheias, até o limite de 5', async () => {
    const pageOf = (endpoint: string) => Number(/[?&]page=(\d+)/.exec(endpoint)?.[1]);
    const full = (page: number) => Array.from({ length: 100 }, (_, i) => gitlabMr({ id: page * 1000 + i, iid: page * 1000 + i, references: { full: `acme/loja/loja-api!${page * 1000 + i}` } }));
    const ctx = mrCtx((_cli, args) => {
      const endpoint = endpointOf(args);
      if (!endpoint.startsWith('merge_requests?')) return [];
      // Autor: duas páginas (100 + 1). Revisor: sempre cheia (para no limite). Atribuído: vazia.
      if (endpoint.includes('&author_id=')) return pageOf(endpoint) === 1 ? full(1) : [gitlabMr({ id: 9, iid: 9, references: { full: 'acme/loja/loja-api!9' } })];
      if (endpoint.includes('&reviewer_id=')) return full(10 + pageOf(endpoint));
      return [];
    });
    const mrs = await fetchGitlabMrs(ctx, host, 30);
    const pages = (who: string) => ctx.calls.map((c) => endpointOf(c.args)).filter((e) => e.includes(`&${who}_id=`)).map(pageOf);
    expect(pages('author')).toEqual([1, 2]);
    expect(pages('reviewer')).toEqual([1, 2, 3, 4, 5]);
    expect(pages('assignee')).toEqual([1]);
    expect(mrs).toHaveLength(100 + 1 + 500);
  });

  it('escolhe o nome curto que diferencia projetos com o mesmo final', async () => {
    const ctx = mrCtx(
      cliWith({
        author: [
          gitlabMr({ id: 1, iid: 1, references: { full: 'acme/loja/loja-api!1' } }),
          gitlabMr({ id: 2, iid: 2, references: { full: 'acme/outra/loja/loja-api!2' } }),
          gitlabMr({ id: 3, iid: 3, references: { full: 'acme/loja/loja-web!3' } }),
        ],
      }),
    );
    const mrs = await fetchGitlabMrs(ctx, host, 30);
    expect(mrs.map((m) => [m.project, m.repo, m.ref])).toEqual([
      ['acme/loja/loja-api', 'acme/loja/loja-api', 'loja-api!1'],
      ['acme/outra/loja/loja-api', 'outra/loja/loja-api', 'loja-api!2'],
      ['acme/loja/loja-web', 'loja/loja-web', 'loja-web!3'],
    ]);
  });

  it('recusa uma resposta fora do formato, dizendo o campo', async () => {
    const semAutor = gitlabMr();
    delete semAutor.author;
    await expect(fetchGitlabMrs(mrCtx(cliWith({ author: [semAutor] })), host, 30)).rejects.toThrow(/author/);
    await expect(fetchGitlabMrs(mrCtx(cliWith({ author: { message: '401 Unauthorized' } as unknown as unknown[] })), host, 30)).rejects.toThrow(/não é uma lista/);
  });
});

describe('fetchGitlabMr', () => {
  it('lê um MR pelo caminho do projeto e iid, mantendo o nome curto que veio', async () => {
    const ctx = mrCtx((_cli, args) => {
      const endpoint = endpointOf(args);
      if (endpoint === 'projects/acme%2Floja%2Floja-api/merge_requests/12') return gitlabMr({ state: 'merged', merged_at: '2026-12-01T11:00:00.000Z', merge_commit_sha: 'aaa111' });
      if (endpoint.endsWith('/closes_issues')) return [gitlabIssue(900, 549, 'Frete errado')];
      if (endpoint.endsWith('/related_issues')) return [];
      return undefined;
    });
    const mr = await fetchGitlabMr(ctx, host, 'acme/loja/loja-api', 12, 'loja/loja-api');
    expect(mr).toMatchObject({ id: `gitlab:${HOST}:5001`, repo: 'loja/loja-api', status: 'merged', closedAt: '2026-12-01T11:00:00.000Z', mergeCommit: 'aaa111', syncedAt: NOW.toISOString() });
    expect(mr.links.map((l) => l.ref)).toEqual(['loja-api#549']);
  });
});

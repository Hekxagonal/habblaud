// Fork (Board): os PRs do GitHub viram linhas de `merge_requests`: os abertos (todos) e os concluídos na janela, o
// estado de merge e os votos (só dos abertos), o meu papel e as tasks do Jira citadas no PR.
import { describe, expect, it } from 'vitest';
import { parseBoardConfig } from '../config';
import { insertItem } from '../test-items';
import { getMrComments } from './comments';
import { fetchGithubComments, fetchGithubPr, fetchGithubPrs, githubReviewers } from './github';
import { listMergeRequests, runPendingMrSync, syncMergeRequests } from './sync';
import { mrCtx, NOW, type FakeCli } from './test-fixtures';

const CONFIG = {
  mergeRequestDays: 30,
  jira: [{ name: 'acme', site: 'acme.atlassian.net', authEmail: 'robo@acme.example', me: { accountId: 'a1' }, projects: ['LOJA'] }],
  github: [{ name: 'acme', owner: 'acme', me: { login: 'ana-souza' }, repos: ['loja-web', 'loja-api'], jira: 'acme' }],
};
const account = parseBoardConfig(CONFIG).github[0]!;

/** Um PR como `repos/<dono>/<repo>/pulls` devolve (só os campos lidos). */
function githubPr(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 9001,
    number: 12,
    title: 'Corrige o cálculo do frete',
    body: '  Fecha a task do frete.  ',
    state: 'open',
    draft: false,
    created_at: '2026-11-25T09:00:00Z',
    updated_at: '2026-11-28T15:30:00Z',
    merged_at: null,
    closed_at: null,
    user: { login: 'ana-souza' },
    assignees: [],
    requested_reviewers: [{ login: 'bruno-lima' }],
    head: { ref: 'corrige-frete' },
    base: { ref: 'main' },
    merge_commit_sha: 'abc123',
    html_url: 'https://github.com/acme/loja-web/pull/12',
    ...over,
  };
}

interface Repo {
  list?: unknown[];
  /** PR por número: a leitura de um só (com o `mergeable_state`). */
  one?: Record<number, unknown>;
  reviews?: Record<number, unknown[]>;
}

const cliWith = (repos: Record<string, Repo>): FakeCli => (cli, args) => {
  if (cli !== 'gh') return undefined;
  const m = /^repos\/acme\/([^/]+)\/pulls(?:\/(\d+))?(\/reviews)?(?:\?(.*))?$/.exec(args[1] ?? '');
  if (!m) return undefined;
  const repo = repos[m[1]!] ?? {};
  // A lista dos abertos e a dos concluídos saem da mesma `list`, pelo `state` pedido.
  if (!m[2]) {
    if (!/[?&]page=1(?:&|$)/.test(m[4] ?? '')) return [];
    const state = /(?:^|&)state=(\w+)/.exec(m[4] ?? '')?.[1];
    return (repo.list ?? []).filter((pr) => (pr as { state?: string }).state === state);
  }
  if (m[3]) return repo.reviews?.[Number(m[2])] ?? [];
  return repo.one?.[Number(m[2])];
};

describe('fetchGithubPrs', () => {
  it('normaliza um PR aberto: id, ref, projeto, papel, revisores, estado de merge e datas', async () => {
    const pr = githubPr();
    const ctx = mrCtx(cliWith({ 'loja-web': { list: [pr], one: { 12: { ...pr, mergeable_state: 'clean' } } } }), CONFIG);
    const [mr] = await fetchGithubPrs(ctx, account, 30);
    expect(mr).toEqual({
      id: 'github:acme:9001',
      source: 'github',
      origin: 'acme',
      ref: 'loja-web#12',
      title: 'Corrige o cálculo do frete',
      description: 'Fecha a task do frete.',
      url: 'https://github.com/acme/loja-web/pull/12',
      project: 'acme/loja-web',
      repo: 'loja-web',
      status: 'open',
      sourceState: 'open',
      draft: false,
      author: 'ana-souza',
      roles: ['author'],
      reviewers: [{ name: 'bruno-lima', vote: null, required: false }],
      sourceBranch: 'corrige-frete',
      targetBranch: 'main',
      mergeStatus: 'clean',
      mergeCommit: null,
      headSha: null,
      links: [],
      createdAt: '2026-11-25T09:00:00Z',
      updatedAt: '2026-11-28T15:30:00Z',
      closedAt: null,
      syncedAt: NOW.toISOString(),
    });
  });

  it('mergeado e fechado: status, commit do merge e data; não lê o PR nem as revisões de novo', async () => {
    const merged = githubPr({ id: 1, number: 1, state: 'closed', merged_at: '2026-11-29T10:00:00Z', closed_at: '2026-11-29T10:00:00Z' });
    const closed = githubPr({ id: 2, number: 2, state: 'closed', closed_at: '2026-11-27T10:00:00Z' });
    const ctx = mrCtx(cliWith({ 'loja-api': { list: [merged, closed] } }), CONFIG);
    const mrs = await fetchGithubPrs(ctx, account, 30);
    expect(mrs.map((m) => [m.ref, m.status, m.sourceState, m.mergeCommit, m.closedAt, m.mergeStatus])).toEqual([
      ['loja-api#1', 'merged', 'merged', 'abc123', '2026-11-29T10:00:00Z', null],
      ['loja-api#2', 'closed', 'closed', null, '2026-11-27T10:00:00Z', null],
    ]);
    expect(ctx.calls.map((c) => c.args[1]).sort()).toEqual([
      'repos/acme/loja-api/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=1',
      'repos/acme/loja-api/pulls?state=open&sort=updated&direction=desc&per_page=100&page=1',
      'repos/acme/loja-web/pulls?state=closed&sort=updated&direction=desc&per_page=100&page=1',
      'repos/acme/loja-web/pulls?state=open&sort=updated&direction=desc&per_page=100&page=1',
    ]);
  });

  it('os abertos entram todos, por mais antigos; os concluídos, só os mergeados ou fechados na janela', async () => {
    const staleOpen = githubPr({ id: 1, number: 1, created_at: '2026-06-01T00:00:00Z', updated_at: '2026-06-02T00:00:00Z' });
    const mergedInWindow = githubPr({ id: 2, number: 2, state: 'closed', merged_at: '2026-11-02T00:00:00Z', closed_at: '2026-11-02T00:00:00Z', updated_at: '2026-11-02T00:00:00Z' });
    // Fechado há dois meses, com um comentário de ontem: a atividade nova não o traz de volta.
    const closedLongAgo = githubPr({ id: 3, number: 3, state: 'closed', closed_at: '2026-10-01T00:00:00Z', updated_at: '2026-11-30T00:00:00Z' });
    const mergedBefore = githubPr({ id: 4, number: 4, state: 'closed', merged_at: '2026-10-31T00:00:00Z', closed_at: '2026-10-31T00:00:00Z', updated_at: '2026-10-31T00:00:00Z' });
    const ctx = mrCtx(cliWith({ 'loja-web': { list: [staleOpen, closedLongAgo, mergedInWindow, mergedBefore], one: { 1: staleOpen } } }), CONFIG);
    const mrs = await fetchGithubPrs(ctx, account, 30);
    expect(mrs.map((m) => [m.ref, m.status])).toEqual([
      ['loja-web#1', 'open'],
      ['loja-web#2', 'merged'],
    ]);
  });

  it('um PR que veio nas duas listas (concluído no meio da leitura) fica um só', async () => {
    const open = githubPr();
    const merged = { ...open, state: 'closed', merged_at: '2026-11-30T00:00:00Z', closed_at: '2026-11-30T00:00:00Z' };
    const cli: FakeCli = (name, args) => {
      if (name !== 'gh') return undefined;
      if (args[1]!.includes('loja-web/pulls?state=open')) return args[1]!.endsWith('page=1') ? [open] : [];
      if (args[1]!.includes('loja-web/pulls?state=closed')) return args[1]!.endsWith('page=1') ? [merged] : [];
      if (args[1] === 'repos/acme/loja-web/pulls/12') return merged;
      return [];
    };
    const mrs = await fetchGithubPrs(mrCtx(cli, CONFIG), account, 30);
    expect(mrs.map((m) => [m.ref, m.status])).toEqual([['loja-web#12', 'merged']]);
  });

  it('fica só com os concluídos na janela e para de paginar no primeiro PR sem atividade nela', async () => {
    const old = githubPr({ id: 3, number: 3, state: 'closed', closed_at: '2026-10-01T00:00:00Z', updated_at: '2026-10-01T00:00:00Z' });
    const recent = Array.from({ length: 99 }, (_, i) => githubPr({ id: 100 + i, number: 100 + i, state: 'closed', closed_at: '2026-11-20T00:00:00Z' }));
    const ctx = mrCtx(cliWith({ 'loja-web': { list: [...recent, old] } }), CONFIG);
    const mrs = await fetchGithubPrs(ctx, account, 30);
    expect(mrs).toHaveLength(99);
    expect(ctx.calls.filter((c) => c.args[1]!.includes('loja-web/pulls?state=closed'))).toHaveLength(1);
  });

  it('lê a página seguinte quando a primeira veio cheia e toda dentro da janela', async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => githubPr({ id: 100 + i, number: 100 + i, state: 'closed', closed_at: '2026-11-20T00:00:00Z' }));
    const cli: FakeCli = (name, args) => {
      if (name !== 'gh') return undefined;
      if (args[1]!.includes('loja-web/pulls?state=closed')) return args[1]!.endsWith('page=1') ? page1 : args[1]!.endsWith('page=2') ? [githubPr({ id: 7, number: 7, state: 'closed', closed_at: '2026-11-20T00:00:00Z' })] : [];
      return [];
    };
    const mrs = await fetchGithubPrs(mrCtx(cli, CONFIG), account, 30);
    expect(mrs).toHaveLength(101);
  });

  it('o meu papel: revisor quando me pediram a revisão ou já revisei, e atribuído', async () => {
    const asked = githubPr({ id: 4, number: 4, user: { login: 'bruno-lima' }, requested_reviewers: [{ login: 'Ana-Souza' }], assignees: [{ login: 'ana-souza' }] });
    const reviewed = githubPr({ id: 5, number: 5, user: { login: 'bruno-lima' }, requested_reviewers: [] });
    const ctx = mrCtx(cliWith({ 'loja-web': { list: [asked, reviewed], one: { 4: asked, 5: reviewed }, reviews: { 5: [{ user: { login: 'ana-souza' }, state: 'APPROVED' }] } } }), CONFIG);
    const mrs = await fetchGithubPrs(ctx, account, 30);
    expect(mrs.map((m) => m.roles)).toEqual([['reviewer', 'assignee'], ['reviewer']]);
    expect(mrs[1]!.reviewers).toEqual([{ name: 'ana-souza', vote: 'aprovou', required: false }]);
  });

  it('liga o PR às tasks do Jira citadas no título, na branch e na descrição', async () => {
    const pr = githubPr({ title: 'LOJA-12: frete', head: { ref: 'feat/loja-7-frete' }, body: 'Veja LOJA-12 e LOJA-30. Não é chave: XLOJA-1, LOJA-2B.' });
    const ctx = mrCtx(cliWith({ 'loja-web': { list: [pr], one: { 12: pr } } }), CONFIG);
    insertItem(ctx, { id: 'jira:acme:10012', source: 'jira', origin: 'acme', ref: 'LOJA-12', title: 'Frete errado', type: 'Task', sourceState: 'Em andamento' });
    const [mr] = await fetchGithubPrs(ctx, account, 30);
    expect(mr!.links).toEqual([
      { itemId: 'jira:acme:10012', ref: 'LOJA-12', title: 'Frete errado', type: 'Task', state: 'Em andamento', url: 'https://acme.atlassian.net/browse/LOJA-12' },
      { itemId: 'jira:acme:key:LOJA-7', ref: 'LOJA-7', title: 'LOJA-7', type: null, state: null, url: 'https://acme.atlassian.net/browse/LOJA-7' },
      { itemId: 'jira:acme:key:LOJA-30', ref: 'LOJA-30', title: 'LOJA-30', type: null, state: null, url: 'https://acme.atlassian.net/browse/LOJA-30' },
    ]);
  });

  it('sem `jira` na entrada, o PR não ganha vínculo', async () => {
    const config = { ...CONFIG, github: [{ ...CONFIG.github[0]!, jira: undefined }] };
    const pr = githubPr({ title: 'LOJA-12: frete' });
    const ctx = mrCtx(cliWith({ 'loja-web': { list: [pr], one: { 12: pr } } }), config);
    const [mr] = await fetchGithubPrs(ctx, parseBoardConfig(config).github[0]!, 30);
    expect(mr!.links).toEqual([]);
  });

  it('tenta de novo quando o GitHub responde 503, e desiste em outro erro', async () => {
    const closed = githubPr({ state: 'closed', closed_at: '2026-11-27T10:00:00Z' });
    let failures = 1;
    const flaky: FakeCli = (name, args) => {
      if (args[1]!.includes('loja-web/pulls?') && failures-- > 0) throw new Error('gh saiu com código 1: gh: No server is currently available to service your request. (HTTP 503)');
      return cliWith({ 'loja-web': { list: [closed] } })(name, args);
    };
    expect(await fetchGithubPrs(mrCtx(flaky, CONFIG), account, 30)).toHaveLength(1);

    const gone: FakeCli = () => {
      throw new Error('gh saiu com código 1: gh: Not Found (HTTP 404)');
    };
    const ctx = mrCtx(gone, CONFIG);
    await expect(fetchGithubPrs(ctx, account, 30)).rejects.toThrow(/404/);
    // As duas listas de cada um dos dois repositórios, uma vez só cada.
    expect(ctx.calls).toHaveLength(4);
  });

  it('resposta fora do formato falha com o nome do campo', async () => {
    const ctx = mrCtx(cliWith({ 'loja-web': { list: [{ ...githubPr(), head: undefined }] } }), CONFIG);
    await expect(fetchGithubPrs(ctx, account, 30)).rejects.toThrow(/head/);
  });
});

describe('fetchGithubPr', () => {
  it('relê um PR com o estado de merge e os votos', async () => {
    const pr = githubPr({ mergeable_state: 'dirty', requested_reviewers: [] });
    const ctx = mrCtx(cliWith({ 'loja-web': { one: { 12: pr }, reviews: { 12: [{ user: { login: 'bruno-lima' }, state: 'CHANGES_REQUESTED' }] } } }), CONFIG);
    const mr = await fetchGithubPr(ctx, account, 'loja-web', 12);
    expect(mr.mergeStatus).toBe('dirty');
    expect(mr.reviewers).toEqual([{ name: 'bruno-lima', vote: 'pediu mudanças', required: false }]);
  });
});

describe('sync dos PRs do GitHub', () => {
  it('grava os PRs da conta como a origem "github:<dono>" e a checagem frequente relê só os abertos', async () => {
    const open = githubPr();
    const merged = githubPr({ id: 1, number: 1, state: 'closed', merged_at: '2026-11-29T10:00:00Z', closed_at: '2026-11-29T10:00:00Z' });
    let state = 'unknown';
    const cli: FakeCli = (name, args) => cliWith({ 'loja-web': { list: [open, merged], one: { 12: { ...open, mergeable_state: state } } } })(name, args);
    const ctx = mrCtx(cli, CONFIG);

    const out = await syncMergeRequests(ctx, new AbortController().signal);
    expect(out).toMatchObject({ ok: true, changed: { added: 2, updated: 0, removed: 0 }, detail: [{ source: 'github', origin: 'acme', ok: true, count: 2 }] });
    const list = listMergeRequests(ctx);
    expect(list.mergeRequests.map((m) => [m.ref, m.source, m.status, m.mergeStatus])).toEqual([
      ['loja-web#12', 'github', 'open', 'unknown'],
      ['loja-web#1', 'github', 'merged', null],
    ]);
    expect(list.syncs.map((s) => [s.origin, s.last.ok])).toEqual([['github:acme', true]]);

    state = 'clean';
    ctx.calls.length = 0;
    expect(await runPendingMrSync(ctx, new AbortController().signal)).toEqual({ checked: 1, errors: 0 });
    expect(ctx.calls.map((c) => c.args[1]).sort()).toEqual(['repos/acme/loja-web/pulls/12', 'repos/acme/loja-web/pulls/12/reviews?per_page=100']);
    expect(listMergeRequests(ctx).mergeRequests[0]!.mergeStatus).toBe('clean');
  });

  it('um repositório que saiu da configuração não é relido na checagem frequente', async () => {
    const open = githubPr();
    const ctx = mrCtx(cliWith({ 'loja-web': { list: [open], one: { 12: open } } }), CONFIG);
    await syncMergeRequests(ctx, new AbortController().signal);
    ctx.setConfig({ ...CONFIG, github: [{ ...CONFIG.github[0]!, repos: ['loja-api'] }] });
    ctx.calls.length = 0;
    expect(await runPendingMrSync(ctx, new AbortController().signal)).toEqual({ checked: 1, errors: 0 });
    expect(ctx.calls).toEqual([]);
  });
});

describe('comentários de um PR do GitHub', () => {
  const cli: FakeCli = (name, args) => {
    if (name !== 'gh') return undefined;
    const endpoint = args[1]!;
    if (endpoint.startsWith('repos/acme/loja-web/issues/12/comments?')) return [{ user: { login: 'bruno-lima' }, created_at: '2026-11-26T10:00:00Z', body: 'Pode subir.' }, { user: { login: 'robo' }, created_at: '2026-11-26T09:00:00Z', body: '  ' }];
    if (endpoint.startsWith('repos/acme/loja-web/pulls/12/comments?')) return [{ user: { login: 'bruno-lima' }, created_at: '2026-11-25T12:00:00Z', body: 'Falta o teste.', path: 'src/frete.ts', line: null, original_line: 40 }];
    if (endpoint.startsWith('repos/acme/loja-web/pulls/12/reviews?'))
      return [
        { user: { login: 'bruno-lima' }, submitted_at: '2026-11-25T12:05:00Z', body: 'Veja os comentários.', state: 'CHANGES_REQUESTED' },
        { user: { login: 'bruno-lima' }, submitted_at: '2026-11-27T08:00:00Z', body: '', state: 'APPROVED' },
        { user: { login: 'ana-souza' }, body: 'rascunho', state: 'PENDING' },
      ];
    return cliWith({ 'loja-web': { list: [githubPr()], one: { 12: githubPr() } } })(name, args);
  };

  it('junta a conversa, os comentários de revisão (arquivo e linha) e o texto das revisões, em ordem', async () => {
    expect(await fetchGithubComments(mrCtx(cli, CONFIG), 'acme/loja-web', 12)).toEqual([
      { author: 'bruno-lima', at: '2026-11-25T12:00:00Z', format: 'markdown', content: 'Falta o teste.', context: 'src/frete.ts:40', status: null },
      { author: 'bruno-lima', at: '2026-11-25T12:05:00Z', format: 'markdown', content: 'Veja os comentários.', context: null, status: 'pediu mudanças' },
      { author: 'bruno-lima', at: '2026-11-26T10:00:00Z', format: 'markdown', content: 'Pode subir.', context: null, status: null },
    ]);
  });

  it('a cópia guardada vale enquanto o PR não muda', async () => {
    const ctx = mrCtx(cli, CONFIG);
    const [mr] = await fetchGithubPrs(ctx, account, 30);
    expect((await getMrComments(ctx, mr!)).cached).toBe(false);
    expect((await getMrComments(ctx, mr!)).cached).toBe(true);
    expect((await getMrComments(ctx, { ...mr!, updatedAt: '2026-11-29T00:00:00Z' })).cached).toBe(false);
  });
});

describe('githubReviewers', () => {
  const pr = { author: 'ana-souza', requested: [] as string[] };
  const review = (user: string, state: string) => ({ user, state });

  it('vale a última revisão de cada pessoa; comentar depois de aprovar não desfaz', () => {
    expect(githubReviewers(pr, [review('bruno-lima', 'CHANGES_REQUESTED'), review('bruno-lima', 'APPROVED'), review('bruno-lima', 'COMMENTED'), review('carla', 'COMMENTED')])).toEqual([
      { name: 'bruno-lima', vote: 'aprovou', required: false },
      { name: 'carla', vote: 'comentou', required: false },
    ]);
  });

  it('revisão dispensada ou pedida de novo fica sem voto; a do autor e a pendente não contam', () => {
    expect(githubReviewers({ author: 'ana-souza', requested: ['carla'] }, [review('bruno-lima', 'APPROVED'), review('bruno-lima', 'DISMISSED'), review('carla', 'APPROVED'), review('Ana-Souza', 'COMMENTED'), review('davi', 'PENDING')])).toEqual([
      { name: 'bruno-lima', vote: null, required: false },
      { name: 'carla', vote: null, required: false },
    ]);
  });
});

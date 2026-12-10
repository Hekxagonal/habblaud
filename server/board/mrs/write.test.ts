// Fork (Board): a escrita em PRs do GitHub: só nos repositórios da lista de escrita, só as operações conhecidas, com o
// PR relido depois e cada pedido registrado. O que é recusado não chega ao GitHub.
import { describe, expect, it } from 'vitest';
import { CliError } from '../cli';
import { BoardError } from '../ctx';
import { updateBoardSettings } from '../settings';
import type { TestCtx } from '../test-ctx';
import { getMrComments } from './comments';
import { listMergeRequests, syncMergeRequests } from './sync';
import { insertMr } from './util';
import { mrCtx, NOW, type FakeCli } from './test-fixtures';
import { commentOnMr, editMr, listMrWrites, mergeCheck, mergeMr, reviewMr } from './write';
import { getMrWriteRepos } from './write-list';

const SHA = 'a'.repeat(40);
const CONFIG = {
  mergeRequestDays: 30,
  gitlab: [{ host: 'gitlab.example.com', me: { name: 'Ana Souza', userId: 7, username: 'ana.souza', email: 'ana@acme.example' } }],
  github: [{ name: 'acme', owner: 'acme', me: { login: 'ana-souza' }, repos: ['loja-web', 'loja-api'] }],
};

function githubPr(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 9001,
    number: 12,
    title: 'Corrige o cálculo do frete',
    body: 'Fecha a task do frete.',
    state: 'open',
    draft: false,
    created_at: '2026-11-25T09:00:00Z',
    updated_at: '2026-11-28T15:30:00Z',
    merged_at: null,
    closed_at: null,
    user: { login: 'ana-souza' },
    assignees: [],
    requested_reviewers: [],
    head: { ref: 'corrige-frete', sha: SHA },
    base: { ref: 'main' },
    merge_commit_sha: null,
    mergeable_state: 'clean',
    html_url: 'https://github.com/acme/loja-web/pull/12',
    ...over,
  };
}

interface Setup {
  /** O PR como o GitHub o tem agora: as escritas de mentira mudam isto, e a releitura vê. */
  pr: Record<string, unknown>;
  /** O que a escrita devolve (ou lança). */
  onWrite?: (method: string, endpoint: string) => unknown;
  writable?: string[];
  /** O que a leitura das execuções do workflow da versão devolve (ou lança). Sem isto, nenhuma execução. */
  versionRuns?: () => unknown;
  /** Os PRs fechados há pouco, para a conferência do merge (o sync dos testes continua vendo nenhum). */
  closed?: () => unknown[];
}

async function setup(s: Setup): Promise<TestCtx> {
  const cli: FakeCli = (name, args) => {
    if (name !== 'gh') return undefined;
    if (args[1] === '--method') return s.onWrite?.(args[2]!, args[3]!) ?? {};
    const endpoint = args[1]!;
    if (/\/pulls\?state=open/.test(endpoint)) return endpoint.includes('loja-web') && s.pr.state === 'open' ? [s.pr] : [];
    if (/\/pulls\?state=closed&sort=updated&direction=desc&per_page=10$/.test(endpoint)) return s.closed?.() ?? [];
    if (/\/pulls\?state=closed/.test(endpoint)) return [];
    if (endpoint === 'repos/acme/loja-web/pulls/12') return s.pr;
    if (endpoint.includes('/actions/workflows/versao.yml/runs')) return s.versionRuns?.() ?? { total_count: 0, workflow_runs: [] };
    return [];
  };
  const ctx = mrCtx(cli, CONFIG);
  await syncMergeRequests(ctx, new AbortController().signal);
  updateBoardSettings(ctx, { mrWriteRepos: s.writable ?? ['acme/loja-web'] });
  ctx.calls.length = 0;
  return ctx;
}

const writes = (ctx: TestCtx) => ctx.calls.filter((c) => c.args[1] === '--method').map((c) => [c.args[2], c.args[3], c.body]);
const refused = async (run: Promise<unknown>, status: number, message: RegExp) => {
  const err = await run.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(BoardError);
  expect((err as BoardError).status).toBe(status);
  expect((err as BoardError).message).toMatch(message);
};

describe('a lista de escrita', () => {
  it('começa vazia, só aceita repositórios de github[] e a lista marca os PRs com escrita', async () => {
    const ctx = await setup({ pr: githubPr(), writable: [] });
    expect(getMrWriteRepos(ctx)).toEqual([]);
    expect(listMergeRequests(ctx).mergeRequests[0]!.writable).toBeUndefined();

    updateBoardSettings(ctx, { mrWriteRepos: ['Acme/Loja-Web'] });
    expect(getMrWriteRepos(ctx)).toEqual(['acme/loja-web']);
    expect(listMergeRequests(ctx).mergeRequests[0]).toMatchObject({ ref: 'loja-web#12', writable: true, headSha: SHA });

    expect(() => updateBoardSettings(ctx, { mrWriteRepos: ['acme/outro'] })).toThrow(/mrWriteRepos\[0\]/);
    expect(() => updateBoardSettings(ctx, { mrWriteRepos: ['gitlab.example.com/acme/loja'] })).toThrow(/mrWriteRepos\[0\]/);
    expect(getMrWriteRepos(ctx)).toEqual(['acme/loja-web']);
  });

  it('um repositório tirado do board.json perde a escrita na hora', async () => {
    const ctx = await setup({ pr: githubPr() });
    ctx.setConfig({ ...CONFIG, github: [{ ...CONFIG.github[0]!, repos: ['loja-api'] }] });
    expect(getMrWriteRepos(ctx)).toEqual([]);
    await refused(commentOnMr(ctx, 'loja-web#12', { body: 'oi' }), 403, /fora da lista de escrita/);
    expect(writes(ctx)).toEqual([]);
  });
});

describe('recusas: nada chega ao GitHub', () => {
  it('repositório fora da lista: 403 em todas as operações', async () => {
    const ctx = await setup({ pr: githubPr(), writable: ['acme/loja-api'] });
    await refused(commentOnMr(ctx, 'loja-web#12', { body: 'oi' }), 403, /repositório fora da lista de escrita: acme\/loja-web/);
    await refused(editMr(ctx, 'loja-web#12', { title: 'x' }), 403, /fora da lista/);
    await refused(reviewMr(ctx, 'loja-web#12', { event: 'comment', body: 'x' }), 403, /fora da lista/);
    await refused(mergeMr(ctx, 'loja-web#12', { sha: SHA, confirm: true }), 403, /fora da lista/);
    expect(writes(ctx)).toEqual([]);
    expect(listMrWrites(ctx).writes).toEqual([]);
  });

  it('MR do GitLab ou do Azure: 403, só leitura', async () => {
    const ctx = await setup({ pr: githubPr() });
    insertMr(ctx.db, {
      id: 'gitlab:gitlab.example.com:5001', source: 'gitlab', origin: 'gitlab.example.com', ref: 'loja-api!12', title: 'x', description: null, url: 'https://gitlab.example.com/x',
      project: 'acme/loja-api', repo: 'loja-api', status: 'open', sourceState: 'opened', draft: false, author: 'Ana Souza', roles: ['author'], reviewers: [],
      sourceBranch: 'a', targetBranch: 'main', mergeStatus: null, mergeCommit: null, links: [], createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), closedAt: null, syncedAt: NOW.toISOString(),
    });
    await refused(commentOnMr(ctx, 'loja-api!12', { body: 'oi' }), 403, /só de leitura/);
    await refused(mergeMr(ctx, 'loja-api!12', { sha: SHA, confirm: true }), 403, /só de leitura/);
    expect(writes(ctx)).toEqual([]);
  });

  it('MR desconhecido: 404; corpo errado: 400 dizendo o campo', async () => {
    const ctx = await setup({ pr: githubPr() });
    await refused(commentOnMr(ctx, 'loja-web#999', { body: 'oi' }), 404, /não encontrado/);
    await refused(commentOnMr(ctx, 'loja-web#12', { body: '   ' }), 400, /body/);
    await refused(commentOnMr(ctx, 'loja-web#12', { body: 'oi', replyTo: 'x' }), 400, /replyTo/);
    await refused(commentOnMr(ctx, 'loja-web#12', 'oi'), 400, /objeto/);
    await refused(editMr(ctx, 'loja-web#12', {}), 400, /nada para mudar/);
    await refused(editMr(ctx, 'loja-web#12', { state: 'merged' }), 400, /state/);
    await refused(editMr(ctx, 'loja-web#12', { targetBranch: 'main..dev' }), 400, /targetBranch/);
    await refused(editMr(ctx, 'loja-web#12', { addReviewers: ['bruno lima'] }), 400, /addReviewers\[0\]/);
    await refused(reviewMr(ctx, 'loja-web#12', { event: 'merge' }), 400, /event/);
    await refused(reviewMr(ctx, 'loja-web#12', { event: 'comment' }), 400, /body/);
    expect(writes(ctx)).toEqual([]);
  });
});

describe('commentOnMr', () => {
  it('comenta na conversa, relê o PR, descarta a cópia dos comentários e registra', async () => {
    const pr = githubPr();
    const ctx = await setup({ pr, onWrite: () => ({ html_url: 'https://github.com/acme/loja-web/pull/12#issuecomment-1' }) });
    const mr = listMergeRequests(ctx).mergeRequests[0]!;
    await getMrComments(ctx, { ...mr, links: [] });
    expect(ctx.db.get('SELECT 1 FROM mr_comments_cache WHERE mr_id = ?', mr.id)).toBeTruthy();
    ctx.calls.length = 0;
    pr.updated_at = '2026-12-01T11:00:00Z';

    const out = await commentOnMr(ctx, 'loja-web#12', { body: 'Pode subir.', via: 'iris' });
    expect(writes(ctx)).toEqual([['POST', 'repos/acme/loja-web/issues/12/comments', { body: 'Pode subir.' }]]);
    expect(out).toMatchObject({ url: 'https://github.com/acme/loja-web/pull/12#issuecomment-1', mr: { ref: 'loja-web#12', updatedAt: '2026-12-01T11:00:00Z', writable: true } });
    expect(ctx.db.get('SELECT 1 FROM mr_comments_cache WHERE mr_id = ?', mr.id)).toBeUndefined();
    expect(listMrWrites(ctx).writes).toEqual([{ at: NOW.toISOString(), mrId: mr.id, ref: 'loja-web#12', project: 'acme/loja-web', op: 'comment', via: 'iris', ok: true, error: null, detail: 'comentário' }]);
  });

  it('responde a um comentário de revisão', async () => {
    const ctx = await setup({ pr: githubPr() });
    await commentOnMr(ctx, 'loja-web#12', { body: 'Feito.', replyTo: 77 });
    expect(writes(ctx)).toEqual([['POST', 'repos/acme/loja-web/pulls/12/comments/77/replies', { body: 'Feito.' }]]);
  });

  it('a recusa do GitHub vira 502 com o motivo e fica no registro', async () => {
    const ctx = await setup({
      pr: githubPr(),
      onWrite: () => {
        throw new Error('gh saiu com código 1: gh: Not Found (HTTP 404)');
      },
    });
    await refused(commentOnMr(ctx, 'loja-web#12', { body: 'oi' }), 502, /o GitHub recusou \(loja-web#12\).*404/);
    expect(listMrWrites(ctx).writes).toMatchObject([{ op: 'comment', via: 'page', ok: false, error: expect.stringContaining('404') }]);
  });
});

describe('editMr', () => {
  it('muda título, descrição e destino numa chamada só, e os revisores em chamadas próprias', async () => {
    const pr = githubPr();
    const ctx = await setup({
      pr,
      onWrite: (method, endpoint) => {
        if (method === 'PATCH') Object.assign(pr, { title: 'Frete certo', base: { ref: 'dev' } });
        return { html_url: `https://github.com/${endpoint}` };
      },
    });
    const out = await editMr(ctx, 'loja-web#12', { title: ' Frete certo ', description: '', targetBranch: 'dev', addReviewers: ['bruno-lima'], removeReviewers: ['carla'] });
    expect(writes(ctx)).toEqual([
      ['PATCH', 'repos/acme/loja-web/pulls/12', { title: 'Frete certo', body: '', base: 'dev' }],
      ['POST', 'repos/acme/loja-web/pulls/12/requested_reviewers', { reviewers: ['bruno-lima'] }],
      ['DELETE', 'repos/acme/loja-web/pulls/12/requested_reviewers', { reviewers: ['carla'] }],
    ]);
    expect(out.mr).toMatchObject({ title: 'Frete certo', targetBranch: 'dev' });
    expect(listMrWrites(ctx).writes[0]).toMatchObject({ op: 'edit', ok: true, detail: 'título; descrição; destino; pedir bruno-lima; tirar carla' });
  });

  it('fecha e reabre; um PR mergeado não é editado', async () => {
    const pr = githubPr();
    const ctx = await setup({
      pr,
      onWrite: () => {
        Object.assign(pr, { state: 'closed', closed_at: '2026-12-01T11:00:00Z' });
        return {};
      },
    });
    expect((await editMr(ctx, 'loja-web#12', { state: 'closed' })).mr).toMatchObject({ status: 'closed' });
    expect(writes(ctx)).toEqual([['PATCH', 'repos/acme/loja-web/pulls/12', { state: 'closed' }]]);

    ctx.db.run("UPDATE merge_requests SET status = 'merged'");
    ctx.calls.length = 0;
    await refused(editMr(ctx, 'loja-web#12', { state: 'open' }), 409, /já foi mergeado/);
    expect(writes(ctx)).toEqual([]);
  });
});

describe('reviewMr', () => {
  it('no próprio PR só dá para comentar: aprovar e pedir mudanças são recusados antes do GitHub', async () => {
    const ctx = await setup({ pr: githubPr() });
    await refused(reviewMr(ctx, 'loja-web#12', { event: 'approve' }), 409, /próprio PR/);
    await refused(reviewMr(ctx, 'loja-web#12', { event: 'request_changes', body: 'x' }), 409, /próprio PR/);
    expect(writes(ctx)).toEqual([]);
    await reviewMr(ctx, 'loja-web#12', { event: 'comment', body: 'Anotado.' });
    expect(writes(ctx)).toEqual([['POST', 'repos/acme/loja-web/pulls/12/reviews', { event: 'COMMENT', body: 'Anotado.' }]]);
  });

  it('no PR de outra pessoa: aprova (com ou sem texto) e pede mudanças', async () => {
    const ctx = await setup({ pr: githubPr({ user: { login: 'bruno-lima' } }) });
    await reviewMr(ctx, 'loja-web#12', { event: 'approve' });
    await reviewMr(ctx, 'loja-web#12', { event: 'request_changes', body: 'Falta o teste.' });
    expect(writes(ctx)).toEqual([
      ['POST', 'repos/acme/loja-web/pulls/12/reviews', { event: 'APPROVE' }],
      ['POST', 'repos/acme/loja-web/pulls/12/reviews', { event: 'REQUEST_CHANGES', body: 'Falta o teste.' }],
    ]);
  });
});

describe('mergeMr', () => {
  it('mergeia com merge commit na versão que a tela mostrou, e o PR volta mergeado', async () => {
    const pr = githubPr();
    const ctx = await setup({
      pr,
      onWrite: () => {
        Object.assign(pr, { state: 'closed', merged_at: '2026-12-01T12:00:00Z', closed_at: '2026-12-01T12:00:00Z', merge_commit_sha: 'b'.repeat(40) });
        return { merged: true };
      },
    });
    const out = await mergeMr(ctx, 'loja-web#12', { sha: SHA.toUpperCase(), confirm: true });
    expect(writes(ctx)).toEqual([['PUT', 'repos/acme/loja-web/pulls/12/merge', { sha: SHA, merge_method: 'merge' }]]);
    expect(out.mr).toMatchObject({ status: 'merged', mergeCommit: 'b'.repeat(40) });
    expect(listMrWrites(ctx).writes[0]).toMatchObject({ op: 'merge', via: 'page', ok: true, detail: `merge de ${SHA.slice(0, 12)} em main` });
  });

  it('sem a confirmação da tela, sem o commit, pela Iris, em rascunho ou fechado: recusado antes do GitHub', async () => {
    const ctx = await setup({ pr: githubPr() });
    await refused(mergeMr(ctx, 'loja-web#12', { sha: SHA }), 400, /confirm/);
    await refused(mergeMr(ctx, 'loja-web#12', { sha: SHA, confirm: 'true' }), 400, /confirm/);
    await refused(mergeMr(ctx, 'loja-web#12', { confirm: true }), 400, /sha/);
    await refused(mergeMr(ctx, 'loja-web#12', { sha: 'main', confirm: true }), 400, /sha/);
    await refused(mergeMr(ctx, 'loja-web#12', { sha: SHA, confirm: true, via: 'iris' }), 403, /só é pedido pela página/);
    ctx.db.run('UPDATE merge_requests SET draft = 1');
    await refused(mergeMr(ctx, 'loja-web#12', { sha: SHA, confirm: true }), 409, /rascunho/);
    ctx.db.run("UPDATE merge_requests SET draft = 0, status = 'closed'");
    await refused(mergeMr(ctx, 'loja-web#12', { sha: SHA, confirm: true }), 409, /não está aberto/);
    expect(writes(ctx)).toEqual([]);
  });

  it('o job da versão ainda roda no repositório: o merge fica bloqueado até ele terminar', async () => {
    let runs: unknown[] = [
      { name: 'Versão', status: 'completed', conclusion: 'success', display_title: 'Corrige o frete (#11)' },
      { name: 'Versão', status: 'in_progress', conclusion: null, display_title: 'Novo catálogo (#10)' },
    ];
    const ctx = await setup({ pr: githubPr(), versionRuns: () => ({ total_count: runs.length, workflow_runs: runs }) });
    expect((await mergeCheck(ctx, 'loja-web#12')).blocked).toMatch(/"Versão" ainda está rodando em acme\/loja-web \(Novo catálogo \(#10\)\)/);
    await refused(mergeMr(ctx, 'loja-web#12', { sha: SHA, confirm: true }), 409, /bloqueado até ele terminar/);
    expect(writes(ctx)).toEqual([]);
    runs = [{ name: 'Versão', status: 'queued' }];
    expect((await mergeCheck(ctx, 'loja-web#12')).blocked).toMatch(/ainda está rodando/);
    runs = [{ name: 'Versão', status: 'completed', conclusion: 'failure' }];
    expect(await mergeCheck(ctx, 'loja-web#12')).toEqual({ blocked: null });
    await mergeMr(ctx, 'loja-web#12', { sha: SHA, confirm: true });
    expect(writes(ctx)).toHaveLength(1);
  });

  it('um PR acabou de ser mergeado e a execução do job ainda não apareceu: bloqueia até ela aparecer e terminar', async () => {
    const at = (secondsAgo: number) => new Date(NOW.getTime() - secondsAgo * 1000).toISOString();
    let runs: unknown[] = [{ name: 'Versão', status: 'completed', created_at: at(3600) }];
    const pr = githubPr();
    const ctx = await setup({ pr, versionRuns: () => ({ workflow_runs: runs }), closed: () => [{ number: 11, merged_at: at(5) }, { number: 9, merged_at: null }] });
    expect((await mergeCheck(ctx, 'loja-web#12')).blocked).toMatch(/PR #11 acabou de ser mergeado em acme\/loja-web/);
    await refused(mergeMr(ctx, 'loja-web#12', { sha: SHA, confirm: true }), 409, /acabou de ser mergeado/);
    // A execução do merge apareceu e terminou.
    runs = [{ name: 'Versão', status: 'completed', created_at: at(2) }, ...runs];
    expect(await mergeCheck(ctx, 'loja-web#12')).toEqual({ blocked: null });
  });

  it('merge antigo sem execução nova (PR para uma branch que o workflow não cobre) não segura o merge para sempre', async () => {
    const at = (secondsAgo: number) => new Date(NOW.getTime() - secondsAgo * 1000).toISOString();
    const ctx = await setup({ pr: githubPr(), versionRuns: () => ({ workflow_runs: [{ name: 'Versão', status: 'completed', created_at: at(3600) }] }), closed: () => [{ number: 11, merged_at: at(120) }] });
    expect(await mergeCheck(ctx, 'loja-web#12')).toEqual({ blocked: null });
  });

  it('repositório sem o workflow da versão não bloqueia; se não der para conferir, bloqueia', async () => {
    let fail: Error = new CliError('gh saiu com código 1: gh: Not Found (HTTP 404)', 'gh', [], 'gh: Not Found (HTTP 404)');
    const ctx = await setup({
      pr: githubPr(),
      versionRuns: () => {
        throw fail;
      },
    });
    expect(await mergeCheck(ctx, 'loja-web#12')).toEqual({ blocked: null });
    fail = new CliError('gh saiu com código 1: error connecting to api.github.com', 'gh', [], 'error connecting to api.github.com');
    expect((await mergeCheck(ctx, 'loja-web#12')).blocked).toMatch(/não deu para conferir o job da versão em acme\/loja-web: error connecting/);
    await refused(mergeMr(ctx, 'loja-web#12', { sha: SHA, confirm: true }), 409, /não deu para conferir/);
    expect(writes(ctx)).toEqual([]);
  });

  it('o PR ganhou commit depois: o GitHub recusa e nada muda aqui', async () => {
    const ctx = await setup({
      pr: githubPr(),
      onWrite: () => {
        throw new Error('gh saiu com código 1: gh: Head branch was modified. Review and try the merge again. (HTTP 409)');
      },
    });
    await refused(mergeMr(ctx, 'loja-web#12', { sha: SHA, confirm: true }), 502, /Head branch was modified/);
    expect(listMergeRequests(ctx).mergeRequests[0]!.status).toBe('open');
    expect(listMrWrites(ctx).writes[0]).toMatchObject({ op: 'merge', ok: false });
  });
});

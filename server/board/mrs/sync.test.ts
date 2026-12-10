// Fork (Board): o sync dos MRs/PRs: cada origem troca só as linhas dela e grava a tentativa em `sync_runs`; um sync
// cancelado não grava o que chegar depois; a checagem frequente relê só os abertos; e a lista sai na ordem da tela, com
// os dados dos plugins e a marca dos cards guardados.
import { describe, expect, it } from 'vitest';
import type { MergeRequestView } from '../../../shared/board';
import { listMergeRequests, refreshOpenMergeRequests, syncMergeRequests } from './index';
import { isPendingMrSyncRunning, mrSyncStates, type MrSyncSummary } from './sync';
import {
  azurePr,
  CONFIG,
  deferred,
  endpointOf,
  flag,
  gitlabMr,
  HOST,
  isPrList,
  isPrShow,
  isPrWorkItems,
  mrCtx,
  mrRows,
  NOW,
  seedItem,
  seedMr,
  storedGitlabMr,
  workItem,
  type FakeCli,
} from './test-fixtures';

interface RunRow {
  source: string;
  origin: string;
  started_at: string;
  finished_at: string | null;
  ok: number | null;
  error: string | null;
  count: number | null;
  inserted: number | null;
  updated: number | null;
  missing: number | null;
}
const runs = (ctx: ReturnType<typeof mrCtx>) => ctx.db.all<RunRow>('SELECT source, origin, started_at, finished_at, ok, error, count, inserted, updated, missing FROM sync_runs ORDER BY origin, id');

const never = () => new AbortController().signal;

/** As listas do Azure e do GitLab (uma página), sem cards ligados. `gitlab` pode lançar. */
const sources = (azure: { creator?: unknown[]; reviewer?: unknown[] }, gitlab: () => unknown[]): FakeCli => (cli, args) => {
  if (cli === 'az') {
    if (isPrList(args)) return args.includes('--creator') ? (azure.creator ?? []) : (azure.reviewer ?? []);
    if (isPrWorkItems(args)) return [];
    return undefined;
  }
  const endpoint = endpointOf(args);
  if (endpoint.startsWith('merge_requests?')) return endpoint.includes('&author_id=') && endpoint.endsWith('&page=1') ? gitlab() : [];
  return [];
};

describe('syncMergeRequests', () => {
  it('troca as linhas de cada origem e grava a tentativa em sync_runs', async () => {
    const ctx = mrCtx(
      sources(
        {
          creator: [
            azurePr({ pullRequestId: 101, status: 'completed', closedDate: '2026-11-30T09:00:00.000Z' }),
            azurePr({ pullRequestId: 102 }),
            azurePr({ pullRequestId: 103, title: 'Novo PR' }),
          ],
        },
        () => [gitlabMr()],
      ),
    );
    seedItem(ctx, { id: 'ado:1', source: 'azure', ref: 'TASK#1', title: 'Card do projeto', project: 'Loja' });
    // 101 muda (fechou), 102 fica igual, 199 saiu da lista. O MR do GitLab muda de data.
    seedMr(ctx, { id: 'azure:acme:101', ref: 'loja-web!101' });
    seedMr(ctx, { id: 'azure:acme:102', ref: 'loja-web!102' });
    seedMr(ctx, { id: 'azure:acme:199', ref: 'loja-web!199', title: 'Velho' });
    seedMr(ctx, storedGitlabMr({ updatedAt: '2026-11-26T00:00:00.000Z', title: 'Título antigo' }));

    const out = await syncMergeRequests(ctx, never());

    expect(out.ok).toBe(true);
    expect(out.error).toBeUndefined();
    expect(out.note).toBeUndefined();
    expect(out.changed).toEqual({ added: 1, updated: 2, removed: 1 });
    expect(out.detail as MrSyncSummary).toEqual([
      { source: 'azure', origin: 'acme', ok: true, error: null, count: 3, added: 1, updated: 1, removed: 1 },
      { source: 'gitlab', origin: HOST, ok: true, error: null, count: 1, added: 0, updated: 1, removed: 0 },
    ]);
    expect(mrRows(ctx)).toEqual([
      { id: 'azure:acme:101', status: 'merged', title: 'Ajusta o total do carrinho', origin: 'acme' },
      { id: 'azure:acme:102', status: 'open', title: 'Ajusta o total do carrinho', origin: 'acme' },
      { id: 'azure:acme:103', status: 'open', title: 'Novo PR', origin: 'acme' },
      { id: `gitlab:${HOST}:5001`, status: 'open', title: 'Corrige o cálculo do frete', origin: HOST },
    ]);
    expect(runs(ctx)).toEqual([
      { source: 'mr', origin: 'azure:acme', started_at: NOW.toISOString(), finished_at: NOW.toISOString(), ok: 1, error: null, count: 3, inserted: 1, updated: 1, missing: 1 },
      { source: 'mr', origin: `gitlab:${HOST}`, started_at: NOW.toISOString(), finished_at: NOW.toISOString(), ok: 1, error: null, count: 1, inserted: 0, updated: 1, missing: 0 },
    ]);
  });

  it('uma origem que falha não apaga as linhas dela nem as da outra', async () => {
    const ctx = mrCtx(
      sources({ creator: [azurePr({ pullRequestId: 103 })] }, () => {
        throw new Error('glab saiu com código 1: 401 Unauthorized');
      }),
    );
    seedItem(ctx, { id: 'ado:1', source: 'azure', ref: 'TASK#1', title: 'Card do projeto', project: 'Loja' });
    seedMr(ctx, { id: 'azure:acme:101' });
    seedMr(ctx, storedGitlabMr());

    const out = await syncMergeRequests(ctx, never());

    expect(out.ok).toBe(false);
    expect(out.error).toBe(`${HOST}: glab saiu com código 1: 401 Unauthorized`);
    // Só o que deu certo entra na conta.
    expect(out.changed).toEqual({ added: 1, updated: 0, removed: 1 });
    expect(mrRows(ctx).map((r) => r.id)).toEqual(['azure:acme:103', `gitlab:${HOST}:5001`]);
    expect(runs(ctx).map((r) => [r.origin, r.ok, r.error, r.count, r.finished_at])).toEqual([
      ['azure:acme', 1, null, 1, NOW.toISOString()],
      [`gitlab:${HOST}`, 0, 'glab saiu com código 1: 401 Unauthorized', null, NOW.toISOString()],
    ]);
  });

  it('pede os PRs do Azure nos projetos dos meus cards do Azure', async () => {
    const ctx = mrCtx(sources({}, () => []));
    seedItem(ctx, { id: 'ado:1', source: 'azure', ref: 'TASK#1', title: 'Um', project: 'Loja' });
    seedItem(ctx, { id: 'ado:2', source: 'azure', ref: 'TASK#2', title: 'Dois', project: 'Loja' });
    seedItem(ctx, { id: 'ado:3', source: 'azure', ref: 'TASK#3', title: 'Três', project: 'Loja Interna' });
    seedItem(ctx, { id: `gitlab:${HOST}:900`, source: 'gitlab', ref: 'loja-api#549', title: 'Issue', project: 'acme/loja/loja-api' });
    await syncMergeRequests(ctx, never());
    const projects = ctx.calls.filter((c) => c.cli === 'az' && isPrList(c.args)).map((c) => flag(c.args, '--project'));
    expect([...new Set(projects)].sort()).toEqual(['Loja', 'Loja Interna']);
    expect(projects).toHaveLength(4);
  });

  it('sem fonte configurada, não faz nada e diz que não está configurado', async () => {
    const ctx = mrCtx(undefined, {});
    expect(await syncMergeRequests(ctx, never())).toEqual({ ok: true, changed: null, note: 'não configurado', detail: [] });
    expect(runs(ctx)).toEqual([]);
    expect(ctx.calls).toEqual([]);
  });

  it('cancelado no meio, não grava a lista que chega depois e marca a tentativa como falha', async () => {
    const slow = deferred<unknown[]>();
    const ctx = mrCtx((cli, args) => (cli === 'glab' && endpointOf(args).includes('&author_id=') ? slow.promise : []), { ...CONFIG, azure: undefined });
    seedMr(ctx, storedGitlabMr({ title: 'Guardado antes' }));
    const controller = new AbortController();

    const running = syncMergeRequests(ctx, controller.signal);
    await new Promise((r) => setTimeout(r, 10));
    controller.abort(new Error('mrs: tempo esgotado'));
    // A tentativa já fica como falha, antes de a CLI responder.
    expect(runs(ctx).map((r) => [r.ok, r.error, r.finished_at])).toEqual([[0, 'mrs: tempo esgotado', NOW.toISOString()]]);

    slow.resolve([gitlabMr({ title: 'Chegou tarde' }), gitlabMr({ id: 5002, iid: 13, references: { full: 'acme/loja/loja-api!13' } })]);
    const out = await running;

    expect(out.ok).toBe(false);
    expect(out.error).toBe(`${HOST}: mrs: tempo esgotado`);
    expect(out.changed).toEqual({ added: 0, updated: 0, removed: 0 });
    expect(mrRows(ctx)).toEqual([{ id: `gitlab:${HOST}:5001`, status: 'open', title: 'Guardado antes', origin: HOST }]);
    expect(runs(ctx).map((r) => [r.ok, r.error, r.count])).toEqual([[0, 'mrs: tempo esgotado', null]]);
  });

  it('cancelado no meio, a falha da CLI que vem do cancelamento não troca o motivo', async () => {
    const slow = deferred<unknown[]>();
    const ctx = mrCtx((cli, args) => (cli === 'glab' && endpointOf(args).includes('&author_id=') ? slow.promise : []), { ...CONFIG, azure: undefined });
    const controller = new AbortController();
    const running = syncMergeRequests(ctx, controller.signal);
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    slow.reject(new Error('glab cancelado'));
    const out = await running;
    expect(out.error).toBe(`${HOST}: sync cancelado`);
    expect(runs(ctx).map((r) => [r.ok, r.error])).toEqual([[0, 'sync cancelado']]);
  });

  it('já cancelado antes de começar, não chama a CLI', async () => {
    const ctx = mrCtx(sources({ creator: [azurePr()] }, () => [gitlabMr()]));
    seedItem(ctx, { id: 'ado:1', source: 'azure', ref: 'TASK#1', title: 'Card', project: 'Loja' });
    seedMr(ctx, { id: 'azure:acme:199' });
    const out = await syncMergeRequests(ctx, AbortSignal.abort(new Error('desligando')));
    expect(out.ok).toBe(false);
    expect(ctx.calls).toEqual([]);
    expect(mrRows(ctx).map((r) => r.id)).toEqual(['azure:acme:199']);
    expect(runs(ctx).map((r) => [r.origin, r.ok, r.error])).toEqual([
      ['azure:acme', 0, 'desligando'],
      [`gitlab:${HOST}`, 0, 'desligando'],
    ]);
  });
});

describe('refreshOpenMergeRequests', () => {
  it('relê só os abertos, um por um, e grava o que mudou', async () => {
    const ctx = mrCtx((cli, args) => {
      if (cli === 'az') {
        if (isPrShow(args)) return azurePr({ pullRequestId: Number(flag(args, '--id')), status: 'completed', closedDate: '2026-12-01T11:00:00.000Z' });
        if (isPrWorkItems(args)) return [workItem(12, 'Task', 'Ajustar o total')];
        return undefined;
      }
      const endpoint = endpointOf(args);
      if (endpoint === 'projects/acme%2Floja%2Floja-api/merge_requests/12') return gitlabMr({ title: 'Título novo', updated_at: '2026-12-01T10:00:00.000Z' });
      if (endpoint.endsWith('_issues')) return [];
      return undefined;
    });
    seedMr(ctx, { id: 'azure:acme:101', ref: 'loja-web!101' });
    seedMr(ctx, { id: 'azure:acme:90', ref: 'loja-web!90', status: 'merged', sourceState: 'completed', title: 'Já mergeado' });
    seedMr(ctx, storedGitlabMr());
    seedMr(ctx, storedGitlabMr({ id: `gitlab:${HOST}:4000`, ref: 'loja-api!3', status: 'closed', sourceState: 'closed', title: 'Já fechado' }));

    await refreshOpenMergeRequests(ctx, never());

    expect(mrRows(ctx)).toEqual([
      { id: 'azure:acme:101', status: 'merged', title: 'Ajusta o total do carrinho', origin: 'acme' },
      { id: 'azure:acme:90', status: 'merged', title: 'Já mergeado', origin: 'acme' },
      { id: `gitlab:${HOST}:4000`, status: 'closed', title: 'Já fechado', origin: HOST },
      { id: `gitlab:${HOST}:5001`, status: 'open', title: 'Título novo', origin: HOST },
    ]);
    // Os links e o nome curto do repositório seguem os do sync completo.
    const saved = listMergeRequests(ctx).mergeRequests;
    expect(saved.find((m) => m.id === 'azure:acme:101')!.links.map((l) => l.ref)).toEqual(['TASK#12']);
    expect(saved.find((m) => m.id === `gitlab:${HOST}:5001`)!.repo).toBe('loja/loja-api');
    // Nenhuma lista, nenhum MR fechado; a checagem não entra em sync_runs.
    expect(ctx.calls.some((c) => isPrList(c.args))).toBe(false);
    expect(ctx.calls.filter((c) => isPrShow(c.args)).map((c) => flag(c.args, '--id'))).toEqual(['101']);
    expect(ctx.calls.filter((c) => c.cli === 'glab').map((c) => endpointOf(c.args)).filter((e) => !e.endsWith('_issues'))).toEqual(['projects/acme%2Floja%2Floja-api/merge_requests/12']);
    expect(runs(ctx)).toEqual([]);
    expect(isPendingMrSyncRunning(ctx)).toBe(false);
  });

  it('uma fonte sem MR aberto não é chamada', async () => {
    const ctx = mrCtx((cli, args) => (cli === 'glab' && !endpointOf(args).endsWith('_issues') ? gitlabMr() : []));
    seedMr(ctx, { id: 'azure:acme:90', status: 'merged', sourceState: 'completed' });
    seedMr(ctx, storedGitlabMr());
    await refreshOpenMergeRequests(ctx, never());
    expect(ctx.calls.length).toBeGreaterThan(0);
    expect(ctx.calls.every((c) => c.cli === 'glab')).toBe(true);
  });

  it('a falha de um MR vai para o log e não impede os outros', async () => {
    const ctx = mrCtx((cli, args) => {
      if (cli === 'az') throw new Error('az saiu com código 1: sem rede');
      return endpointOf(args).endsWith('_issues') ? [] : gitlabMr({ state: 'merged', merged_at: '2026-12-01T11:00:00.000Z' });
    });
    seedMr(ctx, { id: 'azure:acme:101', ref: 'loja-web!101' });
    seedMr(ctx, storedGitlabMr());
    await refreshOpenMergeRequests(ctx, never());
    expect(mrRows(ctx).map((r) => [r.id, r.status])).toEqual([
      ['azure:acme:101', 'open'],
      [`gitlab:${HOST}:5001`, 'merged'],
    ]);
    expect(ctx.logs).toEqual(['warn: MR pendente loja-web!101: az saiu com código 1: sem rede']);
  });

  it('pula os MRs de uma origem que saiu do board.json', async () => {
    const ctx = mrCtx(() => undefined);
    seedMr(ctx, { id: 'azure:outra:7', origin: 'outra', ref: 'loja-web!7' });
    seedMr(ctx, storedGitlabMr({ id: 'gitlab:gitlab.outro.example:1', origin: 'gitlab.outro.example' }));
    await refreshOpenMergeRequests(ctx, never());
    expect(ctx.calls).toEqual([]);
    expect(ctx.logs).toEqual([]);
  });

  it('cancelado no meio, não grava o que chega depois', async () => {
    const slow = deferred<unknown>();
    const ctx = mrCtx((cli, args) => (cli === 'az' && isPrShow(args) ? slow.promise : []));
    seedMr(ctx, { id: 'azure:acme:101', ref: 'loja-web!101' });
    const controller = new AbortController();
    const running = refreshOpenMergeRequests(ctx, controller.signal);
    expect(isPendingMrSyncRunning(ctx)).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
    controller.abort();
    slow.resolve(azurePr({ status: 'completed', closedDate: '2026-12-01T11:00:00.000Z' }));
    await running;
    expect(mrRows(ctx).map((r) => r.status)).toEqual(['open']);
    expect(ctx.logs).toEqual([]);
  });

  it('duas chamadas ao mesmo tempo viram uma checagem só', async () => {
    const ctx = mrCtx((cli, args) => (cli === 'az' && isPrShow(args) ? azurePr() : []));
    seedMr(ctx, { id: 'azure:acme:101', ref: 'loja-web!101' });
    await Promise.all([refreshOpenMergeRequests(ctx, never()), refreshOpenMergeRequests(ctx, never())]);
    expect(ctx.calls.filter((c) => isPrShow(c.args))).toHaveLength(1);
  });
});

describe('listMergeRequests', () => {
  it('põe os abertos primeiro e, em cada grupo, a atividade mais recente em cima', () => {
    const ctx = mrCtx();
    seedMr(ctx, { id: 'azure:acme:1', status: 'merged', sourceState: 'completed', updatedAt: '2026-11-30T10:00:00.000Z', closedAt: '2026-11-30T10:00:00.000Z' });
    seedMr(ctx, { id: 'azure:acme:2', status: 'open', updatedAt: '2026-11-10T10:00:00.000Z' });
    seedMr(ctx, storedGitlabMr({ id: `gitlab:${HOST}:3`, status: 'closed', sourceState: 'closed', updatedAt: '2026-11-29T10:00:00.000Z', closedAt: '2026-11-29T10:00:00.000Z' }));
    seedMr(ctx, storedGitlabMr({ id: `gitlab:${HOST}:4`, status: 'open', updatedAt: '2026-11-28T10:00:00.000Z' }));
    seedMr(ctx, { id: 'azure:acme:5', status: 'closed', sourceState: 'abandoned', updatedAt: '2026-11-05T10:00:00.000Z', closedAt: '2026-11-05T10:00:00.000Z' });

    const out = listMergeRequests(ctx);
    expect(out.mergeRequests.map((m) => [m.id, m.status])).toEqual([
      [`gitlab:${HOST}:4`, 'open'],
      ['azure:acme:2', 'open'],
      ['azure:acme:1', 'merged'],
      [`gitlab:${HOST}:3`, 'closed'],
      ['azure:acme:5', 'closed'],
    ]);
    expect(out.days).toBe(30);
    expect(out.running).toBe(false);
    expect(out.syncs).toEqual([]);
    expect(listMergeRequests(ctx, { running: true }).running).toBe(true);
  });

  it('devolve o MR com os campos que a tela e a Iris leem, sem `delivery` e sem `plugins` quando não há plugin', () => {
    const ctx = mrCtx();
    seedMr(ctx, {
      description: 'Corrige o arredondamento do total.',
      draft: true,
      reviewers: [{ name: 'Bruno Lima', vote: 'aprovou', required: true }],
      mergeStatus: 'succeeded',
    });
    const [mr] = listMergeRequests(ctx).mergeRequests;
    expect(mr).toEqual({
      id: 'azure:acme:101',
      source: 'azure',
      origin: 'acme',
      ref: 'loja-web!101',
      title: 'Ajusta o total do carrinho',
      description: 'Corrige o arredondamento do total.',
      url: 'https://dev.azure.com/acme/Loja/_git/loja-web/pullrequest/101',
      project: 'Loja',
      repo: 'loja-web',
      status: 'open',
      sourceState: 'active',
      draft: true,
      author: 'Ana Souza',
      roles: ['author'],
      reviewers: [{ name: 'Bruno Lima', vote: 'aprovou', required: true }],
      sourceBranch: 'feature/carrinho',
      targetBranch: 'develop',
      mergeStatus: 'succeeded',
      links: [],
      createdAt: '2026-11-20T10:00:00.000Z',
      updatedAt: '2026-11-20T10:00:00.000Z',
      closedAt: null,
      syncedAt: '2026-11-30T08:00:00.000Z',
      mergeCommit: null,
      headSha: null,
    } satisfies MergeRequestView);
    expect(Object.keys(mr!)).not.toContain('delivery');
    expect(Object.keys(mr!)).not.toContain('plugins');
  });

  it('marca os cards ligados que estão guardados no quadro e usa a ref e o título de lá', () => {
    const ctx = mrCtx();
    seedItem(ctx, { id: 'ado:12', source: 'azure', ref: 'US#12', title: 'Carrinho com frete (título do quadro)', project: 'Loja' });
    seedMr(ctx, {
      links: [
        { itemId: 'ado:12', ref: 'WI#12', title: 'Título na hora do sync', type: 'User Story', state: 'Active', url: 'https://dev.azure.com/acme/_workitems/edit/12' },
        { itemId: 'ado:13', ref: 'BUG#13', title: 'Total errado', type: 'Bug', state: 'New', url: 'https://dev.azure.com/acme/_workitems/edit/13' },
      ],
    });
    const [mr] = listMergeRequests(ctx).mergeRequests;
    expect(mr!.links).toEqual([
      { itemId: 'ado:12', ref: 'US#12', title: 'Carrinho com frete (título do quadro)', type: 'User Story', state: 'Active', url: 'https://dev.azure.com/acme/_workitems/edit/12', stored: true },
      { itemId: 'ado:13', ref: 'BUG#13', title: 'Total errado', type: 'Bug', state: 'New', url: 'https://dev.azure.com/acme/_workitems/edit/13', stored: false },
    ]);
  });

  it('põe os dados dos plugins em mr.plugins[<plugin>], só nos MRs que têm dado', () => {
    const ctx = mrCtx();
    seedMr(ctx, { id: 'azure:acme:1', status: 'merged', sourceState: 'completed' });
    seedMr(ctx, { id: 'azure:acme:2' });
    seedMr(ctx, { id: 'azure:acme:3', updatedAt: '2026-11-01T10:00:00.000Z' });
    let seen: string[] = [];
    const out = listMergeRequests(ctx, {
      extras: (mrs) => {
        // Os plugins recebem a lista pronta (na ordem da tela, com os links marcados).
        seen = mrs.map((m) => m.id);
        return { entrega: { 'azure:acme:1': { state: 'awaiting' }, 'azure:acme:404': { state: 'x' } }, outro: { 'azure:acme:1': 1, 'azure:acme:2': null } };
      },
    });
    expect(seen).toEqual(['azure:acme:2', 'azure:acme:3', 'azure:acme:1']);
    expect(out.mergeRequests.map((m) => [m.id, m.plugins])).toEqual([
      ['azure:acme:2', { outro: null }],
      ['azure:acme:3', undefined],
      ['azure:acme:1', { entrega: { state: 'awaiting' }, outro: 1 }],
    ]);
  });

  it('um plugin que lança não tira a lista do ar', () => {
    const ctx = mrCtx();
    seedMr(ctx);
    const out = listMergeRequests(ctx, {
      extras: () => {
        throw new Error('plugin quebrado');
      },
    });
    expect(out.mergeRequests.map((m) => m.id)).toEqual(['azure:acme:101']);
    expect(ctx.logs).toEqual(['warn: MRs: os dados dos plugins falharam: plugin quebrado']);
  });

  it('traz a última tentativa e o último sucesso do sync, por origem', async () => {
    let fail = false;
    const ctx = mrCtx(
      sources({}, () => {
        if (fail) throw new Error('glab saiu com código 1: sem rede');
        return [gitlabMr()];
      }),
    );
    await syncMergeRequests(ctx, never());
    ctx.advance(60_000);
    fail = true;
    await syncMergeRequests(ctx, never());

    const later = new Date(NOW.getTime() + 60_000).toISOString();
    const byOrigin = (list: { origin: string }[]) => [...list].sort((a, b) => a.origin.localeCompare(b.origin));
    const expected = [
      { origin: 'azure:acme', last: { startedAt: later, ok: true, error: null }, lastOkAt: later },
      { origin: `gitlab:${HOST}`, last: { startedAt: later, ok: false, error: 'glab saiu com código 1: sem rede' }, lastOkAt: NOW.toISOString() },
    ];
    expect(byOrigin(mrSyncStates(ctx))).toEqual(expected);
    expect(byOrigin(listMergeRequests(ctx).syncs)).toEqual(expected);
  });

  it('mostra como em andamento (ok null) a tentativa que ainda não terminou', async () => {
    const slow = deferred<unknown[]>();
    const ctx = mrCtx((cli, args) => (cli === 'glab' && endpointOf(args).includes('&author_id=') ? slow.promise : []), { ...CONFIG, azure: undefined });
    const running = syncMergeRequests(ctx, never());
    await new Promise((r) => setTimeout(r, 10));
    expect(mrSyncStates(ctx)).toEqual([{ origin: `gitlab:${HOST}`, last: { startedAt: NOW.toISOString(), ok: null, error: null }, lastOkAt: null }]);
    slow.resolve([]);
    await running;
    expect(mrSyncStates(ctx)[0]!.last.ok).toBe(true);
  });
});

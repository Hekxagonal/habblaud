// Fork (Board): os comentários de um MR/PR: as notas do GitLab e as threads do Azure viram SourceComment, a cópia
// guardada vale enquanto o MR não muda, e a rota responde 404, 409 (ref ambígua) e 502 (fonte fora e sem cópia).
import { describe, expect, it } from 'vitest';
import { BoardError } from '../ctx';
import { findMr, getMrComments, mergeRequestComments } from './comments';
import { CONFIG, deferred, endpointOf, flag, HOST, isPrThreads, mrCtx, NOW, ORG, seedMr, storedGitlabMr, type FakeCli } from './test-fixtures';

const note = (body: string, over: Record<string, unknown> = {}) => ({ body, system: false, created_at: '2026-11-28T10:00:00.000Z', author: { name: 'Bruno Lima' }, ...over });

const NOTES = [
  note('Pode trocar o nome desta função?', {
    created_at: '2026-11-28T10:00:00.000Z',
    resolvable: true,
    resolved: false,
    position: { new_path: 'src/frete.ts', new_line: 42, old_path: 'src/frete.ts', old_line: 40 },
  }),
  note('mudou o título', { system: true, created_at: '2026-11-28T10:05:00.000Z' }),
  note('   ', { created_at: '2026-11-28T10:06:00.000Z' }),
  note('Troquei.', { created_at: '2026-11-28T11:00:00.000Z', author: { name: 'Ana Souza' }, resolvable: true, resolved: true, position: { new_path: null, new_line: null, old_path: 'src/antigo.ts', old_line: 7 } }),
  note('Aprovado!', { created_at: '2026-11-28T12:00:00.000Z' }),
];

const NOTES_ENDPOINT = 'projects/acme%2Floja%2Floja-api/merge_requests/12/notes?sort=asc&per_page=100&page=';

/** Responde as notas do MR do GitLab (uma página). */
const notesCli = (notes: () => unknown): FakeCli => (cli, args) => (cli === 'glab' && endpointOf(args).startsWith(NOTES_ENDPOINT) ? notes() : undefined);

const thread = (comments: unknown[], over: Record<string, unknown> = {}) => ({ status: 'active', comments, ...over });
const threadComment = (content: string | null, publishedDate: string, over: Record<string, unknown> = {}) => ({ content, commentType: 'text', publishedDate, author: { displayName: 'Bruno Lima' }, ...over });

const THREADS = {
  value: [
    thread([threadComment('Falta tratar o total zerado.', '2026-11-21T10:00:00.000Z'), threadComment('Tratei.', '2026-11-21T12:00:00.000Z', { author: { displayName: 'Ana Souza' } })], {
      status: 'fixed',
      threadContext: { filePath: '/src/carrinho.ts', rightFileStart: { line: 18 } },
    }),
    thread([threadComment('Ana Souza votou 10', '2026-11-21T09:00:00.000Z', { commentType: 'system' })], { status: null }),
    thread([threadComment('Apagado', '2026-11-21T09:30:00.000Z')], { isDeleted: true }),
    thread([threadComment('Comentário apagado', '2026-11-21T09:40:00.000Z', { isDeleted: true }), threadComment('Dúvida geral sobre o PR.', '2026-11-21T11:00:00.000Z', { author: undefined })], {
      status: 'customStatus',
      threadContext: { filePath: '/README.md', leftFileStart: { line: 3 } },
    }),
    thread([threadComment(null, '2026-11-21T13:00:00.000Z'), threadComment('Sem arquivo.', '2026-11-21T08:00:00.000Z')], { status: 'active', threadContext: null }),
  ],
};

const threadsCli = (threads: () => unknown): FakeCli => (cli, args) => (cli === 'az' && isPrThreads(args) ? threads() : undefined);

describe('comentários do GitLab', () => {
  it('lê as notas sem as de sistema, com arquivo:linha e a situação da discussão', async () => {
    const ctx = mrCtx(notesCli(() => NOTES));
    const mr = seedMr(ctx, storedGitlabMr());
    const got = await getMrComments(ctx, mr);
    expect(got).toEqual({
      cached: false,
      fetchedAt: NOW.toISOString(),
      comments: [
        { author: 'Bruno Lima', at: '2026-11-28T10:00:00.000Z', format: 'markdown', content: 'Pode trocar o nome desta função?', context: 'src/frete.ts:42', status: 'aberto' },
        { author: 'Ana Souza', at: '2026-11-28T11:00:00.000Z', format: 'markdown', content: 'Troquei.', context: 'src/antigo.ts:7', status: 'resolvido' },
        { author: 'Bruno Lima', at: '2026-11-28T12:00:00.000Z', format: 'markdown', content: 'Aprovado!', context: null, status: null },
      ],
    });
    expect(ctx.calls.map((c) => c.args)).toEqual([['api', '--hostname', HOST, `${NOTES_ENDPOINT}1`]]);
  });

  it('segue as páginas das notas enquanto vêm cheias', async () => {
    const ctx = mrCtx((_cli, args) => {
      const page = Number(/&page=(\d+)$/.exec(endpointOf(args))?.[1]);
      return page === 1 ? Array.from({ length: 100 }, (_, i) => note(`Comentário ${i}`)) : [note('O último')];
    });
    const got = await getMrComments(ctx, seedMr(ctx, storedGitlabMr()));
    expect(got.comments).toHaveLength(101);
    expect(ctx.calls.map((c) => endpointOf(c.args))).toEqual([`${NOTES_ENDPOINT}1`, `${NOTES_ENDPOINT}2`]);
  });

  it('usa a cópia guardada enquanto o MR não muda, e relê com refresh ou quando o MR muda', async () => {
    let notes = [note('Primeiro')];
    const ctx = mrCtx(notesCli(() => notes));
    const mr = seedMr(ctx, storedGitlabMr());

    expect((await getMrComments(ctx, mr)).cached).toBe(false);
    notes = [note('Primeiro'), note('Segundo')];
    ctx.advance(3 * 86_400_000);
    // Dias depois, sem o MR mudar: a cópia ainda vale e a fonte não é chamada.
    const cached = await getMrComments(ctx, mr);
    expect(cached).toMatchObject({ cached: true, fetchedAt: NOW.toISOString() });
    expect(cached.comments.map((c) => c.content)).toEqual(['Primeiro']);
    expect(ctx.calls).toHaveLength(1);

    // refresh: lê de novo e troca a cópia.
    const fresh = await getMrComments(ctx, mr, { refresh: true });
    expect(fresh.cached).toBe(false);
    expect(fresh.comments.map((c) => c.content)).toEqual(['Primeiro', 'Segundo']);
    expect(ctx.calls).toHaveLength(2);
    expect((await getMrComments(ctx, mr)).comments).toHaveLength(2);
    expect(ctx.calls).toHaveLength(2);

    // O MR mudou na fonte (o sync trouxe um updated_at mais novo): a cópia não vale mais.
    notes = [note('Terceiro')];
    const changed = await getMrComments(ctx, { ...mr, updatedAt: '2026-12-05T00:00:00.000Z' });
    expect(changed.cached).toBe(false);
    expect(changed.comments.map((c) => c.content)).toEqual(['Terceiro']);
    expect(ctx.db.all('SELECT mr_id, fetched_for FROM mr_comments_cache')).toEqual([{ mr_id: mr.id, fetched_for: '2026-12-05T00:00:00.000Z' }]);
  });

  it('dois pedidos ao mesmo tempo viram uma leitura só', async () => {
    const slow = deferred<unknown>();
    const ctx = mrCtx(notesCli(() => slow.promise));
    const mr = seedMr(ctx, storedGitlabMr());
    const both = Promise.all([getMrComments(ctx, mr), getMrComments(ctx, mr, { refresh: true })]);
    await new Promise((r) => setTimeout(r, 10));
    slow.resolve([note('Um só')]);
    const [a, b] = await both;
    expect(a).toEqual(b);
    expect(ctx.calls).toHaveLength(1);
  });
});

describe('comentários do Azure DevOps', () => {
  it('lê as threads do PR em ordem de data, sem os de sistema e os apagados, com a situação no primeiro comentário', async () => {
    const ctx = mrCtx(threadsCli(() => THREADS));
    const mr = seedMr(ctx);
    const got = await getMrComments(ctx, mr);
    expect(got.cached).toBe(false);
    expect(got.comments).toEqual([
      { author: 'Bruno Lima', at: '2026-11-21T08:00:00.000Z', format: 'markdown', content: 'Sem arquivo.', context: null, status: 'ativo' },
      { author: 'Bruno Lima', at: '2026-11-21T10:00:00.000Z', format: 'markdown', content: 'Falta tratar o total zerado.', context: 'src/carrinho.ts:18', status: 'resolvido' },
      { author: '?', at: '2026-11-21T11:00:00.000Z', format: 'markdown', content: 'Dúvida geral sobre o PR.', context: 'README.md:3', status: 'customStatus' },
      { author: 'Ana Souza', at: '2026-11-21T12:00:00.000Z', format: 'markdown', content: 'Tratei.', context: 'src/carrinho.ts:18', status: null },
    ]);
    // Só GET, no recurso das threads, com o projeto, o repositório e o número do PR.
    const { args } = ctx.calls[0]!;
    expect(ctx.calls).toHaveLength(1);
    expect(flag(args, '--org')).toBe(ORG);
    expect(flag(args, '--http-method')).toBe('GET');
    expect([flag(args, '--area'), flag(args, '--resource')]).toEqual(['git', 'pullRequestThreads']);
    expect(args.slice(args.indexOf('--route-parameters') + 1)).toEqual(['project=Loja', 'repositoryId=loja-web', 'pullRequestId=101']);
  });

  it('a cópia de um PR aberto vale por 15 minutos', async () => {
    const ctx = mrCtx(threadsCli(() => THREADS));
    const mr = seedMr(ctx);
    await getMrComments(ctx, mr);
    ctx.advance(14 * 60_000);
    expect((await getMrComments(ctx, mr)).cached).toBe(true);
    expect(ctx.calls).toHaveLength(1);
    ctx.advance(2 * 60_000);
    expect((await getMrComments(ctx, mr)).cached).toBe(false);
    expect(ctx.calls).toHaveLength(2);
  });

  it('a cópia de um PR fechado vale para sempre se foi lida depois do fechamento', async () => {
    const ctx = mrCtx(threadsCli(() => THREADS));
    const open = seedMr(ctx);
    await getMrComments(ctx, open);
    // Fechou depois da leitura: lê de novo uma vez, e essa cópia fica.
    ctx.advance(60 * 60_000);
    const closedAt = new Date(NOW.getTime() + 30 * 60_000).toISOString();
    const closed = { ...open, status: 'merged' as const, closedAt, updatedAt: closedAt };
    expect((await getMrComments(ctx, closed)).cached).toBe(false);
    ctx.advance(90 * 86_400_000);
    expect((await getMrComments(ctx, closed)).cached).toBe(true);
    expect(ctx.calls).toHaveLength(2);
  });

  it('sem o Azure no board.json, não chama a CLI', async () => {
    const ctx = mrCtx(threadsCli(() => THREADS), { ...CONFIG, azure: undefined });
    await expect(getMrComments(ctx, seedMr(ctx))).rejects.toThrow('Azure DevOps não configurado');
    expect(ctx.calls).toEqual([]);
  });
});

describe('findMr', () => {
  it('acha pelo id ou pela ref (sem diferenciar maiúsculas); ref repetida vira candidatos', () => {
    const ctx = mrCtx();
    seedMr(ctx, { id: 'azure:acme:12', ref: 'loja-api!12' });
    seedMr(ctx, storedGitlabMr());
    seedMr(ctx, { id: 'azure:acme:101', ref: 'loja-web!101' });
    expect(findMr(ctx, 'nada!1')).toBeNull();
    expect(findMr(ctx, 'LOJA-WEB!101')).toMatchObject({ mr: { id: 'azure:acme:101' } });
    expect(findMr(ctx, `gitlab:${HOST}:5001`)).toMatchObject({ mr: { id: `gitlab:${HOST}:5001` } });
    const ambiguous = findMr(ctx, 'loja-api!12');
    expect(ambiguous && 'candidates' in ambiguous && ambiguous.candidates.map((m) => m.id).sort()).toEqual(['azure:acme:12', `gitlab:${HOST}:5001`]);
  });
});

describe('mergeRequestComments', () => {
  it('responde o MR e os comentários, pela ref ou pelo id', async () => {
    const ctx = mrCtx(notesCli(() => [note('Aprovado!')]));
    seedMr(ctx, storedGitlabMr({ status: 'merged' }));
    const expected = {
      mr: { id: `gitlab:${HOST}:5001`, ref: 'loja-api!12', title: 'Corrige o cálculo do frete', url: `https://${HOST}/acme/loja/loja-api/-/merge_requests/12`, status: 'merged' },
      comments: [{ author: 'Bruno Lima', at: '2026-11-28T10:00:00.000Z', format: 'markdown', content: 'Aprovado!', context: null, status: null }],
      fetchedAt: NOW.toISOString(),
      cached: false,
    };
    expect(await mergeRequestComments(ctx, ' Loja-API!12 ', false)).toEqual(expected);
    // De novo, pelo id: vem da cópia, sem `error`.
    expect(await mergeRequestComments(ctx, `gitlab:${HOST}:5001`, false)).toEqual({ ...expected, cached: true });
    expect(ctx.calls).toHaveLength(1);
    // refresh=1 lê da fonte de novo.
    expect((await mergeRequestComments(ctx, 'loja-api!12', true)).cached).toBe(false);
    expect(ctx.calls).toHaveLength(2);
  });

  it('404 para um MR que não está guardado', async () => {
    const ctx = mrCtx();
    const err = await mergeRequestComments(ctx, 'loja-web!999', false).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BoardError);
    expect(err).toMatchObject({ status: 404, message: 'MR não encontrado: loja-web!999 (só os MRs/PRs do sync aparecem aqui)' });
    expect(ctx.calls).toEqual([]);
  });

  it('409 com os candidatos quando a ref é de mais de um MR; pelo id, resolve', async () => {
    const ctx = mrCtx(notesCli(() => []));
    seedMr(ctx, { id: 'azure:acme:12', ref: 'loja-api!12', title: 'PR do Azure' });
    seedMr(ctx, storedGitlabMr());
    const err = (await mergeRequestComments(ctx, 'loja-api!12', false).catch((e: unknown) => e)) as BoardError;
    expect(err).toBeInstanceOf(BoardError);
    expect(err.status).toBe(409);
    expect(err.message).toBe('"loja-api!12" é ambíguo: use o id');
    const candidates = (err.extra as { candidates: { id: string }[] }).candidates;
    expect([...candidates].sort((a, b) => a.id.localeCompare(b.id))).toEqual([
      { id: 'azure:acme:12', ref: 'loja-api!12', title: 'PR do Azure' },
      { id: `gitlab:${HOST}:5001`, ref: 'loja-api!12', title: 'Corrige o cálculo do frete' },
    ]);
    expect(ctx.calls).toEqual([]);
    expect((await mergeRequestComments(ctx, `gitlab:${HOST}:5001`, false)).mr.id).toBe(`gitlab:${HOST}:5001`);
  });

  it('502 quando a fonte falha e não há cópia guardada', async () => {
    const ctx = mrCtx(
      threadsCli(() => {
        throw new Error('az excedeu 90000ms');
      }),
    );
    seedMr(ctx);
    const err = await mergeRequestComments(ctx, 'loja-web!101', false).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BoardError);
    expect(err).toMatchObject({ status: 502, message: 'não foi possível ler da fonte agora: az excedeu 90000ms' });
    expect(ctx.db.all('SELECT * FROM mr_comments_cache')).toEqual([]);
  });

  it('quando a fonte falha e há cópia guardada, devolve a cópia com o erro', async () => {
    let down = false;
    const ctx = mrCtx(
      threadsCli(() => {
        if (down) throw new Error('az excedeu 90000ms');
        return THREADS;
      }),
    );
    seedMr(ctx);
    const first = await mergeRequestComments(ctx, 'loja-web!101', false);
    down = true;
    ctx.advance(60 * 60_000);
    const second = await mergeRequestComments(ctx, 'loja-web!101', false);
    expect(second).toEqual({ ...first, cached: true, error: 'az excedeu 90000ms' });
    expect(second.fetchedAt).toBe(NOW.toISOString());
    // A cópia guardada continua a mesma.
    expect(ctx.db.all<{ fetched_at: string }>('SELECT fetched_at FROM mr_comments_cache')).toEqual([{ fetched_at: NOW.toISOString() }]);
    // Com refresh também: a fonte continua fora.
    expect(await mergeRequestComments(ctx, 'loja-web!101', true)).toEqual(second);
  });

  it('um MR de um host que saiu do board.json é recusado pela allowlist e vira 502', async () => {
    const ctx = mrCtx(notesCli(() => []));
    seedMr(ctx, storedGitlabMr({ id: 'gitlab:gitlab.outro.example:1', origin: 'gitlab.outro.example' }));
    const err = (await mergeRequestComments(ctx, 'loja-api!12', false).catch((e: unknown) => e)) as BoardError;
    expect(err.status).toBe(502);
    expect(err.message).toContain('--hostname fora dos hosts configurados');
    expect(ctx.calls).toEqual([]);
  });
});

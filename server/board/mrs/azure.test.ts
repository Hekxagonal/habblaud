// Fork (Board): os PRs do Azure DevOps viram linhas de `merge_requests`: status, rascunho, revisores e votos, meu papel,
// work items ligados, a janela de dias e as duas listas rodando uma depois da outra.
import { describe, expect, it } from 'vitest';
import { parseBoardConfig } from '../config';
import { fetchAzureMrs, fetchAzurePr } from './azure';
import { ANA, azurePr, BRUNO, CONFIG, flag, isPrList, isPrShow, isPrWorkItems, mrCtx, NOW, ORG, workItem, type FakeCli } from './test-fixtures';

const azure = parseBoardConfig(CONFIG).azure!;

/** Responde as listas (por filtro) e os work items de cada PR. */
const cliWith = (lists: { creator?: unknown[]; reviewer?: unknown[] }, workItems: Record<string, unknown[]> = {}): FakeCli => (cli, args) => {
  if (cli !== 'az') return undefined;
  if (isPrList(args)) return args.includes('--creator') ? (lists.creator ?? []) : (lists.reviewer ?? []);
  if (isPrWorkItems(args)) return workItems[flag(args, '--id') ?? ''] ?? [];
  return undefined;
};

describe('fetchAzureMrs', () => {
  it('normaliza um PR aberto: id, ref, endereço, branches, autor, papel e descrição', async () => {
    const ctx = mrCtx(cliWith({ creator: [azurePr()] }));
    const [mr] = await fetchAzureMrs(ctx, azure, ['Loja'], 30);
    expect(mr).toEqual({
      id: 'azure:acme:101',
      source: 'azure',
      origin: 'acme',
      ref: 'loja-web!101',
      title: 'Ajusta o total do carrinho',
      description: 'Corrige o arredondamento do total.',
      url: `${ORG}/Loja/_git/loja-web/pullrequest/101`,
      project: 'Loja',
      repo: 'loja-web',
      status: 'open',
      sourceState: 'active',
      draft: false,
      author: 'Ana Souza',
      roles: ['author'],
      reviewers: [{ name: 'Bruno Lima', vote: 'aprovou', required: true }],
      sourceBranch: 'feature/carrinho',
      targetBranch: 'develop',
      mergeStatus: 'succeeded',
      mergeCommit: null,
      links: [],
      createdAt: '2026-11-20T10:00:00.000Z',
      updatedAt: '2026-11-20T10:00:00.000Z',
      closedAt: null,
      syncedAt: NOW.toISOString(),
    });
  });

  it('mapeia o status (active, completed, abandoned) e guarda o commit do merge só no PR completado', async () => {
    const closedDate = '2026-11-22T18:00:00.000Z';
    const ctx = mrCtx(
      cliWith({
        creator: [
          azurePr({ pullRequestId: 1, status: 'active' }),
          azurePr({ pullRequestId: 2, status: 'completed', closedDate }),
          azurePr({ pullRequestId: 3, status: 'abandoned', closedDate }),
          azurePr({ pullRequestId: 4, status: 'notSet' }),
        ],
      }),
    );
    const mrs = await fetchAzureMrs(ctx, azure, ['Loja'], 30);
    expect(mrs.map((m) => [m.status, m.sourceState, m.mergeCommit, m.closedAt, m.updatedAt])).toEqual([
      ['open', 'active', null, null, '2026-11-20T10:00:00.000Z'],
      ['merged', 'completed', 'a1b2c3', closedDate, closedDate],
      ['closed', 'abandoned', null, closedDate, closedDate],
      ['open', 'notSet', null, null, '2026-11-20T10:00:00.000Z'],
    ]);
  });

  it('marca o rascunho e deixa a descrição vazia como null', async () => {
    const ctx = mrCtx(cliWith({ creator: [azurePr({ isDraft: true, description: '   ' }), azurePr({ pullRequestId: 102, isDraft: null, description: null })] }));
    const mrs = await fetchAzureMrs(ctx, azure, ['Loja'], 30);
    expect(mrs.map((m) => [m.draft, m.description])).toEqual([
      [true, null],
      [false, null],
    ]);
  });

  it('traduz os votos dos revisores', async () => {
    const reviewers = [
      { ...BRUNO, vote: 10, isRequired: true },
      { displayName: 'Revisor 2', vote: 5 },
      { displayName: 'Revisor 3', vote: -5 },
      { displayName: 'Revisor 4', vote: -10 },
      { displayName: 'Revisor 5', vote: 0 },
      { uniqueName: 'revisor6@acme.example', vote: 7 },
      {},
    ];
    const ctx = mrCtx(cliWith({ creator: [azurePr({ reviewers })] }));
    const [mr] = await fetchAzureMrs(ctx, azure, ['Loja'], 30);
    expect(mr!.reviewers).toEqual([
      { name: 'Bruno Lima', vote: 'aprovou', required: true },
      { name: 'Revisor 2', vote: 'aprovou com sugestões', required: false },
      { name: 'Revisor 3', vote: 'aguardando autor', required: false },
      { name: 'Revisor 4', vote: 'rejeitou', required: false },
      { name: 'Revisor 5', vote: null, required: false },
      { name: 'revisor6@acme.example', vote: '7', required: false },
      { name: '?', vote: null, required: false },
    ]);
  });

  it('dá os papéis pelo e-mail (sem diferenciar maiúsculas): autor, revisor, os dois ou nenhum', async () => {
    const me = { displayName: 'Ana Souza', uniqueName: 'Ana.Souza@ACME.example' };
    const ctx = mrCtx(
      cliWith({
        creator: [azurePr({ pullRequestId: 1, createdBy: me, reviewers: [] }), azurePr({ pullRequestId: 2, createdBy: ANA, reviewers: [{ ...me, vote: 0 }] })],
        reviewer: [azurePr({ pullRequestId: 3, createdBy: BRUNO, reviewers: [{ ...ANA, vote: 10 }] }), azurePr({ pullRequestId: 4, createdBy: BRUNO, reviewers: null })],
      }),
    );
    const mrs = await fetchAzureMrs(ctx, azure, ['Loja'], 30);
    expect(mrs.map((m) => [m.ref, m.author, m.roles])).toEqual([
      ['loja-web!1', 'Ana Souza', ['author']],
      ['loja-web!2', 'Ana Souza', ['author', 'reviewer']],
      ['loja-web!3', 'Bruno Lima', ['reviewer']],
      ['loja-web!4', 'Bruno Lima', []],
    ]);
  });

  it('liga os work items do PR, com o prefixo do tipo na ref', async () => {
    const ctx = mrCtx(cliWith({ creator: [azurePr()] }, { '101': [workItem(12, 'User Story', 'Carrinho com frete'), workItem(13, 'Bug', 'Total errado', 'Resolved'), workItem(14, undefined, 'Sem tipo'), { id: 15 }] }));
    const [mr] = await fetchAzureMrs(ctx, azure, ['Loja'], 30);
    expect(mr!.links).toEqual([
      { itemId: 'ado:12', ref: 'US#12', title: 'Carrinho com frete', type: 'User Story', state: 'Active', url: `${ORG}/_workitems/edit/12` },
      { itemId: 'ado:13', ref: 'BUG#13', title: 'Total errado', type: 'Bug', state: 'Resolved', url: `${ORG}/_workitems/edit/13` },
      { itemId: 'ado:14', ref: 'WI#14', title: 'Sem tipo', type: null, state: 'Active', url: `${ORG}/_workitems/edit/14` },
      { itemId: 'ado:15', ref: 'WI#15', title: 'Work item 15', type: null, state: null, url: `${ORG}/_workitems/edit/15` },
    ]);
  });

  it('a ref do work item ligado segue o azure.typePrefixes do board.json', async () => {
    const custom = parseBoardConfig({ ...CONFIG, azure: { ...CONFIG.azure, typePrefixes: { 'Change Request': 'CHG' } } }).azure!;
    const ctx = mrCtx(cliWith({ creator: [azurePr()] }, { '101': [workItem(21, 'Change Request', 'Troca o gateway'), workItem(22, 'Bug', 'Total errado')] }));
    expect((await fetchAzureMrs(ctx, custom, ['Loja'], 30))[0]!.links.map((l) => l.ref)).toEqual(['CHG#21', 'BUG#22']);
    expect((await fetchAzureMrs(ctx, azure, ['Loja'], 30))[0]!.links.map((l) => l.ref)).toEqual(['CR#21', 'BUG#22']);
  });

  it('fica só com os PRs com atividade na janela e junta as duas listas sem repetir', async () => {
    const ctx = mrCtx(
      cliWith({
        creator: [
          azurePr({ pullRequestId: 1 }),
          // Fechado há mais de 30 dias.
          azurePr({ pullRequestId: 2, status: 'completed', creationDate: '2026-09-01T10:00:00.000Z', closedDate: '2026-10-20T10:00:00.000Z' }),
          // Aberto há mais de 30 dias: a atividade de um PR aberto é a criação.
          azurePr({ pullRequestId: 3, creationDate: '2026-10-01T10:00:00.000Z' }),
          // Criado há muito tempo, fechado na janela.
          azurePr({ pullRequestId: 4, status: 'completed', creationDate: '2026-09-01T10:00:00.000Z', closedDate: '2026-11-30T10:00:00.000Z' }),
        ],
        reviewer: [azurePr({ pullRequestId: 1 }), azurePr({ pullRequestId: 5, createdBy: BRUNO, reviewers: [{ ...ANA, vote: 0 }] })],
      }),
    );
    const mrs = await fetchAzureMrs(ctx, azure, ['Loja'], 30);
    expect(mrs.map((m) => m.id)).toEqual(['azure:acme:1', 'azure:acme:4', 'azure:acme:5']);
    // Só os PRs que ficaram tiveram os work items lidos.
    expect(ctx.calls.filter((c) => isPrWorkItems(c.args)).map((c) => flag(c.args, '--id'))).toEqual(['1', '4', '5']);
  });

  it('pede as listas uma por vez, por projeto, com o meu e-mail e só comandos de leitura', async () => {
    let running = 0;
    let most = 0;
    const ctx = mrCtx(async (_cli, args) => {
      if (!isPrList(args)) return [];
      running++;
      most = Math.max(most, running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      return [];
    });
    await fetchAzureMrs(ctx, azure, ['Loja', 'Loja Interna'], 30);
    expect(most).toBe(1);
    expect(ctx.calls.map((c) => [flag(c.args, '--project'), c.args.includes('--creator') ? 'creator' : 'reviewer'])).toEqual([
      ['Loja', 'creator'],
      ['Loja', 'reviewer'],
      ['Loja Interna', 'creator'],
      ['Loja Interna', 'reviewer'],
    ]);
    for (const c of ctx.calls) {
      expect(c.cli).toBe('az');
      expect(flag(c.args, '--org')).toBe(ORG);
      expect(flag(c.args, c.args.includes('--creator') ? '--creator' : '--reviewer')).toBe('ana.souza@acme.example');
      expect(flag(c.args, '--status')).toBe('all');
    }
  });

  it('sem projeto nenhum, não chama a CLI', async () => {
    const ctx = mrCtx();
    expect(await fetchAzureMrs(ctx, azure, [], 30)).toEqual([]);
    expect(ctx.calls).toEqual([]);
  });

  it('recusa uma resposta fora do formato, dizendo o campo', async () => {
    const semTitulo = azurePr();
    delete semTitulo.title;
    await expect(fetchAzureMrs(mrCtx(cliWith({ creator: [semTitulo] })), azure, ['Loja'], 30)).rejects.toThrow(/az repos pr list.*"title"/);
    await expect(fetchAzureMrs(mrCtx(cliWith({ creator: { message: 'erro' } as unknown as unknown[] })), azure, ['Loja'], 30)).rejects.toThrow(/não é uma lista/);
  });
});

describe('fetchAzurePr', () => {
  it('lê um PR pelo id, com os work items', async () => {
    const ctx = mrCtx((_cli, args) => {
      if (isPrShow(args)) return azurePr({ status: 'completed', closedDate: '2026-12-01T11:00:00.000Z' });
      if (isPrWorkItems(args)) return [workItem(12, 'Task', 'Ajustar o total')];
      return undefined;
    });
    const mr = await fetchAzurePr(ctx, azure, 101);
    expect(mr).toMatchObject({ id: 'azure:acme:101', status: 'merged', mergeCommit: 'a1b2c3', closedAt: '2026-12-01T11:00:00.000Z', syncedAt: NOW.toISOString() });
    expect(mr.links.map((l) => l.ref)).toEqual(['TASK#12']);
    expect(ctx.calls.map((c) => c.args.slice(0, 3).join(' '))).toEqual(['repos pr show', 'repos pr work-item']);
    expect(flag(ctx.calls[0]!.args, '--id')).toBe('101');
  });
});

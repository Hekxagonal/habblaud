// Fork (Board): os cards do quadro (filhos, janela dos concluídos, dados dos plugins), o resumo do snapshot e os
// detalhes de um card.
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BOARD_ROOM_MAX, type AgentBadge } from '../../shared/board';
import { boardSummaryParts, findCardResponse, getBoardCards, getItemDetails, itemDetailsResponse } from './board';
import { clearAgentBadge, createLocalCard, patchItemLocal, setAgentBadge } from './cards';
import { BoardError } from './ctx';
import { addInboxEntry } from './notes';
import { saveRepoRules } from './settings';
import { createTestCtx } from './test-ctx';
import { insertItem, insertRepo, TEST_CONFIG } from './test-items';

const NOW = new Date('2026-03-20T12:00:00.000Z');
const ROOT = resolve('/code');
const newCtx = () => createTestCtx({ config: { ...TEST_CONFIG, reposRoot: ROOT }, now: NOW });
const badge = (status: AgentBadge['status'], updatedAt = '2026-03-20T10:00:00.000Z', taskId = 't1'): AgentBadge => ({ status, title: 'Tarefa', taskId, updatedAt });
const ids = (list: { id: string }[]) => list.map((c) => c.id);
const thrown = (fn: () => unknown): BoardError => {
  try {
    fn();
  } catch (err) {
    if (err instanceof BoardError) return err;
    throw err;
  }
  throw new Error('não lançou');
};

describe('getBoardCards', () => {
  it('lista a história com os filhos, e o filho aponta para o pai', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:100', ref: 'US#100', type: 'User Story', roles: ['child'], title: 'História' });
    insertItem(ctx, { id: 'ado:101', parentId: 'ado:100', roles: ['frontend'], updatedAt: '2026-03-10T00:00:00.000Z' });
    insertItem(ctx, { id: 'ado:102', parentId: 'ado:100', context: true, roles: [], sourceStatus: 'done', sourceState: 'Closed', updatedAt: '2026-03-19T00:00:00.000Z' });
    insertItem(ctx, { id: 'ado:103', parentId: 'ado:100', context: true, roles: ['author'], updatedAt: '2026-03-15T00:00:00.000Z' });
    insertItem(ctx, { id: 'ado:104', title: 'Oculto' });
    insertItem(ctx, { id: 'ado:105', title: 'Saiu do sync', missingSince: '2026-03-18T00:00:00.000Z' });
    patchItemLocal(ctx, 'ado:104', { hidden: true });
    setAgentBadge(ctx, 'ado:102', badge('done'));

    const { cards } = getBoardCards(ctx);
    // Os de contexto, o oculto e o que saiu do sync não são cards do quadro.
    expect(ids(cards).sort()).toEqual(['ado:100', 'ado:101']);

    const story = cards.find((c) => c.id === 'ado:100')!;
    // Abertos primeiro (o mexido por último antes); o concluído no fim, mesmo sendo o mais recente.
    expect(ids(story.children)).toEqual(['ado:103', 'ado:101', 'ado:102']);
    expect(story.children.map((c) => c.mine)).toEqual([false, true, false]);
    expect(story.children[2]).toMatchObject({ ref: 'TASK#102', sourceState: 'Closed', sourceStatus: 'done', local: { claude: 'done', claudeTaskId: 't1' } });
    expect(story.parent).toBeNull();

    const child = cards.find((c) => c.id === 'ado:101')!;
    expect(child.parent).toEqual({ id: 'ado:100', ref: 'US#100', title: 'História', type: 'User Story' });
    expect(child.children).toEqual([]);

    // Com `hidden`: só os ocultos que o sync ainda devolve (nada de contexto nem do que saiu do sync).
    insertItem(ctx, { id: 'ado:106', title: 'Oculto de contexto', context: true });
    insertItem(ctx, { id: 'ado:107', title: 'Oculto que saiu', missingSince: '2026-03-18T00:00:00.000Z' });
    patchItemLocal(ctx, 'ado:106', { hidden: true });
    patchItemLocal(ctx, 'ado:107', { hidden: true });
    const hidden = getBoardCards(ctx, undefined, { hidden: true });
    expect(hidden.cards.map((c) => [c.id, c.title])).toEqual([['ado:104', 'Oculto']]);
    expect(hidden.hiddenChildStates).toEqual(['qa test', 'closed']);
    // Mostrar de novo: volta para o quadro e sai da lista.
    patchItemLocal(ctx, 'ado:104', { hidden: false });
    expect(getBoardCards(ctx, undefined, { hidden: true }).cards).toEqual([]);
    expect(ids(getBoardCards(ctx).cards).sort()).toEqual(['ado:100', 'ado:101', 'ado:104']);
  });

  it('manda as listas da tela: estados de filho ocultos, rótulos dos papéis, janela e pastas', () => {
    const ctx = newCtx();
    insertRepo(ctx, 'loja-web', resolve(ROOT, 'loja-web'));
    insertRepo(ctx, 'app', resolve(ROOT, 'app'));
    const board = getBoardCards(ctx);
    expect(board.hiddenChildStates).toEqual(['qa test', 'closed']);
    // "assignee" é papel fixo sem rótulo próprio: a página usa o dela. "backend" sem rótulo aparece com o nome.
    expect(board.roleLabels).toEqual({ frontend: 'Front-end', backend: 'backend' });
    expect(board.doneWindowDays).toBe(14);
    expect(board.repoFolders).toEqual(['app', 'loja-web']);
    expect(board.generatedAt).toBe(NOW.toISOString());
    expect(board.cards).toEqual([]);
    expect(Array.isArray(board.localStatusOptions)).toBe(true);
  });

  it('sem Azure no board.json não há estados ocultos nem rótulos', () => {
    const board = getBoardCards(createTestCtx());
    expect(board.hiddenChildStates).toEqual([]);
    expect(board.roleLabels).toEqual({});
  });

  it('não corta os concluídos por data: a janela é do sync', () => {
    const ctx = newCtx();
    const done = { sourceStatus: 'done', sourceState: 'Closed' } as const;
    insertItem(ctx, { id: 'ado:1', ...done, updatedAt: '2026-03-10T00:00:00.000Z' });
    insertItem(ctx, { id: 'ado:2', ...done, updatedAt: '2026-01-01T00:00:00.000Z' }); // antigo: continua no quadro
    insertItem(ctx, { id: 'ado:3', ...done, updatedAt: '2026-01-01T00:00:00.000Z', missingSince: '2026-02-01T00:00:00.000Z' }); // saiu do sync

    expect(ids(getBoardCards(ctx).cards).sort()).toEqual(['ado:1', 'ado:2']);
    // O que saiu do sync continua abrindo nos detalhes.
    expect(getItemDetails(ctx, 'ado:3')?.card.id).toBe('ado:3');
  });

  it('marca hiddenUnlessFiltered no card local cujo selo foi limpo', () => {
    const ctx = newCtx();
    const card = createLocalCard(ctx, { title: 'Arrumar o script', createdBy: 'claude' });
    const other = createLocalCard(ctx, { title: 'Outro', createdBy: 'app' });
    insertItem(ctx, { id: 'ado:9' });
    setAgentBadge(ctx, card.id, badge('working'));
    setAgentBadge(ctx, 'ado:9', badge('working'));
    const flag = (id: string) => getBoardCards(ctx).cards.find((c) => c.id === id)!.hiddenUnlessFiltered;
    expect(flag(card.id)).toBe(false);

    clearAgentBadge(ctx, card.id);
    clearAgentBadge(ctx, 'ado:9');
    expect(flag(card.id)).toBe(true);
    // Só vale para card local; e um que nunca teve selo continua à vista.
    expect(flag('ado:9')).toBe(false);
    expect(flag(other.id)).toBe(false);

    setAgentBadge(ctx, card.id, badge('waiting'));
    expect(flag(card.id)).toBe(false);

    const mine = getBoardCards(ctx).cards.find((c) => c.id === card.id)!;
    expect(mine.createdByClaude).toBe(true);
    expect(mine.local).toMatchObject({ claude: 'waiting', claudeTaskId: 't1', manual: null });
    expect(getBoardCards(ctx).cards.find((c) => c.id === other.id)!.createdByClaude).toBe(false);
  });

  it('põe os dados dos plugins nos cards e nos filhos', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:100', ref: 'US#100', type: 'User Story' });
    insertItem(ctx, { id: 'ado:101', parentId: 'ado:100', context: true });
    insertItem(ctx, { id: 'ado:200' });
    const seen: string[][] = [];
    const { cards } = getBoardCards(ctx, (list) => {
      seen.push(ids(list).sort());
      return { horas: { 'ado:100': { minutes: 90 }, 'ado:101': { minutes: 30 } }, entrega: { 'ado:100': 'ok' } };
    });
    expect(seen).toEqual([['ado:100', 'ado:200']]);
    const story = cards.find((c) => c.id === 'ado:100')!;
    expect(story.plugins).toEqual({ horas: { minutes: 90 }, entrega: 'ok' });
    expect(story.children[0]!.plugins).toEqual({ horas: { minutes: 30 } });
    // Sem dado de plugin, o card sai sem a chave.
    expect(cards.find((c) => c.id === 'ado:200')).not.toHaveProperty('plugins');
    expect(getItemDetails(ctx, 'ado:100', () => ({ horas: { 'ado:100': 1 } }))?.card.plugins).toEqual({ horas: 1 });
  });

  it('um plugin que falha não derruba o quadro', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:1' });
    const { cards } = getBoardCards(ctx, () => {
      throw new Error('plugin quebrado');
    });
    expect(ids(cards)).toEqual(['ado:1']);
    expect(ctx.logs.some((l) => l.startsWith('warn:') && l.includes('plugin quebrado'))).toBe(true);
  });

  it('resolve a pasta do card: remoto do GitLab, escolha à mão e pasta do agente', () => {
    const ctx = newCtx();
    const appPath = resolve(ROOT, 'app');
    insertRepo(ctx, 'app', appPath, 'gitlab.example.com/grupo/app');
    insertRepo(ctx, 'loja-web', resolve(ROOT, 'loja-web'));
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:7' });
    insertItem(ctx, { id: 'ado:1' });
    insertItem(ctx, { id: 'ado:2' });
    insertItem(ctx, { id: 'ado:3' });
    patchItemLocal(ctx, 'ado:1', { repoFolder: 'loja-web' });
    setAgentBadge(ctx, 'ado:2', badge('working'), 'app');
    patchItemLocal(ctx, 'ado:3', { repoFolder: 'apagada' });

    const by = new Map(getBoardCards(ctx).cards.map((c) => [c.id, c]));
    expect(by.get('gitlab:gitlab.example.com:7')).toMatchObject({ repoFolder: 'app', repoFolderSource: 'remote', repoPath: appPath });
    expect(by.get('ado:1')).toMatchObject({ repoFolder: 'loja-web', repoFolderSource: 'manual', repoPath: resolve(ROOT, 'loja-web') });
    expect(by.get('ado:2')).toMatchObject({ repoFolder: 'app', repoFolderSource: 'agent', repoPath: appPath });
    // A pasta escolhida que não está (mais) no disco fica sem caminho.
    expect(by.get('ado:3')).toMatchObject({ repoFolder: 'apagada', repoFolderSource: 'manual', repoPath: null });
  });

  it('a história tem a soma das pastas dos filhos, inclusive os de contexto', () => {
    const ctx = newCtx();
    const api = resolve(ROOT, 'api');
    const web = resolve(ROOT, 'web');
    insertRepo(ctx, 'api', api);
    insertRepo(ctx, 'web', web);
    saveRepoRules(ctx, [
      { source: 'azure', match: '/^.back]/', folder: 'api' },
      { source: 'azure', match: '/^.front]/', folder: 'web' },
    ]);
    insertItem(ctx, { id: 'ado:1', type: 'User Story', title: 'Cupom', sourceStatus: 'doing' });
    insertItem(ctx, { id: 'ado:2', parentId: 'ado:1', context: true, title: '[Front] Tela' });
    insertItem(ctx, { id: 'ado:3', parentId: 'ado:1', context: true, title: '[Back] Rota' });
    insertItem(ctx, { id: 'ado:4', parentId: 'ado:1', context: true, title: '[BACK] Tabela' });
    insertItem(ctx, { id: 'ado:5', parentId: 'ado:1', context: true, title: 'Sem pasta' });
    // Sem pasta nos filhos, vale a da própria história.
    insertItem(ctx, { id: 'ado:6', type: 'User Story', title: '[Front] Sozinha' });

    const card = (id: string) => getBoardCards(ctx).cards.find((c) => c.id === id)!;
    expect(card('ado:1')).toMatchObject({
      repos: [{ folder: 'api', path: api }, { folder: 'web', path: web }],
      repoFolder: 'api',
      repoFolderSource: 'children',
      repoPath: api,
    });
    expect(card('ado:6')).toMatchObject({ repos: [{ folder: 'web', path: web }], repoFolderSource: 'rule' });
    // O card em andamento vai para o quadro da sala de cada pasta.
    const { rooms } = boardSummaryParts(ctx);
    expect(rooms[api]?.map((c) => c.id)).toContain('ado:1');
    expect(rooms[web]?.map((c) => c.id)).toContain('ado:1');

    // A escolhida à mão vira a principal, sem tirar as dos filhos.
    patchItemLocal(ctx, 'ado:1', { repoFolder: 'web' });
    expect(card('ado:1')).toMatchObject({ repos: [{ folder: 'web' }, { folder: 'api' }], repoFolder: 'web', repoFolderSource: 'manual' });
  });

  it('leva os dados locais para o card: nota, fixado, status manual, caixa e checklist', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:1', checklistDone: null, checklistTotal: 4, tags: ['urgente'], priority: 2 });
    patchItemLocal(ctx, 'ado:1', { note: 'Pendências:\n- testar', pinned: true, manualStatus: 'Foco' });
    addInboxEntry(ctx, 'ado:1', { source: 'agent', author: 'agente Bruno', text: 'feito' });
    const card = getBoardCards(ctx).cards[0]!;
    expect(card).toMatchObject({
      note: 'Pendências:\n- testar',
      pinned: true,
      inboxCount: 1,
      analysis: null,
      checklist: { done: 0, total: 4 },
      tags: ['urgente'],
      priority: 2,
      sourceStatusMapped: true,
    });
    expect(card.local.manual).toBe('Foco');
  });
});

describe('boardSummaryParts', () => {
  it('conta por coluna só o que está à vista no quadro', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:1', sourceStatus: 'todo' });
    insertItem(ctx, { id: 'ado:2', sourceStatus: 'doing' });
    insertItem(ctx, { id: 'ado:3', sourceStatus: 'doing' });
    insertItem(ctx, { id: 'ado:4', sourceStatus: 'review' });
    insertItem(ctx, { id: 'ado:5', sourceStatus: 'done', updatedAt: '2026-03-19T00:00:00.000Z' });
    insertItem(ctx, { id: 'ado:6', sourceStatus: 'done', updatedAt: '2026-01-01T00:00:00.000Z' }); // antigo: também conta
    insertItem(ctx, { id: 'ado:7', sourceStatus: 'doing', context: true }); // contexto
    insertItem(ctx, { id: 'ado:8', sourceStatus: 'doing' }); // oculto
    insertItem(ctx, { id: 'ado:9', sourceStatus: 'validation', missingSince: '2026-03-01T00:00:00.000Z' }); // saiu do sync
    patchItemLocal(ctx, 'ado:8', { hidden: true });
    const cleared = createLocalCard(ctx, { title: 'Selo limpo', createdBy: 'claude' }); // só aparece com filtro
    setAgentBadge(ctx, cleared.id, badge('working'));
    clearAgentBadge(ctx, cleared.id);

    const summary = boardSummaryParts(ctx);
    expect(summary.counts).toEqual({ todo: 1, doing: 2, review: 1, validation: 0, done: 2 });
    expect(summary.rooms).toEqual({});
    expect(summary.lastSyncAt).toBeNull();
  });

  it('ordena os cards das salas: agente, fixado, em andamento; no máximo 3 por sala e na recepção', () => {
    const ctx = newCtx();
    const web = resolve(ROOT, 'loja-web');
    const app = resolve(ROOT, 'app');
    insertRepo(ctx, 'loja-web', web);
    insertRepo(ctx, 'app', app);
    const inWeb = (id: string) => patchItemLocal(ctx, id, { repoFolder: 'loja-web' });

    insertItem(ctx, { id: 'ado:1', sourceStatus: 'todo', updatedAt: '2026-03-01T00:00:00.000Z' }); // agente trabalhando (selo mais antigo)
    insertItem(ctx, { id: 'ado:2', sourceStatus: 'done', updatedAt: '2026-01-01T00:00:00.000Z' }); // agente esperando (selo mais novo)
    insertItem(ctx, { id: 'ado:3', sourceStatus: 'todo', updatedAt: '2026-03-02T00:00:00.000Z' }); // fixado
    insertItem(ctx, { id: 'ado:4', sourceStatus: 'doing', updatedAt: '2026-03-19T00:00:00.000Z' }); // em andamento, recente
    insertItem(ctx, { id: 'ado:5', sourceStatus: 'review', updatedAt: '2026-03-18T00:00:00.000Z' });
    insertItem(ctx, { id: 'ado:6', sourceStatus: 'todo' }); // nada de especial: não entra
    insertItem(ctx, { id: 'ado:7', sourceStatus: 'done', updatedAt: '2026-03-19T00:00:00.000Z' }); // concluído com selo "done": não entra
    for (const id of ['ado:1', 'ado:2', 'ado:3', 'ado:4', 'ado:5', 'ado:6', 'ado:7']) inWeb(id);
    setAgentBadge(ctx, 'ado:1', badge('working', '2026-03-20T08:00:00.000Z'));
    setAgentBadge(ctx, 'ado:2', badge('waiting', '2026-03-20T09:00:00.000Z'));
    setAgentBadge(ctx, 'ado:7', badge('done'));
    patchItemLocal(ctx, 'ado:3', { pinned: true });

    // Outra sala, com um card só; e um card em andamento sem pasta, que só pode ir para a recepção.
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:8', sourceStatus: 'validation', updatedAt: '2026-03-20T11:00:00.000Z' });
    patchItemLocal(ctx, 'gitlab:gitlab.example.com:8', { repoFolder: 'app' });
    insertItem(ctx, { id: 'ado:9', sourceStatus: 'doing', updatedAt: '2026-03-20T11:30:00.000Z' });

    const { rooms, lobby } = boardSummaryParts(ctx);
    expect(Object.keys(rooms).sort()).toEqual([app, web].sort());
    expect(ids(rooms[web]!)).toEqual(['ado:2', 'ado:1', 'ado:3']);
    expect(rooms[web]!.length).toBe(BOARD_ROOM_MAX);
    expect(rooms[web]![0]).toEqual({ id: 'ado:2', ref: 'TASK#2', title: 'Card 2', source: 'azure', sourceStatus: 'done', claude: 'waiting' });
    expect(rooms[app]).toEqual([{ id: 'gitlab:gitlab.example.com:8', ref: 'app#8', title: 'Card 8', source: 'gitlab', sourceStatus: 'validation', claude: null }]);
    expect(ids(lobby)).toEqual(['ado:2', 'ado:1', 'ado:3']);

    // Sem os selos e sem o fixado, valem os em andamento, o mexido por último antes (de qualquer sala ou de nenhuma).
    clearAgentBadge(ctx, 'ado:1');
    clearAgentBadge(ctx, 'ado:2');
    patchItemLocal(ctx, 'ado:3', { pinned: false });
    const later = boardSummaryParts(ctx);
    expect(ids(later.rooms[web]!)).toEqual(['ado:4', 'ado:5']);
    expect(ids(later.lobby)).toEqual(['ado:9', 'gitlab:gitlab.example.com:8', 'ado:4']);
  });

  it('o card que o agente finalizou sai dos quadros até o selo ser limpo', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:1', sourceStatus: 'doing' });
    setAgentBadge(ctx, 'ado:1', badge('working'));
    expect(ids(boardSummaryParts(ctx).lobby)).toEqual(['ado:1']);
    setAgentBadge(ctx, 'ado:1', badge('done'));
    expect(boardSummaryParts(ctx).lobby).toEqual([]);
    clearAgentBadge(ctx, 'ado:1');
    expect(ids(boardSummaryParts(ctx).lobby)).toEqual(['ado:1']);
  });

  it('diz quando foi o último sync que deu certo (sem contar as fontes dos plugins)', () => {
    const ctx = newCtx();
    const run = (source: string, finishedAt: string | null, ok: number | null) =>
      ctx.db.run('INSERT INTO sync_runs (source, origin, started_at, finished_at, ok) VALUES (?, ?, ?, ?, ?)', source, 'acme', '2026-03-20T00:00:00.000Z', finishedAt, ok);
    run('azure', '2026-03-20T01:00:00.000Z', 1);
    run('gitlab', '2026-03-20T02:00:00.000Z', 1);
    run('azure', '2026-03-20T03:00:00.000Z', 0);
    run('p:horas:horas', '2026-03-20T04:00:00.000Z', 1);
    run('mr', null, null);
    expect(boardSummaryParts(ctx).lastSyncAt).toBe('2026-03-20T02:00:00.000Z');
  });
});

describe('getItemDetails', () => {
  it('monta as seções da descrição: HTML ou Markdown no Azure, Markdown no GitLab', () => {
    const ctx = newCtx();
    insertItem(ctx, {
      id: 'ado:1',
      raw: {
        fields: {
          'System.Description': '<div>Texto em <b>HTML</b></div>',
          'Microsoft.VSTS.Common.AcceptanceCriteria': '| a | b |\n|---|---|\n| 1<br>2 | 3 |',
          'Microsoft.VSTS.TCM.ReproSteps': '   ',
        },
      },
    });
    insertItem(ctx, { id: 'ado:2', raw: { fields: { 'System.Description': 'sem tags' }, multilineFieldsFormat: { 'System.Description': 'html' } } });
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:7', raw: { description: '## Tarefa\n- [ ] um' } });
    insertItem(ctx, { id: 'local:abc123', raw: { createdBy: 'app' } });

    expect(getItemDetails(ctx, 'ado:1')?.sections).toEqual([
      { title: 'Descrição', format: 'html', content: '<div>Texto em <b>HTML</b></div>' },
      { title: 'Critérios de aceite', format: 'markdown', content: '| a | b |\n|---|---|\n| 1<br>2 | 3 |' },
    ]);
    expect(getItemDetails(ctx, 'ado:2')?.sections).toEqual([{ title: 'Descrição', format: 'html', content: 'sem tags' }]);
    expect(getItemDetails(ctx, 'gitlab:gitlab.example.com:7')?.sections).toEqual([{ title: 'Descrição', format: 'markdown', content: '## Tarefa\n- [ ] um' }]);
    expect(getItemDetails(ctx, 'local:abc123')?.sections).toEqual([]);
  });

  it('desfaz o escape do Azure no Markdown dentro de código e nas citações', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:3', raw: { fields: { 'System.Description': '&gt; &quot;aviso&quot;\n\n`&quot;x&quot;` e &lt;b&gt;\n\n```\n{ &quot;a&quot;: 1 }\n```' } } });
    expect(getItemDetails(ctx, 'ado:3')?.sections[0].content).toBe('> &quot;aviso&quot;\n\n`"x"` e &lt;b&gt;\n\n```\n{ "a": 1 }\n```');
  });

  it('traz as datas, a caixa de anotações e os cards que já saíram do quadro', () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'ado:1', missingSince: '2026-03-10T00:00:00.000Z', createdAt: '2026-02-01T00:00:00.000Z' });
    addInboxEntry(ctx, 'ado:1', { id: 'n1', at: '2026-03-19T00:00:00.000Z', source: 'agent', author: 'agente Bruno', text: 'feito' });
    const details = itemDetailsResponse(ctx, 'ado:1');
    expect(details).toMatchObject({
      createdAt: '2026-02-01T00:00:00.000Z',
      firstSeenAt: '2026-03-01T12:00:00.000Z',
      syncedAt: '2026-03-01T12:00:00.000Z',
      missingSince: '2026-03-10T00:00:00.000Z',
      inbox: [{ id: 'n1', at: '2026-03-19T00:00:00.000Z', source: 'agent', author: 'agente Bruno', text: 'feito' }],
    });
    expect(details.card).toMatchObject({ id: 'ado:1', inboxCount: 1 });

    expect(getItemDetails(ctx, 'ado:404')).toBeNull();
    const err = thrown(() => itemDetailsResponse(ctx, 'ado:404'));
    expect(err).toMatchObject({ status: 404, message: 'card não encontrado: ado:404' });
    expect(err.extra).toBeUndefined();
  });
});

describe('findCardResponse', () => {
  const rejected = async (p: Promise<unknown>): Promise<BoardError> => {
    try {
      await p;
    } catch (err) {
      if (err instanceof BoardError) return err;
      throw err;
    }
    throw new Error('não lançou');
  };

  it('devolve o card como a Iris espera, com a pasta e o caminho', async () => {
    const ctx = newCtx();
    const path = resolve(ROOT, 'loja-web');
    insertRepo(ctx, 'loja-web', path);
    const card = createLocalCard(ctx, { title: 'Arrumar o script', project: 'scripts', repoFolder: 'loja-web', createdBy: 'claude' });
    patchItemLocal(ctx, card.id, { note: 'Notas:\n- começou' });
    setAgentBadge(ctx, card.id, badge('working'));

    const found = await findCardResponse(ctx, ` ${card.ref.toLowerCase()} `);
    expect(found).toEqual({
      ok: true,
      card: {
        id: card.id,
        ref: 'L-1',
        source: 'local',
        title: 'Arrumar o script',
        url: null,
        project: 'local / scripts',
        sourceState: 'Em andamento',
        column: 'Em andamento',
        localStatus: { claude: 'working', claudeTaskId: 't1', agent: badge('working'), manual: null },
        repoFolder: 'loja-web',
        repoPath: path,
        repos: [{ folder: 'loja-web', path }],
        note: 'Notas:\n- começou',
      },
      // Card local: não há o que ler na fonte.
      details: null,
    });
    expect(ctx.calls).toEqual([]);
  });

  it('recusa sem ref (400), ref ambígua (409 com os candidatos) e card que não existe (404), sempre com ok: false', async () => {
    const ctx = newCtx();
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:1', ref: 'app#7', project: 'grupo/app', title: 'Um' });
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:2', ref: 'app#7', project: 'outro/app', title: 'Outro' });

    expect(await rejected(findCardResponse(ctx, '  '))).toMatchObject({ status: 400, extra: { ok: false } });
    expect(await rejected(findCardResponse(ctx, null))).toMatchObject({ status: 400 });

    const ambiguous = await rejected(findCardResponse(ctx, 'app#7'));
    expect(ambiguous.status).toBe(409);
    expect(ambiguous.message).toBe('"app#7" é ambíguo: use o id');
    expect(ambiguous.extra).toEqual({
      ok: false,
      candidates: [
        { id: 'gitlab:gitlab.example.com:1', ref: 'app#7', title: 'Um' },
        { id: 'gitlab:gitlab.example.com:2', ref: 'app#7', title: 'Outro' },
      ],
    });

    const missing = await rejected(findCardResponse(ctx, 'BUG#999'));
    expect(missing).toMatchObject({ status: 404, extra: { ok: false } });
    expect(missing.message).toContain('card não encontrado: BUG#999');
  });

  it('lê da fonte o card do quadro e avisa em detailsError quando a fonte falha', async () => {
    const calls: string[] = [];
    let fail = false;
    const ctx = createTestCtx({
      config: TEST_CONFIG,
      now: NOW,
      cli: (_cli, args) => {
        const endpoint = args[args.length - 1]!;
        calls.push(endpoint);
        if (fail) throw new Error('sem rede');
        if (endpoint.endsWith('/notes?sort=asc&per_page=100')) return JSON.stringify([{ body: 'Vou olhar <b>hoje</b>', system: false, created_at: '2026-03-02T00:00:00Z', author: { name: 'Bruno Lima' } }]);
        if (endpoint.endsWith('/links') || endpoint.includes('related_merge_requests')) return '[]';
        return JSON.stringify({ title: 'Card 7', state: 'opened', labels: ['Development::Em revisão'], description: 'Fazer', web_url: 'https://gitlab.example.com/grupo/app/-/issues/7', updated_at: '2026-03-02T00:00:00Z', assignees: [{ name: 'Ana Souza' }] });
      },
    });
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:70', ref: 'app#7', updatedAt: '2026-03-02T00:00:00Z' });

    const first = await findCardResponse(ctx, 'https://gitlab.example.com/grupo/app/-/issues/7');
    expect(first).toMatchObject({
      ok: true,
      card: { id: 'gitlab:gitlab.example.com:70', project: 'gitlab.example.com / grupo/app', column: 'Em andamento', repoPath: null },
      details: { title: 'Card 7', state: 'Development::Em revisão', assignedTo: 'Ana Souza', comments: [{ author: 'Bruno Lima', at: '2026-03-02T00:00:00Z', text: 'Vou olhar <b>hoje</b>' }] },
      detailsFetchedAt: NOW.toISOString(),
      detailsCached: false,
    });
    expect(first).not.toHaveProperty('detailsError');
    expect(calls.length).toBe(4);

    // Da segunda vez vai a cópia guardada, sem chamar a CLI.
    expect(await findCardResponse(ctx, 'app#7')).toMatchObject({ detailsCached: true });
    expect(calls.length).toBe(4);

    // Com refresh e a fonte fora: a cópia guardada, com o aviso.
    fail = true;
    const stale = await findCardResponse(ctx, 'app#7', { refresh: true });
    expect(stale).toMatchObject({ ok: true, detailsCached: true, details: { title: 'Card 7' } });
    expect((stale as { detailsError?: string }).detailsError).toContain('não foi possível ler da fonte agora (vai a cópia de');

    // Sem cópia guardada: o card vai mesmo assim, sem os detalhes.
    insertItem(ctx, { id: 'gitlab:gitlab.example.com:80', ref: 'app#8' });
    const bare = await findCardResponse(ctx, 'app#8');
    expect(bare).toMatchObject({ ok: true, card: { ref: 'app#8' }, details: null, detailsError: 'não foi possível ler da fonte agora: sem rede' });
    expect(bare).not.toHaveProperty('detailsFetchedAt');
  });

  it('lê pelo endereço um card que não está no quadro; 502 se a fonte não responde', async () => {
    let fail = false;
    const ctx = createTestCtx({
      config: TEST_CONFIG,
      cli: (_cli, args) => {
        if (fail) throw new Error('sem rede');
        const endpoint = args[args.length - 1]!;
        if (endpoint.includes('/notes') || endpoint.endsWith('/links') || endpoint.includes('related_merge_requests')) return '[]';
        return JSON.stringify({ title: 'De outra pessoa', state: 'closed', labels: [], description: null, web_url: 'https://gitlab.example.com/grupo/app/-/issues/9', updated_at: '2026-03-02T00:00:00Z' });
      },
    });
    const found = await findCardResponse(ctx, 'https://gitlab.example.com/grupo/app/-/issues/9');
    expect(found).toMatchObject({ ok: true, card: null, details: { title: 'De outra pessoa', state: 'closed', comments: [] } });
    expect((found as { hint?: string }).hint).toContain('--new-card');

    fail = true;
    const down = await rejected(findCardResponse(ctx, 'https://gitlab.example.com/grupo/app/-/issues/9'));
    expect(down).toMatchObject({ status: 502, extra: { ok: false }, message: 'não foi possível ler da fonte agora: sem rede' });
  });
});

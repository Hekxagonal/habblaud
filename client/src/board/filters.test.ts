import { describe, expect, it } from 'vitest';
import type { BoardCard, ChildSummary } from '../../../shared/board';
import {
  FN_NONE,
  LOCAL_NONE,
  REPO_NONE,
  activeFilterCount,
  buildColumns,
  childrenOnCard,
  claudeKey,
  clearDialogFilters,
  clearFilters,
  compareCards,
  defaultFilters,
  dialogFilterCount,
  filterCards,
  idleDone,
  filterOptions,
  localKeys,
  manualKey,
  projectKey,
  stateKey,
  visibleTotal,
  type BoardFilters,
} from './filters';
import { mockBoard, mockCards } from './mock';

const NOW = Date.UTC(2026, 11, 2, 15, 0, 0);

function card(over: Partial<BoardCard> = {}): BoardCard {
  return {
    id: 'ado:1',
    source: 'azure',
    origin: 'acme',
    ref: 'TASK#1',
    title: 'Ajustar o carrinho',
    url: '',
    project: 'Loja',
    projectShort: 'Loja',
    roles: ['assignee'],
    type: 'Task',
    sourceState: 'Active',
    sourceStatus: 'doing',
    sourceStatusMapped: true,
    local: { claude: null, claudeTaskId: null, agent: null, manual: null },
    createdByClaude: false,
    hiddenUnlessFiltered: false,
    priority: null,
    tags: [],
    iteration: null,
    checklist: null,
    updatedAt: '2026-12-01T10:00:00.000Z',
    pinned: false,
    note: null,
    inboxCount: 0,
    analysis: null,
    repos: [],
    repoFolder: null,
    repoFolderSource: null,
    repoPath: null,
    parent: null,
    children: [],
    ...over,
  };
}

const withFilters = (over: Partial<BoardFilters>): BoardFilters => ({ ...defaultFilters(), ...over });
const ids = (cards: readonly BoardCard[]): string[] => cards.map((c) => c.id);

describe('filtros: contagem e limpeza', () => {
  it('o padrão não tem filtro ligado', () => {
    const f = defaultFilters();
    expect(dialogFilterCount(f)).toBe(0);
    expect(activeFilterCount(f)).toBe(0);
    expect(f.group).toBe('source');
    expect(f.hideUnderStory).toBe(true);
  });

  it('cada campo do diálogo conta um; a busca conta só no total', () => {
    const f = withFilters({ q: ' carrinho ', source: ['azure', 'gitlab'], priority: [1], pinned: true });
    expect(dialogFilterCount(f)).toBe(3);
    expect(activeFilterCount(f)).toBe(4);
    expect(activeFilterCount(withFilters({ q: '   ' }))).toBe(0);
  });

  it('limpar o diálogo mantém a busca; limpar tudo mantém o agrupamento e o modo de ver', () => {
    const f = withFilters({ q: 'x', source: ['azure'], pinned: true, group: 'local', hideUnderStory: false });
    expect(clearDialogFilters(f)).toMatchObject({ q: 'x', source: [], pinned: false, group: 'local', hideUnderStory: false });
    expect(clearFilters(f)).toMatchObject({ q: '', source: [], pinned: false, group: 'local', hideUnderStory: false });
  });

  it('defaultFilters devolve listas novas a cada chamada', () => {
    const a = defaultFilters();
    a.source.push('azure');
    expect(defaultFilters().source).toEqual([]);
  });
});

describe('filterCards', () => {
  const story = card({ id: 'ado:10', ref: 'US#10', type: 'User Story', title: 'Checkout em uma página', children: [] });
  const underStory = card({ id: 'ado:11', ref: 'TASK#11', title: 'Validar o CEP', parent: { id: 'ado:10', ref: 'US#10', title: story.title, type: 'User Story' } });
  const orphanParent = card({ id: 'ado:12', ref: 'TASK#12', title: 'Tarefa de história fora do quadro', parent: { id: 'ado:99', ref: 'US#99', title: 'Fora', type: 'User Story' } });
  const underFeature = card({ id: 'ado:13', ref: 'TASK#13', title: 'Filho de feature', parent: { id: 'ado:10', ref: 'F#10', title: 'x', type: 'Feature' } });
  const gitlab = card({ id: 'gitlab:gitlab.example.com:5', source: 'gitlab', ref: 'api#5', title: 'Paginar pedidos', project: 'acme/loja/api', projectShort: 'api', tags: ['backend'], repos: [{ folder: 'loja/api', path: null }], priority: 2, roles: ['reviewer'] });
  const seal = card({ id: 'local:1', source: 'local', ref: 'L-1', title: 'Card local sem selo', hiddenUnlessFiltered: true, project: 'Pessoal', projectShort: 'Pessoal' });
  const all = [story, underStory, orphanParent, underFeature, gitlab, seal];

  it('sem filtro: esconde o filho cuja história está no quadro e o local de selo limpo', () => {
    expect(ids(filterCards(all, defaultFilters()))).toEqual(['ado:10', 'ado:12', 'ado:13', 'gitlab:gitlab.example.com:5']);
    expect(visibleTotal(all, defaultFilters())).toBe(4);
  });

  it('com o modo desligado, o filho da história aparece', () => {
    expect(ids(filterCards(all, withFilters({ hideUnderStory: false })))).toContain('ado:11');
  });

  it('a busca mostra o filho da história e o local de selo limpo', () => {
    expect(ids(filterCards(all, withFilters({ q: 'cep' })))).toEqual(['ado:11']);
    expect(ids(filterCards(all, withFilters({ q: 'sem selo' })))).toEqual(['local:1']);
  });

  it('a busca olha título, ref, projeto, tags e pasta, sem diferenciar maiúsculas', () => {
    expect(ids(filterCards(all, withFilters({ q: 'API#5' })))).toEqual(['gitlab:gitlab.example.com:5']);
    expect(ids(filterCards(all, withFilters({ q: 'backend' })))).toEqual(['gitlab:gitlab.example.com:5']);
    expect(ids(filterCards(all, withFilters({ q: 'loja/api' })))).toEqual(['gitlab:gitlab.example.com:5']);
    expect(filterCards(all, withFilters({ q: 'não existe' }))).toEqual([]);
  });

  it('os campos combinam com E; os valores de um campo com OU', () => {
    expect(ids(filterCards(all, withFilters({ source: ['gitlab', 'local'] })))).toEqual(['gitlab:gitlab.example.com:5', 'local:1']);
    expect(filterCards(all, withFilters({ source: ['gitlab'], priority: [1] }))).toEqual([]);
    expect(ids(filterCards(all, withFilters({ source: ['gitlab'], priority: [1, 2] })))).toEqual(['gitlab:gitlab.example.com:5']);
  });

  it('prioridade 0 = sem prioridade; pasta "__none" = sem repo', () => {
    expect(ids(filterCards(all, withFilters({ priority: [0], source: ['azure'], hideUnderStory: false })))).toEqual(['ado:10', 'ado:11', 'ado:12', 'ado:13']);
    expect(ids(filterCards(all, withFilters({ repo: [REPO_NONE], source: ['gitlab'] })))).toEqual([]);
    expect(ids(filterCards(all, withFilters({ repo: ['loja/api'] })))).toEqual(['gitlab:gitlab.example.com:5']);
  });

  it('a história aparece no filtro de cada uma das pastas dela', () => {
    const us = card({ id: 'ado:20', type: 'User Story', repos: [{ folder: 'loja/web', path: null }, { folder: 'loja/api', path: null }] });
    for (const folder of ['loja/web', 'loja/api']) expect(ids(filterCards([us, story], withFilters({ repo: [folder] })))).toEqual(['ado:20']);
    expect(ids(filterCards([us, story], withFilters({ repo: [REPO_NONE] })))).toEqual(['ado:10']);
    expect(filterOptions([us], [], {}).repo.map((o) => o.value)).toEqual(['loja/api', 'loja/web', REPO_NONE]);
  });

  it('projeto e estado são por fonte', () => {
    expect(projectKey(gitlab)).toBe('gitlab:acme/loja/api');
    expect(stateKey(story)).toBe('azure:Active');
    expect(ids(filterCards(all, withFilters({ project: [projectKey(gitlab)] })))).toEqual(['gitlab:gitlab.example.com:5']);
    expect(ids(filterCards(all, withFilters({ role: ['reviewer'] })))).toEqual(['gitlab:gitlab.example.com:5']);
  });

  it('status local: selo do agente, manual ou nenhum', () => {
    const working = card({ id: 'a', local: { claude: 'working', claudeTaskId: 't', agent: null, manual: 'Foco' } });
    const manual = card({ id: 'b', local: { claude: null, claudeTaskId: null, agent: null, manual: 'Foco' } });
    const none = card({ id: 'c' });
    expect(localKeys(working)).toEqual([claudeKey('working'), manualKey('Foco')]);
    expect(localKeys(none)).toEqual([LOCAL_NONE]);
    const list = [working, manual, none];
    expect(ids(filterCards(list, withFilters({ local: [manualKey('Foco')] })))).toEqual(['a', 'b']);
    expect(ids(filterCards(list, withFilters({ local: [claudeKey('working')] })))).toEqual(['a']);
    expect(ids(filterCards(list, withFilters({ local: [LOCAL_NONE] })))).toEqual(['c']);
  });

  it('só os fixados', () => {
    const list = [card({ id: 'a', pinned: true }), card({ id: 'b' })];
    expect(ids(filterCards(list, withFilters({ pinned: true })))).toEqual(['a']);
  });
});

describe('ordem dos cards na coluna', () => {
  it('aguardando, trabalhando, terminou, fixado, e depois o resto por prioridade e data', () => {
    const agent = (id: string, claude: 'working' | 'waiting' | 'done' | 'failed') => card({ id, local: { claude, claudeTaskId: 't', agent: null, manual: null } });
    const list = [
      card({ id: 'antigo', updatedAt: '2026-11-01T00:00:00.000Z' }),
      card({ id: 'novo', updatedAt: '2026-12-01T00:00:00.000Z' }),
      card({ id: 'p1', priority: 1, updatedAt: '2026-10-01T00:00:00.000Z' }),
      card({ id: 'fixado', pinned: true }),
      agent('terminou', 'done'),
      agent('trabalhando', 'working'),
      agent('aguardando', 'waiting'),
    ];
    expect(ids([...list].sort(compareCards))).toEqual(['aguardando', 'trabalhando', 'terminou', 'fixado', 'p1', 'novo', 'antigo']);
  });
});

describe('buildColumns', () => {
  it('por status na fonte: as cinco colunas, com a janela dos concluídos', () => {
    const cols = buildColumns([card({ id: 'a', sourceStatus: 'done' }), card({ id: 'b', sourceStatus: 'todo' })], 'source', [], 14);
    expect(cols.map((c) => c.key)).toEqual(['todo', 'doing', 'review', 'validation', 'done']);
    expect(cols.map((c) => c.cards.length)).toEqual([1, 0, 0, 0, 1]);
    expect(cols[4].note).toBe('14 d');
    expect(cols[0].note).toBeUndefined();
    expect(buildColumns([], 'source', [], 0)[4].note).toBeUndefined();
  });

  it('por status local: o selo ativo vence o manual; terminou e falhou não ganham coluna', () => {
    const local = (id: string, claude: 'working' | 'waiting' | 'done' | 'failed' | null, manual: string | null) => card({ id, local: { claude, claudeTaskId: null, agent: null, manual } });
    const cols = buildColumns([local('a', 'working', 'Foco'), local('b', 'waiting', null), local('c', 'done', 'Foco'), local('d', 'failed', null), local('e', null, 'Antigo'), local('f', null, null)], 'local', [{ label: 'Foco', color: 'blue' }, { label: 'Depois', color: 'gray' }], 14);
    expect(cols.map((c) => c.key)).toEqual([claudeKey('working'), claudeKey('waiting'), manualKey('Foco'), manualKey('Depois'), manualKey('Antigo'), LOCAL_NONE]);
    expect(cols.map((c) => ids(c.cards))).toEqual([['a'], ['b'], ['c'], [], ['e'], ['d', 'f']]);
    expect(cols[2].color).toBe('blue');
  });

  it('todo card do mock cai em alguma coluna, nos dois agrupamentos', () => {
    const board = mockBoard(NOW);
    for (const group of ['source', 'local'] as const) {
      const cols = buildColumns(board.cards, group, board.localStatusOptions, board.doneWindowDays);
      expect(cols.reduce((n, c) => n + c.cards.length, 0)).toBe(board.cards.length);
    }
  });
});

describe('childrenOnCard', () => {
  const kid = (id: string, sourceState: string): ChildSummary => ({ id, ref: id, title: id, type: 'Task', sourceState, sourceStatus: 'todo', local: { claude: null, claudeTaskId: null, agent: null, manual: null }, mine: false });

  it('tira os estados escondidos, sem diferenciar maiúsculas nem espaços', () => {
    const kids = [kid('a', 'Active'), kid('b', 'Closed'), kid('c', ' canceled '), kid('d', 'New')];
    expect(childrenOnCard(kids, ['closed', 'canceled']).map((k) => k.id)).toEqual(['a', 'd']);
    expect(childrenOnCard(kids, [])).toHaveLength(4);
  });
});

describe('filterOptions', () => {
  it('tira as opções dos cards: fontes, projetos por fonte, pastas e papéis', () => {
    const board = mockBoard(NOW);
    const o = filterOptions(board.cards, board.localStatusOptions, board.roleLabels);
    expect(o.source.map((s) => s.value)).toEqual(['azure', 'gitlab', 'local']);
    expect(o.project.map((g) => g.options.length > 0)).toEqual([true, true, true]);
    expect(o.repo.at(-1)?.value).toBe(REPO_NONE);
    expect(o.priority.map((p) => p.value)).toEqual([1, 2, 3, 4, 0]);
    expect(o.role.map((r) => r.value)).toEqual(expect.arrayContaining(['assignee', 'author', 'reviewer', 'child', 'frontend', 'backend']));
    expect(o.local[0].options).toHaveLength(4);
    expect(o.local.at(-1)?.options[0].value).toBe(LOCAL_NONE);
  });

  it('um status manual que saiu das opções continua filtrável', () => {
    const o = filterOptions([card({ local: { claude: null, claudeTaskId: null, agent: null, manual: 'Antigo' } })], [{ label: 'Foco', color: 'blue' }], {});
    expect(o.local[1].options.map((x) => x.value)).toEqual([manualKey('Foco'), manualKey('Antigo')]);
  });
});

describe('os cards do mock', () => {
  it('cobrem as três fontes e as cinco colunas, com ids únicos', () => {
    const cards = mockCards(NOW);
    expect(new Set(cards.map((c) => c.id)).size).toBe(cards.length);
    expect(new Set(cards.map((c) => c.source))).toEqual(new Set(['azure', 'gitlab', 'local']));
    expect(new Set(cards.map((c) => c.sourceStatus)).size).toBe(5);
  });
});

describe('histórias concluídas', () => {
  const story = card({ id: 'ado:50', type: 'User Story', sourceState: 'Closed', sourceStatus: 'done' });
  const parent = { id: 'ado:50', ref: 'US#50', title: 'História', type: 'User Story', url: '' } as BoardCard['parent'];

  it('não escondem trabalho por fazer, só o que já passou', () => {
    const open = card({ id: 'ado:51', sourceStatus: 'todo', parent });
    const validated = card({ id: 'ado:52', sourceStatus: 'validation', parent });
    expect(filterCards([story, open, validated], defaultFilters()).map((c) => c.id)).toEqual(['ado:50', 'ado:51']);
  });

  it('na coluna dos concluídos, o mais recente vem antes da prioridade', () => {
    const old = card({ id: 'a', sourceStatus: 'done', priority: 1, updatedAt: '2026-09-01T00:00:00.000Z' });
    const recent = card({ id: 'b', sourceStatus: 'done', priority: 3, updatedAt: '2026-12-01T00:00:00.000Z' });
    const done = buildColumns([old, recent], 'source', [], 14).find((c) => c.key === 'done');
    expect(done?.cards.map((c) => c.id)).toEqual(['b', 'a']);
  });
});

describe('concluídos parados', () => {
  const old = '2026-11-10T00:00:00.000Z';
  const idle = idleDone(NOW, 14);
  const ids = (cards: BoardCard[], f = defaultFilters()) => filterCards(cards, f, idle).map((c) => c.id);

  it('saem do quadro depois da janela, e a busca ainda os acha', () => {
    const list = [card({ id: 'velho', title: 'Etiqueta antiga', sourceStatus: 'done', updatedAt: old }), card({ id: 'novo', sourceStatus: 'done' }), card({ id: 'aberto', sourceStatus: 'todo', updatedAt: old })];
    expect(ids(list)).toEqual(['novo', 'aberto']);
    expect(visibleTotal(list, defaultFilters(), idle)).toBe(2);
    expect(ids(list, { ...defaultFilters(), q: 'etiqueta antiga' })).toEqual(['velho']);
  });

  it('o fixado, o que tem selo do agente e o de data ilegível ficam', () => {
    const base = { sourceStatus: 'done', updatedAt: old } as const;
    expect(idle(card(base))).toBe(true);
    expect(idle(card({ ...base, pinned: true }))).toBe(false);
    expect(idle(card({ ...base, local: { claude: 'done', claudeTaskId: 't', agent: null, manual: null } }))).toBe(false);
    expect(idle(card({ ...base, updatedAt: '' }))).toBe(false);
    expect(idleDone(NOW, 0)(card(base))).toBe(false);
  });

  it('a história escondida não leva junto o filho que ainda vale ver', () => {
    const story = card({ id: 'ado:60', type: 'User Story', sourceStatus: 'done', updatedAt: old });
    const child = card({ id: 'ado:61', sourceStatus: 'validation', parent: { id: 'ado:60', ref: 'US#60', title: 'História', type: 'User Story', url: '' } as BoardCard['parent'] });
    expect(ids([story, child])).toEqual(['ado:61']);
  });
});

describe('Jira: filtro por Função', () => {
  const dev = card({ id: 'jira:acme:1', source: 'jira', ref: 'LOJA-1', work: [{ label: 'desenvolvimento:forseti', fn: 'Desenvolvimento', project: 'forseti' }], workMissing: false });
  const mkt = card({ id: 'jira:acme:2', source: 'jira', ref: 'LOJA-2', work: [{ label: 'Marketing:forseti', fn: 'Marketing', project: 'forseti' }], workMissing: false });
  const none = card({ id: 'jira:acme:3', source: 'jira', ref: 'LOJA-3', work: [], workMissing: true });
  const azure = card({ id: 'ado:9' });
  const all = [dev, mkt, none, azure];
  const ids = (f: Partial<BoardFilters>) => filterCards(all, { ...defaultFilters(), ...f }).map((c) => c.id);

  it('filtra pela função, e "sem Função:Projeto" acha os cards sem etiqueta', () => {
    expect(ids({})).toEqual(['jira:acme:1', 'jira:acme:2', 'jira:acme:3', 'ado:9']);
    expect(ids({ fn: ['Marketing'] })).toEqual(['jira:acme:2']);
    expect(ids({ fn: ['Desenvolvimento', FN_NONE] })).toEqual(['jira:acme:1', 'jira:acme:3']);
    // A busca acha a etiqueta inteira, que já não está nas tags.
    expect(ids({ q: 'desenvolvimento:forseti' })).toEqual(['jira:acme:1']);
    expect(dialogFilterCount({ ...defaultFilters(), fn: ['Marketing'] })).toBe(1);
    expect(clearDialogFilters({ ...defaultFilters(), fn: ['Marketing'] }).fn).toEqual([]);
  });

  it('as opções: as funções dos cards e, se houver card sem etiqueta, a opção dele', () => {
    expect(filterOptions(all, [], {}).fn.map((o) => o.value)).toEqual(['Desenvolvimento', 'Marketing', FN_NONE]);
    expect(filterOptions([azure], [], {}).fn).toEqual([]);
    expect(filterOptions(all, [], {}).source.map((o) => o.value)).toEqual(['azure', 'jira']);
  });
});

// Fork (Board): as regras da aba Configurações (sem DOM: roda em Node).
import { describe, expect, it } from 'vitest';
import type { CleanupItem, StatusRow } from '../../../shared/board';
import {
  addStatusRow,
  candidateRepos,
  draftSeconds,
  filterCandidates,
  formatBytes,
  intervalDraft,
  intervalError,
  isRegexRule,
  localOptionErrors,
  localOptionsPayload,
  mergeStatusRows,
  moveItem,
  nextColor,
  removeStatusRow,
  ruleError,
  rulesPayload,
  sameJson,
  selectedIds,
  setStatusRow,
  statusKey,
  statusMapDirty,
  statusMapPayload,
  unmappedRows,
  type StatusDraft,
} from './settings-model';

describe('moveItem', () => {
  it('troca com o vizinho, sem mexer na lista original', () => {
    const list = ['a', 'b', 'c'];
    expect(moveItem(list, 0, 1)).toEqual(['b', 'a', 'c']);
    expect(moveItem(list, 2, -1)).toEqual(['a', 'c', 'b']);
    expect(list).toEqual(['a', 'b', 'c']);
  });

  it('nas pontas ou fora da lista, devolve igual', () => {
    expect(moveItem(['a', 'b'], 0, -1)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 1, 1)).toEqual(['a', 'b']);
    expect(moveItem(['a', 'b'], 5, -1)).toEqual(['a', 'b']);
  });
});

const row = (source: StatusRow['source'], sourceState: string, sourceStatus: StatusRow['sourceStatus'], cardCount = 0): StatusRow => ({ source, sourceState, sourceStatus, cardCount });

describe('mapa de status', () => {
  const saved: StatusRow[] = [row('azure', 'Active', 'doing', 4), row('azure', 'Blocked', null, 1), row('azure', 'Resolved', 'validation', 0), row('gitlab', 'closed', 'done', 2)];

  it('acrescenta um estado novo, marcado como criado aqui', () => {
    const out = addStatusRow(saved, 'gitlab', '  Em espera ', 'todo');
    expect('rows' in out && out.rows[out.rows.length - 1]).toEqual({ source: 'gitlab', sourceState: 'Em espera', sourceStatus: 'todo', cardCount: 0, added: true });
  });

  it('recusa vazio, longo demais e repetido (sem diferenciar maiúsculas, por fonte)', () => {
    expect(addStatusRow(saved, 'azure', '   ', 'todo')).toEqual({ error: 'empty' });
    expect(addStatusRow(saved, 'azure', 'x'.repeat(201), 'todo')).toEqual({ error: 'long' });
    expect(addStatusRow(saved, 'azure', 'ACTIVE', 'todo')).toEqual({ error: 'duplicate' });
    // O mesmo nome em outra fonte pode.
    expect('rows' in addStatusRow(saved, 'gitlab', 'Active', 'todo')).toBe(true);
  });

  it('troca a coluna de uma linha só', () => {
    const out = setStatusRow(saved, statusKey(saved[1]), 'doing');
    expect(out[1].sourceStatus).toBe('doing');
    expect(out[0]).toEqual(saved[0]);
    expect(setStatusRow(saved, 'azure:Active', null)[0].sourceStatus).toBeNull();
  });

  it('só tira as linhas que nenhum card usa', () => {
    expect(removeStatusRow(saved, 'azure:Resolved').map(statusKey)).toEqual(['azure:Active', 'azure:Blocked', 'gitlab:closed']);
    expect(removeStatusRow(saved, 'azure:Active')).toHaveLength(4);
  });

  it('o que vai para o servidor é o mapa inteiro, sem as linhas sem coluna e sem campos da tela', () => {
    const draft: StatusDraft[] = [...saved, { ...row('gitlab', 'Novo', 'todo'), added: true }];
    expect(statusMapPayload(draft)).toEqual([
      { source: 'azure', sourceState: 'Active', sourceStatus: 'doing' },
      { source: 'azure', sourceState: 'Resolved', sourceStatus: 'validation' },
      { source: 'gitlab', sourceState: 'closed', sourceStatus: 'done' },
      { source: 'gitlab', sourceState: 'Novo', sourceStatus: 'todo' },
    ]);
  });

  it('só está sujo quando o mapa muda (ordem e contagem não contam)', () => {
    expect(statusMapDirty(saved, saved)).toBe(false);
    expect(statusMapDirty([...saved].reverse(), saved)).toBe(false);
    expect(statusMapDirty(saved.map((r) => ({ ...r, cardCount: 99 })), saved)).toBe(false);
    expect(statusMapDirty(setStatusRow(saved, 'azure:Blocked', 'todo'), saved)).toBe(true);
    expect(statusMapDirty(removeStatusRow(saved, 'azure:Resolved'), saved)).toBe(true);
    // Uma linha sem coluna a mais ou a menos não muda o mapa.
    expect(statusMapDirty(saved.filter((r) => r.sourceStatus !== null), saved)).toBe(false);
  });

  it('estados em uso sem coluna', () => {
    expect(unmappedRows(saved).map(statusKey)).toEqual(['azure:Blocked']);
    expect(unmappedRows([row('azure', 'Velho', null, 0)])).toEqual([]);
  });

  it('junta o rascunho com o que o servidor trouxe de novo', () => {
    const added = addStatusRow(setStatusRow(saved, 'azure:Blocked', 'doing'), 'gitlab', 'Novo', 'todo');
    const draft = 'rows' in added ? added.rows : [];
    const server = [row('azure', 'Active', 'doing', 7), row('azure', 'Blocked', null, 3), row('azure', 'Chegou agora', null, 1), row('gitlab', 'closed', 'done', 2)];
    expect(mergeStatusRows(draft, server)).toEqual([
      row('azure', 'Active', 'doing', 7),
      // A escolha feita aqui fica; a contagem é a do servidor.
      row('azure', 'Blocked', 'doing', 3),
      row('azure', 'Chegou agora', null, 1),
      row('gitlab', 'closed', 'done', 2),
      // A linha criada aqui continua (a "Resolved", que o servidor não manda mais, sai).
      { ...row('gitlab', 'Novo', 'todo'), added: true },
    ]);
  });
});

describe('opções de status local', () => {
  it('aponta o primeiro problema de cada opção', () => {
    expect(
      localOptionErrors([
        { label: 'Foco', color: 'magenta' },
        { label: '  ', color: 'red' },
        { label: 'x'.repeat(41), color: 'red' },
        { label: ' foco ', color: 'blue' },
        { label: 'Depois', color: 'rosa-choque' },
      ]),
    ).toEqual([null, 'empty', 'long', 'duplicate', 'color']);
  });

  it('manda os nomes sem espaços nas pontas', () => {
    expect(localOptionsPayload([{ label: ' Foco ', color: 'red' }])).toEqual([{ label: 'Foco', color: 'red' }]);
  });

  it('a opção nova nasce com uma cor ainda livre', () => {
    expect(nextColor([])).toBe('red');
    expect(nextColor([{ label: 'a', color: 'red' }, { label: 'b', color: 'orange' }])).toBe('gold');
    const all = ['red', 'orange', 'gold', 'green', 'cyan', 'blue', 'purple', 'magenta'].map((color) => ({ label: color, color }));
    expect(nextColor(all)).toBe('gray');
  });
});

describe('regras de pasta', () => {
  it('"/texto/" é expressão regular', () => {
    expect(isRegexRule('/api|backend/')).toBe(true);
    expect(isRegexRule(' /x/ ')).toBe(true);
    expect(isRegexRule('//')).toBe(false);
    expect(isRegexRule('/api')).toBe(false);
    expect(isRegexRule('api')).toBe(false);
  });

  it('recusa o que o servidor recusaria', () => {
    expect(ruleError({ source: 'any', match: '  ', folder: 'loja/api' })).toBe('match');
    expect(ruleError({ source: 'any', match: 'x'.repeat(201), folder: 'loja/api' })).toBe('long');
    expect(ruleError({ source: 'any', match: '/(aberto/', folder: 'loja/api' })).toBe('regex');
    expect(ruleError({ source: 'any', match: 'api', folder: '' })).toBe('folder');
    expect(ruleError({ source: 'gitlab', match: '/api|backend/', folder: 'loja/api' })).toBeNull();
    expect(ruleError({ source: 'azure', match: 'carrinho', folder: 'loja/web' })).toBeNull();
  });

  it('manda os trechos sem espaços nas pontas', () => {
    expect(rulesPayload([{ source: 'any', match: ' api ', folder: 'loja/api' }])).toEqual([{ source: 'any', match: 'api', folder: 'loja/api' }]);
  });
});

describe('intervalos', () => {
  it('escolhe a maior unidade em que o número é inteiro', () => {
    expect(intervalDraft(18_000)).toEqual({ value: '5', unit: 'h' });
    expect(intervalDraft(5_400)).toEqual({ value: '90', unit: 'min' });
    expect(intervalDraft(172_800)).toEqual({ value: '2', unit: 'd' });
    expect(intervalDraft(600)).toEqual({ value: '10', unit: 'min' });
    expect(intervalDraft(90)).toEqual({ value: '1.5', unit: 'min' });
    expect(intervalDraft(30)).toEqual({ value: '0.5', unit: 'min' });
  });

  it('ida e volta sem perder segundos', () => {
    for (const s of [60, 300, 600, 3_600, 5_400, 18_000, 86_400, 604_800]) expect(draftSeconds(intervalDraft(s))).toBe(s);
  });

  it('lê o campo, com vírgula ou ponto; o que não é número vira null', () => {
    expect(draftSeconds({ value: ' 1,5 ', unit: 'h' })).toBe(5_400);
    expect(draftSeconds({ value: '2.5', unit: 'min' })).toBe(150);
    expect(draftSeconds({ value: '', unit: 'min' })).toBeNull();
    expect(draftSeconds({ value: 'dez', unit: 'min' })).toBeNull();
    expect(draftSeconds({ value: '-5', unit: 'min' })).toBeNull();
    expect(draftSeconds({ value: '1e3', unit: 'min' })).toBeNull();
  });

  it('respeita o mínimo e o máximo que o servidor informa', () => {
    const info = { min: 300, max: 86_400 };
    expect(intervalError({ value: 'x', unit: 'min' }, info)).toBe('number');
    expect(intervalError({ value: '4', unit: 'min' }, info)).toBe('min');
    expect(intervalError({ value: '2', unit: 'd' }, info)).toBe('max');
    expect(intervalError({ value: '5', unit: 'min' }, info)).toBeNull();
    expect(intervalError({ value: '1', unit: 'd' }, info)).toBeNull();
  });
});

describe('formatBytes', () => {
  it('escolhe a unidade e as casas', () => {
    expect(formatBytes(0, 'pt-BR')).toBe('0 B');
    expect(formatBytes(900, 'pt-BR')).toBe('900 B');
    expect(formatBytes(1_536, 'pt-BR')).toBe('1,5 KB');
    expect(formatBytes(1_468_006, 'pt-BR')).toBe('1,4 MB');
    expect(formatBytes(182 * 1024 ** 3, 'pt-BR')).toBe('182 GB');
    expect(formatBytes(1_536, 'en-US')).toBe('1.5 KB');
  });

  it('número inválido não vira texto', () => {
    expect(formatBytes(-1)).toBe('');
    expect(formatBytes(Number.NaN)).toBe('');
  });
});

describe('candidatos à limpeza', () => {
  const cand = (id: string, sourceKey: string | null, repo: string | null): CleanupItem => ({ id, ref: id, title: id, sourceKey, sourceLabel: sourceKey ?? 'Local', repo, status: 'done', date: '2030-01-01T00:00:00Z' });
  const items = [cand('a', 'azure:acme', 'loja/web'), cand('b', 'gitlab:gitlab.example.com', 'loja/api'), cand('c', null, null), cand('d', 'azure:acme', 'loja/api')];

  it('filtra por fonte e por repositório', () => {
    expect(filterCandidates(items, { source: '', repo: '' })).toHaveLength(4);
    expect(filterCandidates(items, { source: 'azure:acme', repo: '' }).map((c) => c.id)).toEqual(['a', 'd']);
    expect(filterCandidates(items, { source: 'local', repo: '' }).map((c) => c.id)).toEqual(['c']);
    expect(filterCandidates(items, { source: '', repo: 'loja/api' }).map((c) => c.id)).toEqual(['b', 'd']);
    expect(filterCandidates(items, { source: 'azure:acme', repo: 'loja/api' }).map((c) => c.id)).toEqual(['d']);
  });

  it('lista os repositórios, sem repetir e em ordem', () => {
    expect(candidateRepos(items)).toEqual(['loja/api', 'loja/web']);
  });

  it('só vão os marcados que ainda estão à mostra', () => {
    const shown = filterCandidates(items, { source: 'azure:acme', repo: '' });
    expect(selectedIds(shown, new Set(['a', 'b', 'c']))).toEqual(['a']);
  });
});

describe('sameJson', () => {
  it('compara pelo conteúdo', () => {
    expect(sameJson([{ a: 1 }], [{ a: 1 }])).toBe(true);
    expect(sameJson([{ a: 1 }], [{ a: 2 }])).toBe(false);
  });
});

describe('a busca nas seções', () => {
  it('ignora acentos, maiúsculas e espaços a mais, e pede todas as palavras', async () => {
    const { foldText, sectionMatches } = await import('./settings-model');
    expect(foldText('  Repositórios   com ESCRITA ')).toBe('repositorios com escrita');
    expect(sectionMatches('Sync automático Sincronizar sozinho, de tempos em tempos', 'automatico')).toBe(true);
    expect(sectionMatches('Sync automático Sincronizar sozinho', 'sync tempos')).toBe(false);
    expect(sectionMatches('Pastas do código loja/api', 'CODIGO api')).toBe(true);
    expect(sectionMatches('Plugins', '')).toBe(true);
    expect(sectionMatches('Plugins', '   ')).toBe(true);
  });
});

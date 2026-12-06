import { describe, expect, it } from 'vitest';
import { defaultFilters } from './filters';
import { BoardUrl, TAB_BOARD, TAB_MRS, TAB_SETTINGS, formatBoardUrl, isTabId, parseBoardUrl, pluginTabId, sameUrlState, type BoardUrlState, type UrlHost } from './url';

const closed = (): BoardUrlState => ({ tab: null, card: null, mr: null, day: null, filters: defaultFilters() });

/** Um navegador de mentira: guarda a query string e o histórico. */
function fakeHost(search = ''): UrlHost & { stack: string[]; index: number; writes: { search: string; push: boolean }[]; back(): void } {
  const pops = new Set<() => void>();
  const host = {
    stack: [search],
    index: 0,
    writes: [] as { search: string; push: boolean }[],
    search: () => host.stack[host.index],
    write(next: string, push: boolean) {
      host.writes.push({ search: next, push });
      if (push) {
        host.stack = [...host.stack.slice(0, host.index + 1), next];
        host.index++;
      } else host.stack[host.index] = next;
    },
    onPop(cb: () => void) {
      pops.add(cb);
      return () => void pops.delete(cb);
    },
    back() {
      if (host.index > 0) host.index--;
      for (const cb of pops) cb();
    },
  };
  return host;
}

describe('parseBoardUrl', () => {
  it('sem parâmetros do quadro: tela fechada e filtros padrão', () => {
    expect(parseBoardUrl('?mock=1&agent=a1')).toEqual(closed());
    expect(parseBoardUrl('')).toEqual(closed());
  });

  it('lê a aba, o card, o MR e o dia', () => {
    const s = parseBoardUrl('?board=mrs&mr=gitlab%3Agitlab.example.com%3A7&dia=2026-12-01');
    expect(s.tab).toBe(TAB_MRS);
    expect(s.mr).toBe('gitlab:gitlab.example.com:7');
    expect(s.day).toBe('2026-12-01');
    expect(parseBoardUrl('?board=config').tab).toBe(TAB_SETTINGS);
    expect(parseBoardUrl('?board=p.demo.resumo').tab).toBe('p.demo.resumo');
  });

  it('sem ?board=, ?card= abre só o card e ?mr= abre a tela', () => {
    expect(parseBoardUrl('?card=ado:42')).toMatchObject({ tab: null, card: 'ado:42' });
    expect(parseBoardUrl('?mr=azure:acme:9')).toMatchObject({ tab: TAB_MRS, mr: 'azure:acme:9' });
  });

  it('aba desconhecida ou vazia cai no quadro; dia inválido é ignorado', () => {
    expect(parseBoardUrl('?board=').tab).toBe(TAB_BOARD);
    expect(parseBoardUrl('?board=<script>').tab).toBe(TAB_BOARD);
    expect(parseBoardUrl('?board=quadro&dia=2026-02-31').day).toBeNull();
    expect(parseBoardUrl('?board=quadro&dia=ontem').day).toBeNull();
  });

  it('lê os filtros, com listas em parâmetros repetidos', () => {
    const f = parseBoardUrl('?board=quadro&f.q=carrinho&f.s=azure&f.s=gitlab&f.s=azure&f.p=azure%3ALoja&f.pr=1&f.pr=9&f.pr=x&f.pin=1&f.g=local&f.us=0&f.l=manual%3AFoco&f.rp=__none').filters;
    expect(f.q).toBe('carrinho');
    expect(f.source).toEqual(['azure', 'gitlab']);
    expect(f.project).toEqual(['azure:Loja']);
    expect(f.priority).toEqual([1]);
    expect(f.pinned).toBe(true);
    expect(f.group).toBe('local');
    expect(f.hideUnderStory).toBe(false);
    expect(f.local).toEqual(['manual:Foco']);
    expect(f.repo).toEqual(['__none']);
  });
});

describe('formatBoardUrl', () => {
  it('tela fechada: nada do quadro fica; o resto continua como estava', () => {
    expect(formatBoardUrl('?mock=1&board=quadro&f.q=x&card=ado:1&dia=2026-12-01&agent=a1', closed())).toBe('?mock=1&agent=a1');
    expect(formatBoardUrl('?board=quadro', closed())).toBe('');
  });

  it('só grava o que foge do padrão', () => {
    expect(formatBoardUrl('?mock=1', { ...closed(), tab: TAB_BOARD })).toBe('?mock=1&board=quadro');
  });

  it('ida e volta com tudo ligado', () => {
    const state: BoardUrlState = {
      tab: TAB_BOARD,
      card: 'gitlab:gitlab.example.com:212',
      mr: null,
      day: '2026-11-30',
      filters: { ...defaultFilters(), q: 'nota & fiscal', source: ['azure'], project: ['azure:Loja', 'gitlab:acme/loja/api'], type: ['Bug'], priority: [1, 0], role: ['frontend'], state: ['azure:In Review'], local: ['claude:working'], repo: ['loja/api'], fn: ['Desenvolvimento', '__none'], pinned: true, group: 'local', hideUnderStory: false },
    };
    const search = formatBoardUrl('?mock=1', state);
    expect(search).toContain('f.fn=Desenvolvimento&f.fn=__none');
    expect(search.startsWith('?mock=1&board=quadro&')).toBe(true);
    expect(parseBoardUrl(search)).toEqual(state);
  });

  it('pluginTabId e isTabId', () => {
    expect(pluginTabId('demo', 'resumo')).toBe('p.demo.resumo');
    expect(isTabId('p.demo.resumo')).toBe(true);
    expect(isTabId('quadro')).toBe(true);
    expect(isTabId('outra')).toBe(false);
    expect(isTabId(null)).toBe(false);
  });

  it('sameUrlState compara a aba, o card, o MR, o dia e os filtros', () => {
    expect(sameUrlState(closed(), closed())).toBe(true);
    expect(sameUrlState(closed(), { ...closed(), tab: TAB_BOARD })).toBe(false);
    expect(sameUrlState(closed(), { ...closed(), filters: { ...defaultFilters(), q: 'x' } })).toBe(false);
  });
});

describe('BoardUrl', () => {
  it('abrir a tela e abrir um card criam entradas no histórico; filtrar e fechar não', () => {
    const host = fakeHost('?mock=1');
    const url = new BoardUrl(host);
    let changes = 0;
    url.onChange(() => changes++);

    url.update({ tab: TAB_BOARD });
    expect(host.search()).toBe('?mock=1&board=quadro');
    expect(host.writes.at(-1)?.push).toBe(true);

    url.setFilters({ q: 'frete' });
    expect(host.search()).toBe('?mock=1&board=quadro&f.q=frete');
    expect(host.writes.at(-1)?.push).toBe(false);

    url.update({ card: 'ado:7' });
    expect(host.writes.at(-1)?.push).toBe(true);
    expect(url.state.card).toBe('ado:7');

    url.update({ card: null });
    expect(host.writes.at(-1)?.push).toBe(false);

    url.update({ tab: null });
    expect(host.search()).toBe('?mock=1');
    expect(host.writes.at(-1)?.push).toBe(false);
    // Os filtros ficam na memória para a próxima vez que a tela abrir.
    expect(url.filters.q).toBe('frete');
    expect(changes).toBe(5);
  });

  it('com a tela fechada, um card abre sozinho; o Voltar e fechar o card voltam ao escritório', () => {
    const host = fakeHost('?mock=1');
    const url = new BoardUrl(host);
    url.setFilters({ q: 'frete' });
    url.update({ card: 'ado:7' });
    expect(host.search()).toBe('?mock=1&card=ado%3A7');
    expect(host.writes.at(-1)?.push).toBe(true);
    expect(url.state).toMatchObject({ tab: null, card: 'ado:7' });
    host.back();
    expect(url.state).toMatchObject({ tab: null, card: null });
    expect(url.filters.q).toBe('frete');
    url.update({ card: 'ado:7' });
    url.update({ card: null });
    expect(host.search()).toBe('?mock=1');
  });

  it('não grava nem avisa quando nada mudou', () => {
    const host = fakeHost('?board=quadro');
    const url = new BoardUrl(host);
    let changes = 0;
    url.onChange(() => changes++);
    url.update({ tab: TAB_BOARD });
    url.setFilters({ q: '' });
    expect(host.writes).toEqual([]);
    expect(changes).toBe(0);
  });

  it('fechar a tela fecha também o card e o MR', () => {
    const host = fakeHost('?board=mrs&mr=azure:acme:9');
    const url = new BoardUrl(host);
    url.update({ tab: null });
    expect(url.state).toMatchObject({ tab: null, card: null, mr: null });
    expect(host.search()).toBe('');
  });

  it('o Voltar do navegador fecha o card e depois a tela, mantendo os filtros', () => {
    const host = fakeHost('');
    const url = new BoardUrl(host);
    url.update({ tab: TAB_BOARD });
    url.setFilters({ source: ['gitlab'] });
    url.update({ card: 'ado:7' });
    host.back();
    expect(url.state).toMatchObject({ tab: TAB_BOARD, card: null });
    expect(url.filters.source).toEqual(['gitlab']);
    host.back();
    expect(url.state.tab).toBeNull();
    expect(url.filters.source).toEqual(['gitlab']);
  });

  it('`push` explícito vence o padrão', () => {
    const host = fakeHost('?board=quadro');
    const url = new BoardUrl(host);
    url.update({ tab: TAB_MRS }, { push: false });
    expect(host.writes).toEqual([{ search: '?board=mrs', push: false }]);
  });
});

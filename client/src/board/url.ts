// Fork (Board): o estado da tela do quadro no endereço da página, para dar para linkar e para o Voltar do navegador
// funcionar. Convive com os parâmetros que o Habblaud já usa (?mock=1, ?agent=, ?session=, ?delivery=...): só os do
// quadro são lidos e escritos, e os outros ficam como estão.
//
//   ?board=<aba>        abre a tela numa aba: "quadro" (padrão), "mrs", "config" ou o painel de um plugin
//                       ("p.<plugin>.<painel>")
//   ?card=<id>          abre os detalhes desse card: sobre a tela do quadro (com ?board=) ou, sem ela, direto sobre o
//                       escritório
//   ?mr=<id>            abre a aba de merge requests com os detalhes desse MR
//   ?dia=<AAAA-MM-DD>   o dia de referência dos plugins (sem ele, hoje)
//   ?f.<x>=...          os filtros do quadro: f.q (busca), f.s (fonte), f.p (projeto), f.t (tipo), f.pr (prioridade),
//                       f.r (papel), f.st (estado na fonte), f.l (status local), f.rp (pasta), f.fn (a função da
//                       etiqueta Função:Projeto do Jira), f.pin=1 (só fixados),
//                       f.g=local (agrupar por status local), f.us=0 (mostrar os cards que já estão numa história).
//                       Filtro com vários valores repete o parâmetro.
//
// As funções de ler e escrever são puras (testadas em url.test.ts); a classe BoardUrl liga isso ao history.
import { defaultFilters, type BoardFilters, type GroupBy } from './filters';
import { isDayKey } from './labels';

export const TAB_BOARD = 'quadro';
export const TAB_MRS = 'mrs';
export const TAB_SETTINGS = 'config';

/** Id da aba do painel de um plugin. */
export function pluginTabId(plugin: string, panel: string): string {
  return `p.${plugin}.${panel}`;
}

const TAB_ID = /^(?:quadro|mrs|config|p\.[a-z][a-z0-9-]{0,31}\.[A-Za-z0-9_-]{1,48})$/;

export function isTabId(v: unknown): v is string {
  return typeof v === 'string' && TAB_ID.test(v);
}

export interface BoardUrlState {
  /** Aba aberta; null = a tela do quadro está fechada (o `card` ainda pode estar aberto, sobre o escritório). */
  tab: string | null;
  card: string | null;
  mr: string | null;
  /** Dia de referência dos plugins; null = hoje. */
  day: string | null;
  filters: BoardFilters;
}

/** Filtros com vários valores: nome no estado -> nome no endereço. */
const LIST_PARAMS = { source: 's', project: 'p', type: 't', role: 'r', state: 'st', local: 'l', repo: 'rp', fn: 'fn' } as const;
type ListKey = keyof typeof LIST_PARAMS;

/** É um parâmetro do quadro (o resto do endereço não é nosso). */
function isBoardParam(name: string): boolean {
  return name === 'board' || name === 'card' || name === 'mr' || name === 'dia' || name.startsWith('f.');
}

const uniq = <T>(list: T[]): T[] => [...new Set(list)];

export function parseBoardUrl(search: string): BoardUrlState {
  const p = new URLSearchParams(search);
  const card = p.get('card')?.trim() || null;
  const mr = p.get('mr')?.trim() || null;
  const rawTab = p.get('board');
  // ?mr= abre a tela mesmo sem ?board=; ?card= sozinho abre só o card, sem a tela. Aba desconhecida cai no quadro.
  let tab: string | null = null;
  if (rawTab !== null) tab = isTabId(rawTab) ? rawTab : TAB_BOARD;
  else if (mr && !card) tab = TAB_MRS;

  const filters = defaultFilters();
  filters.q = p.get('f.q') ?? '';
  for (const key of Object.keys(LIST_PARAMS) as ListKey[]) filters[key] = uniq(p.getAll(`f.${LIST_PARAMS[key]}`).filter((v) => v !== ''));
  filters.priority = uniq(
    p
      .getAll('f.pr')
      .map((v) => Number(v))
      .filter((n) => Number.isInteger(n) && n >= 0 && n <= 4),
  );
  filters.pinned = p.get('f.pin') === '1';
  filters.group = (p.get('f.g') === 'local' ? 'local' : 'source') satisfies GroupBy;
  filters.hideUnderStory = p.get('f.us') !== '0';

  const day = p.get('dia');
  return { tab, card, mr, day: isDayKey(day) ? day : null, filters };
}

/**
 * A query string com o estado do quadro ("" ou "?..."). Os parâmetros que não são do quadro ficam, na ordem em que
 * estavam; os do quadro vão no fim. Com a tela fechada, só o card aberto (se houver) fica no endereço.
 */
export function formatBoardUrl(search: string, state: BoardUrlState): string {
  const out = new URLSearchParams();
  for (const [name, value] of new URLSearchParams(search)) if (!isBoardParam(name)) out.append(name, value);
  if (state.tab) {
    out.set('board', state.tab);
    if (state.card) out.set('card', state.card);
    if (state.mr) out.set('mr', state.mr);
    if (state.day) out.set('dia', state.day);
    const f = state.filters;
    if (f.q.trim()) out.set('f.q', f.q);
    for (const key of Object.keys(LIST_PARAMS) as ListKey[]) for (const v of f[key]) out.append(`f.${LIST_PARAMS[key]}`, v);
    for (const n of f.priority) out.append('f.pr', String(n));
    if (f.pinned) out.set('f.pin', '1');
    if (f.group === 'local') out.set('f.g', 'local');
    if (!f.hideUnderStory) out.set('f.us', '0');
  } else if (state.card) out.set('card', state.card);
  const s = out.toString();
  return s ? `?${s}` : '';
}

/** Os dois estados são iguais (nada a gravar). */
export function sameUrlState(a: BoardUrlState, b: BoardUrlState): boolean {
  return a.tab === b.tab && a.card === b.card && a.mr === b.mr && a.day === b.day && JSON.stringify(a.filters) === JSON.stringify(b.filters);
}

/** O que o BoardUrl precisa do navegador (os testes passam um de mentira). */
export interface UrlHost {
  search(): string;
  /** Grava a query string nova ("" = sem query), criando ou não uma entrada no histórico. */
  write(search: string, push: boolean): void;
  /** Avisa quando o usuário anda pelo histórico (Voltar, Avançar). Devolve como cancelar. */
  onPop(cb: () => void): () => void;
}

function browserHost(): UrlHost {
  return {
    search: () => (typeof location === 'undefined' ? '' : location.search),
    write(search, push) {
      if (typeof history === 'undefined' || typeof location === 'undefined') return;
      const url = `${location.pathname}${search}${location.hash}`;
      if (push) history.pushState(null, '', url);
      else history.replaceState(null, '', url);
    },
    onPop(cb) {
      if (typeof addEventListener !== 'function') return () => undefined;
      addEventListener('popstate', cb);
      return () => removeEventListener('popstate', cb);
    },
  };
}

export type UrlPatch = Partial<Omit<BoardUrlState, 'filters'>> & { filters?: Partial<BoardFilters> };

/**
 * O estado do quadro, ligado ao endereço da página. Abrir a tela, trocar de aba e abrir um card ou um MR criam uma
 * entrada no histórico (o Voltar desfaz); fechar e filtrar só trocam o endereço atual.
 */
export class BoardUrl {
  private current: BoardUrlState;
  private listeners = new Set<() => void>();

  constructor(private readonly host: UrlHost = browserHost()) {
    this.current = parseBoardUrl(host.search());
    host.onPop(() => {
      const next = parseBoardUrl(host.search());
      // Voltar para um endereço sem o quadro fecha a tela, mas os filtros e o dia ficam para a próxima vez.
      if (!next.tab) this.current = { ...this.current, tab: null, card: next.card, mr: null };
      else this.current = next;
      this.emit();
    });
  }

  get state(): Readonly<BoardUrlState> {
    return this.current;
  }

  get filters(): Readonly<BoardFilters> {
    return this.current.filters;
  }

  /** Avisa a cada mudança (nossa ou do histórico do navegador). Devolve como cancelar. */
  onChange(cb: () => void): () => void {
    this.listeners.add(cb);
    return () => void this.listeners.delete(cb);
  }

  /** Muda o estado e o endereço. `push`: cria uma entrada no histórico (padrão: quando algo abre). */
  update(patch: UrlPatch, opts: { push?: boolean } = {}): void {
    const prev = this.current;
    const next: BoardUrlState = { ...prev, ...patch, filters: patch.filters ? { ...prev.filters, ...patch.filters } : prev.filters };
    // Fechar a tela fecha também o card e o MR.
    if (!next.tab) {
      if (patch.tab === null) next.card = patch.card ?? null;
      next.mr = null;
    }
    if (sameUrlState(prev, next)) return;
    const opened = (next.tab !== null && next.tab !== prev.tab) || (next.card !== null && next.card !== prev.card) || (next.mr !== null && next.mr !== prev.mr);
    this.current = next;
    this.host.write(formatBoardUrl(this.host.search(), next), opts.push ?? opened);
    this.emit();
  }

  setFilters(patch: Partial<BoardFilters>): void {
    this.update({ filters: patch }, { push: false });
  }

  private emit(): void {
    for (const cb of [...this.listeners]) {
      try {
        cb();
      } catch (err) {
        console.error('[board] listener do endereço falhou', err);
      }
    }
  }
}

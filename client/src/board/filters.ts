// Fork (Board): filtros, colunas e ordem dos cards do quadro. Funções puras (sem DOM), testadas em filters.test.ts.
// O estado dos filtros mora na URL (board/url.ts).
import { tr } from '../../../shared/i18n';
import { SOURCE_STATUSES, type BoardCard, type BoardColor, type BoardSource, type ChildSummary, type ClaudeStatus, type LocalStatusOption } from '../../../shared/board';
import { displaySourceState, isStoryType, roleFilterLabel, sourceLabel, statusLabel } from './labels';

export const GROUP_BY = ['source', 'local'] as const;
/** "source": colunas pelo status na fonte (padrão). "local": colunas pelo status local (selo do agente e status manual). */
export type GroupBy = (typeof GROUP_BY)[number];

export interface BoardFilters {
  /** Busca: título, ref, projeto, tipo, estado, status manual, pasta e tags. */
  q: string;
  source: string[];
  /** "<fonte>:<projeto>" (projectKey). */
  project: string[];
  type: string[];
  /** 1 a 4; 0 = sem prioridade. */
  priority: number[];
  role: string[];
  /** "<fonte>:<estado na fonte>" (stateKey). */
  state: string[];
  /** Valores de localKeys(): "claude:working", "manual:Foco", "none". */
  local: string[];
  /** Pasta do código, ou REPO_NONE. */
  repo: string[];
  /** A função da etiqueta `Função:Projeto` dos cards do Jira ("Desenvolvimento"), ou FN_NONE. */
  fn: string[];
  /** Só os fixados. */
  pinned: boolean;
  group: GroupBy;
  /**
   * Não é filtro, é modo de ver: o card do Azure cuja história está no quadro já aparece dentro do card dela, então
   * fica fora das colunas (desligado, aparece nos dois lugares).
   */
  hideUnderStory: boolean;
}

export const DEFAULT_FILTERS: Readonly<BoardFilters> = {
  q: '',
  source: [],
  project: [],
  type: [],
  priority: [],
  role: [],
  state: [],
  local: [],
  repo: [],
  fn: [],
  pinned: false,
  group: 'source',
  hideUnderStory: true,
};

export function defaultFilters(): BoardFilters {
  return { ...DEFAULT_FILTERS, source: [], project: [], type: [], priority: [], role: [], state: [], local: [], repo: [], fn: [] };
}

/** Tudo o que o diálogo "Filtros" mexe (a busca fica na barra). */
export function clearDialogFilters(f: BoardFilters): BoardFilters {
  return { ...f, source: [], project: [], type: [], priority: [], role: [], state: [], local: [], repo: [], fn: [], pinned: false };
}

/** Limpa os filtros e a busca; o agrupamento e o modo de ver ficam. */
export function clearFilters(f: BoardFilters): BoardFilters {
  return { ...clearDialogFilters(f), q: '' };
}

export const REPO_NONE = '__none';
/** Card do Jira sem etiqueta `Função:Projeto`. */
export const FN_NONE = '__none';
export const LOCAL_NONE = 'none';

export const projectKey = (c: Pick<BoardCard, 'source' | 'project'>): string => `${c.source}:${c.project}`;
export const stateKey = (c: Pick<BoardCard, 'source' | 'sourceState'>): string => `${c.source}:${c.sourceState}`;
export const claudeKey = (s: ClaudeStatus): string => `claude:${s}`;
export const manualKey = (label: string): string => `manual:${label}`;

/** Todos os valores do filtro de status local que o card atende. */
export function localKeys(card: Pick<BoardCard, 'local'>): string[] {
  const keys: string[] = [];
  if (card.local.claude) keys.push(claudeKey(card.local.claude));
  if (card.local.manual) keys.push(manualKey(card.local.manual));
  return keys.length ? keys : [LOCAL_NONE];
}

const anyOf = <T>(selected: readonly T[], value: T): boolean => selected.length === 0 || selected.includes(value);

/** Quantos filtros do diálogo estão ligados (cada campo conta um). */
export function dialogFilterCount(f: BoardFilters): number {
  return [f.source, f.project, f.type, f.priority, f.role, f.state, f.local, f.repo, f.fn].filter((v) => v.length > 0).length + (f.pinned ? 1 : 0);
}

/** Quantos filtros estão ligados, com a busca. */
export function activeFilterCount(f: BoardFilters): number {
  return (f.q.trim() ? 1 : 0) + dialogFilterCount(f);
}

/** Colunas em que ainda há trabalho por fazer no card. */
const OPEN_WORK: ReadonlySet<string> = new Set(['todo', 'doing', 'review']);

const DAY_MS = 86_400_000;

/**
 * Os concluídos parados: sem mudança na fonte há mais de `days` dias. Fixado ou com selo do agente não conta (pede
 * atenção). Uma data que não dá para ler também não. O quadro os esconde e a limpeza das configurações os conta.
 */
export function idleDone(now: number, days: number): (card: BoardCard) => boolean {
  const cutoff = now - days * DAY_MS;
  return (c) => days > 0 && c.sourceStatus === 'done' && !c.pinned && !c.local.claude && Date.parse(c.updatedAt) < cutoff;
}

const NEVER = (): boolean => false;

/**
 * O que a tela deixa de fora antes de qualquer filtro: o concluído parado (`idle`; a busca o acha), o card local cujo selo foi limpo (só aparece com algum filtro
 * ligado) e, com o modo ligado e sem busca, o card do Azure cuja história está no quadro. Trabalho por fazer dentro de
 * uma história já concluída continua na coluna dele: lá no "Concluído" ninguém o veria.
 */
export function viewHider(cards: readonly BoardCard[], f: BoardFilters, idle: (card: BoardCard) => boolean = NEVER): (card: BoardCard) => boolean {
  const filtering = activeFilterCount(f) > 0;
  const searching = f.q.trim() !== '';
  // Dentro de uma história escondida ninguém veria o card: ela não conta como no quadro.
  const onBoard = new Map(cards.filter((c) => !idle(c)).map((c) => [c.id, c]));
  const underStory = (c: BoardCard): boolean => {
    if (c.source !== 'azure' || !c.parent || !isStoryType(c.parent.type)) return false;
    const story = onBoard.get(c.parent.id);
    return !!story && !(story.sourceStatus === 'done' && OPEN_WORK.has(c.sourceStatus));
  };
  return (c) => (!searching && idle(c)) || (c.hiddenUnlessFiltered && !filtering) || (f.hideUnderStory && !searching && underStory(c));
}

/** Quantos cards a tela mostraria sem filtro nenhum (o "de N" do contador). */
export function visibleTotal(cards: readonly BoardCard[], f: BoardFilters, idle?: (card: BoardCard) => boolean): number {
  const hidden = viewHider(cards, f, idle);
  return cards.filter((c) => !hidden(c)).length;
}

/** As pastas do card para o filtro: uma história está em cada uma das pastas dos filhos dela. */
const repoKeys = (c: BoardCard): string[] => (c.repos.length ? c.repos.map((r) => r.folder) : [REPO_NONE]);

/** As funções do card para o filtro (só os do Jira têm): as das etiquetas `Função:Projeto`, ou FN_NONE. */
const fnKeys = (c: BoardCard): string[] => (c.work?.length ? [...new Set(c.work.map((w) => w.fn))] : c.workMissing ? [FN_NONE] : []);

export function filterCards(cards: readonly BoardCard[], f: BoardFilters, idle?: (card: BoardCard) => boolean): BoardCard[] {
  const q = f.q.trim().toLowerCase();
  const hidden = viewHider(cards, f, idle);
  return cards.filter((c) => {
    if (hidden(c)) return false;
    if (f.pinned && !c.pinned) return false;
    if (q) {
      const haystack = [c.title, c.ref, c.project, c.projectShort, c.type, c.sourceState, c.local.manual, ...c.repos.map((r) => r.folder), ...c.tags, ...(c.work ?? []).map((w) => w.label)]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return (
      anyOf(f.source, c.source) &&
      anyOf(f.project, projectKey(c)) &&
      anyOf(f.type, c.type) &&
      anyOf(f.priority, c.priority ?? 0) &&
      (f.role.length === 0 || c.roles.some((r) => f.role.includes(r))) &&
      anyOf(f.state, stateKey(c)) &&
      (f.repo.length === 0 || repoKeys(c).some((k) => f.repo.includes(k))) &&
      (f.fn.length === 0 || fnKeys(c).some((k) => f.fn.includes(k))) &&
      (f.local.length === 0 || localKeys(c).some((k) => f.local.includes(k)))
    );
  });
}

// Topo da coluna, pelo selo do agente: esperando por mim, trabalhando, terminou (selo ainda não limpo), depois os
// fixados; o resto vem em seguida.
const CLAUDE_RANK: Record<ClaudeStatus, number> = { waiting: 0, working: 1, done: 2, failed: 2 };
const topRank = (c: BoardCard): number => (c.local.claude ? CLAUDE_RANK[c.local.claude] : c.pinned ? 3 : 4);

/** O grupo do topo primeiro, depois a prioridade (sem prioridade por último) e por fim o mais recente. */
export function compareCards(a: BoardCard, b: BoardCard): number {
  const ra = topRank(a);
  const rb = topRank(b);
  if (ra !== rb) return ra - rb;
  const pa = a.priority ?? Number.POSITIVE_INFINITY;
  const pb = b.priority ?? Number.POSITIVE_INFINITY;
  if (pa !== pb) return pa - pb;
  return b.updatedAt.localeCompare(a.updatedAt);
}

/** Na coluna dos concluídos a prioridade já não importa: depois do grupo do topo, o mais recente primeiro. */
export function compareDone(a: BoardCard, b: BoardCard): number {
  return topRank(a) - topRank(b) || b.updatedAt.localeCompare(a.updatedAt);
}

export interface BoardColumn {
  key: string;
  /** Rótulo já traduzido. */
  title: string;
  /** Texto pequeno ao lado da placa (ex.: a janela dos concluídos, "14 d"). */
  note?: string;
  /** Explica a nota para leitores de tela. */
  noteHint?: string;
  color?: BoardColor;
  cards: BoardCard[];
}

/**
 * A coluna do card ao agrupar por status local. O selo ativo do agente vence o status manual; os terminados
 * (finalizou, falhou) não ganham coluna própria.
 */
function localColumnKey(card: BoardCard): string {
  const claude = card.local.claude;
  if (claude === 'working' || claude === 'waiting') return claudeKey(claude);
  if (card.local.manual) return manualKey(card.local.manual);
  return LOCAL_NONE;
}

const asColor = (color: string | undefined): BoardColor | undefined => color as BoardColor | undefined;

export function buildColumns(cards: readonly BoardCard[], group: GroupBy, options: readonly LocalStatusOption[], doneWindowDays: number): BoardColumn[] {
  let columns: BoardColumn[];
  let keyOf: (card: BoardCard) => string;

  if (group === 'source') {
    columns = SOURCE_STATUSES.map((s) => ({
      key: s,
      title: statusLabel(s),
      ...(s === 'done' && doneWindowDays > 0 ? { note: `${doneWindowDays} d`, noteHint: tr('Concluídos nos últimos {0} dias', [doneWindowDays]) } : {}),
      cards: [],
    }));
    keyOf = (c) => c.sourceStatus;
  } else {
    // Status manual que ainda está num card mas saiu das opções também ganha coluna.
    const labels = options.map((o) => o.label);
    for (const c of cards) if (c.local.manual && !labels.includes(c.local.manual)) labels.push(c.local.manual);
    const colorOf = new Map(options.map((o) => [o.label, o.color]));
    columns = [
      { key: claudeKey('working'), title: tr('Agente trabalhando'), color: 'green', cards: [] },
      { key: claudeKey('waiting'), title: tr('Aguardando você'), color: 'gold', cards: [] },
      ...labels.map((label): BoardColumn => ({ key: manualKey(label), title: label, color: asColor(colorOf.get(label)), cards: [] })),
      { key: LOCAL_NONE, title: tr('Sem status local'), cards: [] },
    ];
    keyOf = localColumnKey;
  }

  const byKey = new Map(columns.map((col) => [col.key, col]));
  for (const card of cards) byKey.get(keyOf(card))?.cards.push(card);
  for (const col of columns) col.cards.sort(group === 'source' && col.key === 'done' ? compareDone : compareCards);
  return columns;
}

/** Os filhos que o card da história mostra: fora os estados de `hiddenChildStates` (em minúsculas). */
export function childrenOnCard(children: readonly ChildSummary[], hiddenChildStates: readonly string[]): ChildSummary[] {
  const hidden = new Set(hiddenChildStates.map((s) => s.trim().toLowerCase()));
  return children.filter((c) => !hidden.has(c.sourceState.trim().toLowerCase()));
}

// --- opções do diálogo de filtros -----------------------------------------------------------------------------------

export interface FilterOption<V extends string | number = string> {
  value: V;
  label: string;
}
export interface FilterGroup {
  label: string;
  options: FilterOption[];
}

export interface FilterOptions {
  source: FilterOption[];
  project: FilterGroup[];
  repo: FilterOption[];
  state: FilterGroup[];
  local: FilterGroup[];
  type: FilterOption[];
  priority: FilterOption<number>[];
  role: FilterOption[];
  fn: FilterOption[];
}

const SOURCE_ORDER: readonly BoardSource[] = ['azure', 'gitlab', 'jira', 'local'];
const FIXED_ROLES = ['assignee', 'author', 'reviewer', 'child'];

/** Opções agrupadas por fonte (projetos, estados), cada grupo em ordem alfabética. */
function groupedBySource(cards: readonly BoardCard[], key: (c: BoardCard) => string, label: (c: BoardCard) => string): FilterGroup[] {
  const bySource = new Map<BoardSource, Map<string, string>>();
  for (const c of cards) {
    if (!bySource.has(c.source)) bySource.set(c.source, new Map());
    bySource.get(c.source)!.set(key(c), label(c));
  }
  return SOURCE_ORDER.filter((s) => bySource.has(s)).map((s) => ({
    label: sourceLabel(s),
    options: [...bySource.get(s)!.entries()].sort((a, b) => a[1].localeCompare(b[1])).map(([value, text]) => ({ value, label: text })),
  }));
}

/** As opções de cada campo do diálogo, tiradas dos cards que estão no quadro. */
export function filterOptions(cards: readonly BoardCard[], localStatusOptions: readonly LocalStatusOption[], roleLabels: Readonly<Record<string, string>>): FilterOptions {
  const sources = SOURCE_ORDER.filter((s) => cards.some((c) => c.source === s));
  const types = [...new Set(cards.map((c) => c.type).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const manual = localStatusOptions.map((o) => o.label);
  for (const c of cards) if (c.local.manual && !manual.includes(c.local.manual)) manual.push(c.local.manual);
  const folders = [...new Set(cards.flatMap((c) => c.repos.map((r) => r.folder)))].sort((a, b) => a.localeCompare(b));
  // Os papéis fixos primeiro; depois os do board.json (e os que só existem nos cards).
  const roles = [...FIXED_ROLES];
  for (const r of [...Object.keys(roleLabels), ...cards.flatMap((c) => c.roles)]) if (!roles.includes(r)) roles.push(r);
  const present = new Set(cards.flatMap((c) => c.roles));
  const fns = [...new Set(cards.flatMap((c) => (c.work ?? []).map((w) => w.fn)))].sort((a, b) => a.localeCompare(b));
  const fnMissing = cards.some((c) => c.workMissing);

  return {
    source: sources.map((s) => ({ value: s, label: sourceLabel(s) })),
    project: groupedBySource(cards, projectKey, (c) => c.projectShort || c.project),
    repo: [...folders.map((f) => ({ value: f, label: f })), { value: REPO_NONE, label: tr('Sem repo') }],
    state: groupedBySource(cards, stateKey, (c) => displaySourceState(c.sourceState)),
    local: [
      {
        label: tr('Agente'),
        options: [
          { value: claudeKey('working'), label: tr('Agente trabalhando') },
          { value: claudeKey('waiting'), label: tr('Aguardando você') },
          { value: claudeKey('done'), label: tr('Agente finalizou') },
          { value: claudeKey('failed'), label: tr('Agente falhou') },
        ],
      },
      ...(manual.length ? [{ label: tr('Manual'), options: manual.map((label) => ({ value: manualKey(label), label })) }] : []),
      { label: tr('Outros'), options: [{ value: LOCAL_NONE, label: tr('Sem status local') }] },
    ],
    type: types.map((t) => ({ value: t, label: t })),
    priority: [...[1, 2, 3, 4].map((p) => ({ value: p, label: `P${p}` })), { value: 0, label: tr('Sem prioridade') }],
    role: roles.filter((r) => FIXED_ROLES.includes(r) || r in roleLabels || present.has(r)).map((r) => ({ value: r, label: roleFilterLabel(r, roleLabels) })),
    fn: [...fns.map((f) => ({ value: f, label: f })), ...(fnMissing ? [{ value: FN_NONE, label: tr('Sem Função:Projeto') }] : [])],
  };
}

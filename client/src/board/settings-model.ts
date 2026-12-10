// Fork (Board): as regras da aba Configurações (puro: sem DOM, testado em settings-model.test.ts): os rascunhos do
// mapa de status, das opções de status local, das regras de pasta e dos intervalos, com as mesmas recusas do servidor
// (server/board/settings.ts), para a tela avisar antes de mandar.
import { BOARD_COLORS, type BoardSettingsUpdate, type CleanupItem, type LocalStatusOption, type RepoRule, type SourceStatus, type StatusRow, type SyncIntervalInfo } from '../../../shared/board';

// ---------------------------------------------------------------- listas

/** Troca um item de lugar com o vizinho (delta -1 sobe, +1 desce). Fora da lista: devolve a mesma. */
export function moveItem<T>(list: readonly T[], index: number, delta: number): T[] {
  const to = index + delta;
  const out = [...list];
  if (index < 0 || index >= out.length || to < 0 || to >= out.length) return out;
  [out[index], out[to]] = [out[to], out[index]];
  return out;
}

export const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

// ---------------------------------------------------------------- mapa de status (estado na fonte -> coluna)

export type MapSource = StatusRow['source'];

/** Uma linha do mapa na tela. `added`: criada aqui e ainda não salva. */
export interface StatusDraft extends StatusRow {
  added?: boolean;
}

export const statusKey = (row: Pick<StatusRow, 'source' | 'sourceState'>): string => `${row.source}:${row.sourceState}`;

export type AddStatusError = 'empty' | 'long' | 'duplicate';

/** Acrescenta um estado ao mapa. O nome é comparado sem diferenciar maiúsculas (o servidor faz o mesmo ao mapear). */
export function addStatusRow(rows: readonly StatusDraft[], source: MapSource, state: string, status: SourceStatus): { rows: StatusDraft[] } | { error: AddStatusError } {
  const sourceState = state.trim();
  if (!sourceState) return { error: 'empty' };
  if (sourceState.length > 200) return { error: 'long' };
  if (rows.some((r) => r.source === source && r.sourceState.toLowerCase() === sourceState.toLowerCase())) return { error: 'duplicate' };
  return { rows: [...rows, { source, sourceState, sourceStatus: status, cardCount: 0, added: true }] };
}

export function setStatusRow(rows: readonly StatusDraft[], key: string, status: SourceStatus | null): StatusDraft[] {
  return rows.map((r) => (statusKey(r) === key ? { ...r, sourceStatus: status } : r));
}

/** Tira uma linha. Só as que nenhum card usa saem (as outras voltam a aparecer, sem coluna, enquanto houver card). */
export function removeStatusRow(rows: readonly StatusDraft[], key: string): StatusDraft[] {
  return rows.filter((r) => statusKey(r) !== key || r.cardCount > 0);
}

/** O mapa inteiro como o PUT /settings espera (ele troca o mapa todo: o que não vai, sai). */
export function statusMapPayload(rows: readonly StatusDraft[]): NonNullable<BoardSettingsUpdate['statusMap']> {
  return rows.filter((r) => r.sourceStatus !== null).map((r) => ({ source: r.source, sourceState: r.sourceState, sourceStatus: r.sourceStatus }));
}

/** O rascunho muda alguma coisa em relação ao que o servidor tem. */
export function statusMapDirty(rows: readonly StatusDraft[], saved: readonly StatusRow[]): boolean {
  const norm = (list: readonly StatusRow[]) =>
    list
      .filter((r) => r.sourceStatus !== null)
      .map((r) => `${statusKey(r)}=${r.sourceStatus}`)
      .sort();
  return !sameJson(norm(rows), norm(saved));
}

/** Estados que aparecem em cards e ainda não têm coluna (os cards ficam em "A fazer"). */
export function unmappedRows(rows: readonly StatusRow[]): StatusRow[] {
  return rows.filter((r) => r.sourceStatus === null && r.cardCount > 0);
}

/**
 * Junta o rascunho com as linhas novas do servidor (um sync trouxe estados novos, ou as contagens mudaram): a coluna
 * escolhida aqui fica, a contagem é a do servidor, e as linhas criadas aqui continuam.
 */
export function mergeStatusRows(draft: readonly StatusDraft[], server: readonly StatusRow[]): StatusDraft[] {
  const mine = new Map(draft.map((r) => [statusKey(r), r]));
  const seen = new Set<string>();
  const out: StatusDraft[] = server.map((r) => {
    seen.add(statusKey(r));
    const d = mine.get(statusKey(r));
    return d ? { ...r, sourceStatus: d.sourceStatus } : { ...r };
  });
  for (const d of draft) if (d.added && !seen.has(statusKey(d))) out.push(d);
  return out;
}

// ---------------------------------------------------------------- opções de status local

export const LOCAL_LABEL_MAX = 40;

export type OptionError = 'empty' | 'long' | 'duplicate' | 'color';

/** O primeiro problema de cada opção (ou null), na ordem da lista. */
export function localOptionErrors(options: readonly LocalStatusOption[]): (OptionError | null)[] {
  const seen = new Set<string>();
  return options.map((o) => {
    const label = o.label.trim();
    if (!label) return 'empty';
    if (label.length > LOCAL_LABEL_MAX) return 'long';
    const key = label.toLowerCase();
    const dup = seen.has(key);
    seen.add(key);
    if (dup) return 'duplicate';
    if (!(BOARD_COLORS as readonly string[]).includes(o.color)) return 'color';
    return null;
  });
}

/** As opções como vão para o servidor (nomes sem espaços nas pontas). */
export function localOptionsPayload(options: readonly LocalStatusOption[]): LocalStatusOption[] {
  return options.map((o) => ({ label: o.label.trim(), color: o.color }));
}

/** Uma cor que ainda não está em uso (para a opção nova não nascer igual às outras). */
export function nextColor(options: readonly LocalStatusOption[]): string {
  const used = new Set(options.map((o) => o.color));
  return BOARD_COLORS.find((c) => c !== 'gray' && !used.has(c)) ?? 'gray';
}

// ---------------------------------------------------------------- regras de pasta

export const RULE_MATCH_MAX = 200;

/** "/texto/" é uma expressão regular; o resto é um trecho do título ou das tags. */
export function isRegexRule(match: string): boolean {
  const m = match.trim();
  return m.length > 2 && m.startsWith('/') && m.endsWith('/');
}

export type RuleError = 'match' | 'long' | 'regex' | 'folder';

export function ruleError(rule: RepoRule): RuleError | null {
  const match = rule.match.trim();
  if (!match) return 'match';
  if (match.length > RULE_MATCH_MAX) return 'long';
  if (isRegexRule(match)) {
    try {
      new RegExp(match.slice(1, -1), 'i');
    } catch {
      return 'regex';
    }
  }
  if (!rule.folder) return 'folder';
  return null;
}

export function rulesPayload(rules: readonly RepoRule[]): RepoRule[] {
  return rules.map((r) => ({ source: r.source, match: r.match.trim(), folder: r.folder }));
}

// ---------------------------------------------------------------- intervalos do sync automático

export type IntervalUnit = 'min' | 'h' | 'd';
export const UNIT_SECONDS: Readonly<Record<IntervalUnit, number>> = { min: 60, h: 3_600, d: 86_400 };

export interface IntervalDraft {
  /** O que está no campo (texto: pode estar vazio ou inválido enquanto a pessoa digita). */
  value: string;
  unit: IntervalUnit;
}

/** A maior unidade em que o intervalo é um número inteiro (18000 s -> 5 h; 5400 s -> 90 min). */
export function intervalDraft(seconds: number): IntervalDraft {
  for (const unit of ['d', 'h', 'min'] as const) {
    if (seconds >= UNIT_SECONDS[unit] && seconds % UNIT_SECONDS[unit] === 0) return { value: String(seconds / UNIT_SECONDS[unit]), unit };
  }
  // Menos de um minuto, ou quebrado: em minutos, com até duas casas.
  return { value: String(Math.round((seconds / 60) * 100) / 100), unit: 'min' };
}

/** Os segundos do rascunho, ou null se o campo não é um número. Aceita vírgula. */
export function draftSeconds(draft: IntervalDraft): number | null {
  const text = draft.value.trim().replace(',', '.');
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  return Math.round(Number(text) * UNIT_SECONDS[draft.unit]);
}

export type IntervalError = 'number' | 'min' | 'max';

export function intervalError(draft: IntervalDraft, info: Pick<SyncIntervalInfo, 'min' | 'max'>): IntervalError | null {
  const seconds = draftSeconds(draft);
  if (seconds === null) return 'number';
  if (seconds < info.min) return 'min';
  if (seconds > info.max) return 'max';
  return null;
}

// ---------------------------------------------------------------- armazenamento

/** "1,4 MB", "182 GB" (base 1024, como o sistema mostra). */
export function formatBytes(bytes: number, locale?: string): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  const digits = i === 0 || value >= 100 ? 0 : 1;
  return `${value.toLocaleString(locale, { minimumFractionDigits: 0, maximumFractionDigits: digits })} ${units[i]}`;
}

export interface CleanupFilter {
  /** "azure:<org>" | "gitlab:<host>" | "local" | "" (todas). */
  source: string;
  /** Repositório, ou "" (todos). */
  repo: string;
}

export function filterCandidates(items: readonly CleanupItem[], filter: CleanupFilter): CleanupItem[] {
  return items.filter((c) => (!filter.source || (c.sourceKey ?? 'local') === filter.source) && (!filter.repo || c.repo === filter.repo));
}

/** Os repositórios que aparecem nos candidatos, em ordem. */
export function candidateRepos(items: readonly CleanupItem[]): string[] {
  return [...new Set(items.map((c) => c.repo).filter((r): r is string => !!r))].sort((a, b) => a.localeCompare(b));
}

/** Os ids marcados que ainda são candidatos à mostra (o filtro pode ter escondido alguns: esses não vão). */
export function selectedIds(shown: readonly CleanupItem[], selected: ReadonlySet<string>): string[] {
  return shown.filter((c) => selected.has(c.id)).map((c) => c.id);
}

// ---------------------------------------------------------------- busca nas seções

/** Um texto para comparar na busca: sem acentos, em minúsculas, com os espaços juntos. */
export function foldText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** A seção serve à busca se o texto dela tem todas as palavras procuradas (busca vazia: todas servem). */
export function sectionMatches(sectionText: string, query: string): boolean {
  const words = foldText(query).split(' ').filter(Boolean);
  if (!words.length) return true;
  const text = foldText(sectionText);
  return words.every((w) => text.includes(w));
}

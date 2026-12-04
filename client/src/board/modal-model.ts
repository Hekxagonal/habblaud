// Fork (Board): as regras pequenas do modal do card (puro: sem DOM, testado em modal-model.test.ts).
import type { BoardCard, CardAnalysis, ChildSummary, SourceLink, SourceLinkGroup } from '../../../shared/board';
import { ANALYSIS_STALE_MS } from './labels';

/** A nota do card separada nas duas listas que a Iris escreve, mais o texto solto que houver. */
export interface NoteParts {
  /** O que ainda falta fazer. */
  pending: string[];
  /** Decisões, contexto, onde parou. */
  notes: string[];
  /** Texto fora das duas listas (uma nota escrita à mão, por exemplo). */
  free: string;
}

const HEADING_RE = /^\s*(?:#{1,6}\s*)?(?:\*\*)?\s*(pend[eê]ncias|notas)\s*(?:\*\*)?\s*:?\s*(?:\*\*)?\s*$/i;
const BULLET_RE = /^\s*(?:[-*•]|\d{1,3}[.)])\s+/;

/**
 * Lê a nota no formato da Iris ("Pendências:" e "Notas:", um item por linha com "- "). Linhas de continuação entram
 * no item de cima. Sem nenhum dos dois títulos, tudo é texto solto.
 */
export function splitNote(note: string | null | undefined): NoteParts {
  const out: NoteParts = { pending: [], notes: [], free: '' };
  if (!note?.trim()) return out;
  const free: string[] = [];
  let list: string[] | null = null;
  for (const line of note.replace(/\r\n?/g, '\n').split('\n')) {
    const heading = HEADING_RE.exec(line);
    if (heading) {
      list = heading[1].toLowerCase().startsWith('pend') ? out.pending : out.notes;
      continue;
    }
    if (!list) {
      free.push(line);
      continue;
    }
    if (!line.trim()) continue;
    if (BULLET_RE.test(line) || list.length === 0) list.push(line.replace(BULLET_RE, '').trim());
    else list[list.length - 1] += `\n${line.trim()}`;
  }
  out.free = free.join('\n').trim();
  // "- ..." sozinho (o modelo da Iris, sem nada): não é um item.
  const real = (items: string[]) => items.filter((i) => i && i !== '...' && i !== '…');
  out.pending = real(out.pending);
  out.notes = real(out.notes);
  return out;
}

export interface ChildGroups {
  /** Os que a lista mostra de início. */
  shown: ChildSummary[];
  /** Os de estado escondido (board.json `azure.hiddenChildStates`): aparecem com o botão "mostrar". */
  hidden: ChildSummary[];
  /** Quantos estão concluídos, contando os escondidos. */
  done: number;
}

/** Separa os filhos pelos estados escondidos (comparados em minúsculas, como o servidor manda). */
export function groupChildren(children: readonly ChildSummary[], hiddenChildStates: readonly string[]): ChildGroups {
  const hide = new Set(hiddenChildStates.map((s) => s.toLowerCase()));
  const out: ChildGroups = { shown: [], hidden: [], done: 0 };
  for (const c of children) {
    if (c.sourceStatus === 'done') out.done++;
    (hide.has(c.sourceState.toLowerCase()) ? out.hidden : out.shown).push(c);
  }
  return out;
}

const GROUP_ORDER: readonly SourceLinkGroup[] = ['item', 'code', 'file', 'web'];

/**
 * Os vínculos lidos da fonte que valem uma linha: sem o pai, os filhos e o próprio card (já aparecem em outro lugar
 * do modal), agrupados por tipo (cards, código, arquivos, links) na ordem em que vieram.
 */
export function otherLinks(links: readonly SourceLink[], card: Pick<BoardCard, 'id' | 'parent' | 'children'>): SourceLink[] {
  const known = new Set([card.id, card.parent?.id, ...card.children.map((c) => c.id)].filter((v): v is string => !!v));
  return links
    .filter((l) => !(l.itemId && known.has(l.itemId)))
    .map((l, i) => ({ l, i }))
    .sort((a, b) => GROUP_ORDER.indexOf(a.l.group) - GROUP_ORDER.indexOf(b.l.group) || a.i - b.i)
    .map((x) => x.l);
}

/**
 * De onde os links relativos do texto do card partem: a página do próprio card na fonte (no GitLab,
 * "../issues/7" e "/uploads/..." são relativos a ela). Só http(s).
 */
export function linkBase(card: Pick<BoardCard, 'url'>): string | undefined {
  return /^https?:\/\//i.test(card.url) ? card.url : undefined;
}

export type AnalyzeBlock = 'running' | 'requested' | 'nothing' | null;

/**
 * Por que o botão "Analisar Notas com a Iris" fica desligado: a Iris já está analisando (se não parou no meio), já foi
 * pedido, ou não há o que analisar (nem anotação esperando, nem nota). null = pode pedir.
 */
export function analyzeBlock(card: Pick<BoardCard, 'inboxCount' | 'note'>, analysis: CardAnalysis | null | undefined, now: number): AnalyzeBlock {
  if (analysis?.status === 'running') {
    const since = Date.parse(analysis.since ?? '');
    // Sem data, ou velho demais: a análise parou no meio e dá para pedir de novo.
    if (Number.isFinite(since) && now - since < ANALYSIS_STALE_MS) return 'running';
  }
  if (analysis?.status === 'requested') return 'requested';
  if (card.inboxCount <= 0 && !card.note?.trim()) return 'nothing';
  return null;
}

/** A nota como vai para o servidor: sem espaços nas pontas; vazia vira null (apaga a nota). */
export function noteValue(draft: string): string | null {
  const v = draft.trim();
  return v ? v : null;
}

/** O rascunho da nota é diferente do que está guardado. */
export function noteDirty(draft: string, saved: string | null | undefined): boolean {
  return noteValue(draft) !== noteValue(saved ?? '');
}

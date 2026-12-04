// Fork (Board): a ligação entre o canvas do escritório (client/src/world/), a interface da Iris (client/src/iris/ui/) e
// a tela do quadro, sem mexer nos contratos originais (WorldApi, Selection, UiContext), como o iris/bus.ts faz para a
// Iris. Quem atende é board/world-ui.ts, registrado por `mountBoard`; antes disso (ou numa página sem o quadro) tudo
// aqui responde "não há quadro" e quem chamou segue como sempre fez.
//
// Este arquivo não importa DOM nem CSS: pode ser importado pelo mundo, pela Iris e pelos testes.
import type { BoardSummary, SourceStatus } from '../../../shared/board';
import type { WorldNote } from './world';

/** O que está sob o clique (ou o cursor) num quadro do escritório. */
export type BoardTarget =
  /** Um papel: abre os detalhes daquele card. */
  | { kind: 'card'; area: string; note: WorldNote }
  /** O quadro de uma sala: abre a tela do quadro filtrada pela pasta dela. `roomPaths`: as pastas de todas as salas. */
  | { kind: 'room'; area: string; name: string; path: string; roomPaths: readonly string[]; notes: readonly WorldNote[] }
  /** O quadro da recepção: abre o quadro inteiro. */
  | { kind: 'lobby'; area: string; notes: readonly WorldNote[]; counts: Readonly<Record<SourceStatus, number>>; syncing: boolean };

/** Um card do quadro desenhado fora da tela dele (board/office-card.ts). */
export interface OfficeCardView {
  readonly el: HTMLElement;
  /** Desenha o card; false = ele ainda não foi lido ou não existe (nada a mostrar). */
  render(id: string): boolean;
}

/** O que a tela do quadro oferece ao resto da página (board/world-ui.ts). */
export interface BoardOfficeUi {
  /** O quadro existe nesta página (o snapshot tem `board`, ou é o ?mock=1). */
  available(): boolean;
  /** Só no ?mock=1: o resumo do quadro de mentira (o snapshot do simulador não tem `board`). */
  mockSummary: (() => BoardSummary | null) | null;
  click(target: BoardTarget): void;
  /** `at`: o cursor, em px da janela. null = nada sob o cursor. */
  hover(target: BoardTarget | null, at: { x: number; y: number } | null): void;
  openCard(id: string): void;
  createCard(): OfficeCardView;
  openBoard(): void;
  /** O endereço desta página com o card (ou só o quadro) aberto. */
  href(cardId: string | null): string;
}

let ui: BoardOfficeUi | null = null;
let hoverKey = '';

const targetKey = (t: BoardTarget | null): string => (t ? `${t.kind}|${t.area}|${t.kind === 'card' ? t.note.id : ''}` : '');

const here = (): BoardOfficeUi | null => {
  try {
    return ui?.available() ? ui : null;
  } catch {
    return null;
  }
};

export const boardOffice = {
  /** A tela do quadro se registra (null tira). */
  mount(next: BoardOfficeUi | null): void {
    ui = next;
    hoverKey = '';
  },

  /** O quadro está nesta página. */
  available(): boolean {
    return here() !== null;
  },

  /** ?mock=1: o resumo do quadro de mentira; fora dele, null. */
  mockSummary(): BoardSummary | null {
    try {
      return ui?.mockSummary?.() ?? null;
    } catch {
      return null;
    }
  },

  /** Clique num quadro do escritório. */
  click(target: BoardTarget | null): void {
    if (target) here()?.click(target);
  },

  /**
   * O que está sob o cursor (a cada quadro de animação, com `at` em px do canvas). true = mudou (quem chama acerta o
   * cursor do mouse); a dica acompanha o cursor mesmo sem mudar.
   */
  hover(target: BoardTarget | null, canvas?: { getBoundingClientRect(): { left: number; top: number } } | null, at?: { x: number; y: number } | null): boolean {
    const key = targetKey(target);
    const changed = key !== hoverKey;
    if (!changed && !target) return false;
    hoverKey = key;
    const box = target && canvas && at ? canvas.getBoundingClientRect() : null;
    try {
      ui?.hover(target, box && at ? { x: box.left + at.x, y: box.top + at.y } : null);
    } catch (err) {
      console.error('[board] a dica do quadro falhou', err);
    }
    return changed;
  },

  /** Abre os detalhes de um card nesta página. false = não há quadro aqui (quem chama usa o link de sempre). */
  openCard(id: string): boolean {
    const u = here();
    if (!u || !id) return false;
    u.openCard(id);
    return true;
  },

  /** Um card em papel para pôr num painel do escritório; null = não há quadro aqui. */
  createCard(): OfficeCardView | null {
    return here()?.createCard() ?? null;
  },

  /** Abre a tela do quadro nesta página. false = não há quadro aqui. */
  openBoard(): boolean {
    const u = here();
    if (!u) return false;
    u.openBoard();
    return true;
  },

  /** O endereço desta página com o card aberto (`null` = só o quadro); null = não há quadro aqui. */
  href(cardId: string | null = null): string | null {
    return here()?.href(cardId) ?? null;
  },
};

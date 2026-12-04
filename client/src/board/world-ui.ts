// Fork (Board): o lado da interface dos quadros do escritório (docs/board.md, "Os quadros no escritório"): a dica ao
// passar o mouse num quadro ou num papel e o que o clique abre. `mountBoardWorld` é chamado uma vez por `mountBoard` e
// se registra em board/world-bus.ts; o canvas (client/src/world/index.ts) e a Iris (client/src/iris/ui/) só falam com
// o bus.
//
//  - clique num papel        -> os detalhes daquele card (?card=<id>), sem abrir a tela do quadro
//  - clique no quadro da sala -> a tela do quadro só com as pastas daquela sala (?f.rp=<pasta>; os outros filtros saem)
//  - clique no da recepção    -> o quadro inteiro, sem filtros
import './world.css';
import { tr } from '../../../shared/i18n';
import { SOURCE_STATUSES, type ClaudeStatus } from '../../../shared/board';
import { h } from '../ui/dom';
import { clearFilters } from './filters';
import { agentLabel, sourceLabel, statusLabel } from './labels';
import { OfficeCard } from './office-card';
import { AGENT_GLOW } from './palette';
import type { BoardDeps } from './types';
import { formatBoardUrl, TAB_BOARD } from './url';
import { roomFolders, type WorldNote } from './world';
import { boardOffice, type BoardTarget } from './world-bus';

/** Logo depois de um clique no escritório a tela recém-aberta não recebe clique (o segundo toque de um duplo clique). */
const OPEN_GUARD_MS = 350;
/** Distância entre o cursor e a dica (px). */
const TIP_GAP = 14;

/** A linha de um card na dica: a luz do selo, a ref e o título. */
function noteRow(note: WorldNote): HTMLElement {
  const light = h('span', { class: `bdw-tip__light${note.claude ? ` is-${note.claude}` : ''}`, attrs: { 'aria-hidden': 'true' } });
  return h('li', { class: `bdw-tip__card bd-src--${note.source}` }, light, h('span', { class: 'bdw-tip__ref', text: note.ref }), h('span', { class: 'bdw-tip__name', text: note.title }));
}

/** O que a dica mostra para cada alvo (os nós, ainda fora da página). */
export function tipContent(target: BoardTarget): HTMLElement[] {
  const title = (text: string, sync = false) =>
    h('div', { class: 'bdw-tip__head' }, h('strong', { class: 'bdw-tip__title', text }), sync ? h('span', { class: 'bdw-tip__sync', text: tr('sincronizando') }) : null);
  const hint = (text: string) => h('div', { class: 'bdw-tip__hint', text });
  const list = (notes: readonly WorldNote[]) => h('ul', { class: 'bdw-tip__list' }, ...notes.map(noteRow));

  if (target.kind === 'card') {
    const n = target.note;
    const state = n.claude ? `${sourceLabel(n.source)} · ${agentLabel(n.claude)}` : sourceLabel(n.source);
    return [
      h('div', { class: `bdw-tip__head bd-src--${n.source}` }, h('span', { class: `bdw-tip__light${n.claude ? ` is-${n.claude}` : ''}`, attrs: { 'aria-hidden': 'true' } }), h('strong', { class: 'bdw-tip__title', text: n.ref })),
      h('div', { class: 'bdw-tip__text', text: n.title }),
      h('div', { class: 'bdw-tip__meta', text: state }),
      hint(tr('Clique para abrir o card')),
    ];
  }
  if (target.kind === 'lobby') {
    const counts = SOURCE_STATUSES.filter((s) => target.counts[s] > 0).map((s) => `${statusLabel(s)} ${target.counts[s]}`);
    const out: HTMLElement[] = [title(tr('Quadro de cards'), target.syncing), h('div', { class: 'bdw-tip__meta', text: counts.length ? counts.join(' · ') : tr('Nenhum card no quadro') })];
    if (target.notes.length) out.push(list(target.notes));
    out.push(hint(tr('Clique para abrir o quadro')));
    return out;
  }
  return [
    title(tr('Quadro de {0}', [target.name])),
    target.notes.length ? list(target.notes) : h('div', { class: 'bdw-tip__meta', text: tr('Nenhum card em andamento nesta pasta') }),
    hint(tr('Clique para abrir os cards desta pasta')),
  ];
}

/** Onde a dica fica: acima do cursor, centrada; abaixo quando não cabe em cima; sempre dentro da janela. */
export function tipPosition(at: { x: number; y: number }, size: { w: number; h: number }, view: { w: number; h: number }, top = 0): { x: number; y: number } {
  const x = Math.round(Math.min(view.w - size.w - 8, Math.max(8, at.x - size.w / 2)));
  const above = at.y - size.h - TIP_GAP;
  const y = Math.round(above < top + 8 ? Math.min(view.h - size.h - 8, at.y + TIP_GAP + 8) : above);
  return { x, y };
}

class WorldTip {
  private readonly el = h('div', { class: 'bdw-tip', attrs: { 'aria-hidden': 'true' } });
  private sig = '';

  constructor(private readonly host: HTMLElement) {
    // As luzes do selo do agente: as mesmas cores do papel no canvas e do selo na tela do quadro.
    for (const status of Object.keys(AGENT_GLOW) as ClaudeStatus[]) this.el.style.setProperty(`--bdw-${status}`, AGENT_GLOW[status]);
  }

  show(target: BoardTarget, at: { x: number; y: number }): void {
    // Dentro do .ui-root (as cores da interface), ao lado da tela do quadro: ela fica escondida quando fechada.
    if (!this.el.isConnected) (this.host.parentElement ?? document.body).append(this.el);
    const sig = JSON.stringify([target.kind, target.area, target.kind === 'card' ? target.note : target.notes, target.kind === 'lobby' ? [target.counts, target.syncing] : target.kind === 'room' ? target.name : '']);
    if (sig !== this.sig) {
      this.sig = sig;
      this.el.replaceChildren(...tipContent(target));
    }
    this.el.classList.add('is-visible');
    const p = tipPosition(at, { w: this.el.offsetWidth, h: this.el.offsetHeight }, { w: innerWidth, h: innerHeight });
    this.el.style.transform = `translate3d(${p.x}px, ${p.y}px, 0)`;
  }

  hide(): void {
    this.el.classList.remove('is-visible');
  }
}

/** Liga os quadros do escritório à tela do quadro. */
export function mountBoardWorld(deps: BoardDeps): void {
  const { store, url } = deps;
  const tip = new WorldTip(deps.root);
  /** Clique num quadro de sala antes de os cards chegarem: o filtro entra quando a primeira leitura voltar. */
  let pending: Extract<BoardTarget, { kind: 'room' }> | null = null;
  let guard: ReturnType<typeof setTimeout> | null = null;

  const noFilters = () => clearFilters({ ...url.filters });

  const guardClicks = (): void => {
    deps.root.classList.add('bdw-opening');
    if (guard) clearTimeout(guard);
    guard = setTimeout(() => deps.root.classList.remove('bdw-opening'), OPEN_GUARD_MS);
  };

  const openCard = (id: string): void => {
    pending = null;
    // Com a tela fechada abre só a janela do card, por cima do escritório.
    url.update({ card: id, mr: null });
  };

  const filterRoom = (room: Extract<BoardTarget, { kind: 'room' }>): void => {
    const board = store.board;
    if (!board) return;
    const folders = roomFolders(board.cards, board.repoFolders, room.path, room.roomPaths);
    url.update({ tab: TAB_BOARD, card: null, mr: null, filters: { ...noFilters(), repo: folders } }, { push: url.state.tab === null });
    if (!folders.length) deps.toast('info', tr('Nenhuma pasta do quadro é a da sala {0}: o quadro abriu sem filtro.', [room.name]));
  };

  const openRoom = (room: Extract<BoardTarget, { kind: 'room' }>): void => {
    pending = null;
    if (store.board) return filterRoom(room);
    // Primeira vez que a tela abre: ela busca os cards agora, e o filtro entra quando chegarem.
    pending = room;
    url.update({ tab: TAB_BOARD, card: null, mr: null, filters: noFilters() });
  };

  store.onChange(() => {
    if (!pending) return;
    if (url.state.tab !== TAB_BOARD || store.error) pending = null;
    else if (store.board) {
      const room = pending;
      pending = null;
      filterRoom(room);
    }
  });

  boardOffice.mount({
    available: () => store.available,
    mockSummary: store.mock ? () => store.summary : null,
    click(target) {
      tip.hide();
      guardClicks();
      if (target.kind === 'card') openCard(target.note.id);
      else if (target.kind === 'room') openRoom(target);
      else {
        pending = null;
        url.update({ tab: TAB_BOARD, card: null, mr: null, filters: noFilters() });
      }
    },
    hover(target, at) {
      if (target && at && !deps.url.state.tab) tip.show(target, at);
      else tip.hide();
    },
    openCard,
    createCard: () => new OfficeCard(deps),
    openBoard() {
      pending = null;
      deps.openTab(TAB_BOARD);
    },
    href(cardId) {
      const search = typeof location === 'undefined' ? '' : location.search;
      const path = typeof location === 'undefined' ? '' : location.pathname;
      return `${path}${formatBoardUrl(search, { ...url.state, tab: cardId ? url.state.tab : TAB_BOARD, card: cardId, mr: null })}`;
    },
  });
}

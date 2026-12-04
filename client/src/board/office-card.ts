// Fork (Board): o card do quadro fora da tela do quadro: a folha de papel no perfil do agente (client/src/iris/ui/badge.ts
// pede uma por board/world-bus.ts). É o mesmo desenho da tela (board/card.ts), sem os menus e filtros, com um link que
// abre só a janela de detalhes, por cima do escritório.
import { tr } from '../../../shared/i18n';
import type { BoardCard } from '../../../shared/board';
import { h, setAttr, setText } from '../ui/dom';
import { CardView } from './card';
import { installSprites } from './sprites';
import type { BoardDeps } from './types';
import { boardOffice, type OfficeCardView } from './world-bus';

export class OfficeCard implements OfficeCardView {
  readonly el = h('div', { class: 'bd-office' });
  private readonly view: CardView;
  private readonly paper: HTMLElement;
  private readonly link: HTMLAnchorElement;
  private id: string | null = null;
  /** Card que não está na lista do quadro (oculto, por exemplo): lido à parte, uma vez por releitura do quadro. */
  private extra: { id: string; key: string; card: BoardCard | null } | null = null;

  constructor(private readonly deps: BoardDeps) {
    installSprites(this.el);
    this.view = new CardView(deps, null, () => ({
      localStatusOptions: deps.store.board?.localStatusOptions ?? [],
      repoFolders: [],
      hiddenChildStates: deps.store.board?.hiddenChildStates ?? [],
      roleLabels: deps.store.board?.roleLabels ?? {},
    }));
    this.paper = this.view.create();
    this.link = h('a', { class: 'bd-office__open' }) as HTMLAnchorElement;
    // Com Ctrl ou o botão do meio o link abre em outra aba, como qualquer outro.
    this.link.addEventListener('click', (e) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !this.id) return;
      e.preventDefault();
      deps.openCard(this.id);
    });
    this.el.append(this.paper, this.link);
  }

  render(id: string): boolean {
    this.id = id;
    const { store } = this.deps;
    store.activate();
    const card = store.card(id) ?? this.readExtra(id);
    if (!card) return false;
    this.view.update(this.paper, card);
    setText(this.link, tr('Abrir o card {0}', [card.ref]));
    setAttr(this.link, 'href', boardOffice.href(id));
    return true;
  }

  private readExtra(id: string): BoardCard | null {
    const { store, api } = this.deps;
    if (!store.board) return null;
    const key = store.board.generatedAt;
    const last = this.extra?.id === id ? this.extra : null;
    if (last?.key === key) return last.card;
    const mine = { id, key, card: last?.card ?? null };
    this.extra = mine;
    api.item(id).then(
      (d) => {
        mine.card = d.card;
        if (this.extra === mine) this.deps.invalidate();
      },
      () => {
        mine.card = null; // o card não existe mais: quem chamou mostra o resumo da tarefa
        if (this.extra === mine) this.deps.invalidate();
      },
    );
    return mine.card;
  }
}

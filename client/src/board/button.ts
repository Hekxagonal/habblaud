// Fork (Board): o botão "Quadro" na barra do topo. Abre e fecha a tela do quadro (board/screen.ts). Fica escondido
// enquanto o servidor não tem o quadro (snapshot sem `board`) e mostra um ponto piscando durante um sync.
import { tr } from '../../../shared/i18n';
import type { UiComponent } from '../ui/context';
import { h, iconButton, setAttr, setHidden, setTitle } from '../ui/dom';
import { BOARD_ICONS } from './sprites';
import type { BoardStore } from './store';

export class BoardButton implements UiComponent {
  readonly button: HTMLButtonElement;
  private readonly dot: HTMLElement;

  constructor(
    private readonly store: BoardStore,
    private readonly isOpen: () => boolean,
    toggle: (opener: HTMLElement) => void,
  ) {
    this.button = iconButton(BOARD_ICONS.board, tr('Quadro de cards'), () => toggle(this.button), 'bd-topbtn');
    this.button.setAttribute('aria-controls', 'bd-screen');
    this.button.setAttribute('aria-expanded', 'false');
    this.button.hidden = true;
    this.dot = h('span', { class: 'bd-topbtn__dot', hidden: true, attrs: { 'aria-hidden': 'true' } });
    this.button.append(this.dot);
  }

  render(): void {
    const { store } = this;
    const open = this.isOpen();
    const syncing = store.available && store.syncing;
    setHidden(this.button, !store.available);
    setAttr(this.button, 'aria-expanded', String(open));
    this.button.classList.toggle('is-on', open);
    setHidden(this.dot, !syncing);
    const label = syncing ? tr('Quadro de cards (sincronizando…)') : tr('Quadro de cards');
    setTitle(this.button, label);
    setAttr(this.button, 'aria-label', label);
  }
}

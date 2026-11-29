// Fork (Iris): o botão da Iris na barra do topo (só com ela no ar, ou com o painel aberto). Abre e fecha o perfil dela
// na gaveta da direita (iris/ui/profile.ts, pelo iris/bus.ts). O popover de conversa que ficava aqui virou esse painel.
import type { IrisInfo } from '../../../../shared/iris';
import { tr } from '../../../../shared/i18n';
import type { UiComponent, UiContext } from '../../ui/context';
import { iconButton, setAttr, setHidden, setTitle } from '../../ui/dom';
import { isIrisPanelOpen, toggleIrisPanel } from '../bus';
import { irisIconSvg } from '../icon';
import './iris.css';

/** Humor da Iris em palavras (o botão, a barra lateral e o painel). */
export function moodLabel(iris: IrisInfo | undefined): string {
  if (!iris?.online) return tr('fora do ar');
  switch (iris.mood) {
    case 'listening':
      return tr('ouvindo');
    case 'thinking':
      return tr('pensando…');
    case 'speaking':
      return tr('falando');
    default:
      return tr('no ar');
  }
}

export class IrisButton implements UiComponent {
  readonly button: HTMLButtonElement;

  constructor(private readonly ctx: UiContext) {
    this.button = iconButton(irisIconSvg(), tr('Conversar com a Iris'), () => toggleIrisPanel(), 'iris-btn');
    this.button.setAttribute('aria-controls', 'ui-drawer');
    this.button.hidden = true;
  }

  render(): void {
    const iris = (this.ctx.store.liveSnapshot ?? this.ctx.store.snapshot)?.iris;
    const open = isIrisPanelOpen();
    setHidden(this.button, !iris?.online && !open);
    setTitle(this.button, iris ? tr('Conversar com a {0} ({1})', [iris.name, moodLabel(iris)]) : tr('Conversar com a Iris'));
    setAttr(this.button, 'aria-expanded', String(open));
    this.button.classList.toggle('is-on', open);
  }
}

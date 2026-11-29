// Fork (Iris): a Iris como primeira entrada da barra lateral (ui/sidebar.ts), só com ela no ar: avatar, nome com o
// ícone dela no lugar do selo da conta, o papel e o "fazendo agora". Clicar abre o perfil dela na gaveta (iris/bus.ts).
// Mesma linha dos agentes (classes de ui/rows.ts), montada aqui para não mexer na linha deles.
import type { AgentStatus } from '../../../../shared/types';
import { tr } from '../../../../shared/i18n';
import { createAvatarPlaceholder, updateAvatar } from '../../ui/avatar';
import type { UiContext } from '../../ui/context';
import { h, setAttr, setHidden, setText, setTitle, setVariant } from '../../ui/dom';
import { normalizeSearch } from '../../ui/format';
import { createActivityLine, createStatusDot, updateStatusDot } from '../../ui/widgets';
import { irisSocialState, isIrisPanelOpen, openIrisPanel } from '../bus';
import { whereText } from '../profile';
import { irisIconSvg } from '../icon';
import { irisSeed } from '../routine';
import { IRIS_PARTS } from '../stage';
import { moodLabel } from './panel';
import './iris.css';

/** O avatar da Iris (a semente e as peças fixas dela; o mesmo busto do personagem do canvas). */
export const IRIS_AVATAR = { seed: irisSeed(), look: 'f' as const, kind: 'main' as const, parts: IRIS_PARTS };

/** O ícone da Iris numa caixa do tamanho do selo da conta (ui-acc-chip). */
export function createIrisMark(size: 'sm' | 'md' | 'lg' = 'sm'): HTMLElement {
  const el = h('span', { class: `iris-mark iris-mark--${size}`, title: 'Iris', attrs: { role: 'img', 'aria-label': 'Iris' } });
  el.innerHTML = irisIconSvg();
  return el;
}

/** Status do ponto ao lado da linha (as cores dos agentes): trabalhando quando pensa ou fala. */
export function irisDotStatus(online: boolean, mood: string | undefined): AgentStatus {
  if (!online) return 'offline';
  return mood === 'thinking' || mood === 'speaking' ? 'working' : 'idle';
}

export class IrisSideEntry {
  readonly el: HTMLElement;
  private readonly row: HTMLButtonElement;
  private readonly name: HTMLElement;
  private readonly role: HTMLElement;
  private readonly activity: HTMLElement;
  private readonly dot: HTMLElement;

  constructor(private readonly ctx: UiContext) {
    const avatar = createAvatarPlaceholder('md');
    updateAvatar(avatar, IRIS_AVATAR, 'md');
    this.name = h('span', { class: 'ui-agent__name' });
    this.role = h('span', { class: 'ui-role iris-role', text: tr('Assistente') });
    this.activity = createActivityLine();
    this.dot = createStatusDot();
    this.row = h(
      'button',
      { class: 'ui-agent iris-side__row', type: 'button' },
      avatar,
      h('span', { class: 'ui-agent__main' }, h('span', { class: 'ui-agent__top' }, this.name, createIrisMark('sm'), this.role), this.activity),
      this.dot,
    );
    this.row.addEventListener('click', () => {
      openIrisPanel();
      if (this.ctx.isNarrow()) this.ctx.togglePanel('sidebar', false);
    });
    this.el = h('section', { class: 'ui-room iris-side', role: 'listitem', hidden: true }, h('ul', { class: 'ui-nodes' }, h('li', { class: 'ui-node' }, h('div', { class: 'ui-node__head' }, this.row))));
  }

  /** `query` = a busca da barra lateral (a entrada some quando não casa com o nome dela). */
  render(query: string): void {
    const iris = (this.ctx.store.liveSnapshot ?? this.ctx.store.snapshot)?.iris;
    const q = normalizeSearch(query.trim());
    const name = iris?.name ?? 'Iris';
    const matches = !q || normalizeSearch(`${name} ${tr('Assistente')}`).includes(q);
    setHidden(this.el, !iris?.online || !matches);
    if (!iris?.online) return;
    setText(this.name, name);
    const [icon, text] = this.activity.children as unknown as HTMLElement[];
    // Ocupada (pensando, usando uma ferramenta...): o que ela faz. À toa: onde ela está no escritório agora (a
    // simulação sabe: no balcão, na copa, conversando com um agente...).
    const busy = iris.activity?.text?.trim() && iris.activity.icon !== '💤' ? iris.activity : undefined;
    const place = busy ? null : irisSocialState()?.where;
    const [placeIcon, ...placeWords] = place ? whereText(place).split(' ') : [];
    const act = busy ?? (place ? { icon: placeIcon, text: placeWords.join(' '), by: undefined } : iris.activity);
    const doing = act?.text?.trim() ? act.text : moodLabel(iris) === tr('no ar') ? tr('No balcão da recepção') : moodLabel(iris);
    setText(icon, act?.icon || '💁');
    setText(text, doing);
    setTitle(this.activity, act?.by ? `${doing}\n${tr('pedido de: {0}', [act.by])}` : doing);
    const status = irisDotStatus(true, iris.mood);
    updateStatusDot(this.dot, status);
    setVariant(this.row, 'is-', status);
    const selected = isIrisPanelOpen();
    this.row.classList.toggle('is-selected', selected);
    setAttr(this.row, 'aria-current', selected ? 'true' : null);
    setAttr(this.row, 'aria-label', tr('{0}, assistente, {1}: {2}', [name, moodLabel(iris), doing]));
  }
}

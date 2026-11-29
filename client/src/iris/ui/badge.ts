// Fork (Iris): o selo do card do My Workflow no agente que trabalha numa tarefa da Iris. Caixa completa na gaveta do
// agente (ui/drawer.ts) e selo compacto na linha da barra lateral (ui/sidebar.ts) e na dica do personagem
// (ui/hovertip.ts). A tarefa vem de irisTaskFor (shared/iris.ts): só agentes principais.
import type { IrisTask } from '../../../../shared/iris';
import { tr } from '../../../../shared/i18n';
import { h, setAttr, setHidden, setText, setTitle, setVariant } from '../../ui/dom';
import { taskChipText, taskChipTitle, taskStatusLabel } from '../model';
import './iris.css';

/** Selo compacto: "L-62" com a cor do estado da tarefa. */
export function createIrisChip(): HTMLElement {
  return h('span', { class: 'iris-chip', hidden: true });
}

export function updateIrisChip(el: HTMLElement, task: IrisTask | undefined): void {
  setHidden(el, !task);
  if (!task) return;
  setText(el, taskChipText(task));
  setTitle(el, taskChipTitle(task));
  setVariant(el, 'is-', task.status);
  setAttr(el, 'aria-label', tr('Card {0}: {1}', [taskChipText(task), taskStatusLabel(task.status)]));
}

/** O selo dentro de `host`, criado na primeira vez (linhas de agente feitas pelo código original). */
export function syncIrisChip(host: Element | null, task: IrisTask | undefined, before?: Element | null): void {
  if (!host) return;
  let chip = host.querySelector<HTMLElement>(':scope > .iris-chip');
  if (!chip) {
    if (!task) return;
    chip = createIrisChip();
    if (before && before.parentElement === host) host.insertBefore(chip, before);
    else host.append(chip);
  }
  updateIrisChip(chip, task);
}

/** Caixa da gaveta do agente: selo e estado, card (com link), tarefa e a última nota. */
export class IrisTaskBox {
  readonly el: HTMLElement;
  private readonly chip: HTMLElement;
  private readonly status: HTMLElement;
  private readonly card: HTMLAnchorElement;
  private readonly cardText: HTMLElement;
  private readonly task: HTMLElement;
  private readonly note: HTMLElement;

  constructor() {
    this.chip = createIrisChip();
    this.status = h('span', { class: 'iris-task__status' });
    this.cardText = h('span', { class: 'iris-task__card-text' });
    this.card = h('a', { class: 'iris-task__card', attrs: { target: '_blank', rel: 'noopener' } }, this.cardText) as HTMLAnchorElement;
    this.task = h('p', { class: 'iris-task__title' });
    this.note = h('p', { class: 'iris-task__note', hidden: true });
    this.el = h(
      'section',
      { class: 'iris-task', hidden: true, attrs: { 'aria-label': tr('Tarefa da Iris') } },
      h('div', { class: 'iris-task__head' }, h('span', { class: 'iris-task__who', text: tr('Tarefa da Iris') }), this.chip, this.status),
      this.card,
      this.task,
      this.note,
    );
  }

  render(task: IrisTask | undefined): void {
    setHidden(this.el, !task);
    if (!task) return;
    updateIrisChip(this.chip, task);
    setText(this.status, taskStatusLabel(task.status));
    setVariant(this.status, 'is-', task.status);
    const card = task.card;
    setHidden(this.card, !card);
    if (card) {
      setText(this.cardText, card.title);
      setTitle(this.card, card.url ? tr('Abrir o card {0}', [card.ref]) : card.ref);
      setAttr(this.card, 'href', card.url ?? null);
      this.card.classList.toggle('is-link', !!card.url);
    }
    setText(this.task, task.title);
    setHidden(this.task, !!card && task.title === card.title);
    setText(this.note, task.note ?? '');
    setHidden(this.note, !task.note);
  }
}

// Fork (Iris): o selo do card do My Workflow no agente que trabalha numa tarefa da Iris. Caixa completa na gaveta do
// agente (ui/drawer.ts) e selo compacto na linha da barra lateral (ui/sidebar.ts) e na dica do personagem
// (ui/hovertip.ts). A tarefa vem de irisTaskFor (shared/iris.ts): só agentes principais.
import type { IrisTask } from '../../../../shared/iris';
import { tr } from '../../../../shared/i18n';
import { h, setAttr, setHidden, setText, setTitle, setVariant } from '../../ui/dom';
import { taskChipText, taskChipTitle, taskStatusLabel } from '../model';
// Fork (Board): com o quadro de cards nesta página, o card da tarefa abre aqui mesmo (client/src/board/world-bus.ts).
import { boardOffice, type OfficeCardView } from '../../board/world-bus';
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

/**
 * Caixa da gaveta do agente: selo e estado, card (com link), tarefa e a última nota.
 * Fork (Board): com o quadro nesta página, no lugar disso vai o card em papel do quadro (board/office-card.ts).
 */
export class IrisTaskBox {
  readonly el: HTMLElement;
  private readonly chip: HTMLElement;
  private readonly status: HTMLElement;
  private readonly card: HTMLAnchorElement;
  private readonly cardText: HTMLElement;
  private readonly task: HTMLElement;
  private readonly note: HTMLElement;
  /** Fork (Board): o card à mostra (o clique abre os detalhes dele no quadro desta página). */
  private cardId: string | null = null;
  private paper: OfficeCardView | null = null;

  constructor() {
    this.chip = createIrisChip();
    this.status = h('span', { class: 'iris-task__status' });
    this.cardText = h('span', { class: 'iris-task__card-text' });
    this.card = h('a', { class: 'iris-task__card', attrs: { target: '_blank', rel: 'noopener' } }, this.cardText) as HTMLAnchorElement;
    // Fork (Board): clique simples abre o card no quadro desta página (sem recarregar; funciona pelo celular). Com Ctrl,
    // botão do meio ou sem quadro aqui, o link segue o `href`.
    this.card.addEventListener('click', (e) => {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || !this.cardId) return;
      if (boardOffice.openCard(this.cardId)) e.preventDefault();
    });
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
    if (task.card && !this.paper) {
      this.paper = boardOffice.createCard();
      if (this.paper) this.el.append(this.paper.el);
    }
    const onPaper = !!task.card && boardOffice.available() && !!this.paper?.render(task.card.id);
    this.el.classList.toggle('has-paper', onPaper);
    if (onPaper) return;
    updateIrisChip(this.chip, task);
    setText(this.status, taskStatusLabel(task.status));
    setVariant(this.status, 'is-', task.status);
    const card = task.card;
    setHidden(this.card, !card);
    if (card) {
      setText(this.cardText, card.title);
      // Fork (Board): com o quadro aqui o link é o desta página (?card=<id>); sem ele, o `url` que a Iris mandou
      const href = boardOffice.href(card.id) ?? card.url ?? null;
      setTitle(this.card, href ? tr('Abrir o card {0}', [card.ref]) : card.ref);
      setAttr(this.card, 'href', href);
      this.card.classList.toggle('is-link', !!href);
    }
    this.cardId = card?.id ?? null;
    setText(this.task, task.title);
    setHidden(this.task, !!card && task.title === card.title);
    setText(this.note, task.note ?? '');
    setHidden(this.note, !task.note);
  }
}

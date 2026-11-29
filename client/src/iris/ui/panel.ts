// Fork (Iris): o painel da Iris. Abre pelo botão da barra do topo (só com ela no ar) ou com um clique na personagem do
// balcão (iris/bus.ts). Mostra a conversa (snapshot.iris.lines: as suas mensagens à direita, as falas dela à esquerda,
// com a marca de entrega), as tarefas abertas dela com o card e uma caixa para escrever para ela
// (POST /api/iris/messages, que o servidor entrega no callback da Iris; server/iris/http.ts).
import { IRIS_TEXT_MAX, type IrisInfo, type IrisLine, type IrisTask } from '../../../../shared/iris';
import type { AgentInfo } from '../../../../shared/types';
import { tr } from '../../../../shared/i18n';
import { enterSends } from '../../ui/composer-model';
import type { UiComponent, UiContext } from '../../ui/context';
import { h, iconButton, KeyedList, setAttr, setHidden, setText, setTitle, setVariant } from '../../ui/dom';
import { formatClock, relativeTime } from '../../ui/format';
import { ICONS, pixelIcon } from '../../ui/icons';
import { onOpenIrisPanel } from '../bus';
import { chatBlocked, deliveryLabel, panelTasks, sendErrorText, taskStatusLabel } from '../model';
import { createIrisChip, updateIrisChip } from './badge';
import './iris.css';

export const IRIS_MESSAGES_URL = '/api/iris/messages';

/** Balão de conversa com um brilho (o ícone do botão da Iris). */
const IRIS_ICON = pixelIcon(['.########.', '##......##', '#...#....#', '#..###...#', '#...#....#', '##......##', '.###.####.', '..##......', '..#.......']);

function moodLabel(iris: IrisInfo | undefined): string {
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

function createLine(): HTMLElement {
  return h(
    'li',
    { class: 'iris-line' },
    h('p', { class: 'iris-line__text' }),
    h('span', { class: 'iris-line__meta' }, h('time', { class: 'iris-line__time' }), h('span', { class: 'iris-line__delivery' })),
  );
}

function updateLine(li: HTMLElement, line: IrisLine, now: number): void {
  const text = li.querySelector('.iris-line__text')!;
  const time = li.querySelector<HTMLElement>('.iris-line__time')!;
  const delivery = li.querySelector<HTMLElement>('.iris-line__delivery')!;
  setText(text, line.text);
  setText(time, relativeTime(line.at, now));
  setTitle(time, formatClock(line.at));
  setAttr(time, 'datetime', new Date(line.at).toISOString());
  setVariant(li, 'is-', line.from);
  li.classList.toggle('is-warn', line.level === 'warn' || line.level === 'alert');
  const mark = deliveryLabel(line);
  setText(delivery, mark);
  setHidden(delivery, !mark);
  delivery.classList.toggle('is-failed', line.delivery === 'failed');
  delivery.classList.toggle('is-answered', line.delivery === 'answered');
}

interface TaskRow {
  task: IrisTask;
  agent: AgentInfo | undefined;
}

export class IrisPanel implements UiComponent {
  readonly button: HTMLButtonElement;
  readonly el: HTMLElement;
  private readonly name: HTMLElement;
  private readonly mood: HTMLElement;
  private readonly dot: HTMLElement;
  private readonly workflow: HTMLAnchorElement;
  private readonly tasksSec: HTMLElement;
  private readonly tasks: KeyedList<TaskRow>;
  private readonly convo: HTMLElement;
  private readonly lines: KeyedList<IrisLine>;
  private readonly empty: HTMLElement;
  private readonly box: HTMLTextAreaElement;
  private readonly sendBtn: HTMLButtonElement;
  private readonly blocked: HTMLElement;
  private readonly status: HTMLElement;
  private sending = false;
  private statusText = '';
  private statusError = false;
  private lastLineId = '';
  private fallbackOpen = false;

  constructor(private readonly ctx: UiContext) {
    this.button = iconButton(IRIS_ICON, tr('Conversar com a Iris'), () => this.toggle(), 'iris-btn');
    this.button.setAttribute('aria-haspopup', 'dialog');
    this.button.hidden = true;

    this.name = h('h2', { text: 'Iris' });
    this.dot = h('span', { class: 'iris-dot', attrs: { 'aria-hidden': 'true' } });
    this.mood = h('span', { class: 'iris-panel__mood' });
    this.workflow = h('a', { class: 'iris-panel__workflow', text: 'My Workflow', hidden: true, attrs: { target: '_blank', rel: 'noopener' } }) as HTMLAnchorElement;

    const tasksList = h('ul', { class: 'iris-tasks' });
    this.tasksSec = h('section', { class: 'iris-panel__sec', hidden: true }, h('h3', { class: 'iris-panel__title', text: tr('Tarefas abertas') }), tasksList);
    this.tasks = new KeyedList<TaskRow>(tasksList, {
      animate: false,
      key: (r) => r.task.id,
      create: () => this.createTask(),
      update: (li, r) => this.updateTask(li, r),
    });

    const convoList = h('ol', { class: 'iris-convo__list' });
    this.empty = h('p', { class: 'iris-convo__empty', text: tr('Nenhuma conversa ainda. Escreva para a Iris aqui embaixo.') });
    this.convo = h('div', { class: 'iris-convo', attrs: { 'aria-live': 'polite' } }, this.empty, convoList);
    this.lines = new KeyedList<IrisLine>(convoList, {
      animate: false,
      key: (l) => l.id,
      create: createLine,
      update: (li, l) => updateLine(li, l, this.ctx.now()),
    });

    this.box = h('textarea', {
      class: 'ui-msg__input iris-input',
      attrs: { rows: 2, maxlength: IRIS_TEXT_MAX, autocomplete: 'off', enterkeyhint: 'send', placeholder: tr('Mensagem para a Iris…'), 'aria-label': tr('Mensagem para a Iris') },
    });
    this.box.addEventListener('input', () => this.syncButton());
    this.box.addEventListener('keydown', (e) => {
      // os atalhos globais (F, T, /...) não valem dentro da caixa
      if (!e.ctrlKey && !e.metaKey && e.key !== 'Escape') e.stopPropagation();
      if (enterSends(e)) {
        e.preventDefault();
        void this.send();
      }
    });
    this.sendBtn = h('button', { class: 'ui-btn ui-msg__send', type: 'button', title: tr('Mandar (Enter)'), on: { click: () => void this.send() } }, tr('Enviar'));
    this.blocked = h('p', { class: 'ui-msg__hint iris-blocked', hidden: true });
    this.status = h('p', { class: 'ui-msg__status', role: 'status', hidden: true, attrs: { 'aria-live': 'polite' } });
    const composer = h('div', { class: 'ui-msg ui-msg--drawer iris-composer' }, this.blocked, h('div', { class: 'ui-msg__row' }, this.box, this.sendBtn), this.status);

    this.el = h(
      'div',
      { class: 'ui-popover iris-panel', role: 'dialog', tabIndex: -1, attrs: { 'aria-label': 'Iris', id: 'iris-panel', popover: 'manual' } },
      h(
        'div',
        { class: 'ui-popover__head' },
        h('div', { class: 'iris-panel__who' }, this.name, this.dot, this.mood),
        h('div', { class: 'iris-panel__actions' }, this.workflow, iconButton(ICONS.close, tr('Fechar'), () => this.close(), 'ui-icon-btn--sm')),
      ),
      this.tasksSec,
      h('section', { class: 'iris-panel__sec iris-panel__sec--convo' }, h('h3', { class: 'iris-panel__title', text: tr('Conversa') }), this.convo),
      composer,
    );
    this.el.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      this.close();
    });
    this.el.addEventListener('toggle', () => this.syncPressed());
    onOpenIrisPanel(() => this.open());
  }

  get isOpen(): boolean {
    try {
      return this.el.matches(':popover-open');
    } catch {
      return this.fallbackOpen;
    }
  }

  private get iris(): IrisInfo | undefined {
    // a conversa é sempre a de agora (no timelapse também)
    return (this.ctx.store.liveSnapshot ?? this.ctx.store.snapshot)?.iris;
  }

  toggle(): void {
    if (this.isOpen) this.close();
    else this.open();
  }

  open(): void {
    if (this.isOpen) return;
    const r = this.button.hidden ? null : this.button.getBoundingClientRect();
    this.el.style.top = `${Math.round(r ? r.bottom + 8 : 72)}px`;
    this.el.style.right = `${Math.max(8, Math.round(r ? innerWidth - r.right - 4 : 12))}px`;
    if (typeof this.el.showPopover === 'function') this.el.showPopover();
    else {
      this.el.classList.add('is-open');
      this.fallbackOpen = true;
    }
    this.lastLineId = '';
    this.syncPressed();
    this.render();
    requestAnimationFrame(() => {
      if (!this.box.disabled) this.box.focus({ preventScroll: true });
    });
  }

  close(): void {
    // a caixa escondida não fica com o foco (senão engole as teclas dos atalhos globais)
    if (this.el.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    if (typeof this.el.hidePopover === 'function' && this.isOpen) this.el.hidePopover();
    this.el.classList.remove('is-open');
    this.fallbackOpen = false;
    this.syncPressed();
  }

  private syncPressed(): void {
    const open = this.isOpen;
    this.button.setAttribute('aria-expanded', String(open));
    this.button.classList.toggle('is-on', open);
  }

  render(): void {
    const iris = this.iris;
    const online = !!iris?.online;
    setHidden(this.button, !online && !this.isOpen);
    setTitle(this.button, iris ? tr('Conversar com a {0} ({1})', [iris.name, moodLabel(iris)]) : tr('Conversar com a Iris'));
    if (!this.isOpen) return;

    setText(this.name, iris?.name ?? 'Iris');
    setText(this.mood, moodLabel(iris));
    this.dot.classList.toggle('is-on', online);
    const wf = iris?.workflowUrl;
    setHidden(this.workflow, !wf);
    setAttr(this.workflow, 'href', wf ?? null);

    // tarefas abertas, com o agente que trabalha nelas (pela sessão) para ir até ele
    const agents = this.ctx.store.snapshot?.agents ?? [];
    const rows = panelTasks(iris).map((task) => ({ task, agent: task.sessionId ? agents.find((a) => a.sessionId === task.sessionId && a.kind === 'main') : undefined }));
    setHidden(this.tasksSec, rows.length === 0);
    this.tasks.sync(rows);

    // conversa: rola até o fim quando chega uma fala nova (se você já estava perto do fim)
    const lines = iris?.lines ?? [];
    const nearEnd = this.convo.scrollHeight - this.convo.scrollTop - this.convo.clientHeight < 60;
    this.lines.sync(lines);
    setHidden(this.empty, lines.length > 0);
    const last = lines[lines.length - 1]?.id ?? '';
    if (last !== this.lastLineId) {
      const first = !this.lastLineId;
      this.lastLineId = last;
      if (first || nearEnd) requestAnimationFrame(() => (this.convo.scrollTop = this.convo.scrollHeight));
    }

    const why = chatBlocked(iris, { mock: this.ctx.store.mock, replaying: false });
    setHidden(this.blocked, !why);
    setText(this.blocked, why ?? '');
    this.box.disabled = !!why;
    setText(this.status, this.statusText);
    setHidden(this.status, !this.statusText);
    this.status.classList.toggle('is-error', this.statusError);
    this.syncButton();
  }

  private syncButton(): void {
    this.sendBtn.disabled = this.box.disabled || this.sending || !this.box.value.trim();
  }

  private setStatus(text: string, error = false): void {
    this.statusText = text;
    this.statusError = error;
    this.ctx.invalidate();
  }

  private async send(): Promise<void> {
    const text = this.box.value.trim();
    if (!text || this.sending || this.box.disabled) return;
    this.sending = true;
    this.syncButton();
    this.setStatus(tr('Mandando…'));
    try {
      const res = await fetch(IRIS_MESSAGES_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text }) });
      const body: unknown = await res.json().catch(() => null);
      if (res.status === 202 || res.status === 502) {
        // a mensagem entrou na conversa (a marca de entrega mostra se a Iris recebeu)
        if (this.box.value.trim() === text) this.box.value = '';
        const line = body as Partial<IrisLine> | null;
        if (res.status === 502) this.setStatus(tr('A mensagem não chegou à Iris: {0}', [line?.error ?? tr('falha na entrega')]), true);
        else this.setStatus('');
      } else this.setStatus(sendErrorText(res.status, body), true);
    } catch {
      this.setStatus(tr('Sem conexão com o Habblaud.'), true);
    } finally {
      this.sending = false;
      this.syncButton();
    }
  }

  // ---------------------------------------------------------------- tarefas

  private createTask(): HTMLElement {
    const chip = createIrisChip();
    const title = h('span', { class: 'iris-tasks__title' });
    const who = h('button', { class: 'ui-link-btn iris-tasks__who', type: 'button' });
    const card = h('a', { class: 'iris-tasks__card', attrs: { target: '_blank', rel: 'noopener' } }) as HTMLAnchorElement;
    const note = h('span', { class: 'iris-tasks__note' });
    who.addEventListener('click', () => {
      const id = who.dataset.agent;
      if (id) this.ctx.select({ type: 'agent', id }, { focus: true });
    });
    return h('li', { class: 'iris-tasks__item' }, h('span', { class: 'iris-tasks__head' }, chip, title), card, h('span', { class: 'iris-tasks__foot' }, who, note));
  }

  private updateTask(li: HTMLElement, r: TaskRow): void {
    const [head, card, foot] = li.children as unknown as HTMLElement[];
    const [chip, title] = head.children as unknown as HTMLElement[];
    const [who, note] = foot.children as unknown as HTMLElement[];
    const t = r.task;
    updateIrisChip(chip, t);
    setText(title, t.title);
    setTitle(title, t.title);
    const c = t.card;
    setHidden(card, !c || c.title === t.title);
    setText(card, c?.title ?? '');
    setAttr(card, 'href', c?.url ?? null);
    setText(who, r.agent ? r.agent.name : taskStatusLabel(t.status));
    who.dataset.agent = r.agent?.id ?? '';
    (who as HTMLButtonElement).disabled = !r.agent;
    setTitle(who, r.agent ? tr('Ver {0} no escritório', [r.agent.name]) : '');
    setText(note, t.note ? `· ${t.note}` : `· ${relativeTime(t.updatedAt, this.ctx.now())}`);
    setTitle(note, t.note ?? '');
  }
}

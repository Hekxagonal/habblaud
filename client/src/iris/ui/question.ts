// Fork (Iris): as perguntas da Iris ao usuário (ferramenta perguntar_ao_usuario dela) na conversa do perfil dela.
// Pendente, a pergunta mostra as opções (rádios ou caixas e o "Outro", as mesmas peças do cartão de pergunta dos
// agentes, ui/permission.ts) e os botões Responder e "Prefiro não responder"; a resposta vai em POST /api/iris/answer e
// a Iris decide (vale a primeira resposta: o chat dela no PC, o celular ou aqui). Respondida, fica minimizada: o que foi
// decidido e onde. A seleção sobrevive aos snapshots (cada pergunta só é montada de novo quando muda).
import { ANSWER_OTHER_MAX } from '../../../../shared/answers';
import type { IrisQuestion } from '../../../../shared/iris';
import type { AskQuestion, PermissionAnswer } from '../../../../shared/types';
import { tr } from '../../../../shared/i18n';
import { h, setHidden } from '../../ui/dom';
import { formatClock } from '../../ui/format';
import { buildAnswers, type AskChoice } from '../../ui/permission';
import { questionItems } from '../profile';

export const IRIS_ANSWER_URL = '/api/iris/answer';

interface QuestionRefs {
  q: AskQuestion;
  options: HTMLInputElement[];
  other: HTMLInputElement;
  text: HTMLInputElement;
}

interface Drawn {
  key: string;
  el: HTMLElement;
}

/** As perguntas da Iris que aparecem na conversa (pendentes em qualquer sessão; respondidas, só na sessão delas). */
export class IrisQuestionsView {
  readonly el = h('div', { class: 'iris-questions' });
  private drawn = new Map<string, Drawn>();
  private sending = new Set<string>();
  private errors = new Map<string, string>();
  private online = false;

  constructor(private readonly onChange: () => void) {}

  sync(questions: readonly IrisQuestion[] | undefined, mode: string, online: boolean, now: number): void {
    this.online = online;
    const items = questionItems(questions, mode, now);
    const next = new Map<string, Drawn>();
    for (const q of items) {
      const key = JSON.stringify([q, online, this.sending.has(q.id), this.errors.get(q.id) ?? '']);
      const old = this.drawn.get(q.id);
      next.set(q.id, old && old.key === key ? old : { key, el: q.answered ? this.minimized(q) : this.pending(q) });
    }
    this.drawn = next;
    const els = [...next.values()].map((d) => d.el);
    if (els.length !== this.el.children.length || els.some((el, i) => this.el.children[i] !== el)) this.el.replaceChildren(...els);
    setHidden(this.el, !els.length);
  }

  /** Respondida: uma linha com o que foi decidido e onde. */
  private minimized(q: IrisQuestion): HTMLElement {
    const a = q.answered!;
    return h(
      'div',
      { class: 'iris-q is-answered' },
      h('div', { class: 'iris-q__head' }, h('span', { class: 'iris-q__who', text: tr('❓ Pergunta da Iris') }), h('span', { class: 'iris-q__summary', text: q.questions.map((x) => x.question).join(' · ') }), h('time', { class: 'iris-q__time', text: formatClock(a.at) })),
      ...a.decisions.map((d) => h('p', { class: 'iris-q__decision', text: `• ${d}` })),
      a.outcome ? h('p', { class: 'iris-q__outcome', text: a.outcome }) : null,
    );
  }

  /** Pendente: as perguntas com as opções, Responder e "Prefiro não responder". */
  private pending(q: IrisQuestion): HTMLElement {
    const busy = this.sending.has(q.id) || !this.online;
    const refs = q.questions.map((x) => this.question(q.id, x, busy));
    const answers = (): PermissionAnswer[] | undefined =>
      buildAnswers(
        refs.map((r) => r.q),
        new Map<number, AskChoice>(refs.map((r) => [r.q.index, { options: r.options.filter((i) => i.checked).map((i) => Number(i.value)), otherOn: r.other.checked, otherText: r.text.value }])),
      );
    const respond = h('button', { class: 'ui-btn ui-btn--sm ui-btn--primary', type: 'button', text: tr('Responder'), on: { click: () => void this.send(q.id, answers()) } });
    const decline = h('button', { class: 'ui-btn ui-btn--sm', type: 'button', text: tr('Prefiro não responder'), on: { click: () => void this.send(q.id, undefined, true) } });
    const sync = () => (respond.disabled = busy || !answers());
    const form = h('div', { class: 'ui-perm-ask iris-q__form' }, ...refs.map((r) => r.el));
    form.addEventListener('change', sync);
    form.addEventListener('input', sync);
    const error = this.errors.get(q.id);
    decline.disabled = busy;
    sync();
    return h(
      'div',
      { class: 'iris-q' },
      h('div', { class: 'iris-q__head' }, h('span', { class: 'iris-q__who', text: tr('❓ A Iris tem uma pergunta') }), h('time', { class: 'iris-q__time', text: formatClock(q.createdAt) })),
      form,
      h('div', { class: 'iris-q__actions' }, respond, decline),
      this.sending.has(q.id) ? h('p', { class: 'iris-q__outcome', text: tr('Mandando…') }) : null,
      !this.online ? h('p', { class: 'iris-q__outcome', text: tr('A Iris está fora do ar: responda no chat dela no computador ou no celular.') }) : null,
      error ? h('p', { class: 'iris-q__error', text: error }) : null,
    );
  }

  private question(id: string, q: AskQuestion, busy: boolean): QuestionRefs & { el: HTMLElement } {
    const name = `iris-q-${id}-${q.index}`;
    const input = (value: string) => h('input', { class: 'ui-perm-ask__input', type: q.multiSelect ? 'checkbox' : 'radio', attrs: { name, value } });
    const optionText = (label: string, description?: string) =>
      h('span', { class: 'ui-perm-ask__opt-text' }, h('strong', { text: label }), description ? h('span', { class: 'ui-ask__desc', text: description }) : null);
    const options = q.options.map((o) => ({ box: input(String(o.index)), o }));
    const other = input('other');
    const text = h('input', {
      class: 'ui-perm-ask__text',
      type: 'text',
      attrs: { maxlength: ANSWER_OTHER_MAX, placeholder: tr('Escreva a sua resposta'), autocomplete: 'off', 'aria-label': tr('Outra resposta para: {0}', [q.question]) },
    });
    text.addEventListener('input', () => {
      if (text.value.trim() && !other.checked) other.checked = true;
    });
    // os atalhos globais (F, T, /...) não valem dentro do campo
    text.addEventListener('keydown', (e) => {
      if (!e.ctrlKey && !e.metaKey && e.key !== 'Escape') e.stopPropagation();
    });
    for (const x of [...options.map((o) => o.box), other, text]) x.disabled = busy;
    const el = h(
      'fieldset',
      { class: 'ui-perm-ask__q' },
      h('legend', { class: 'ui-perm-ask__legend' }, q.header ? h('span', { class: 'ui-ask__tag', text: q.header }) : null, h('span', { class: 'ui-ask__question', text: q.question })),
      h('p', { class: 'ui-ask__hint', text: q.multiSelect ? tr('Pode escolher mais de uma') : tr('Escolha uma') }),
      ...options.map(({ box, o }) => h('label', { class: 'ui-perm-ask__opt' }, box, optionText(o.label, o.description))),
      h('div', { class: 'ui-perm-ask__other' }, h('label', { class: 'ui-perm-ask__opt' }, other, optionText(tr('Outro'))), text),
    );
    return { q, el, options: options.map((o) => o.box), other, text };
  }

  /** POST /api/iris/answer: 200 = a Iris recebeu (a pergunta chega minimizada no próximo snapshot). */
  private async send(id: string, answers: PermissionAnswer[] | undefined, decline = false): Promise<void> {
    if (this.sending.has(id) || (!answers && !decline)) return;
    this.sending.add(id);
    this.errors.delete(id);
    this.onChange();
    try {
      const res = await fetch(IRIS_ANSWER_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(decline ? { id, decline: true } : { id, answers }) });
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { error?: string } | null;
        this.errors.set(id, body?.error ?? tr('A Iris não recebeu a resposta ({0}).', [res.status]));
      }
    } catch {
      this.errors.set(id, tr('Sem conexão com o Habblaud.'));
    } finally {
      this.sending.delete(id);
      this.onChange();
    }
  }
}

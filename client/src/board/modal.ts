// Fork (Board): a janela de detalhes do card (?card=<id>). POR ENQUANTO É SÓ O ESQUELETO: mostra a ref, o título, as
// duas camadas de status e o link para a fonte. O conteúdo de verdade (descrição, filhos, anotações, comentários,
// campos dos plugins) entra aqui depois, sem mudar esta interface: a tela (board/screen.ts) só usa `el`, `open`,
// `close`, `openId` e `render`.
import { tr } from '../../../shared/i18n';
import type { BoardCard } from '../../../shared/board';
import { h } from '../ui/dom';
import { agentLabel, AGENT_COLOR, displaySourceState, sourceLabel } from './labels';
import { BOARD_ICONS } from './sprites';
import type { BoardDeps } from './types';
import { dialog, linkButton, tag, type DialogHandle } from './ui';

export class CardModal {
  readonly el: HTMLDialogElement;
  private readonly handle: DialogHandle;
  private id: string | null = null;
  private sig = '';
  /** Card que não está na lista do quadro (ex.: um filho que veio só como contexto): lido à parte. */
  private fetched: { id: string; card: BoardCard | null; error: string | null } | null = null;

  constructor(private readonly deps: BoardDeps) {
    this.handle = dialog({
      title: tr('Detalhes do card'),
      size: 'lg',
      class: 'bd-card-dialog',
      onClose: () => {
        // Fechado pelo X, pelo Esc ou pelo clique fora: o endereço acompanha.
        const was = this.id;
        this.id = null;
        if (was && this.deps.url.state.card === was) this.deps.openCard(null);
      },
    });
    this.el = this.handle.el;
  }

  /** O id do card aberto, ou null. */
  get openId(): string | null {
    return this.id;
  }

  open(id: string): void {
    this.id = id;
    this.sig = '';
    this.fetched = null;
    this.render();
    this.handle.open();
  }

  close(): void {
    this.id = null;
    this.handle.close();
  }

  render(): void {
    const id = this.id;
    if (!id) return;
    const { store } = this.deps;
    let card = store.card(id) ?? (this.fetched?.id === id ? this.fetched.card : null);
    if (!card && store.board && !this.fetched) {
      this.fetched = { id, card: null, error: null };
      const mine = this.fetched;
      this.deps.api.item(id).then(
        (details) => (mine.card = details.card),
        (err: Error) => (mine.error = err.message || String(err)),
      ).finally(() => {
        if (this.fetched === mine) this.deps.invalidate();
      });
    }
    card ??= null;
    const error = !card && this.fetched?.id === id ? this.fetched.error : null;
    const sig = JSON.stringify([id, card, error, !!store.board]);
    if (sig === this.sig) return;
    this.sig = sig;

    if (!card) {
      this.handle.setTitle(tr('Detalhes do card'));
      this.handle.body.replaceChildren(h('p', { class: 'bd-dialog__text', role: error ? 'alert' : 'status', text: error ? tr('Não deu para abrir o card: {0}', [error]) : tr('Carregando o card…') }));
      this.handle.footer.replaceChildren();
      return;
    }
    const source = sourceLabel(card.source);
    this.handle.setTitle(`${card.ref} · ${card.title}`);
    const status = h('div', { class: 'bd-card__row' }, tag({ text: `${source}: ${displaySourceState(card.sourceState)}`, color: 'blue' }));
    if (card.local.claude) status.append(tag({ text: agentLabel(card.local.claude), color: AGENT_COLOR[card.local.claude], dashed: true }));
    if (card.local.manual) status.append(tag({ text: card.local.manual, dashed: true }));
    this.handle.body.replaceChildren(
      h('p', { class: 'bd-dialog__text bd-dialog__text--muted', text: [source, card.projectShort || card.project, card.type].filter(Boolean).join(' · ') }),
      status,
      h('p', { class: 'bd-dialog__text bd-wip', text: tr('Os detalhes do card (descrição, filhos, anotações e comentários) estão em construção.') }),
    );
    this.handle.footer.replaceChildren(...(card.url ? [linkButton(tr('Abrir no {0}', [source]), card.url, { icon: BOARD_ICONS.link })] : []));
  }
}

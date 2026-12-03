// Fork (Board): um MR/PR na lista: a mesma folha de papel dos cards do quadro (board.css `.bd-card`), com a faixa da
// fonte em cima. De cima para baixo: `[fonte · repositório]` (o clique filtra) e o link para a fonte; a ref, quem
// abriu e o título (o clique abre os detalhes); o status (do núcleo ou do plugin), rascunho, o estado do merge e as
// etiquetas dos plugins; as branches; o meu papel e a revisão; os cards ligados (o clique abre o card no quadro); os
// botões das ações de plugin; e quando mudou.
import { tr } from '../../../shared/i18n';
import type { MrLinkView } from '../../../shared/board';
import { h, setText } from '../ui/dom';
import { sourceLabel } from './labels';
import { mrRoleLabel, reviewTag, reviewerText, type MrEntry } from './mrs-model';
import { safeHttpUrl } from './mrs-text';
import { MR_SOURCE_COLOR, actionControl, mergeTag, statusTags } from './mrs-ui';
import { BOARD_ICONS, sourceIcon } from './sprites';
import type { BoardDeps } from './types';
import { pluginTag, relTime, tag, tagButton } from './ui';

/** Quantos cards ligados aparecem na folha (o resto vira "+N" e está nos detalhes). */
export const MAX_LINKS_ON_CARD = 3;

/** O que a folha pede para a aba fazer. */
export interface MrCardActions {
  open(entry: MrEntry): void;
  filterByRepo(entry: MrEntry): void;
}

interface CardState {
  sig: string;
  time: HTMLElement | null;
  updatedAt: string;
}

/** Desenha as folhas dos MRs. Guarda o que cada elemento mostra para só refazer o que mudou. */
export class MrCardView {
  private states = new WeakMap<HTMLElement, CardState>();

  constructor(
    private readonly deps: BoardDeps,
    private readonly actions: MrCardActions,
  ) {}

  /** Para o KeyedList: o elemento vazio (o `update` preenche). */
  create(): HTMLElement {
    return h('article', { class: 'bd-card bd-paper bd-paper--white bd-mr' });
  }

  /** Para o KeyedList: refaz a folha só se algo dela mudou; o "há 2 h" é atualizado à parte. */
  update(el: HTMLElement, entry: MrEntry): void {
    const { deps } = this;
    const { mr } = entry;
    const tags = deps.plugins.mrTags(mr);
    const actions = deps.plugins.mrActions(mr);
    const sig = JSON.stringify([mr, entry.label, entry.color, entry.pending, tags, actions.map((a) => [a.label, a.href ?? null, !!a.primary, !!a.run]), deps.plugins.loadedRev]);
    let state = this.states.get(el);
    if (!state || state.sig !== sig) {
      // Refazer a folha não pode tirar o foco de quem está nela.
      const focusKey = el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;
      state = { sig, time: null, updatedAt: mr.updatedAt };
      this.build(el, entry, state, tags, actions);
      this.states.set(el, state);
      if (focusKey) el.querySelector<HTMLElement>(`[data-focus="${focusKey}"]`)?.focus({ preventScroll: true });
    }
    if (state.time) setText(state.time, relTime(state.updatedAt, deps.ui.now()));
  }

  private build(el: HTMLElement, entry: MrEntry, state: CardState, tags: ReturnType<BoardDeps['plugins']['mrTags']>, actions: ReturnType<BoardDeps['plugins']['mrActions']>): void {
    const { deps } = this;
    const { mr } = entry;
    const source = sourceLabel(mr.source);
    el.className = `bd-card bd-paper bd-paper--white bd-mr bd-src--${mr.source}${entry.pending ? '' : ' is-finished'}`;

    // --- a faixa da fonte
    const origin = h('button', { class: 'bd-card__origin', type: 'button', attrs: { 'data-focus': 'origin', 'aria-label': tr('Filtrar pelo repositório {0}', [mr.repo]) }, on: { click: () => this.actions.filterByRepo(entry) } });
    const originIcon = h('span', { class: 'bd-card__origin-icon', attrs: { 'aria-hidden': 'true' } });
    originIcon.innerHTML = sourceIcon(mr.source);
    origin.append(originIcon, h('span', { class: 'bd-card__origin-text', text: `${source} · ${mr.repo}` }));
    const tools = h('span', { class: 'bd-card__tools' });
    const url = safeHttpUrl(mr.url);
    if (url) {
      const link = h('a', { class: 'bd-card__tool', attrs: { href: url, target: '_blank', rel: 'noopener noreferrer', 'data-focus': 'link', 'aria-label': tr('Abrir {0} no {1}', [mr.ref, source]), title: tr('Abrir no {0}', [source]) } });
      link.innerHTML = BOARD_ICONS.link;
      tools.append(link);
    }
    const strip = h('header', { class: 'bd-card__strip' }, origin, tools);

    // --- ref, autor e título
    const head = h('div', { class: 'bd-card__head' }, h('span', { class: 'bd-card__ref', text: mr.ref }), h('span', { class: 'bd-card__type', text: tr('por {0}', [mr.author]) }));
    const open = h('button', { class: 'bd-card__open', type: 'button', text: mr.title, attrs: { 'data-focus': 'open', 'aria-haspopup': 'dialog', 'aria-label': tr('Detalhes de {0}: {1}', [mr.ref, mr.title]) }, on: { click: () => this.actions.open(entry) } });
    const body = h('div', { class: 'bd-card__body' }, head, h('h3', { class: 'bd-card__title' }, open));

    // --- status, rascunho, merge e etiquetas dos plugins
    const status = h('div', { class: 'bd-card__row bd-mr__status' }, ...statusTags(entry));
    const merge = mergeTag(entry);
    if (merge) status.append(merge);
    for (const t of tags) status.append(pluginTag(t));
    body.append(status);

    // --- branches (nomes longos quebram em vez de alargar a folha)
    const branchIcon = h('span', { class: 'bd-mr__branch-icon', attrs: { 'aria-hidden': 'true' } });
    branchIcon.innerHTML = sourceIcon('gitlab');
    body.append(
      h(
        'p',
        { class: 'bd-mr__branches', attrs: { 'aria-label': tr('Da branch {0} para {1}', [mr.sourceBranch, mr.targetBranch]) } },
        branchIcon,
        h('span', { class: 'bd-mr__branch', text: mr.sourceBranch }),
        h('span', { class: 'bd-mr__arrow', text: '→', attrs: { 'aria-hidden': 'true' } }),
        h('span', { class: 'bd-mr__branch', text: mr.targetBranch }),
      ),
    );

    // --- meu papel e a revisão
    const people = h('div', { class: 'bd-card__row bd-mr__people' });
    for (const role of mr.roles) people.append(tag({ text: mrRoleLabel(role), color: 'purple', icon: BOARD_ICONS.user, hint: tr('Meu papel no MR') }));
    const review = reviewTag(mr.reviewers);
    if (review) people.append(tag({ text: review.text, color: review.color, icon: BOARD_ICONS.check, hint: tr('Revisores: {0}', [mr.reviewers.map(reviewerText).join('; ')]) }));
    if (people.childElementCount) body.append(people);

    // --- cards ligados
    if (mr.links.length) {
      const links = h('div', { class: 'bd-card__row bd-mr__links', attrs: { 'aria-label': tr('Cards ligados') } });
      for (const link of mr.links.slice(0, MAX_LINKS_ON_CARD)) links.append(this.link(link));
      const more = mr.links.length - MAX_LINKS_ON_CARD;
      if (more > 0) {
        const btn = tagButton({ text: `+${more}`, color: 'gray' }, () => this.actions.open(entry));
        btn.dataset.focus = 'links-more';
        btn.setAttribute('aria-label', more === 1 ? tr('mais 1 card ligado: ver os detalhes') : tr('mais {0} cards ligados: ver os detalhes', [more]));
        links.append(btn);
      }
      body.append(links);
    }

    // --- ações dos plugins
    const controls = actions.map((a) => actionControl(deps, a, { small: true })).filter((c): c is HTMLElement => !!c);
    if (controls.length) {
      controls.forEach((c, i) => (c.dataset.focus = `action-${i}`));
      body.append(h('div', { class: 'bd-card__row bd-mr__actions' }, ...controls));
    }

    // --- rodapé
    state.time = h('span', { class: 'bd-card__time', attrs: { 'aria-label': tr('Atualizado') } });
    body.append(h('footer', { class: 'bd-card__foot' }, h('span', { class: 'bd-mr__project', text: mr.project }), state.time));

    el.replaceChildren(strip, body);
  }

  /** Um card ligado: abre no quadro se está guardado aqui; senão, o link da fonte (ou só o texto). */
  private link(link: MrLinkView): HTMLElement {
    const hint = [link.title, link.state, link.stored ? '' : tr('fora do quadro')].filter(Boolean).join(' · ');
    if (link.stored) {
      const btn = tagButton({ text: link.ref, color: 'cyan', icon: BOARD_ICONS.note, hint }, () => this.deps.openCard(link.itemId));
      btn.dataset.focus = `link-${link.itemId}`;
      btn.setAttribute('aria-haspopup', 'dialog');
      btn.setAttribute('aria-label', tr('Abrir o card {0}: {1}', [link.ref, link.title]));
      return btn;
    }
    const url = safeHttpUrl(link.url);
    if (!url) return tag({ text: link.ref, color: 'gray', icon: BOARD_ICONS.note, hint });
    const a = h('a', { attrs: { href: url, target: '_blank', rel: 'noopener noreferrer', 'data-focus': `link-${link.itemId}`, 'aria-label': tr('Abrir {0} na fonte (fora do quadro): {1}', [link.ref, link.title]) } }, tag({ text: link.ref, color: 'gray', icon: BOARD_ICONS.link, hint }));
    a.classList.add('bd-mr__extlink');
    return a;
  }
}

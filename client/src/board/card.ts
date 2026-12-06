// Fork (Board): o card do quadro: uma folha de papel pregada na ardósia (board.css + board/sprites.ts). De cima para
// baixo: a faixa da fonte com `[fonte · projeto]` (o clique filtra), o link para a fonte e o menu; a ref, o tipo e o
// título; as tags; as DUAS camadas de status lado a lado (o estado na fonte, cheio; a camada local, tracejada: selo do
// agente, status manual e anotações esperando a Iris); a pasta do código e os papéis; os filhos da história; e o
// rodapé com as etiquetas dos plugins, a prioridade, o checklist e quando mudou.
//
// O card inteiro abre os detalhes: o título é um <button> cuja área cobre a folha, e as outras peças clicáveis ficam
// por cima dele. Nada depende de passar o mouse: o que não cabe aqui está no modal.
import { tr } from '../../../shared/i18n';
import type { BoardCard, ChildSummary, LocalStatusOption } from '../../../shared/board';
import { h, setText } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { childrenOnCard } from './filters';
import { AGENT_COLOR, PRIORITY_COLOR, agentLabel, displaySourceState, isStoryType, notesState, repoSourceLabel, roleTag, sourceLabel, statusLabel } from './labels';
import { BOARD_ICONS, paperKindOf, sourceIcon } from './sprites';
import type { BoardDeps } from './types';
import { iconBtn, openMenu, openPicker, pluginTag, relTime, tag, tagButton, workTags, type MenuEntry } from './ui';

/** Quantos filhos a história mostra no card (o resto vira "+N" e está no modal). */
export const MAX_CHILDREN_ON_CARD = 5;
/** Quantas tags aparecem no card (o resto vira "+N"). */
export const MAX_TAGS = 3;

/** O que o card precisa saber do quadro além dele mesmo. */
export interface CardMeta {
  localStatusOptions: readonly LocalStatusOption[];
  repoFolders: readonly string[];
  hiddenChildStates: readonly string[];
  roleLabels: Readonly<Record<string, string>>;
}

/** O que o card pede para a tela fazer. */
export interface CardActions {
  filterByProject(card: BoardCard): void;
  filterByRepo(folder: string): void;
  setManualStatus(card: BoardCard, label: string | null): void;
  setPinned(card: BoardCard, pinned: boolean): void;
  setRepoFolder(card: BoardCard, folder: string | null): void;
  hide(card: BoardCard): void;
}

const SOURCE_TAG_COLOR = { azure: 'blue', gitlab: 'orange', jira: 'purple', local: 'gray' } as const;

interface CardState {
  sig: string;
  time: HTMLElement | null;
  updatedAt: string;
}

/** Desenha os cards. Um por tela: guarda o que cada elemento mostra para só refazer o que mudou. */
export class CardView {
  private states = new WeakMap<HTMLElement, CardState>();

  constructor(
    private readonly deps: BoardDeps,
    /** null = só para ver e abrir (fora da tela do quadro): sem menu, filtros nem edição. */
    private readonly actions: CardActions | null,
    private readonly meta: () => CardMeta,
  ) {}

  /** Para o KeyedList: o elemento vazio do card (o `update` preenche). */
  create(): HTMLElement {
    return h('article', { class: 'bd-card bd-paper' });
  }

  /** Para o KeyedList: refaz o card só se algo dele mudou; o "há 2 h" é atualizado à parte. */
  update(el: HTMLElement, card: BoardCard): void {
    const { deps } = this;
    const meta = this.meta();
    const header = deps.header();
    const now = deps.ui.now();
    const pluginTags = deps.plugins.cardTags(card, header);
    const childTags = card.children.length ? childrenOnCard(card.children, meta.hiddenChildStates).slice(0, MAX_CHILDREN_ON_CARD).map((c) => deps.plugins.childTags(c, header)) : [];
    const notes = notesState(card.inboxCount, card.analysis, now);
    const sig = JSON.stringify([card, meta.localStatusOptions, meta.hiddenChildStates, meta.roleLabels, pluginTags, childTags, notes, deps.canWrite()]);
    let state = this.states.get(el);
    if (!state || state.sig !== sig) {
      // Refazer o card não pode tirar o foco de quem está nele (ex.: acabou de fixar pelo menu).
      const focusKey = el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.focus : undefined;
      state = { sig, time: null, updatedAt: card.updatedAt };
      this.build(el, card, meta, state, pluginTags, childTags);
      this.states.set(el, state);
      if (focusKey) el.querySelector<HTMLElement>(`[data-focus="${focusKey}"]`)?.focus({ preventScroll: true });
    }
    if (state.time) setText(state.time, relTime(state.updatedAt, now));
  }

  private build(el: HTMLElement, card: BoardCard, meta: CardMeta, state: CardState, pluginTags: ReturnType<BoardDeps['plugins']['cardTags']>, childTags: ReturnType<BoardDeps['plugins']['childTags']>[]): void {
    const { deps, actions } = this;
    const canWrite = !!actions && deps.canWrite();
    const childless = isStoryType(card.type) && card.children.length === 0;
    el.className = `bd-card bd-paper bd-paper--${paperKindOf(card)} bd-src--${card.source}${childless ? ' is-warn' : ''}${card.pinned ? ' is-pinned' : ''}${card.local.claude ? ` is-agent-${card.local.claude}` : ''}`;
    const source = sourceLabel(card.source);
    const projectName = card.projectShort || card.project;

    // --- a faixa da fonte
    const origin = actions
      ? h('button', { class: 'bd-card__origin', type: 'button', attrs: { 'data-focus': 'origin', 'aria-label': tr('Filtrar por {0} · {1}', [source, projectName]) }, on: { click: () => actions.filterByProject(card) } })
      : h('span', { class: 'bd-card__origin' });
    const originIcon = h('span', { class: 'bd-card__origin-icon', attrs: { 'aria-hidden': 'true' } });
    originIcon.innerHTML = sourceIcon(card.source);
    origin.append(originIcon, h('span', { class: 'bd-card__origin-text', text: `${source} · ${projectName}` }));
    const tools = h('span', { class: 'bd-card__tools' });
    if (card.url) {
      const link = h('a', { class: 'bd-card__tool', attrs: { href: card.url, target: '_blank', rel: 'noopener noreferrer', 'data-focus': 'link', 'aria-label': tr('Abrir {0} no {1}', [card.ref, source]), title: tr('Abrir no {0}', [source]) } });
      link.innerHTML = BOARD_ICONS.link;
      tools.append(link);
    }
    if (actions) {
      const menuBtn = iconBtn(BOARD_ICONS.more, tr('Ações de {0}', [card.ref]), () => this.openMenu(menuBtn, card, actions), 'bd-card__tool');
      menuBtn.dataset.focus = 'menu';
      menuBtn.setAttribute('aria-haspopup', 'menu');
      menuBtn.setAttribute('aria-expanded', 'false');
      tools.append(menuBtn);
    }
    const strip = h('header', { class: 'bd-card__strip' }, origin, tools);

    // --- ref, tipo e título
    const subtitle = [card.type, card.iteration].filter(Boolean).join(' · ');
    const head = h('div', { class: 'bd-card__head' }, h('span', { class: 'bd-card__ref', text: card.ref }), subtitle ? h('span', { class: 'bd-card__type', text: subtitle }) : null);
    const open = h('button', { class: 'bd-card__open', type: 'button', text: card.title, attrs: { 'data-focus': 'open', 'aria-label': tr('Detalhes de {0}: {1}', [card.ref, card.title]) }, on: { click: () => deps.openCard(card.id) } });
    const title = h('h3', { class: 'bd-card__title' }, open);

    const body = h('div', { class: 'bd-card__body' }, head, title);

    // --- Jira: a função e o projeto (etiquetas Função:Projeto)
    const work = workTags(card);
    if (work.length) body.append(h('div', { class: 'bd-card__row bd-card__work', attrs: { 'aria-label': tr('Função e projeto') } }, ...work));

    // --- tags da fonte
    if (card.tags.length) {
      const row = h('div', { class: 'bd-card__row bd-card__labels', attrs: { 'aria-label': tr('Tags') } });
      for (const t of card.tags.slice(0, MAX_TAGS)) row.append(h('span', { class: 'bd-label', text: t }));
      if (card.tags.length > MAX_TAGS) row.append(h('span', { class: 'bd-label bd-label--more', text: `+${card.tags.length - MAX_TAGS}`, attrs: { 'aria-label': tr('mais {0} tags', [card.tags.length - MAX_TAGS]) } }));
      body.append(row);
    }

    // --- as duas camadas de status, lado a lado e nunca misturadas
    const status = h('div', { class: 'bd-card__row bd-card__status' });
    status.append(tag({ text: `${source}: ${displaySourceState(card.sourceState)}`, color: SOURCE_TAG_COLOR[card.source], class: 'bd-tag--source', hint: tr('Status na fonte (coluna {0})', [statusLabel(card.sourceStatus)]) }));
    if (!card.sourceStatusMapped && card.source !== 'local') {
      status.append(tag({ text: tr('sem coluna'), color: 'orange', icon: ICONS.warn, hint: tr('Este estado ainda não tem coluna: o card fica em "A fazer". Ajuste em Configurações.') }));
    }
    if (card.local.claude) {
      const robot = h('span', { class: `bd-agent bd-agent--${card.local.claude}`, attrs: { 'aria-hidden': 'true' } });
      const badge = tag({ text: agentLabel(card.local.claude), color: AGENT_COLOR[card.local.claude], dashed: true, hint: card.local.agent?.title || undefined, class: 'bd-tag--agent' });
      badge.prepend(robot);
      status.append(badge);
    }
    if (card.local.manual) {
      const color = meta.localStatusOptions.find((o) => o.label === card.local.manual)?.color;
      const opts = { text: card.local.manual, color, dashed: true, icon: BOARD_ICONS.pin, hint: tr('Status local (só aqui)') };
      if (actions && canWrite) {
        const btn = tagButton(opts, () => openMenu(btn, this.statusEntries(card, actions), { align: 'start', label: tr('Status local') }));
        btn.dataset.focus = 'manual';
        btn.setAttribute('aria-haspopup', 'menu');
        status.append(btn);
      } else status.append(tag(opts));
    }
    const notes = notesState(card.inboxCount, card.analysis, deps.ui.now());
    if (notes) status.append(tag({ text: notes.label, color: notes.color, dashed: true, icon: BOARD_ICONS.note, class: `bd-tag--notes${notes.busy ? ' is-busy' : ''}` }));
    body.append(status);

    // --- a pasta do código, os papéis e quem criou
    const where = h('div', { class: 'bd-card__row bd-card__where' });
    for (const [i, { folder, path }] of card.repos.entries()) {
      // Depois da principal: as pastas dos filhos da história ou, no Jira, as das outras etiquetas Função:Projeto.
      const source = i === 0 ? card.repoFolderSource : card.source === 'jira' ? 'label' : 'children';
      const hint = [repoSourceLabel(source), path ? '' : tr('a pasta não está no disco')].filter(Boolean).join('; ');
      const opts = { text: folder, color: path ? 'gray' : 'orange', icon: BOARD_ICONS.folder, hint: hint || undefined, class: 'bd-tag--folder' } as const;
      if (actions) {
        const btn = tagButton(opts, () => actions.filterByRepo(folder));
        btn.dataset.focus = i === 0 ? 'folder' : `folder-${i}`;
        btn.setAttribute('aria-label', tr('Filtrar pela pasta {0}', [folder]));
        where.append(btn);
      } else where.append(tag(opts));
    }
    if (!card.repos.length && actions && canWrite) {
      const btn = tagButton({ text: tr('sem repo'), dashed: true, icon: BOARD_ICONS.folder, class: 'bd-tag--folder' }, () => this.openFolderPicker(btn, card, actions));
      btn.dataset.focus = 'folder';
      btn.setAttribute('aria-haspopup', 'listbox');
      btn.setAttribute('aria-label', tr('Sem repo: escolher a pasta do código de {0}', [card.ref]));
      where.append(btn);
    } else if (!card.repos.length) {
      where.append(tag({ text: tr('sem repo'), dashed: true, icon: BOARD_ICONS.folder, class: 'bd-tag--folder' }));
    }
    if (card.createdByClaude) where.append(tag({ text: tr('criado por agente'), color: 'blue' }));
    for (const role of card.roles) {
      const label = roleTag(role, meta.roleLabels);
      if (label) where.append(tag({ text: label, color: 'purple', icon: BOARD_ICONS.user, hint: tr('Meu papel no card') }));
    }
    body.append(where);

    // --- filhos da história
    if (childless) {
      const warn = h('p', { class: 'bd-card__warn' });
      const icon = h('span', { attrs: { 'aria-hidden': 'true' } });
      icon.innerHTML = ICONS.warn;
      warn.append(icon, h('span', { text: tr('História sem filhos') }));
      body.append(warn);
    }
    if (card.children.length) body.append(this.children(card, meta, childTags));

    // --- rodapé
    const footLeft = h('div', { class: 'bd-card__row bd-card__extras' });
    for (const t of pluginTags) footLeft.append(pluginTag(t));
    if (card.priority !== null) footLeft.append(tag({ text: `P${card.priority}`, color: PRIORITY_COLOR[card.priority] ?? 'gray', hint: tr('Prioridade {0}', [card.priority]), class: 'bd-tag--prio' }));
    if (card.checklist) footLeft.append(checklist(card.checklist.done, card.checklist.total));
    if (card.pinned) footLeft.append(h('span', { class: 'bd-card__pinned', text: tr('fixado') }));
    state.time = h('span', { class: 'bd-card__time', attrs: { 'aria-label': tr('Atualizado') } });
    body.append(h('footer', { class: 'bd-card__foot' }, footLeft, state.time));

    const pin = card.pinned ? h('span', { class: 'bd-card__pin', attrs: { 'aria-hidden': 'true' } }) : null;
    el.replaceChildren(...[pin, strip, body].filter((n): n is HTMLElement => !!n));
  }

  /** O bloco de filhos de uma história: até 5 fora dos estados escondidos, com "+N" para o resto. */
  private children(card: BoardCard, meta: CardMeta, childTags: ReturnType<BoardDeps['plugins']['childTags']>[]): HTMLElement {
    const { deps } = this;
    const onCard = childrenOnCard(card.children, meta.hiddenChildStates);
    const shown = onCard.slice(0, MAX_CHILDREN_ON_CARD);
    const total = card.children.length;
    const headText =
      onCard.length === total ? (total === 1 ? tr('1 filho') : tr('{0} filhos', [total])) : tr('Filhos fora de {0}: {1} de {2}', [meta.hiddenChildStates.join(', '), onCard.length, total]);
    const box = h('section', { class: 'bd-kids', attrs: { 'aria-label': tr('Filhos de {0}', [card.ref]) } }, h('p', { class: 'bd-kids__head', text: headText }));
    if (shown.length) {
      const list = h('ul', { class: 'bd-kids__list' });
      shown.forEach((child, i) => list.append(h('li', {}, this.child(child, meta, childTags[i] ?? []))));
      box.append(list);
    }
    const more = onCard.length - shown.length;
    if (more > 0) {
      const btn = h('button', { class: 'bd-kids__more', type: 'button', text: more === 1 ? tr('+1 filho') : tr('+{0} filhos', [more]), attrs: { 'data-focus': 'kids-more' }, on: { click: () => deps.openCard(card.id) } });
      box.append(btn);
    } else if (onCard.length < total) {
      const btn = h('button', { class: 'bd-kids__more', type: 'button', text: tr('Ver todos os {0} filhos', [total]), attrs: { 'data-focus': 'kids-all' }, on: { click: () => deps.openCard(card.id) } });
      box.append(btn);
    }
    return box;
  }

  private child(child: ChildSummary, meta: CardMeta, tags: ReturnType<BoardDeps['plugins']['childTags']>): HTMLElement {
    const row = h(
      'button',
      {
        class: `bd-kid${child.sourceStatus === 'done' ? ' is-done' : ''}${child.mine ? ' is-mine' : ''}`,
        type: 'button',
        attrs: { 'data-focus': `kid-${child.id}`, 'aria-label': tr('Detalhes de {0}: {1}', [child.ref, child.title]) },
        on: { click: () => this.deps.openCard(child.id) },
      },
      h('span', { class: 'bd-kid__line' }, h('span', { class: 'bd-kid__ref', text: child.ref }), h('span', { class: 'bd-kid__title', text: child.title })),
    );
    const tags_ = h('span', { class: 'bd-kid__tags' });
    tags_.append(tag({ text: displaySourceState(child.sourceState), color: 'blue', class: 'bd-tag--xs' }));
    if (child.local.claude) {
      const robot = h('span', { class: `bd-agent bd-agent--${child.local.claude}`, attrs: { 'aria-hidden': 'true' } });
      const badge = tag({ text: agentLabel(child.local.claude), color: AGENT_COLOR[child.local.claude], dashed: true, class: 'bd-tag--xs bd-tag--agent' });
      badge.prepend(robot);
      tags_.append(badge);
    }
    if (child.local.manual) tags_.append(tag({ text: child.local.manual, color: meta.localStatusOptions.find((o) => o.label === child.local.manual)?.color, dashed: true, class: 'bd-tag--xs' }));
    if (child.mine) tags_.append(tag({ text: tr('meu'), color: 'purple', icon: BOARD_ICONS.user, class: 'bd-tag--xs' }));
    for (const t of tags) {
      const el = pluginTag(t);
      el.classList.add('bd-tag--xs');
      tags_.append(el);
    }
    row.append(tags_);
    return row;
  }

  /** As opções de status local (as mesmas no menu do card e no clique da etiqueta). */
  private statusEntries(card: BoardCard, actions: CardActions): MenuEntry[] {
    const options = this.meta().localStatusOptions;
    return [
      { heading: tr('Status local (só aqui)') },
      ...options.map((o): MenuEntry => ({ label: o.label, checked: card.local.manual === o.label, onSelect: () => card.local.manual !== o.label && actions.setManualStatus(card, o.label) })),
      ...(options.length ? [] : [{ label: tr('Nenhuma opção: crie em Configurações'), disabled: true } satisfies MenuEntry]),
      { label: tr('Limpar status local'), danger: true, disabled: !card.local.manual, onSelect: () => actions.setManualStatus(card, null) },
    ];
  }

  private openMenu(anchor: HTMLElement, card: BoardCard, actions: CardActions): void {
    const { deps } = this;
    const source = sourceLabel(card.source);
    const entries: MenuEntry[] = [];
    if (deps.canWrite()) {
      entries.push(
        ...this.statusEntries(card, actions),
        'separator',
        { label: card.pinned ? tr('Desafixar') : tr('Fixar no topo da coluna'), icon: BOARD_ICONS.pin, onSelect: () => actions.setPinned(card, !card.pinned) },
        { label: tr('Pasta do código…'), icon: BOARD_ICONS.folder, onSelect: (a) => this.openFolderPicker(a, card, actions) },
      );
    }
    entries.push({ label: tr('Ver os detalhes'), icon: BOARD_ICONS.note, onSelect: () => deps.openCard(card.id) });
    if (card.url) entries.push({ label: tr('Abrir no {0}', [source]), icon: BOARD_ICONS.link, href: card.url });
    if (deps.canWrite()) entries.push('separator', { label: tr('Ocultar do quadro…'), icon: BOARD_ICONS.eyeOff, danger: true, onSelect: () => actions.hide(card) });
    openMenu(anchor, entries, { label: tr('Ações de {0}', [card.ref]) });
  }

  /** A lista de pastas para escolher a do card à mão. Limpar (só quando foi à mão) volta para a automática. */
  private openFolderPicker(anchor: HTMLElement, card: BoardCard, actions: CardActions): void {
    const folders = this.meta().repoFolders;
    openPicker(anchor, {
      options: folders.map((f) => ({ value: f, label: f })),
      selected: card.repoFolder ? [card.repoFolder] : [],
      search: true,
      label: tr('Pasta do código de {0}', [card.ref]),
      clearLabel: card.repoFolderSource === 'manual' ? tr('Voltar para a pasta automática') : undefined,
      emptyText: tr('Nenhuma pasta encontrada. Confira a pasta dos repositórios em Configurações.'),
      align: 'start',
      onChange: ([folder]) => actions.setRepoFolder(card, folder ?? null),
    });
  }
}

/** O checklist do card: "3/7" e uma barrinha em segmentos (como as barras de uso do Habblaud). */
function checklist(done: number, total: number): HTMLElement {
  const segments = Math.min(Math.max(total, 1), 8);
  const filled = total > 0 ? Math.round((done / total) * segments) : 0;
  const bar = h('span', { class: 'bd-checks__bar', attrs: { 'aria-hidden': 'true' } });
  for (let i = 0; i < segments; i++) bar.append(h('i', { class: i < filled ? 'is-on' : '' }));
  const icon = h('span', { class: 'bd-checks__icon', attrs: { 'aria-hidden': 'true' } });
  icon.innerHTML = BOARD_ICONS.checklist;
  return h('span', { class: `bd-checks${total > 0 && done >= total ? ' is-complete' : ''}`, role: 'img', attrs: { 'aria-label': tr('Checklist: {0} de {1}', [done, total]) } }, icon, h('span', { class: 'bd-checks__text', text: `${done}/${total}` }), bar);
}

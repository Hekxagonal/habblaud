// Fork (Board): a aba "Quadro": os cards em colunas, sobre uma ardósia com moldura de madeira (board.css). Em cima
// ficam os controles do sync, a busca, os filtros, o "+ Card local" e o "Agrupar por"; logo abaixo, a faixa dos
// plugins (ex.: as horas do dia); depois as colunas. As colunas saem do status na fonte (A fazer … Concluído) ou do
// status local, conforme o "Agrupar por".
//
// Em tela estreita aparece uma coluna por vez, com os botões das colunas em cima para trocar.
import { tr } from '../../../shared/i18n';
import type { BoardCard } from '../../../shared/board';
import { h, KeyedList, setAttr, setHidden, setText } from '../ui/dom';
import { ICONS } from '../ui/icons';
import { CardView, type CardActions, type CardMeta } from './card';
import { FilterBar } from './filterbar';
import { REPO_NONE, activeFilterCount, buildColumns, clearFilters, filterCards, idleDone, projectKey, visibleTotal, type BoardColumn } from './filters';
import { pixelFontSafe, sourceLabel } from './labels';
import { NewCardButton } from './newcard';
import { boardColor } from './palette';
import { BOARD_ICONS } from './sprites';
import { SyncControls } from './sync';
import type { BoardDeps, BoardTab } from './types';
import { button, confirmDialog, emptyBox } from './ui';
import { TAB_BOARD, TAB_SETTINGS } from './url';

/** De quanto em quanto tempo os textos de tempo ("há 2 h", "em 5 min") são refeitos. */
const TIME_BUCKET_MS = 15_000;

interface ColumnRefs {
  plate: HTMLElement;
  plateText: HTMLElement;
  count: HTMLElement;
  note: HTMLElement;
  empty: HTMLElement;
  cards: KeyedList<BoardCard>;
}

interface NavRefs {
  label: HTMLElement;
  count: HTMLElement;
}

export class QuadroTab implements BoardTab {
  readonly id = TAB_BOARD;
  private readonly el: HTMLElement;
  private readonly sync: SyncControls;
  private readonly newCard: NewCardButton;
  private readonly filters: FilterBar;
  private readonly bars: HTMLElement;
  private readonly notice: HTMLElement;
  private readonly nav: HTMLElement;
  private readonly navList: KeyedList<BoardColumn, HTMLButtonElement>;
  private readonly wall: HTMLElement;
  private readonly columnsEl: HTMLElement;
  private readonly columns: KeyedList<BoardColumn>;
  private readonly cardView: CardView;
  private readonly refs = new WeakMap<HTMLElement, ColumnRefs>();
  private readonly navRefs = new WeakMap<HTMLElement, NavRefs>();
  private stamp = '';
  private noticeSig = '';
  private barsSig = '';
  /** Em tela estreita: a coluna à mostra. */
  private activeColumn: string | null = null;
  private narrow = false;

  constructor(private readonly deps: BoardDeps) {
    this.sync = new SyncControls(deps);
    this.newCard = new NewCardButton(deps);
    this.filters = new FilterBar(deps, [this.newCard.el]);
    this.cardView = new CardView(deps, this.actions(), () => this.meta());

    this.bars = h('div', { class: 'bd-quadro__bars', hidden: true });
    this.notice = h('div', { class: 'bd-quadro__notice', hidden: true });

    this.nav = h('div', { class: 'bd-colnav', role: 'group', hidden: true, attrs: { 'aria-label': tr('Colunas') } });
    this.navList = new KeyedList<BoardColumn, HTMLButtonElement>(this.nav, {
      key: (c) => c.key,
      create: (c) => this.createNav(c.key),
      update: (el, c) => this.updateNav(el, c),
      animate: false,
    });

    this.columnsEl = h('div', { class: 'bd-columns' });
    this.columns = new KeyedList<BoardColumn>(this.columnsEl, {
      key: (c) => c.key,
      create: () => this.createColumn(),
      update: (el, c) => this.updateColumn(el, c),
      animate: false,
    });
    this.wall = h('div', { class: 'bd-wall' }, this.columnsEl);

    this.el = h('div', { class: 'bd-quadro' }, h('div', { class: 'bd-quadro__head' }, this.filters.el, this.sync.el), this.bars, this.notice, this.nav, this.wall);
  }

  label(): string {
    return tr('Quadro');
  }

  mount(root: HTMLElement): void {
    this.stamp = '';
    root.append(this.el);
  }

  unmount(): void {
    this.el.remove();
  }

  /** Atalho "/" da tela: foco na busca. */
  focusSearch(): void {
    this.filters.focusSearch();
  }

  render(): void {
    const { store, url, plugins, ui } = this.deps;
    const now = ui.now();
    const narrow = ui.isNarrow();
    const header = this.deps.header();
    const stamp = [store.version, plugins.version, JSON.stringify(url.filters), header.day, narrow, this.deps.canWrite(), Math.floor(now / TIME_BUCKET_MS), this.activeColumn].join('|');
    if (stamp === this.stamp) return;
    this.stamp = stamp;
    this.narrow = narrow;

    this.sync.render();
    this.newCard.render();

    const board = store.board;
    const f = url.filters;
    const all = board?.cards ?? [];
    const idle = idleDone(now, board?.doneWindowDays ?? 0);
    const shown = board ? filterCards(all, f, idle) : [];
    const total = board ? visibleTotal(all, f, idle) : 0;
    this.filters.render(shown.length, total);
    this.renderBars();

    const cols = board ? buildColumns(shown, f.group, board.localStatusOptions, board.doneWindowDays) : [];
    this.renderNotice(shown.length, total);

    // Tela estreita: uma coluna por vez. A escolhida some (outro agrupamento)? Vai para a primeira com cards.
    if (narrow && cols.length && !cols.some((c) => c.key === this.activeColumn)) {
      this.activeColumn = (cols.find((c) => c.key === 'doing' && c.cards.length) ?? cols.find((c) => c.cards.length) ?? cols[0]).key;
    }
    setHidden(this.nav, !narrow || cols.length === 0);
    if (narrow) this.navList.sync(cols);
    this.columnsEl.classList.toggle('is-single', narrow);

    setHidden(this.wall, !board);
    this.columns.sync(cols);
  }

  // ---------------------------------------------------------------- faixa dos plugins e avisos

  /** As faixas dos plugins acima das colunas. Refeitas a cada redesenho de verdade; o foco fica onde estava. */
  private renderBars(): void {
    const { plugins } = this.deps;
    const bars = plugins.headerBars(this.deps.header());
    const sig = bars.map((b) => b.outerHTML).join('\n');
    if (sig === this.barsSig) return;
    this.barsSig = sig;
    const path = focusPath(this.bars);
    this.bars.replaceChildren(...bars.map((b) => h('div', { class: 'bd-quadro__bar' }, b)));
    setHidden(this.bars, bars.length === 0);
    if (path) elementAt(this.bars, path)?.focus({ preventScroll: true });
  }

  private renderNotice(shown: number, total: number): void {
    const { store, url } = this.deps;
    const board = store.board;
    const filters = activeFilterCount(url.filters);
    const neverSynced = !!store.syncStatus && store.syncStatus.sources.every((s) => !s.lastOkAt);
    const kind = !board
      ? store.error
        ? 'error'
        : 'loading'
      : store.error
        ? 'stale'
        : board.cards.length === 0 && neverSynced
          ? 'setup'
          : shown === 0 && filters > 0
            ? 'filtered'
            : shown === 0
              ? 'empty'
              : '';
    const sig = `${kind}|${store.error ?? ''}|${this.deps.canWrite()}|${store.syncing}|${total}`;
    if (sig === this.noticeSig) return;
    this.noticeSig = sig;
    this.notice.className = `bd-quadro__notice${kind ? ` is-${kind}` : ''}`;
    const retry = () => button(tr('Tentar de novo'), () => void store.refresh(), { icon: BOARD_ICONS.sync });
    let content: HTMLElement | null = null;
    switch (kind) {
      case 'loading':
        content = h('p', { class: 'bd-quadro__loading', role: 'status', text: tr('Carregando os cards…') });
        break;
      case 'error':
        content = emptyBox(tr('Não deu para ler os cards: {0}', [store.error ?? '']), retry());
        break;
      case 'stale':
        content = h('div', { class: 'bd-banner', role: 'alert' }, h('span', { text: tr('Não deu para atualizar os cards ({0}). Mostrando os últimos lidos.', [store.error ?? '']) }), retry());
        break;
      case 'setup':
        content = emptyBox(
          tr('Nenhum card por aqui ainda. O quadro lê os cards do Azure DevOps e do GitLab pelas fontes do arquivo ~/.habblaud/board.json; depois de configurar, sincronize.'),
          button(tr('Abrir Configurações'), () => this.deps.openTab(TAB_SETTINGS), { primary: true }),
          this.deps.canWrite() ? button(tr('Criar um card local'), () => this.newCard.open()) : null,
        );
        break;
      case 'filtered':
        content = emptyBox(tr('Nenhum card com esses filtros.'), button(tr('Limpar filtros'), () => url.setFilters(clearFilters({ ...url.filters })), { icon: ICONS.close }));
        break;
      case 'empty':
        content = emptyBox(tr('Nenhum card no quadro agora.'), this.deps.canWrite() ? button(tr('Criar um card local'), () => this.newCard.open()) : null);
        break;
    }
    this.notice.replaceChildren(...(content ? [content] : []));
    setHidden(this.notice, !content);
  }

  // ---------------------------------------------------------------- colunas

  private createColumn(): HTMLElement {
    const plateText = h('span', { class: 'bd-plate__text' });
    const plate = h('h3', { class: 'bd-plate' }, plateText);
    const count = h('span', { class: 'bd-col__count' });
    const note = h('span', { class: 'bd-col__note', hidden: true });
    const list = h('div', { class: 'bd-col__cards' });
    const empty = h('p', { class: 'bd-col__empty', text: tr('Nada aqui'), hidden: true });
    const el = h('section', { class: 'bd-col' }, h('header', { class: 'bd-col__head' }, plate, count, note), h('div', { class: 'bd-col__body' }, list, empty));
    const cards = new KeyedList<BoardCard>(list, {
      key: (c) => c.id,
      create: () => this.cardView.create(),
      update: (cardEl, c) => this.cardView.update(cardEl, c),
    });
    this.refs.set(el, { plate, plateText, count, note, empty, cards });
    return el;
  }

  private updateColumn(el: HTMLElement, col: BoardColumn): void {
    const refs = this.refs.get(el)!;
    // Na fonte de pixels a placa vai em minúsculas (o "C" maiúsculo dela parece "O"); com dígito, na fonte comum.
    const safe = pixelFontSafe(col.title.toLowerCase());
    setText(refs.plateText, col.title);
    refs.plate.classList.toggle('is-plain', !safe);
    refs.count.className = col.color ? `bd-col__count is-colored bd-tag--${boardColor(col.color)}` : 'bd-col__count';
    const n = col.cards.length;
    setText(refs.count, String(n));
    setAttr(refs.count, 'aria-label', n === 1 ? tr('1 card') : tr('{0} cards', [n]));
    setText(refs.note, col.note ?? '');
    setAttr(refs.note, 'title', col.noteHint ?? null);
    setAttr(refs.note, 'aria-label', col.noteHint ?? null);
    setHidden(refs.note, !col.note);
    setAttr(el, 'aria-label', n === 1 ? tr('{0}: 1 card', [col.title]) : tr('{0}: {1} cards', [col.title, n]));
    setHidden(el, this.narrow && col.key !== this.activeColumn);
    refs.cards.sync(col.cards);
    setHidden(refs.empty, n > 0);
  }

  private createNav(key: string): HTMLButtonElement {
    const label = h('span', { class: 'bd-colnav__label' });
    const count = h('span', { class: 'bd-colnav__count' });
    const el = h('button', { class: 'bd-colnav__btn', type: 'button', attrs: { 'aria-pressed': 'false' } }, label, count);
    el.addEventListener('click', () => {
      this.activeColumn = key;
      this.deps.invalidate();
    });
    this.navRefs.set(el, { label, count });
    return el;
  }

  private updateNav(el: HTMLButtonElement, col: BoardColumn): void {
    const refs = this.navRefs.get(el)!;
    const on = col.key === this.activeColumn;
    setText(refs.label, col.title);
    setText(refs.count, String(col.cards.length));
    setAttr(el, 'aria-pressed', String(on));
    el.classList.toggle('is-on', on);
    el.classList.toggle('is-empty', col.cards.length === 0);
    if (on && this.nav.scrollWidth > this.nav.clientWidth) el.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
  }

  // ---------------------------------------------------------------- o que o card pede

  private meta(): CardMeta {
    const board = this.deps.store.board;
    return {
      localStatusOptions: board?.localStatusOptions ?? [],
      repoFolders: board?.repoFolders ?? [],
      hiddenChildStates: board?.hiddenChildStates ?? [],
      roleLabels: board?.roleLabels ?? {},
    };
  }

  /** Grava um dado local do card e avisa se o servidor recusar (a tela já voltou ao que ele tem). */
  private async save(card: BoardCard, patch: Parameters<BoardDeps['store']['updateLocal']>[1], done?: string): Promise<boolean> {
    try {
      await this.deps.store.updateLocal(card.id, patch);
      if (done) this.deps.ui.announce(done);
      return true;
    } catch (err) {
      this.deps.toast('warn', tr('Não deu para salvar {0}: {1}', [card.ref, (err as Error).message]));
      return false;
    }
  }

  private actions(): CardActions {
    const { url, ui } = this.deps;
    return {
      filterByProject: (card) => {
        const key = projectKey(card);
        const name = `${sourceLabel(card.source)} · ${card.projectShort || card.project}`;
        const only = url.filters.project.length === 1 && url.filters.project[0] === key;
        url.setFilters({ project: only ? [] : [key] });
        ui.announce(only ? tr('Filtro de projeto removido') : tr('Filtrando por {0}', [name]));
      },
      filterByRepo: (card) => {
        const key = card.repoFolder ?? REPO_NONE;
        const only = url.filters.repo.length === 1 && url.filters.repo[0] === key;
        url.setFilters({ repo: only ? [] : [key] });
        ui.announce(only ? tr('Filtro de pasta removido') : tr('Filtrando por {0}', [card.repoFolder ?? tr('sem repo')]));
      },
      setManualStatus: (card, label) => void this.save(card, { manualStatus: label }, label ? tr('{0}: status local {1}', [card.ref, label]) : tr('{0}: status local limpo', [card.ref])),
      setPinned: (card, pinned) => void this.save(card, { pinned }, pinned ? tr('{0} fixado', [card.ref]) : tr('{0} desafixado', [card.ref])),
      setRepoFolder: (card, folder) => void this.save(card, { repoFolder: folder }, folder ? tr('{0}: pasta {1}', [card.ref, folder]) : tr('{0}: pasta automática', [card.ref])),
      hide: (card) => {
        void confirmDialog(this.deps.root, {
          title: tr('Ocultar {0}?', [card.ref]),
          text: tr('O card sai do quadro e não volta sozinho (a fonte não muda). Para vê-lo de novo será preciso mexer no banco do quadro.'),
          ok: tr('Ocultar'),
          danger: true,
        }).then((yes) => {
          if (!yes) return;
          void this.save(card, { hidden: true }).then((ok) => {
            if (!ok) return;
            this.deps.toast('info', tr('{0} ocultado do quadro', [card.ref]));
            // O botão que tinha o foco saiu com o card: o foco fica no painel, não perdido na página.
            if (document.activeElement === document.body) this.deps.root.querySelector<HTMLElement>('.bd-tabpanel')?.focus({ preventScroll: true });
          });
        });
      },
    };
  }
}

/** O caminho (índices dos filhos) do elemento com foco dentro de `root`; null se o foco está fora. */
function focusPath(root: HTMLElement): number[] | null {
  let el = document.activeElement;
  if (!el || el === root || !root.contains(el)) return null;
  const path: number[] = [];
  while (el && el !== root) {
    const parent: Element | null = el.parentElement;
    if (!parent) return null;
    path.unshift([...parent.children].indexOf(el));
    el = parent;
  }
  return path;
}

function elementAt(root: HTMLElement, path: readonly number[]): HTMLElement | null {
  let el: Element | undefined = root;
  for (const i of path) el = el?.children[i];
  return el instanceof HTMLElement ? el : null;
}
